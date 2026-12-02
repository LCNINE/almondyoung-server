import { ConflictException, Injectable } from '@nestjs/common';
import { and, asc, count, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { DbTx, wmsTables } from '../inventory/schema/inventory.schema';
import {
  assertShipmentHasNoActiveWaybill,
  assertShipmentHasNoCustodyOrActiveWork,
  loadShipmentAggregate,
} from '../fulfillment/services/shipment-aggregate';
import type { EligibilityLine } from '../fulfillment/services/consolidation-eligibility';
import type { OrderEditRefusal } from './order-edit.types';

/** 상자 줄 하나 — 편집 처리기가 읽는 모양 */
export interface ShipmentLineView {
  id: string;
  fulfillmentOrderItemId: string;
  /** 항목에 주문이 없으면 null — 그 줄은 어느 주문 것도 아니다 */
  salesOrderId: string | null;
  skuId: string;
  qty: number;
  reservedQty: number;
  lineVersion: number;
}

/** 커널의 상자 작업 판정 코드 → 현장 문구 */
const BOX_WORK_MESSAGES: Readonly<Record<string, string>> = {
  SHIPMENT_ACTIVE_INVOICE: '송장이 살아 있습니다. 송장을 무효로 한 뒤 다시 하세요',
  SHIPMENT_ACTIVE_WORK_ITEM: '배치 작업 중인 상자입니다. 출고 준비에서 작업에서 뺀 뒤 다시 하세요',
  SHIPMENT_CUSTODY_EXISTS: '집품된 수량이 있습니다. 집품을 되돌린 뒤 다시 하세요',
};

/** 아직 나가지 않은 상자 상태 */
const LIVE_SHIPMENT_STATUSES = ['draft', 'planned', 'recovery_required'] as const;

/** 편집 대상이 그 주문 것인지와 지문 재료를 읽는다 — 편집 종류 공통. 관문의 트랜잭션 안에서만 부른다 */
@Injectable()
export class OrderEditTargetReader {
  /** 주문 상태와 그 출고주문 id(주문당 0..1). 주문이 없으면 null */
  async orderState(
    tx: DbTx,
    salesOrderId: string,
  ): Promise<{ status: string; fulfillmentOrderId: string | null } | null> {
    const [order] = await tx
      .select({ status: wmsTables.salesOrders.status })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId))
      .limit(1);
    if (!order) return null;
    const [fulfillmentOrder] = await tx
      .select({ id: wmsTables.fulfillmentOrders.id })
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId))
      .limit(1);
    return { status: order.status, fulfillmentOrderId: fulfillmentOrder?.id ?? null };
  }

  /** 출고주문 항목들이 모두 이 주문의 것인가(없는 id 도 «아니다») */
  async itemsInOrder(tx: DbTx, salesOrderId: string, itemIds: string[]): Promise<boolean> {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) return true;
    const rows = await tx
      .select({ id: wmsTables.fulfillmentOrderItems.id })
      .from(wmsTables.fulfillmentOrderItems)
      .where(
        and(
          inArray(wmsTables.fulfillmentOrderItems.id, ids),
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
        ),
      );
    return rows.length === ids.length;
  }

  /** 주문 라인이 이 주문의 것인가 */
  async lineInOrder(tx: DbTx, salesOrderId: string, salesOrderLineId: string): Promise<boolean> {
    const [row] = await tx
      .select({ id: wmsTables.salesOrderLines.id })
      .from(wmsTables.salesOrderLines)
      .where(
        and(
          eq(wmsTables.salesOrderLines.id, salesOrderLineId),
          eq(wmsTables.salesOrderLines.salesOrderId, salesOrderId),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /** 상자가 이 주문의 것인가 — 줄이 이 주문의 출고주문 항목에 달렸거나, 이 주문의 출고주문을 위해 열린 상자 */
  async shipmentInOrder(tx: DbTx, salesOrderId: string, shipmentId: string): Promise<boolean> {
    const [byLine] = await tx
      .select({ id: wmsTables.shipmentLines.id })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          eq(wmsTables.shipmentLines.shipmentId, shipmentId),
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
        ),
      )
      .limit(1);
    if (byLine) return true;
    const [byOpened] = await tx
      .select({ id: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.shipments.openedForFulfillmentOrderId),
      )
      .where(and(eq(wmsTables.shipments.id, shipmentId), eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId)))
      .limit(1);
    return Boolean(byOpened);
  }

  /**
   * 합치기 출발 상자의 판정 재료 — 상태·입점사 상자 여부·줄 별 «창고 직접 출고 여부»(커널 `consolidate` 의 첫 판정이 보는 값).
   * 상자가 없으면 null, 줄이 없으면 lines 가 빈 배열이다.
   */
  async consolidationEntryFacts(
    tx: DbTx,
    shipmentId: string,
  ): Promise<{
    status: string;
    supplierId: string | null;
    shippingProfileId: string | null;
    lines: EligibilityLine[];
  } | null> {
    const [shipment] = await tx
      .select({
        status: wmsTables.shipments.status,
        supplierId: wmsTables.shipments.supplierId,
        shippingProfileId: wmsTables.shipments.shippingProfileId,
      })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentId))
      .limit(1);
    if (!shipment) return null;
    const lines = await tx
      .select({
        salesOrderId: wmsTables.fulfillmentOrders.salesOrderId,
        fulfillmentMode: wmsTables.fulfillmentOrders.fulfillmentMode,
        skuStockType: wmsTables.skus.stockType,
        skuProfileId: wmsTables.skus.deliveryProfileId,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
    return { ...shipment, lines };
  }

  /** 상자들의 상태·버전 — 지문 재료. id 순으로 정렬한다 */
  async shipmentVersions(
    tx: DbTx,
    shipmentIds: string[],
  ): Promise<{ id: string; status: string; manifestVersion: number; reservationVersion: number }[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .select({
        id: wmsTables.shipments.id,
        status: wmsTables.shipments.status,
        manifestVersion: wmsTables.shipments.manifestVersion,
        reservationVersion: wmsTables.shipments.reservationVersion,
      })
      .from(wmsTables.shipments)
      .where(inArray(wmsTables.shipments.id, [...new Set(shipmentIds)]));
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** SKU 코드 — 효과 문구용. 없는 id 는 빠진다 */
  async skuCodes(tx: DbTx, skuIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(skuIds)];
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select({ id: wmsTables.skus.id, code: wmsTables.skus.code })
      .from(wmsTables.skus)
      .where(inArray(wmsTables.skus.id, ids));
    return new Map(rows.map((row) => [row.id, row.code]));
  }

  /**
   * 상자가 송장·배치 작업·집품 중이면 거절, 아니면 null — 커널의 판정을 그대로 부른다(새 규칙 없음).
   * 커널이 던지는 것은 앱 예외라 트랜잭션을 망가뜨리지 않는다.
   */
  async boxWorkRefusal(tx: DbTx, shipmentId: string): Promise<OrderEditRefusal | null> {
    try {
      const aggregate = await loadShipmentAggregate(tx, shipmentId);
      await assertShipmentHasNoActiveWaybill(tx, shipmentId);
      await assertShipmentHasNoCustodyOrActiveWork(tx, aggregate);
      return null;
    } catch (error) {
      if (error instanceof ConflictException) {
        const body = error.getResponse();
        const code = typeof body === 'object' && body !== null && 'code' in body ? String(body.code) : '';
        const message = BOX_WORK_MESSAGES[code];
        if (message) return { code: 'ORDER_EDIT_BOX_IN_WORK', message };
      }
      throw error;
    }
  }

  /** 상자들의 줄이 닿는 판매주문 id — 정렬·중복 제거 */
  async ordersOfShipments(tx: DbTx, shipmentIds: string[]): Promise<string[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .selectDistinct({ salesOrderId: wmsTables.fulfillmentOrderItems.salesOrderId })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          inArray(wmsTables.shipmentLines.shipmentId, [...new Set(shipmentIds)]),
          isNotNull(wmsTables.fulfillmentOrderItems.salesOrderId),
        ),
      );
    return rows.flatMap((row) => (row.salesOrderId ? [row.salesOrderId] : [])).sort();
  }

  /**
   * 상자들의 줄이 닿는 판매주문의 주문서 주소(`sales_orders.shipping_address`) — 합치기 커널의 «줄의 주문 받는 분»과 같은 값.
   * 줄마다 한 값(커널이 줄마다 비교한다). 주문이 없는 줄은 null. 읽기만 한다
   */
  async orderAddressesOfShipments(tx: DbTx, shipmentIds: string[]): Promise<unknown[]> {
    if (shipmentIds.length === 0) return [];
    const rows = await tx
      .select({ address: wmsTables.salesOrders.shippingAddress })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .leftJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
      .where(inArray(wmsTables.shipmentLines.shipmentId, [...new Set(shipmentIds)]));
    return rows.map((row) => row.address);
  }

  /** 상자의 줄 — id 순 */
  async linesOfShipment(tx: DbTx, shipmentId: string): Promise<ShipmentLineView[]> {
    const rows = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        fulfillmentOrderItemId: wmsTables.shipmentLines.fulfillmentOrderItemId,
        salesOrderId: wmsTables.fulfillmentOrderItems.salesOrderId,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        reservedQty: wmsTables.shipmentLines.reservedQty,
        lineVersion: wmsTables.shipmentLines.lineVersion,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
    return rows;
  }

  /** 그 주문의 줄이 든 상자 중 아직 나가지 않은 것(draft·planned·recovery_required) — id 순 */
  async liveShipmentsOfOrder(
    tx: DbTx,
    salesOrderId: string,
  ): Promise<{ id: string; status: string; supplierHandoffId: string | null }[]> {
    return tx
      .selectDistinct({
        id: wmsTables.shipments.id,
        status: wmsTables.shipments.status,
        supplierHandoffId: wmsTables.shipments.supplierHandoffId,
      })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId),
          inArray(wmsTables.shipments.status, LIVE_SHIPMENT_STATUSES),
        ),
      )
      .orderBy(asc(wmsTables.shipments.id));
  }

  /** 그 주문의 인쇄 발주 중 취소되지 않은 것의 수 — 읽기만 한다(행을 잠그지 않는다) */
  async livePrintCount(tx: DbTx, salesOrderId: string): Promise<number> {
    const [row] = await tx
      .select({ total: count() })
      .from(wmsTables.printOrders)
      .where(and(eq(wmsTables.printOrders.salesOrderId, salesOrderId), ne(wmsTables.printOrders.status, 'cancelled')));
    return row?.total ?? 0;
  }
}
