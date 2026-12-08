// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { SellmateWaybillReader } from './sellmate-waybill.reader';
import {
  judgeSellmateWaybillRows,
  type SellmateWaybillCounts,
  type SellmateWaybillInputRow,
} from './sellmate-waybill.rules';

export type SellmateWaybillActor = { userId: string | null; name: string | null };

@Injectable()
export class SellmateWaybillManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reader: SellmateWaybillReader,
  ) {}

  /** 미리보기와 같은 판정을 트랜잭션 안에서 다시 내리고 attach 줄만 넣는다. 같은 파일을 다시 올려도 늘지 않는다. */
  async apply(
    fileName: string,
    rows: SellmateWaybillInputRow[],
    actor: SellmateWaybillActor,
    tx?: DbTx,
  ): Promise<{ uploadId: string; counts: SellmateWaybillCounts }> {
    return this.dbService.run(async (trx) => {
      // 동시에 적용해도 판정이 앞 적용의 결과를 보고 내리게 한 번에 하나씩
      await trx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('sellmate_waybill.apply'))`);
      const judged = judgeSellmateWaybillRows(rows, await this.reader.loadFacts(rows, trx));
      const attach = judged.rows.flatMap((row) =>
        row.verdict === 'attach' && row.salesOrderId && row.carrierCode
          ? [{ salesOrderId: row.salesOrderId, carrier: row.carrierCode, trackingNo: row.trackingNo }]
          : [],
      );

      const [upload] = await trx
        .insert(wmsTables.sellmateWaybillUploads)
        .values({
          fileName: fileName.slice(0, 255),
          uploadedBy: actor.userId,
          uploadedByName: actor.name,
          orderCount: new Set(attach.map((row) => row.salesOrderId)).size,
          waybillCount: attach.length,
          errorCount: judged.counts.error,
        })
        .returning({ id: wmsTables.sellmateWaybillUploads.id });

      if (attach.length > 0) {
        await trx
          .insert(wmsTables.sellmateWaybills)
          .values(attach.map((row) => ({ ...row, uploadId: upload.id })))
          .onConflictDoNothing({ target: wmsTables.sellmateWaybills.trackingNo });
      }

      return { uploadId: upload.id, counts: judged.counts };
    }, tx);
  }
}
