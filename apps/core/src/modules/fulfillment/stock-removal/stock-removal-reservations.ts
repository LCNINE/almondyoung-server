import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  InboundReservationRelease,
  ReservationHolder,
  ReservationReleasePreview,
  StockRemoval,
} from '../../inventory/inbound/kernel/inbound-reservation-release.port';
import { diffAllocation } from '../stock-allocation/allocation-diff';
import {
  AllocationInput,
  readAllocationInputs,
  readCurrentAllocation,
} from '../stock-allocation/allocation-inputs.reader';

/**
 * 재고가 줄면 어느 주문이 재고를 잃는가 (재고 배정 설계 §6).
 *
 * 차감은 고정분만 지키고, 원장이 바뀐 뒤 맞추기가 순서가 가장 뒤인 draft 줄부터 놓는다. 그래서 미리보기는 맞추기와 같은
 * `allocate` 를 (나눌 재고 − 수량)으로 돌려 지금 배정과 견준다 — 규칙을 한 벌 더 쓰지 않는다.
 * 예약 행은 «지금 배정»과 «작업 중인 주문이 누구인가»를 세는 데만 읽는다. 누가 잃을지는 `allocate` 가 정한다.
 */
@Injectable()
export class StockRemovalReservations extends InboundReservationRelease {
  async preview(removal: StockRemoval, tx: DbTx): Promise<ReservationReleasePreview> {
    const key = { warehouseId: removal.warehouseId, skuId: removal.skuId };
    const [input] = await readAllocationInputs(tx, [key]);
    const current = await readCurrentAllocation(tx, [key]);
    const losing = diffAllocation({ ...input, freeQty: input.freeQty - removal.quantity }, current).filter(
      (drift) => drift.targetQty < drift.currentQty,
    );
    // 고정분까지 파고드는 몫 — 원장이 이미 고정분보다 적으면(어긋남) 고정분 전체까지만 본다
    const missingQty = Math.max(0, Math.min(input.pinnedQty, input.pinnedQty - (input.onHand - removal.quantity)));
    return {
      orderCount: await this.orderCountOf(input, new Set(losing.map((drift) => drift.lineId)), tx),
      quantity: losing.reduce((total, drift) => total + drift.currentQty - drift.targetQty, 0),
      missingQty,
      heldBy: missingQty > 0 ? await this.pinnedHolders(input, tx) : [],
    };
  }

  /** 재고를 잃는 줄이 속한 출고주문 수 */
  private async orderCountOf(input: AllocationInput, losingLineIds: ReadonlySet<string>, tx: DbTx): Promise<number> {
    const itemIds = input.lines
      .filter((line) => losingLineIds.has(line.lineId))
      .map((line) => line.fulfillmentOrderItemId);
    if (itemIds.length === 0) return 0;
    const rows = await tx
      .select({ fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId })
      .from(wmsTables.fulfillmentOrderItems)
      .where(inArray(wmsTables.fulfillmentOrderItems.id, [...new Set(itemIds)]));
    return new Set(rows.map((row) => row.fulfillmentOrderId)).size;
  }

  /** 고정분을 쥔 주문 — 이 키의 확정 예약 가운데 수요 줄도 떠돌이도 아닌 것(읽기 규칙은 `readAllocationInputs` 가 정했다) */
  private async pinnedHolders(input: AllocationInput, tx: DbTx): Promise<ReservationHolder[]> {
    const notPinned = new Set([
      ...input.lines.map((line) => line.lineId),
      ...input.strays.map((stray) => stray.lineId),
    ]);
    const rows = await tx
      .select({
        lineId: wmsTables.stockReservations.shipmentLineId,
        quantity: wmsTables.stockReservations.quantity,
        fulfillmentOrderId: wmsTables.fulfillmentOrders.id,
        displayOrderNo: wmsTables.salesOrders.displayOrderNo,
        channelOrderId: wmsTables.salesOrders.channelOrderId,
      })
      .from(wmsTables.stockReservations)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.id, wmsTables.stockReservations.shipmentLineId))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .leftJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
      .where(
        and(
          eq(wmsTables.stockReservations.skuId, input.skuId),
          eq(wmsTables.stockReservations.warehouseId, input.warehouseId),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    const byOrder = new Map<string, ReservationHolder>();
    for (const row of rows) {
      if (notPinned.has(row.lineId)) continue;
      const current = byOrder.get(row.fulfillmentOrderId);
      byOrder.set(row.fulfillmentOrderId, {
        orderNo: row.displayOrderNo ?? row.channelOrderId ?? null,
        quantity: (current?.quantity ?? 0) + row.quantity,
      });
    }
    return [...byOrder.values()].sort((a, b) => (a.orderNo ?? '').localeCompare(b.orderNo ?? ''));
  }
}
