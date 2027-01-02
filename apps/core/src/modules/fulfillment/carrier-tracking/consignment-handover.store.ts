import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm';
import { wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import type { ConsignmentHandoverFact, ConsignmentHandoverRecord } from './consignment-handover.judge';
import type { ConsignmentHandoverStore } from './consignment-handover.ports';

/** 전달 기록과 그때 상자에 든 판매주문을 함께 남기고 읽는다. 고치거나 지우지 않는다 */
@Injectable()
export class ConsignmentHandoverDrizzleStore implements ConsignmentHandoverStore {
  async insert(tx: DbTx, commandRequestId: string, rows: ConsignmentHandoverFact[]): Promise<{ id: string }[]> {
    if (rows.length === 0) return [];
    // 주문 줄이 기록을 가리켜야 하므로 id 를 여기서 정한다(RETURNING 순서에 기대지 않는다)
    const withIds = rows.map((r) => ({ id: randomUUID(), row: r }));
    await tx.insert(wmsTables.consignmentWaybillHandovers).values(
      withIds.map(({ id, row }) => ({
        id,
        dispatchAttemptId: row.dispatchAttemptId,
        shipmentId: row.shipmentId,
        trackingNo: row.trackingNo,
        handedOverAt: row.handedOverAt,
        recordedBy: row.recordedBy,
        method: row.method,
        kind: row.kind,
        commandRequestId,
      })),
    );
    const orders = withIds.flatMap(({ id, row }) =>
      [...new Set(row.salesOrderIds)].map((salesOrderId) => ({ handoverId: id, salesOrderId })),
    );
    if (orders.length > 0) await tx.insert(wmsTables.consignmentWaybillHandoverOrders).values(orders);
    return withIds.map(({ id }) => ({ id }));
  }

  async listFor(
    tx: DbTx,
    scope: { shipmentIds: string[]; salesOrderIds: string[] },
  ): Promise<ConsignmentHandoverFact[]> {
    const h = wmsTables.consignmentWaybillHandovers;
    const ho = wmsTables.consignmentWaybillHandoverOrders;
    const conditions = [
      ...(scope.shipmentIds.length > 0 ? [inArray(h.shipmentId, scope.shipmentIds)] : []),
      ...(scope.salesOrderIds.length > 0
        ? [
            inArray(
              h.id,
              tx.select({ id: ho.handoverId }).from(ho).where(inArray(ho.salesOrderId, scope.salesOrderIds)),
            ),
          ]
        : []),
    ];
    if (conditions.length === 0) return [];
    const rows = await tx
      .select({
        id: h.id,
        dispatchAttemptId: h.dispatchAttemptId,
        shipmentId: h.shipmentId,
        trackingNo: h.trackingNo,
        handedOverAt: h.handedOverAt,
        recordedBy: h.recordedBy,
        method: h.method,
        kind: h.kind,
      })
      .from(h)
      .where(or(...conditions))
      .orderBy(asc(h.handedOverAt), asc(h.id));
    if (rows.length === 0) return [];
    const orderRows = await tx
      .select({ handoverId: ho.handoverId, salesOrderId: ho.salesOrderId })
      .from(ho)
      .where(
        inArray(
          ho.handoverId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(ho.handoverId), asc(ho.salesOrderId));
    const ordersOf = new Map<string, string[]>();
    for (const o of orderRows) ordersOf.set(o.handoverId, [...(ordersOf.get(o.handoverId) ?? []), o.salesOrderId]);
    return rows.map(({ id, ...r }) => ({ ...r, salesOrderIds: ordersOf.get(id) ?? [] }));
  }

  async previousFor(tx: DbTx, dispatchAttemptIds: string[]): Promise<ConsignmentHandoverRecord[]> {
    const ids = [...new Set(dispatchAttemptIds)];
    if (ids.length === 0) return [];
    const h = wmsTables.consignmentWaybillHandovers;
    const rows = await tx
      .selectDistinctOn([h.dispatchAttemptId, h.recordedBy], {
        id: h.id,
        dispatchAttemptId: h.dispatchAttemptId,
        shipmentId: h.shipmentId,
        trackingNo: h.trackingNo,
        handedOverAt: h.handedOverAt,
        recordedBy: h.recordedBy,
        method: h.method,
        kind: h.kind,
      })
      .from(h)
      .where(and(inArray(h.dispatchAttemptId, ids), eq(h.kind, 'handover')))
      .orderBy(asc(h.dispatchAttemptId), asc(h.recordedBy), desc(h.handedOverAt), asc(h.id));
    return rows
      .sort((x, y) => x.handedOverAt.getTime() - y.handedOverAt.getTime() || x.id.localeCompare(y.id))
      .map((r) => ({
        dispatchAttemptId: r.dispatchAttemptId,
        shipmentId: r.shipmentId,
        trackingNo: r.trackingNo,
        handedOverAt: r.handedOverAt,
        recordedBy: r.recordedBy,
        method: r.method,
        kind: r.kind,
      }));
  }
}
