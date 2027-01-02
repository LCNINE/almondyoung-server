import { ConflictException } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { loadSellmateShipmentIds } from '../services/sellmate-handed-over-shipments';
import { WidenLocks, withAllocationLocks } from '../stock-allocation/allocation-locks';

export type StockHoldBlock = 'NO_ORDER' | 'SUPPLIER_BOX' | 'SELLMATE_BOX' | 'IN_PROGRESS';

export interface StockHoldScope {
  fulfillmentOrderIds: string[];
  itemIds: string[];
  boxIds: string[];
  blocked: StockHoldBlock | null;
}

interface ScopeBox {
  id: string;
  status: string;
  supplierId: string | null;
  warehouseId: string | null;
  recoveryCode: string | null;
}

/** 진행 중 상자·공급처·셀메이트 인계 상자를 함께 판정한다. */
export function stockHoldBlockOf(
  boxes: readonly ScopeBox[],
  inBatch: ReadonlySet<string>,
  sellmate: ReadonlySet<string>,
): StockHoldBlock | null {
  if (boxes.length === 0) return 'NO_ORDER';
  if (boxes.some((box) => box.supplierId !== null || box.warehouseId === null)) return 'SUPPLIER_BOX';
  if (boxes.some((box) => sellmate.has(box.id))) return 'SELLMATE_BOX';
  if (boxes.some((box) => box.status !== 'draft' || box.recoveryCode !== null || inBatch.has(box.id))) {
    return 'IN_PROGRESS';
  }
  return null;
}

/**
 * 선택한 상자에 닿은 출고주문 전체와 그 주문의 활성 상자를 모은다.
 * knownShipmentExists 는 같은 읽기 트랜잭션에서 상자 존재를 이미 확인한 호출자만 쓴다. 명령은 항상 재검사한다.
 */
export async function loadStockHoldScope(
  trx: DbTx,
  shipmentId: string,
  options: { knownShipmentExists?: boolean } = {},
): Promise<StockHoldScope> {
  if (!options.knownShipmentExists) {
    const [shipment] = await trx
      .select({ id: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentId))
      .limit(1);
    if (!shipment) throw new NotFoundError(`Shipment not found: ${shipmentId}`);
  }

  const item = wmsTables.fulfillmentOrderItems;
  const own = await trx
    .selectDistinct({ fulfillmentOrderId: item.fulfillmentOrderId })
    .from(wmsTables.shipmentLines)
    .innerJoin(item, eq(item.id, wmsTables.shipmentLines.fulfillmentOrderItemId))
    .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
  const fulfillmentOrderIds = own.map((row) => row.fulfillmentOrderId).sort();
  if (fulfillmentOrderIds.length === 0) {
    return { fulfillmentOrderIds, itemIds: [], boxIds: [], blocked: 'NO_ORDER' };
  }

  const items = await trx
    .select({ id: item.id })
    .from(item)
    .where(inArray(item.fulfillmentOrderId, fulfillmentOrderIds));
  const itemIds = items.map((row) => row.id).sort();

  const rows = await trx
    .selectDistinct({
      id: wmsTables.shipments.id,
      status: wmsTables.shipments.status,
      supplierId: wmsTables.shipments.supplierId,
      warehouseId: wmsTables.shipments.warehouseId,
      recoveryCode: wmsTables.shipments.recoveryCode,
    })
    .from(wmsTables.shipmentLines)
    .innerJoin(item, eq(item.id, wmsTables.shipmentLines.fulfillmentOrderItemId))
    .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
    .where(
      and(
        inArray(item.fulfillmentOrderId, fulfillmentOrderIds),
        notInArray(wmsTables.shipments.status, ['canceled', 'superseded']),
      ),
    );
  const boxIds = rows.map((row) => row.id).sort();
  const work = boxIds.length
    ? await trx
        .selectDistinct({ shipmentId: wmsTables.outboundBatchWorkItems.shipmentId })
        .from(wmsTables.outboundBatchWorkItems)
        .where(
          and(
            inArray(wmsTables.outboundBatchWorkItems.shipmentId, boxIds),
            notInArray(wmsTables.outboundBatchWorkItems.status, ['excluded', 'completed']),
          ),
        )
    : [];
  const inBatch = new Set(work.map((row) => row.shipmentId));
  const sellmate = await loadSellmateShipmentIds(trx, boxIds);
  return { fulfillmentOrderIds, itemIds, boxIds, blocked: stockHoldBlockOf(rows, inBatch, sellmate) };
}

export function assertStockHoldScope(scope: StockHoldScope): void {
  if (scope.blocked) {
    const messages: Record<StockHoldBlock, string> = {
      NO_ORDER: '처리할 출고주문이 없습니다.',
      SUPPLIER_BOX: '공급처 상자는 처리할 수 없어요.',
      SELLMATE_BOX: '셀메이트가 출고하는 상자는 처리할 수 없어요.',
      IN_PROGRESS: '이미 출고 준비가 진행 중인 상자가 있어요.',
    };
    throw new ConflictException({
      code: 'STOCK_HOLD_BLOCKED',
      reason: scope.blocked,
      message: messages[scope.blocked],
    });
  }
}

/** 배정 명령과 같은 연결 묶음을 잠근 뒤 범위를 다시 읽는다. 잠금은 바깥 명령의 커밋까지 유지된다. */
export async function lockStockHoldScope(
  trx: DbTx,
  shipmentId: string,
  options: { allowBlocked?: boolean } = {},
): Promise<StockHoldScope> {
  return withAllocationLocks(
    trx,
    [],
    async () => (await loadStockHoldScope(trx, shipmentId)).itemIds,
    async (lockedItemIds, savepoint) => {
      const scope = await loadStockHoldScope(savepoint, shipmentId);
      const outside = scope.itemIds.filter((id) => !lockedItemIds.has(id));
      if (outside.length > 0) throw new WidenLocks(outside);

      const workItem = wmsTables.outboundBatchWorkItems;
      if (scope.boxIds.length > 0) {
        await savepoint
          .select({ id: workItem.id })
          .from(workItem)
          .where(inArray(workItem.shipmentId, scope.boxIds))
          .orderBy(workItem.id)
          .for('update');
      }

      // 인계 집합의 INSERT 는 판매주문 FK를 본다. 부모 행을 잠가 인계 판정 뒤의 삽입을 막는다.
      const orders = wmsTables.fulfillmentOrders;
      const salesOrders = scope.fulfillmentOrderIds.length
        ? await savepoint
            .selectDistinct({ id: orders.salesOrderId })
            .from(orders)
            .where(inArray(orders.id, scope.fulfillmentOrderIds))
        : [];
      const salesOrderIds = salesOrders.map((row) => row.id).filter((id): id is string => id !== null);
      if (salesOrderIds.length > 0) {
        await savepoint
          .select({ id: wmsTables.salesOrders.id })
          .from(wmsTables.salesOrders)
          .where(inArray(wmsTables.salesOrders.id, salesOrderIds))
          .orderBy(wmsTables.salesOrders.id)
          .for('update');
      }

      const stable = await loadStockHoldScope(savepoint, shipmentId);
      const moved = stable.itemIds.filter((id) => !lockedItemIds.has(id));
      if (moved.length > 0) throw new WidenLocks(moved);
      if (!options.allowBlocked) assertStockHoldScope(stable);
      return stable;
    },
  );
}
