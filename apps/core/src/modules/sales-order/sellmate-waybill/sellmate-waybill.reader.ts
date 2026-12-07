// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { extractDisplayOrderNo } from '../utils/display-order-no.util';
import {
  judgeSellmateWaybillRows,
  type SellmateWaybillCounts,
  type SellmateWaybillFacts,
  type SellmateWaybillInputRow,
  type SellmateWaybillJudgedRow,
} from './sellmate-waybill.rules';

const SO = wmsTables.salesOrders;
const W = wmsTables.sellmateWaybills;
const U = wmsTables.sellmateWaybillUploads;
const WB = wmsTables.waybills;

const RECENT_UPLOADS = 20;

/** 업로드 줄과 같은 규칙(공백·하이픈 제거)으로 WMS 번호를 비교한다. 수동 등록 번호는 trim 만 하고 저장된다.
 *  식 인덱스가 없어 waybills 를 훑는다 — 관리자가 파일을 올릴 때만 돈다 */
export const normalizedWmsTrackingNo = sql<string>`regexp_replace(${WB.trackingNo}, '[[:space:]-]', '', 'g')`;

export function wmsTrackingMatch(trackingNos: string[]): SQL {
  return inArray(normalizedWmsTrackingNo, trackingNos);
}

@Injectable()
export class SellmateWaybillReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  async preview(
    rows: SellmateWaybillInputRow[],
    tx?: DbTx,
  ): Promise<{ rows: SellmateWaybillJudgedRow[]; counts: SellmateWaybillCounts }> {
    return this.dbService.run(async (trx) => {
      const judged = judgeSellmateWaybillRows(rows, await this.loadFacts(rows, trx));
      const errorsFirst = [...judged.rows].sort(
        (a, b) => Number(b.verdict === 'error') - Number(a.verdict === 'error'),
      );

      return { rows: errorsFirst, counts: judged.counts };
    }, tx);
  }

  async listUploads(tx?: DbTx) {
    return this.dbService.run(
      (trx) =>
        trx
          .select({
            id: U.id,
            fileName: U.fileName,
            uploadedByName: U.uploadedByName,
            orderCount: U.orderCount,
            waybillCount: U.waybillCount,
            errorCount: U.errorCount,
            createdAt: U.createdAt,
          })
          .from(U)
          .orderBy(desc(U.createdAt))
          .limit(RECENT_UPLOADS),
      tx,
    );
  }

  async loadFacts(rows: SellmateWaybillInputRow[], trx: DbTx): Promise<SellmateWaybillFacts> {
    const displayNos = [...new Set(rows.flatMap((row) => extractDisplayOrderNo(row.orderNo) ?? []))];
    const trackingNos = [...new Set(rows.map((row) => row.trackingNo.replace(/[\s-]/g, '')).filter(Boolean))];

    const orders =
      displayNos.length > 0
        ? await trx
            .select({ id: SO.id, status: SO.status, displayOrderNo: SO.displayOrderNo })
            .from(SO)
            .where(and(eq(SO.salesChannel, 'medusa'), inArray(SO.displayOrderNo, displayNos)))
        : [];

    const attached =
      trackingNos.length > 0
        ? await trx
            .select({ trackingNo: W.trackingNo, salesOrderId: W.salesOrderId })
            .from(W)
            .where(inArray(W.trackingNo, trackingNos))
        : [];

    const wms =
      trackingNos.length > 0
        ? await trx
            .selectDistinct({ trackingNo: normalizedWmsTrackingNo })
            .from(WB)
            .where(wmsTrackingMatch(trackingNos))
        : [];

    return {
      ordersByDisplayNo: new Map(
        orders.flatMap((o) => (o.displayOrderNo ? [[o.displayOrderNo, { id: o.id, status: o.status }] as const] : [])),
      ),
      attachedByTrackingNo: new Map(attached.map((w) => [w.trackingNo, w.salesOrderId])),
      wmsTrackingNos: new Set(wms.flatMap((w) => (w.trackingNo ? [w.trackingNo] : []))),
    };
  }
}
