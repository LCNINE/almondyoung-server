import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { wmsTables, type DbTx } from '../../../inventory/schema/inventory.schema';
import {
  makeDbService,
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  seedWarehouseWithZone,
  wireLogistics,
} from '../../services/__support__';

/** 위탁 송장 판정·전달 기록 통합 테스트가 함께 쓰는 시드. 넘긴 tx 안에서만 쓴다 */

const HOUR = 60 * 60 * 1000;

/** 화주(없으면 자사 출고주문) 한 건의 상자를 만든다 */
export async function seedBox(
  tx: DbTx,
  warehouseId: string,
  holderId: string,
  ownerId: string | null,
  mode: 'in_house' | '3pl' = '3pl',
) {
  const { skuId } = await seedSku(tx, holderId);
  const variantId = randomUUID();
  const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId, quantity: 1 }] });
  await seedMatching(tx, { variantId, skuId });
  const wired = wireLogistics(makeDbService(tx as never), 'v2');
  await wired.fulfillments.create(
    ownerId ? { salesOrderId, warehouseId, fulfillmentMode: mode, ownerId } : { salesOrderId, warehouseId },
    tx,
  );
  const [line] = await tx
    .select({ id: wmsTables.shipmentLines.id, shipmentId: wmsTables.shipmentLines.shipmentId })
    .from(wmsTables.shipmentLines)
    .innerJoin(
      wmsTables.fulfillmentOrderItems,
      eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
    )
    .innerJoin(
      wmsTables.fulfillmentOrders,
      eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
    )
    .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
  return { shipmentId: line.shipmentId, lineId: line.id, salesOrderId };
}

async function journal(tx: DbTx) {
  const [row] = await tx
    .insert(wmsTables.stockJournals)
    .values({ sourceType: 'dispatch', idempotencyKey: `consignment-waybill-${randomUUID()}` })
    .returning();
  return row.id;
}

/** 출고 한 번. recalled 면 되돌린 출고처럼 송장을 무효로 둔다 */
export async function dispatch(
  tx: DbTx,
  shipmentId: string,
  over: {
    attemptNo?: number;
    recalled?: boolean;
    waybillStatus?: 'used' | 'voided';
    shipmentStatus?: 'shipped' | 'in_transit' | 'delivered';
    acceptedScanAt?: Date;
    dispatchedAt?: Date;
  } = {},
) {
  const dispatchedAt = over.dispatchedAt ?? new Date(Date.now() - 2 * HOUR);
  const trackingNo = `T${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const [waybill] = await tx
    .insert(wmsTables.waybills)
    .values({
      shipmentId,
      source: 'carrier',
      carrier: 'HANJIN',
      status: over.waybillStatus ?? (over.recalled ? 'voided' : 'used'),
      trackingNo,
      manifestVersion: 1,
      recipientHash: 'a'.repeat(64),
    })
    .returning();
  const [attempt] = await tx
    .insert(wmsTables.dispatchAttempts)
    .values({
      shipmentId,
      attemptNo: over.attemptNo ?? 1,
      status: over.recalled ? 'recalled' : 'dispatched',
      idempotencyKey: `consignment-waybill-${randomUUID()}`,
      waybillId: waybill.id,
      stockJournalId: await journal(tx),
      dispatchedAt,
      ...(over.recalled
        ? { recalledAt: new Date(dispatchedAt.getTime() + HOUR), reversalJournalId: await journal(tx) }
        : {}),
    })
    .returning();
  if (over.acceptedScanAt) {
    await tx.insert(wmsTables.carrierTrackingChecks).values({
      dispatchAttemptId: attempt.id,
      attemptedAt: over.acceptedScanAt,
      outcome: 'scans',
      answeredAt: over.acceptedScanAt,
      acceptedScanAt: over.acceptedScanAt,
    });
  }
  if (!over.recalled) {
    await tx
      .update(wmsTables.shipments)
      .set({ status: over.shipmentStatus ?? 'shipped', shippedAt: dispatchedAt })
      .where(eq(wmsTables.shipments.id, shipmentId));
  }
  return { attemptId: attempt.id, trackingNo };
}

export async function consignment(tx: DbTx) {
  const { warehouseId } = await seedWarehouseWithZone(tx);
  const { holderId } = await seedHolder(tx);
  return { warehouseId, holderId };
}

/** 상자에 든 출고주문 항목 — 출고 되돌림이 잡는 상자 그래프 잠금의 씨앗 */
export async function boxItemsOf(tx: DbTx, shipmentId: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: wmsTables.shipmentLines.fulfillmentOrderItemId })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
  return rows.map((r) => r.id);
}

/**
 * 이미 잠근 상자에서 출고 하나를 되돌린 상태로 바꾼다(송장 무효). 실제 되돌림 명령의 재고·예약 처리는
 * 하지 않는다 — 전달 기록과 겨루는 것은 잠금 순서와 «지금 번호»가 바뀌는 결과뿐이다.
 */
export async function recall(tx: DbTx, attemptId: string): Promise<void> {
  const [old] = await tx
    .update(wmsTables.dispatchAttempts)
    .set({ status: 'recalled', recalledAt: new Date(), reversalJournalId: await journal(tx) })
    .where(eq(wmsTables.dispatchAttempts.id, attemptId))
    .returning({ waybillId: wmsTables.dispatchAttempts.waybillId });
  if (old.waybillId) {
    await tx
      .update(wmsTables.waybills)
      .set({ status: 'voided', voidedAt: new Date() })
      .where(eq(wmsTables.waybills.id, old.waybillId));
  }
}

/** 출고 하나를 되돌리고 새 출고를 낸다 */
export async function recallAndRedispatch(tx: DbTx, shipmentId: string, attemptId: string) {
  await recall(tx, attemptId);
  return dispatch(tx, shipmentId, { attemptNo: 2 });
}
