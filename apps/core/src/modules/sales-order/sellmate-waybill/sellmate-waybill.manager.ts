// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import { parseCarrierName } from '../../fulfillment/waybill/carrier/carrier-names';
import { SELLMATE_WAYBILL_APPLY_LOCK } from '../../fulfillment/services/sellmate-handed-over-shipments';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { matchWaybillItems } from './sellmate-waybill-items.rules';
import { SellmateWaybillReader } from './sellmate-waybill.reader';
import {
  correctionRequestHash,
  judgeSellmateWaybillCorrection,
  normalizeTrackingNo,
  sha256,
  type SellmateWaybillCorrectionKind,
} from './sellmate-waybill-correction.rules';
import {
  judgeSellmateWaybillRows,
  type SellmateWaybillCounts,
  type SellmateWaybillInputRow,
  type SellmateWaybillJudgedRow,
  waybillPairKey,
} from './sellmate-waybill.rules';

export type SellmateWaybillActor = { userId: string | null; name: string | null };

export type SellmateWaybillCorrectionRequest = {
  kind: SellmateWaybillCorrectionKind;
  waybillId: string;
  /** 교체: 새 번호 */
  trackingNo?: string | null;
  /** 교체: 새 택배사 이름(없으면 그대로) */
  carrier?: string | null;
  /** 옮기기: 받을 주문의 자사몰 주문번호 */
  orderNo?: string | null;
  reason: string;
};

export type SellmateWaybillCorrectionResult = {
  correctionId: string;
  kind: SellmateWaybillCorrectionKind;
  waybillId: string;
  newWaybillId: string | null;
  replayed: boolean;
};

const MAX_KEY_LENGTH = 255;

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
  ): Promise<{ uploadId: string; counts: SellmateWaybillCounts; unknownItemWaybills: number }> {
    return this.dbService.run(async (trx) => {
      // 동시에 적용해도 판정이 앞 적용의 결과를 보고 내리게 한 번에 하나씩. WMS 새 송장은 같은 키를 공유로 잡아 이 판정과 겹치지 않는다
      await trx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${SELLMATE_WAYBILL_APPLY_LOCK}))`);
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
          // 대상 없이 둔다 — 옛 (번호) 고유 인덱스와 새 (번호, 주문) 고유 인덱스 어느 쪽에서도 돈다(배포 → 마이그 사이).
          // 같은 주문의 같은 번호는 판정(변경 없음·TRACKING_VOIDED)이 먼저 거른다
          .onConflictDoNothing();
      }

      const unknownItemWaybills = await this.saveItems(trx, judged.rows);

      return { uploadId: upload.id, counts: judged.counts, unknownItemWaybills };
    }, tx);
  }

  /**
   * 송장에 담긴 상품을 저장하고, 상품을 알 수 없는 송장 수를 돌려준다.
   * 이미 붙어 있던 송장도 채운다 — 같은 파일을 다시 올리면 담긴 상품이 생긴다.
   */
  private async saveItems(trx: DbTx, rows: SellmateWaybillJudgedRow[]): Promise<number> {
    const targets = rows.flatMap(({ verdict, salesOrderId, trackingNo, items }) =>
      verdict !== 'error' && salesOrderId ? [{ salesOrderId, trackingNo, items: items ?? [] }] : [],
    );
    const orderIds = [...new Set(targets.map((target) => target.salesOrderId))];
    const linesByOrder = await this.reader.loadMatchableLines(trx, orderIds);
    const waybillIds = await this.reader.loadLiveWaybillIds(trx, orderIds);
    const values: Array<typeof wmsTables.sellmateWaybillItems.$inferInsert> = [];
    let unknown = 0;

    for (const target of targets) {
      const waybillId = waybillIds.get(waybillPairKey(target.trackingNo, target.salesOrderId));
      const matched = matchWaybillItems(target.items, linesByOrder.get(target.salesOrderId) ?? []);

      if (!waybillId || !matched) {
        unknown += 1;
        continue;
      }

      for (const [salesOrderLineId, quantity] of matched) {
        values.push({ waybillId, salesOrderLineId, quantity });
      }
    }

    if (values.length > 0) {
      const I = wmsTables.sellmateWaybillItems;
      await trx.delete(I).where(inArray(I.waybillId, [...new Set(values.map((value) => value.waybillId))]));
      await trx.insert(I).values(values);
    }

    return unknown;
  }

  /**
   * 업로드 송장 하나를 무효·복구·교체하거나 다른 주문으로 옮긴다. 한 tx 안에서 판정·전이·감사를 함께 남긴다.
   * 같은 담당자의 같은 요청 키는 한 번만 적용되고, 다시 오면 그 결과를 돌려준다(바디가 다르면 거절). 상자는 잠그지 않는다.
   */
  async correct(
    request: SellmateWaybillCorrectionRequest,
    idempotencyKey: string,
    actor: { userId: string; name: string | null },
    tx?: DbTx,
  ): Promise<SellmateWaybillCorrectionResult> {
    const key = idempotencyKey.trim();
    if (!key || key.length > MAX_KEY_LENGTH) {
      throw new BadRequestError('SELLMATE_WAYBILL_IDEMPOTENCY_KEY_REQUIRED');
    }
    const reason = request.reason.trim();
    if (!reason) throw new BadRequestError('SELLMATE_WAYBILL_CORRECTION_REASON_REQUIRED');

    const trackingNo = request.kind === 'replace' ? normalizeTrackingNo(request.trackingNo ?? '') : null;
    if (request.kind === 'replace' && !trackingNo) throw new BadRequestError('SELLMATE_WAYBILL_TRACKING_REQUIRED');
    const carrierInput = request.kind === 'replace' ? (request.carrier ?? '').trim() : '';
    const carrier = carrierInput ? parseCarrierName(carrierInput) : null;
    if (carrierInput && !carrier) throw new BadRequestError('SELLMATE_WAYBILL_CARRIER_UNKNOWN');
    const orderNo = request.kind === 'reassign' ? (request.orderNo ?? '').trim() : null;
    if (request.kind === 'reassign' && !orderNo) throw new BadRequestError('SELLMATE_WAYBILL_ORDER_REQUIRED');

    const keyHash = sha256(key);
    const requestHash = correctionRequestHash({
      kind: request.kind,
      waybillId: request.waybillId,
      trackingNo,
      carrier,
      orderNo,
      reason,
    });

    return this.dbService.run(async (trx) => {
      // 업로드 적용과 같은 배타 키 — WMS 새 송장(공유)이 이 판정과 겹치지 않는다
      await trx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${SELLMATE_WAYBILL_APPLY_LOCK}))`);

      const previous = await this.reader.findCorrectionByKey(trx, actor.userId, keyHash);
      if (previous) {
        if (previous.requestHash !== requestHash) throw new ConflictError('SELLMATE_WAYBILL_IDEMPOTENCY_MISMATCH');
        return {
          correctionId: previous.id,
          kind: previous.kind,
          waybillId: previous.waybillId,
          newWaybillId: previous.newWaybillId,
          replayed: true,
        };
      }

      const target = await this.reader.lockWaybill(trx, request.waybillId);
      if (!target) throw new NotFoundError('SELLMATE_WAYBILL_NOT_FOUND');

      // 받을 주문(옮기기) 또는 대상 주문을 이 테넌트 DB 에서 다시 읽는다
      const resultOrder =
        request.kind === 'reassign'
          ? await this.reader.findOrderByDisplayNo(trx, orderNo ?? '')
          : await this.reader.findOrder(trx, target.salesOrderId);
      if (!resultOrder) throw new NotFoundError('SELLMATE_WAYBILL_ORDER_NOT_FOUND');

      const nextCarrier = request.kind === 'replace' ? (carrier ?? target.carrier) : target.carrier;
      const nextTrackingNo = trackingNo ?? target.trackingNo;
      const facts = await this.reader.loadCorrectionFacts(trx, target, nextTrackingNo, resultOrder);
      const error = judgeSellmateWaybillCorrection({ kind: request.kind, trackingNo, carrier: nextCarrier }, facts);
      if (error) throw new ConflictError(error);

      const W = wmsTables.sellmateWaybills;
      const I = wmsTables.sellmateWaybillItems;
      const now = new Date();
      let newWaybillId: string | null = null;

      if (request.kind === 'restore') {
        await trx.update(W).set({ voidedAt: null, voidedBy: null }).where(eq(W.id, target.id));
      } else if (request.kind === 'void') {
        await trx.update(W).set({ voidedAt: now, voidedBy: actor.userId }).where(eq(W.id, target.id));
      } else if (request.kind === 'reassign') {
        // 행을 받을 주문으로 옮기고, 원 주문·받은 주문은 정정 이력에 남는다
        await trx.update(W).set({ salesOrderId: resultOrder.id }).where(eq(W.id, target.id));
        // 담긴 상품은 원 주문의 줄이라 옮긴 주문에는 맞지 않는다
        await trx.delete(I).where(eq(I.waybillId, target.id));
      } else if (nextTrackingNo === target.trackingNo) {
        // 번호는 그대로, 택배사만 바로잡는다
        await trx.update(W).set({ carrier: nextCarrier }).where(eq(W.id, target.id));
      } else {
        // 다른 번호로 교체 — 옛 번호는 무효로 남기고 새 행을 만든다
        await trx.update(W).set({ voidedAt: now, voidedBy: actor.userId }).where(eq(W.id, target.id));
        const [created] = await trx
          .insert(W)
          .values({ salesOrderId: resultOrder.id, carrier: nextCarrier, trackingNo: nextTrackingNo, uploadId: null })
          .returning({ id: W.id });
        newWaybillId = created.id;

        const items = await trx.select().from(I).where(eq(I.waybillId, target.id));

        if (items.length > 0) {
          await trx.insert(I).values(items.map((item) => ({ ...item, waybillId: created.id })));
        }
      }

      const [correction] = await trx
        .insert(wmsTables.sellmateWaybillCorrections)
        .values({
          kind: request.kind,
          waybillId: target.id,
          newWaybillId,
          fromSalesOrderId: target.salesOrderId,
          toSalesOrderId: request.kind === 'reassign' ? resultOrder.id : null,
          fromCarrier: target.carrier,
          fromTrackingNo: target.trackingNo,
          toCarrier: request.kind === 'replace' ? nextCarrier : null,
          toTrackingNo: request.kind === 'replace' ? nextTrackingNo : null,
          reason: reason.slice(0, 500),
          actorId: actor.userId,
          actorName: actor.name?.slice(0, 100) ?? null,
          keyHash,
          requestHash,
        })
        .returning({ id: wmsTables.sellmateWaybillCorrections.id });

      return { correctionId: correction.id, kind: request.kind, waybillId: target.id, newWaybillId, replayed: false };
    }, tx);
  }
}
