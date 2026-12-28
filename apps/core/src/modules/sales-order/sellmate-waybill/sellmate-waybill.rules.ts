// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { parseCarrierName } from '../../fulfillment/waybill/carrier/carrier-names';
import type { CarrierCode } from '../../fulfillment/waybill/carrier/carrier-gateway.interface';
import { extractDisplayOrderNo } from '../utils/display-order-no.util';
import type { SellmateWaybillInputItem } from './sellmate-waybill-items.rules';

export type SellmateWaybillInputRow = {
  line: number;
  orderNo: string;
  carrier: string;
  trackingNo: string;
  /** 이 송장에 담긴 상품. 파일에서 읽지 못했으면 없다 */
  items?: SellmateWaybillInputItem[];
};

export type SellmateWaybillErrorCode =
  | 'ORDER_NO_UNREADABLE'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_CANCELLED'
  | 'TRACKING_MISSING'
  | 'CARRIER_UNKNOWN'
  | 'ORDER_HAS_WMS_WAYBILL'
  | 'TRACKING_VOIDED'
  | 'TRACKING_IN_WMS';

export type SellmateWaybillVerdict = 'attach' | 'unchanged' | 'error';

export type SellmateWaybillJudgedRow = SellmateWaybillInputRow & {
  verdict: SellmateWaybillVerdict;
  error: SellmateWaybillErrorCode | null;
  salesOrderId: string | null;
  carrierCode: CarrierCode | null;
};

export type SellmateWaybillCounts = {
  orders: number;
  waybills: number;
  attach: number;
  unchanged: number;
  error: number;
};

export type SellmateWaybillFacts = {
  ordersByDisplayNo: Map<string, { id: string; status: string }>;
  /** 이미 붙은 (번호, 주문) — waybillPairKey. 무효가 아닌 행만. 합포장이면 한 번호가 여러 주문에 붙는다 */
  attachedPairs: Set<string>;
  /** 그 주문에서 무효가 된 (번호, 주문) — 업로드로 다시 붙지 않는다. 다시 쓰려면 정정(복구·옮기기)으로만 */
  voidedPairs: Set<string>;
  /** 살아 있는 WMS 송장(대기 포함)이 이미 붙은 주문 id — WMS 가 보내는 주문에 셀메이트 송장을 겹쳐 붙이지 않는다 */
  ordersWithWmsWaybill: Set<string>;
  /** 물류센터가 낸 살아 있는 송장 번호(무효·실패·포기 제외) — 다른 주문의 번호를 업로드로 겹쳐 붙이지 않는다 */
  liveWmsTrackingNos: Set<string>;
};

export function judgeSellmateWaybillRows(
  input: SellmateWaybillInputRow[],
  facts: SellmateWaybillFacts,
): { rows: SellmateWaybillJudgedRow[]; counts: SellmateWaybillCounts } {
  const seen = new Map<string, SellmateWaybillJudgedRow>();
  const rows: SellmateWaybillJudgedRow[] = [];

  for (const raw of input) {
    const row = {
      ...raw,
      orderNo: raw.orderNo.trim(),
      carrier: raw.carrier.trim(),
      trackingNo: raw.trackingNo.replace(/[\s-]/g, ''),
    };
    // 같은 주문의 다른 표기(#8036 / 20261203-8036)도 한 줄로 본다
    const key = `${extractDisplayOrderNo(row.orderNo) ?? row.orderNo}\u0000${row.trackingNo}`;
    const first = seen.get(key);

    if (first) {
      first.items = first.items && row.items ? [...first.items, ...row.items] : undefined;
      continue;
    }

    const judged = judgeOne(row, facts);
    seen.set(key, judged);
    rows.push(judged);
  }

  const orders = new Set(rows.filter((r) => r.verdict !== 'error').map((r) => r.salesOrderId));
  const count = (verdict: SellmateWaybillVerdict) => rows.filter((r) => r.verdict === verdict).length;

  return {
    rows,
    counts: {
      orders: orders.size,
      waybills: rows.length,
      attach: count('attach'),
      unchanged: count('unchanged'),
      error: count('error'),
    },
  };
}

function judgeOne(row: SellmateWaybillInputRow, facts: SellmateWaybillFacts): SellmateWaybillJudgedRow {
  const fail = (error: SellmateWaybillErrorCode, salesOrderId: string | null = null): SellmateWaybillJudgedRow => ({
    ...row,
    verdict: 'error',
    error,
    salesOrderId,
    carrierCode: parseCarrierName(row.carrier),
  });

  if (!row.trackingNo) return fail('TRACKING_MISSING');

  const displayNo = extractDisplayOrderNo(row.orderNo);
  if (!displayNo) return fail('ORDER_NO_UNREADABLE');

  const order = facts.ordersByDisplayNo.get(displayNo);
  if (!order) return fail('ORDER_NOT_FOUND');

  if (order.status === 'cancelled') return fail('ORDER_CANCELLED', order.id);

  const carrierCode = parseCarrierName(row.carrier);
  if (!carrierCode) return fail('CARRIER_UNKNOWN', order.id);

  const pair = waybillPairKey(row.trackingNo, order.id);
  const alreadyAttached = facts.attachedPairs.has(pair);
  if (!alreadyAttached && facts.voidedPairs.has(pair)) return fail('TRACKING_VOIDED', order.id);
  if (!alreadyAttached && facts.liveWmsTrackingNos.has(row.trackingNo)) return fail('TRACKING_IN_WMS', order.id);
  if (!alreadyAttached && facts.ordersWithWmsWaybill.has(order.id)) return fail('ORDER_HAS_WMS_WAYBILL', order.id);

  // 합포장 — 다른 주문에 붙은 같은 번호여도 이 주문에 함께 붙인다
  return {
    ...row,
    verdict: alreadyAttached ? 'unchanged' : 'attach',
    error: null,
    salesOrderId: order.id,
    carrierCode,
  };
}

export function waybillPairKey(trackingNo: string, salesOrderId: string): string {
  return `${trackingNo}\u0000${salesOrderId}`;
}
