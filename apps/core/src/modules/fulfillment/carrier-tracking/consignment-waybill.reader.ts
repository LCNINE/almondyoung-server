import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { wmsSchema, wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import {
  judgeConsignmentWaybills,
  type ConsignmentDispatchFacts,
  type ConsignmentOrderFacts,
  type ConsignmentWaybillJudgement,
} from './consignment-waybill.judge';

/** 위탁 화주의 출고 상자마다 출고 송장이 지금 번호인지, 택배사가 받았는지 읽는다. 쓰지 않는다. */
@Injectable()
export class ConsignmentWaybillReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  async forHolder(holderId: string, tx?: DbTx): Promise<ConsignmentWaybillJudgement> {
    return this.dbService.run(async (trx) => {
      const shipmentIds = await this.shipmentsOf(trx, holderId);
      if (shipmentIds.length === 0) return { rows: [], mixed: [] };
      const orders = await this.ordersOf(trx, shipmentIds);
      const facts = await this.dispatchesOf(trx, shipmentIds);
      return judgeConsignmentWaybills(
        holderId,
        facts.map((fact) => ({ ...fact, orders: orders.get(fact.shipmentId) ?? [] })),
      );
    }, tx);
  }

  /** 화주는 출고주문에만 있다 — 상자 줄 → 출고주문 항목 → 출고주문으로 잇는다 */
  private async shipmentsOf(trx: DbTx, holderId: string): Promise<string[]> {
    const rows = await trx
      .selectDistinct({ shipmentId: wmsTables.shipmentLines.shipmentId })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .where(
        and(eq(wmsTables.fulfillmentOrders.ownerId, holderId), eq(wmsTables.fulfillmentOrders.fulfillmentMode, '3pl')),
      );
    return rows.map((row) => row.shipmentId);
  }

  /** 상자마다 든 출고주문의 화주·모드 전부 — 섞였는지는 판정이 본다 */
  private async ordersOf(trx: DbTx, shipmentIds: string[]): Promise<Map<string, ConsignmentOrderFacts[]>> {
    const rows = await trx
      .selectDistinct({
        shipmentId: wmsTables.shipmentLines.shipmentId,
        ownerId: wmsTables.fulfillmentOrders.ownerId,
        fulfillmentMode: wmsTables.fulfillmentOrders.fulfillmentMode,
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
      .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds));
    const out = new Map<string, ConsignmentOrderFacts[]>();
    for (const { shipmentId, ...order } of rows) out.set(shipmentId, [...(out.get(shipmentId) ?? []), order]);
    return out;
  }

  /** 창고에서 출고한 것만(되돌린 출고 포함). 상자 상태는 거르지 않는다 — 배송완료도 지금 번호다 */
  private async dispatchesOf(trx: DbTx, shipmentIds: string[]): Promise<Omit<ConsignmentDispatchFacts, 'orders'>[]> {
    const a = wmsTables.dispatchAttempts;
    const s = wmsTables.shipments;
    const w = wmsTables.waybills;
    const c = wmsTables.carrierTrackingChecks;
    const rows = await trx
      .select({
        dispatchAttemptId: a.id,
        attemptNo: a.attemptNo,
        attemptStatus: a.status,
        shipmentId: a.shipmentId,
        shipmentStatus: s.status,
        carrier: w.carrier,
        trackingNo: w.trackingNo,
        waybillStatus: w.status,
        dispatchedAt: a.dispatchedAt,
        carrierAcceptedAt: a.carrierAcceptedAt,
        acceptedScanAt: c.acceptedScanAt,
      })
      .from(a)
      .innerJoin(s, eq(s.id, a.shipmentId))
      .innerJoin(w, eq(w.id, a.waybillId))
      .leftJoin(c, eq(c.dispatchAttemptId, a.id))
      .where(
        and(inArray(a.shipmentId, shipmentIds), eq(a.kind, 'warehouse'), inArray(a.status, ['dispatched', 'recalled'])),
      )
      .orderBy(asc(a.dispatchedAt), asc(a.id));
    return rows.flatMap(({ attemptStatus, trackingNo, dispatchedAt, acceptedScanAt, ...row }) => {
      // dispatched·recalled 는 dispatchedAt 이 있어야 한다(DB 체크). 번호 없는 송장은 업체에 알릴 번호가 없다
      if (!trackingNo || !dispatchedAt) return [];
      if (attemptStatus !== 'dispatched' && attemptStatus !== 'recalled') return [];
      return [{ ...row, attemptStatus, trackingNo, dispatchedAt, check: { acceptedScanAt } }];
    });
  }
}
