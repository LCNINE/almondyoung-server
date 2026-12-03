import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { DbService } from '@app/db';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { loadPendingCancellations } from '../../fulfillment/reader/pending-cancellations';
import { CHANNEL_CANCEL_REQUEST_REASON } from '../channel-cancel-request/channel-cancel-request.types';

type WmsDb = DbService<typeof wmsSchema>['db'];
type AmendmentRow = typeof wmsTables.salesOrderAmendments.$inferSelect;

const REFUND_RELATION = 'cancellation_linked_wallet_refund';

export type RefundLinkView = {
  id: string;
  relationName: string;
  metadata: Record<string, unknown>;
  occurredAt: Date;
  createdAt: Date;
};

/** 주문 상세 화면용 값 중 목록에 없는 것을 여러 주문 한 번에 읽는다. 상태 없음 */
@Injectable()
export class SalesOrderDetailExtrasReader {
  /** 주문마다 가장 최근 채널 취소 요청 */
  async cancelRequests(orderIds: string[], db: DbTx | WmsDb): Promise<Map<string, AmendmentRow>> {
    const byOrder = new Map<string, AmendmentRow>();

    if (orderIds.length === 0) {
      return byOrder;
    }

    const t = wmsTables.salesOrderAmendments;
    const rows = await db
      .select()
      .from(t)
      .where(and(inArray(t.salesOrderId, orderIds), eq(t.reasonCode, CHANNEL_CANCEL_REQUEST_REASON)))
      .orderBy(desc(t.createdAt), desc(t.id));

    for (const row of rows) {
      if (!byOrder.has(row.salesOrderId)) {
        byOrder.set(row.salesOrderId, row);
      }
    }

    return byOrder;
  }

  /** 판매 줄별로, 주문의 상자가 현장에서 빠지기를 기다리는 취소 수량 */
  async warehouseCancelPending(orderIds: string[], db: DbTx | WmsDb): Promise<Map<string, number>> {
    const qtyByLine = new Map<string, number>();

    if (orderIds.length === 0) {
      return qtyByLine;
    }

    const waiting = await db
      .select({ shipmentId: wmsTables.shipments.id })
      .from(wmsTables.shipments)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, wmsTables.shipments.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(
        and(
          inArray(wmsTables.fulfillmentOrderItems.salesOrderId, orderIds),
          eq(wmsTables.shipments.status, 'recovery_required'),
          eq(wmsTables.shipments.recoveryCode, 'CANCEL_REPLAN_PENDING'),
        ),
      );
    const pending = await loadPendingCancellations(db, [...new Set(waiting.map((row) => row.shipmentId))]);

    for (const cancellation of pending.values()) {
      for (const line of cancellation.lines) {
        if (!line.salesOrderLineId) continue;

        qtyByLine.set(line.salesOrderLineId, (qtyByLine.get(line.salesOrderLineId) ?? 0) + line.qty);
      }
    }

    return qtyByLine;
  }

  /** 주문마다 환불 링크(최근 순) */
  async refundLinks(orderIds: string[], db: DbTx | WmsDb): Promise<Map<string, RefundLinkView[]>> {
    const byOrder = new Map<string, RefundLinkView[]>();

    if (orderIds.length === 0) {
      return byOrder;
    }

    const l = wmsTables.businessLinks;
    const rows = await db
      .select({
        id: l.id,
        sourceId: l.sourceId,
        relationName: l.relationName,
        metadata: l.metadata,
        occurredAt: l.occurredAt,
        createdAt: l.createdAt,
      })
      .from(l)
      .where(and(eq(l.sourceType, 'sales_order'), inArray(l.sourceId, orderIds), eq(l.relationName, REFUND_RELATION)))
      .orderBy(desc(l.createdAt), desc(l.id));

    for (const { sourceId, metadata, ...link } of rows) {
      if (!sourceId) continue;

      const list = byOrder.get(sourceId) ?? [];
      list.push({ ...link, metadata: (metadata ?? {}) as Record<string, unknown> });
      byOrder.set(sourceId, list);
    }

    return byOrder;
  }
}
