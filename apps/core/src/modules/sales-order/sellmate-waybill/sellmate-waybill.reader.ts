// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or } from 'drizzle-orm';
import { loadOrdersWithActiveWmsWaybill } from '../../fulfillment/services/sellmate-handed-over-shipments';
import { productOptionValueDisplays, variantOptionValues } from '../../catalog/schema/catalog.schema';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { extractDisplayOrderNo } from '../utils/display-order-no.util';
import type { MatchableOrderLine } from './sellmate-waybill-items.rules';
import type { SellmateWaybillCorrectionFacts } from './sellmate-waybill-correction.rules';
import {
  judgeSellmateWaybillRows,
  type SellmateWaybillCounts,
  type SellmateWaybillFacts,
  type SellmateWaybillInputRow,
  type SellmateWaybillJudgedRow,
  waybillPairKey,
} from './sellmate-waybill.rules';

const SO = wmsTables.salesOrders;
const W = wmsTables.sellmateWaybills;
const U = wmsTables.sellmateWaybillUploads;
const C = wmsTables.sellmateWaybillCorrections;
const WB = wmsTables.waybills;
const SOL = wmsTables.salesOrderLines;

const RECENT_UPLOADS = 20;
/** 이 상태의 WMS 송장 번호는 살아 있지 않다 — 정정·업로드 판정과 WMS 고유 인덱스가 같은 기준을 쓴다 */
const INACTIVE_WMS_WAYBILL = ['voided', 'failed', 'abandoned'] as const;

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
            .select({ trackingNo: W.trackingNo, salesOrderId: W.salesOrderId, voidedAt: W.voidedAt })
            .from(W)
            .where(inArray(W.trackingNo, trackingNos))
        : [];

    const liveWms =
      trackingNos.length > 0
        ? await trx
            .select({ trackingNo: WB.trackingNo })
            .from(WB)
            .where(and(inArray(WB.trackingNo, trackingNos), notInArray(WB.status, [...INACTIVE_WMS_WAYBILL])))
        : [];

    const ordersWithWmsWaybill = await loadOrdersWithActiveWmsWaybill(
      trx,
      orders.map((o) => o.id),
    );

    return {
      ordersWithWmsWaybill,
      liveWmsTrackingNos: new Set(liveWms.flatMap((w) => (w.trackingNo ? [w.trackingNo] : []))),
      ordersByDisplayNo: new Map(
        orders.flatMap((o) => (o.displayOrderNo ? [[o.displayOrderNo, { id: o.id, status: o.status }] as const] : [])),
      ),
      attachedPairs: new Set(
        attached.flatMap((w) => (w.voidedAt ? [] : [waybillPairKey(w.trackingNo, w.salesOrderId)])),
      ),
      voidedPairs: new Set(attached.flatMap((w) => (w.voidedAt ? [waybillPairKey(w.trackingNo, w.salesOrderId)] : []))),
    };
  }

  /** 주문별 상품 줄과 옵션 이름 — 송장에 담긴 상품을 맞출 때 쓴다 */
  async loadMatchableLines(trx: DbTx, salesOrderIds: string[]): Promise<Map<string, MatchableOrderLine[]>> {
    if (salesOrderIds.length === 0) return new Map();

    const lines = await trx
      .select({ id: SOL.id, salesOrderId: SOL.salesOrderId, variantId: SOL.variantId, productName: SOL.productName })
      .from(SOL)
      .where(and(inArray(SOL.salesOrderId, salesOrderIds), isNotNull(SOL.channelOrderItemId)));
    const variantIds = [...new Set(lines.map((line) => line.variantId))];
    const options =
      variantIds.length > 0
        ? await trx
            .selectDistinct({
              variantId: variantOptionValues.variantId,
              optionValueId: variantOptionValues.optionValueId,
              name: productOptionValueDisplays.displayName,
            })
            .from(variantOptionValues)
            .innerJoin(
              productOptionValueDisplays,
              eq(productOptionValueDisplays.optionValueId, variantOptionValues.optionValueId),
            )
            .where(
              and(inArray(variantOptionValues.variantId, variantIds), eq(productOptionValueDisplays.locale, 'ko-KR')),
            )
        : [];
    const namesByVariant = new Map<string, Map<string, string[]>>();

    for (const option of options) {
      const byValue = namesByVariant.get(option.variantId) ?? new Map<string, string[]>();
      byValue.set(option.optionValueId, [...(byValue.get(option.optionValueId) ?? []), option.name]);
      namesByVariant.set(option.variantId, byValue);
    }

    const byOrder = new Map<string, MatchableOrderLine[]>();

    for (const line of lines) {
      const optionNames = [...(namesByVariant.get(line.variantId)?.values() ?? [])];
      const orderLines = byOrder.get(line.salesOrderId) ?? [];
      orderLines.push({ id: line.id, productName: line.productName, optionNames });
      byOrder.set(line.salesOrderId, orderLines);
    }

    return byOrder;
  }

  /** (번호, 주문) → 살아 있는 업로드 송장 id */
  async loadLiveWaybillIds(trx: DbTx, salesOrderIds: string[]): Promise<Map<string, string>> {
    if (salesOrderIds.length === 0) return new Map();

    const rows = await trx
      .select({ id: W.id, trackingNo: W.trackingNo, salesOrderId: W.salesOrderId })
      .from(W)
      .where(and(inArray(W.salesOrderId, salesOrderIds), isNull(W.voidedAt)));

    return new Map(rows.map((row) => [waybillPairKey(row.trackingNo, row.salesOrderId), row.id]));
  }

  /** 정정 대상 행 — 같은 행을 두 정정이 동시에 고치지 않게 잠근다 */
  async lockWaybill(trx: DbTx, waybillId: string) {
    const [row] = await trx.select().from(W).where(eq(W.id, waybillId)).for('update');
    return row;
  }

  /** 자사몰 주문 표시번호로 판매주문을 찾는다 — 업로드와 같은 기준(자사몰 채널만) */
  async findOrderByDisplayNo(trx: DbTx, orderNo: string): Promise<{ id: string; status: string } | undefined> {
    const displayNo = extractDisplayOrderNo(orderNo.trim());
    if (!displayNo) return undefined;
    const [order] = await trx
      .select({ id: SO.id, status: SO.status })
      .from(SO)
      .where(and(eq(SO.salesChannel, 'medusa'), eq(SO.displayOrderNo, displayNo)))
      .limit(1);
    return order;
  }

  async findOrder(trx: DbTx, salesOrderId: string): Promise<{ id: string; status: string } | undefined> {
    const [order] = await trx.select({ id: SO.id, status: SO.status }).from(SO).where(eq(SO.id, salesOrderId)).limit(1);
    return order;
  }

  /** 정정 판정에 쓸 사실 — 대상 행 자신을 뺀 같은 번호 행, WMS 송장 번호 여부, 결과 주문의 WMS 송장 */
  async loadCorrectionFacts(
    trx: DbTx,
    target: {
      id: string;
      salesOrderId: string;
      carrier: SellmateWaybillCorrectionFacts['target']['carrier'];
      trackingNo: string;
      voidedAt: Date | null;
    },
    trackingNo: string,
    resultOrder: { id: string; status: string },
  ): Promise<SellmateWaybillCorrectionFacts> {
    const sameTrackingRows = await trx
      .select({ salesOrderId: W.salesOrderId, voidedAt: W.voidedAt })
      .from(W)
      .where(and(eq(W.trackingNo, trackingNo), ne(W.id, target.id)));
    // WMS 가 낸 살아 있는 번호와 같으면 업로드 송장으로 쓰지 않는다 — 무효·실패·포기한 WMS 번호는 그 고유 인덱스와 같이 뺀다
    const [wms] = await trx
      .select({ id: WB.id })
      .from(WB)
      .where(and(eq(WB.trackingNo, trackingNo), notInArray(WB.status, [...INACTIVE_WMS_WAYBILL])))
      .limit(1);
    const withWms = await loadOrdersWithActiveWmsWaybill(trx, [resultOrder.id]);
    return {
      target: {
        salesOrderId: target.salesOrderId,
        carrier: target.carrier,
        trackingNo: target.trackingNo,
        voided: target.voidedAt !== null,
      },
      sameTrackingRows: sameTrackingRows.map((row) => ({
        salesOrderId: row.salesOrderId,
        voided: row.voidedAt !== null,
      })),
      trackingInWms: wms !== undefined,
      resultOrder: { ...resultOrder, hasActiveWmsWaybill: withWms.has(resultOrder.id) },
    };
  }

  async findCorrectionByKey(trx: DbTx, actorId: string, keyHash: string) {
    const [row] = await trx
      .select()
      .from(C)
      .where(and(eq(C.actorId, actorId), eq(C.keyHash, keyHash)))
      .limit(1);
    return row;
  }

  async getCorrection(correctionId: string, tx?: DbTx) {
    return this.dbService.run(async (trx) => {
      const [row] = await trx.select().from(C).where(eq(C.id, correctionId)).limit(1);
      return row;
    }, tx);
  }

  /** 주문의 업로드 송장(무효 포함)과 정정 이력 — 관리자 화면이 현재 송장과 이력을 함께 그린다 */
  async listForOrder(salesOrderId: string, tx?: DbTx) {
    return this.dbService.run(async (trx) => {
      const waybills = await trx
        .select({
          id: W.id,
          carrier: W.carrier,
          trackingNo: W.trackingNo,
          createdAt: W.createdAt,
          voidedAt: W.voidedAt,
        })
        .from(W)
        .where(eq(W.salesOrderId, salesOrderId))
        .orderBy(W.createdAt);
      const corrections = await trx
        .select()
        .from(C)
        .where(or(eq(C.fromSalesOrderId, salesOrderId), eq(C.toSalesOrderId, salesOrderId)))
        .orderBy(desc(C.createdAt));
      // 옮기기 이력이 «어느 주문으로 갔는지»를 번호로 보이게 — 담당자가 받은 주문을 다시 찾아 확인한다
      const orderIds = [
        ...new Set(
          corrections.flatMap((row) => [row.fromSalesOrderId, row.toSalesOrderId]).filter((id): id is string => !!id),
        ),
      ];
      const orders =
        orderIds.length === 0
          ? []
          : await trx.select({ id: SO.id, displayOrderNo: SO.displayOrderNo }).from(SO).where(inArray(SO.id, orderIds));
      const orderNoById = new Map(orders.map((order) => [order.id, order.displayOrderNo ?? null]));
      return { waybills, corrections, orderNoById };
    }, tx);
  }
}
