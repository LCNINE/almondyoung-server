import { Injectable } from '@nestjs/common';
import { asc, desc, inArray, sql } from 'drizzle-orm';
import { wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import {
  SAME_ORDER_HANDOVER_LIMIT,
  type ConsignmentHandoverRecord,
  type ConsignmentHandoverViewFacts,
  type ConsignmentSameOrderSlice,
} from './consignment-handover.judge';
import type { ConsignmentHandoverViews } from './consignment-handover.ports';

/** uuid 배열을 매개변수 하나로 넘긴다 — 개수만큼 자리표시자를 펼치지 않는다 */
function uuidArray(ids: string[]) {
  return sql`${`{${ids.join(',')}}`}::uuid[]`;
}

/**
 * 조회 화면용 전달 기록을 읽는다. 같은 번호를 몇 번 기록했든 (상자, 출고)마다 가장 늦은 한 줄만 읽고,
 * 같은 주문의 다른 상자 기록은 상자마다 상한 + 1 줄까지만 읽어 넘쳤는지 안다. 쓰지 않는다.
 */
@Injectable()
export class ConsignmentHandoverViewReader implements ConsignmentHandoverViews {
  async forPage(
    tx: DbTx,
    holderId: string,
    pages: ReadonlyMap<string, string[]>,
  ): Promise<ConsignmentHandoverViewFacts> {
    const shipmentIds = [...pages.keys()];
    if (shipmentIds.length === 0) return { own: [], sameOrder: new Map() };
    return { own: await this.ownLatest(tx, shipmentIds), sameOrder: await this.sameOrder(tx, holderId, pages) };
  }

  /** 페이지 상자의 (상자, 출고)마다 가장 늦은 기록. 같은 시각이면 먼저 받은 것. 알린 시각, 기록 순으로 준다 */
  private async ownLatest(tx: DbTx, shipmentIds: string[]): Promise<ConsignmentHandoverRecord[]> {
    const h = wmsTables.consignmentWaybillHandovers;
    const rows = await tx
      .selectDistinctOn([h.shipmentId, h.dispatchAttemptId], {
        id: h.id,
        dispatchAttemptId: h.dispatchAttemptId,
        shipmentId: h.shipmentId,
        trackingNo: h.trackingNo,
        handedOverAt: h.handedOverAt,
        recordedBy: h.recordedBy,
      })
      .from(h)
      .where(inArray(h.shipmentId, shipmentIds))
      .orderBy(asc(h.shipmentId), asc(h.dispatchAttemptId), desc(h.handedOverAt), asc(h.id));
    return rows
      .sort((x, y) => x.handedOverAt.getTime() - y.handedOverAt.getTime() || x.id.localeCompare(y.id))
      .map((r) => ({
        dispatchAttemptId: r.dispatchAttemptId,
        shipmentId: r.shipmentId,
        trackingNo: r.trackingNo,
        handedOverAt: r.handedOverAt,
        recordedBy: r.recordedBy,
      }));
  }

  /**
   * 페이지 상자마다, 그 상자 판매주문을 다른 상자 번호로 알린 기록 — (다른 상자, 출고)마다 가장 늦은 것을
   * 늦은 순으로 상한 + 1 줄까지 읽는다. 넘치면 가장 늦은 상한 줄만 남기고 truncated 를 켠다.
   * 다른 상자는 이 화주의 순수 상자(출고주문이 전부 이 화주의 3pl — 판정의 섞임 규칙과 같다)만 센다. 상한보다 먼저 걸러야
   * 다른 화주 기록이 자리를 차지해 이 화주 기록이 밀려나지 않는다.
   */
  private async sameOrder(
    tx: DbTx,
    holderId: string,
    pages: ReadonlyMap<string, string[]>,
  ): Promise<Map<string, ConsignmentSameOrderSlice>> {
    const pairs = [...pages].flatMap(([shipmentId, orders]) => orders.map((o) => [shipmentId, o] as const));
    const out = new Map<string, ConsignmentSameOrderSlice>();
    if (pairs.length === 0) return out;
    const rows = await tx.execute<{
      for_shipment_id: string;
      shipment_id: string;
      dispatch_attempt_id: string;
      tracking_no: string;
      handed_over_at: string | Date;
    }>(sql`
      WITH page AS (
        SELECT * FROM unnest(${uuidArray(pairs.map((p) => p[0]))}, ${uuidArray(pairs.map((p) => p[1]))})
          AS page(for_shipment_id, sales_order_id)
      ),
      latest AS (
        SELECT DISTINCT ON (page.for_shipment_id, h.shipment_id, h.dispatch_attempt_id)
               page.for_shipment_id, h.id, h.shipment_id, h.dispatch_attempt_id, h.tracking_no, h.handed_over_at
          FROM page
          JOIN consignment_waybill_handover_orders ho ON ho.sales_order_id = page.sales_order_id
          JOIN consignment_waybill_handovers h ON h.id = ho.handover_id AND h.shipment_id <> page.for_shipment_id
         WHERE EXISTS (
                 SELECT 1 FROM shipment_lines sl
                   JOIN fulfillment_order_items foi ON foi.id = sl.fulfillment_order_item_id
                   JOIN fulfillment_orders fo ON fo.id = foi.fulfillment_order_id
                  WHERE sl.shipment_id = h.shipment_id)
           AND NOT EXISTS (
                 SELECT 1 FROM shipment_lines sl
                   JOIN fulfillment_order_items foi ON foi.id = sl.fulfillment_order_item_id
                   JOIN fulfillment_orders fo ON fo.id = foi.fulfillment_order_id
                  WHERE sl.shipment_id = h.shipment_id
                    AND (fo.owner_id IS DISTINCT FROM ${holderId}::uuid OR fo.fulfillment_mode::text IS DISTINCT FROM '3pl'))
         ORDER BY page.for_shipment_id, h.shipment_id, h.dispatch_attempt_id, h.handed_over_at DESC, h.id
      ),
      ranked AS (
        SELECT latest.*,
               row_number() OVER (PARTITION BY for_shipment_id ORDER BY handed_over_at DESC, id) AS rn
          FROM latest
      )
      SELECT for_shipment_id, shipment_id, dispatch_attempt_id, tracking_no, handed_over_at
        FROM ranked
       WHERE rn <= ${SAME_ORDER_HANDOVER_LIMIT + 1}
       ORDER BY for_shipment_id, rn DESC
    `);
    for (const r of rows) {
      const slice = out.get(r.for_shipment_id) ?? { records: [], truncated: false };
      slice.records.push({
        shipmentId: r.shipment_id,
        dispatchAttemptId: r.dispatch_attempt_id,
        trackingNo: r.tracking_no,
        handedOverAt: new Date(r.handed_over_at),
      });
      out.set(r.for_shipment_id, slice);
    }
    // rn 큰 것(오래된 것)부터 왔다 — 넘쳤으면 가장 오래된 한 줄을 버린다. 남은 것은 알린 시각 순
    for (const slice of out.values()) {
      if (slice.records.length > SAME_ORDER_HANDOVER_LIMIT) {
        slice.records.shift();
        slice.truncated = true;
      }
    }
    return out;
  }
}
