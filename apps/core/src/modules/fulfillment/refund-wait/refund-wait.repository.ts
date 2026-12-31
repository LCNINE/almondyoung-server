import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lte, notInArray, sql } from 'drizzle-orm';
import { DbTx, RefundWaitHold, SalesOrderRefundWait, wmsTables } from '../../inventory/schema/inventory.schema';
import { channelsWhere } from '../../sales-order/order-cancellation/channel-cancellation-capability';
import { loadNotOursShipmentIds } from '../services/sellmate-handed-over-shipments';

const W = wmsTables.salesOrderRefundWaits;
const SO = wmsTables.salesOrders;
const FO = wmsTables.fulfillmentOrders;
const S = wmsTables.shipments;

export interface StoppableOrder {
  id: string;
  holdActive: boolean;
  holdSetAt: Date | null;
}

@Injectable()
export class RefundWaitRepository {
  /** 판매주문을 잠근다 — 출고주문을 만드는 쪽도 같은 행을 잠그므로 둘 중 하나는 반드시 상대를 본다. */
  async lockOrderOfIntent(trx: DbTx, intentId: string): Promise<{ id: string; status: string } | null> {
    const [row] = await trx
      .select({ id: SO.id, status: SO.status })
      .from(SO)
      .where(
        and(
          eq(SO.walletIntentId, intentId),
          inArray(
            SO.salesChannel,
            channelsWhere((c) => c.cancelledByWalletRefundApproval),
          ),
        ),
      )
      .limit(1)
      .for('update');
    return row ?? null;
  }

  async orderStatus(trx: DbTx, salesOrderId: string): Promise<string | null> {
    const [row] = await trx.select({ status: SO.status }).from(SO).where(eq(SO.id, salesOrderId)).limit(1);
    return row?.status ?? null;
  }

  /** 열린 기록이 있으면 넣지 않는다 — 같은 주문은 한 번만 기다린다. */
  async insertIfNoneOpen(
    trx: DbTx,
    row: { salesOrderId: string; walletIntentId: string; requestedBy: string; requestedAt: Date },
  ): Promise<boolean> {
    const inserted = await trx
      .insert(W)
      .values({ ...row, lastRequestedAt: row.requestedAt, nextCheckAt: row.requestedAt })
      .onConflictDoNothing()
      .returning({ id: W.id });
    return inserted.length > 0;
  }

  async lockOpenOfOrder(trx: DbTx, salesOrderId: string): Promise<SalesOrderRefundWait | null> {
    const [row] = await trx
      .select()
      .from(W)
      .where(and(eq(W.salesOrderId, salesOrderId), isNull(W.outcome)))
      .limit(1)
      .for('update');
    return row ?? null;
  }

  async lockOpen(trx: DbTx, id: string): Promise<SalesOrderRefundWait | null> {
    const [row] = await trx
      .select()
      .from(W)
      .where(and(eq(W.id, id), isNull(W.outcome)))
      .limit(1)
      .for('update');
    return row ?? null;
  }

  async lockWait(trx: DbTx, id: string): Promise<SalesOrderRefundWait | null> {
    const [row] = await trx.select().from(W).where(eq(W.id, id)).limit(1).for('update');
    return row ?? null;
  }

  async hasOpen(trx: DbTx, salesOrderId: string): Promise<boolean> {
    const [row] = await trx
      .select({ id: W.id })
      .from(W)
      .where(and(eq(W.salesOrderId, salesOrderId), isNull(W.outcome)))
      .limit(1);
    return row !== undefined;
  }

  async latestOfIntent(trx: DbTx, intentId: string): Promise<SalesOrderRefundWait | null> {
    const [row] = await trx
      .select()
      .from(W)
      .where(eq(W.walletIntentId, intentId))
      .orderBy(desc(W.requestedAt), desc(W.id))
      .limit(1);
    return row ?? null;
  }

  async due(trx: DbTx, now: Date, limit: number): Promise<SalesOrderRefundWait[]> {
    return trx.select().from(W).where(lte(W.nextCheckAt, now)).orderBy(asc(W.nextCheckAt), asc(W.id)).limit(limit);
  }

  async update(
    trx: DbTx,
    id: string,
    set: Partial<
      Pick<
        SalesOrderRefundWait,
        'lastRequestedAt' | 'refundState' | 'holds' | 'lastError' | 'nextCheckAt' | 'outcome' | 'closedAt'
      >
    >,
  ): Promise<void> {
    await trx.update(W).set(set).where(eq(W.id, id));
  }

  /** 이 판매주문의 출고주문을 잠그고 보류 상태를 읽는다. */
  async lockFulfillmentOrders(trx: DbTx, salesOrderId: string): Promise<StoppableOrder[]> {
    return trx
      .select({
        id: FO.id,
        holdActive: sql<boolean>`coalesce(${FO.shipHoldUntil} > now(), false)`,
        holdSetAt: FO.shipHoldSetAt,
      })
      .from(FO)
      .where(eq(FO.salesOrderId, salesOrderId))
      .orderBy(asc(FO.id))
      .for('update');
  }

  async setHold(
    trx: DbTx,
    fulfillmentOrderIds: string[],
    hold: { until: Date; reason: string; at: Date },
  ): Promise<void> {
    await trx
      .update(FO)
      .set({ shipHoldUntil: hold.until, shipHoldReason: hold.reason, shipHoldSetAt: hold.at, updatedAt: hold.at })
      .where(inArray(FO.id, fulfillmentOrderIds));
  }

  /** 우리가 건 그 보류만 푼다 — 그사이 사람이 다시 건 보류는 건 시각이 달라 남는다. */
  async clearHolds(trx: DbTx, holds: readonly RefundWaitHold[], at: Date): Promise<string[]> {
    const cleared: string[] = [];
    for (const hold of holds) {
      const rows = await trx
        .update(FO)
        .set({ shipHoldUntil: null, shipHoldReason: null, shipHoldSetAt: null, updatedAt: at })
        .where(and(eq(FO.id, hold.fulfillmentOrderId), eq(FO.shipHoldSetAt, new Date(hold.setAt))))
        .returning({ id: FO.id });
      cleared.push(...rows.map((row) => row.id));
    }
    return cleared;
  }

  async stopState(
    trx: DbTx,
    salesOrderId: string,
  ): Promise<{ held: boolean; runningBatches: { id: string; batchNumber: string }[]; shipsElsewhere: boolean }> {
    const [hold] = await trx
      .select({ held: sql<boolean>`coalesce(bool_or(${FO.shipHoldUntil} > now()), false)` })
      .from(FO)
      .where(eq(FO.salesOrderId, salesOrderId));
    const boxes = await trx
      .selectDistinct({ id: S.id, supplierId: S.supplierId })
      .from(S)
      .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.shipmentId, S.id))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(FO, eq(FO.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId))
      .where(and(eq(FO.salesOrderId, salesOrderId), notInArray(S.status, ['canceled', 'superseded'])));
    if (boxes.length === 0) return { held: hold?.held ?? false, runningBatches: [], shipsElsewhere: false };

    const boxIds = boxes.map((box) => box.id);
    const item = wmsTables.outboundBatchWorkItems;
    const runningBatches = await trx
      .selectDistinct({ id: wmsTables.outboundBatches.id, batchNumber: wmsTables.outboundBatches.batchNumber })
      .from(item)
      .innerJoin(wmsTables.outboundBatches, eq(wmsTables.outboundBatches.id, item.batchId))
      .where(and(inArray(item.shipmentId, boxIds), notInArray(item.status, ['excluded', 'completed'])))
      .orderBy(asc(wmsTables.outboundBatches.batchNumber));
    const shipsElsewhere =
      boxes.some((box) => box.supplierId !== null) || (await loadNotOursShipmentIds(trx, boxIds)).size > 0;
    return { held: hold?.held ?? false, runningBatches, shipsElsewhere };
  }
}
