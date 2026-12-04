// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import { carrierEnum } from '../../inventory/schema/inventory.schema';
import { CARRIER_CODE_ALIASES } from '../../fulfillment/waybill/carrier/carrier-names';
import type { CarrierCode } from '../../fulfillment/waybill/carrier/carrier-gateway.interface';
import { extractDisplayOrderNo } from '../utils/display-order-no.util';

export type SellmateWaybillInputRow = { line: number; orderNo: string; carrier: string; trackingNo: string };

export type SellmateWaybillErrorCode =
  | 'ORDER_NO_UNREADABLE'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_CANCELLED'
  | 'TRACKING_MISSING'
  | 'CARRIER_UNKNOWN'
  | 'TRACKING_TAKEN';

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
  /** trackingNo → 이미 붙은 주문 id */
  attachedByTrackingNo: Map<string, string>;
};

export function carrierCodeOf(name: string): CarrierCode | null {
  const trimmed = name.trim();
  const code = carrierEnum.enumValues.find((value) => value === trimmed);
  if (code) return code;

  return CARRIER_CODE_ALIASES[trimmed] ?? CARRIER_CODE_ALIASES[trimmed.toLowerCase()] ?? null;
}

export function judgeSellmateWaybillRows(
  input: SellmateWaybillInputRow[],
  facts: SellmateWaybillFacts,
): { rows: SellmateWaybillJudgedRow[]; counts: SellmateWaybillCounts } {
  const seen = new Set<string>();
  const claimedInFile = new Map<string, string>();
  const rows: SellmateWaybillJudgedRow[] = [];

  for (const raw of input) {
    const row = { ...raw, orderNo: raw.orderNo.trim(), carrier: raw.carrier.trim(), trackingNo: raw.trackingNo.trim() };
    const key = `${row.orderNo}\u0000${row.trackingNo}`;
    if (seen.has(key)) continue;

    seen.add(key);
    rows.push(judgeOne(row, facts, claimedInFile));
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

function judgeOne(
  row: SellmateWaybillInputRow,
  facts: SellmateWaybillFacts,
  claimedInFile: Map<string, string>,
): SellmateWaybillJudgedRow {
  const fail = (error: SellmateWaybillErrorCode, salesOrderId: string | null = null): SellmateWaybillJudgedRow => ({
    ...row,
    verdict: 'error',
    error,
    salesOrderId,
    carrierCode: carrierCodeOf(row.carrier),
  });

  if (!row.trackingNo) return fail('TRACKING_MISSING');

  const displayNo = extractDisplayOrderNo(row.orderNo);
  if (!displayNo) return fail('ORDER_NO_UNREADABLE');

  const order = facts.ordersByDisplayNo.get(displayNo);
  if (!order) return fail('ORDER_NOT_FOUND');

  if (order.status === 'cancelled') return fail('ORDER_CANCELLED', order.id);

  const carrierCode = carrierCodeOf(row.carrier);
  if (!carrierCode) return fail('CARRIER_UNKNOWN', order.id);

  const owner = facts.attachedByTrackingNo.get(row.trackingNo) ?? claimedInFile.get(row.trackingNo);
  if (owner && owner !== order.id) return fail('TRACKING_TAKEN', order.id);

  claimedInFile.set(row.trackingNo, order.id);

  return {
    ...row,
    verdict: facts.attachedByTrackingNo.get(row.trackingNo) === order.id ? 'unchanged' : 'attach',
    error: null,
    salesOrderId: order.id,
    carrierCode,
  };
}
