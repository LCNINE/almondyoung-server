import { parseNaverProductOrderInfo } from '../../../apps/channel-adapter/src/services/order-collection/naver-order-fields';

/** 화면에 내보내는 값. **개인정보를 싣지 않는다** — 칸 이름·상태 값·건수·금액 비교 결과뿐이다. */
export interface NaverRehearsalReport {
  productOrders: number;
  /** 칸 경로 → 값이 있는 상품주문 수. 이름만 있고 값은 없다. */
  fields: Record<string, number>;
  /** `상품주문상태/클레임상태/발주확인상태` → 건수 */
  states: Record<string, number>;
  /** 해석 실패 사유 → 건수 */
  parseFailures: Record<string, number>;
  /** 옵션명은 있는데 `itemNo` 가 채널상품번호다 — 직접입력형이라 옵션을 구분하지 못한다 */
  optionNotIdentified: number;
  /** 일부 수량 취소. `requestQuantity` 는 마지막 클레임의 값이다 */
  partialCancels: Array<{ initial: number; remain: number; requestQuantity: unknown }>;
  /** 옵션 추가금이 있는 줄에서 `initialProductAmount` 가 어느 식과 맞는가 — `unitPrice` 의 뜻을 가른다 */
  optionPrice: { unitPriceIncludesIt: number; addedSeparately: number; neither: number };
}

type Json = Record<string, unknown>;
const asRecord = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
const asNumber = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);
const count = (tally: Record<string, number>, key: string): void => {
  tally[key] = (tally[key] ?? 0) + 1;
};

function collectFields(value: unknown, path: string, seen: Set<string>): void {
  if (value === null || value === undefined || value === '') return;
  if (Array.isArray(value)) {
    value.forEach((item) => collectFields(item, `${path}[]`, seen));
    return;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) collectFields(child, path ? `${path}.${key}` : key, seen);
    return;
  }
  seen.add(path);
}

export function summarizeProductOrders(raws: readonly unknown[]): NaverRehearsalReport {
  const report: NaverRehearsalReport = {
    productOrders: raws.length,
    fields: {},
    states: {},
    parseFailures: {},
    optionNotIdentified: 0,
    partialCancels: [],
    optionPrice: { unitPriceIncludesIt: 0, addedSeparately: 0, neither: 0 },
  };

  for (const raw of raws) {
    const seen = new Set<string>();
    collectFields(raw, '', seen);
    seen.forEach((path) => count(report.fields, path));

    const row = asRecord(raw);
    const po = asRecord(row.productOrder);
    count(
      report.states,
      [po.productOrderStatus, po.claimStatus, po.placeOrderStatus].map((state) => String(state ?? '-')).join('/'),
    );
    try {
      parseNaverProductOrderInfo(raw);
    } catch (error) {
      count(report.parseFailures, failureReason(error));
    }

    if (po.productOption && po.itemNo != null && String(po.itemNo) === String(po.productId))
      report.optionNotIdentified++;

    const initial = asNumber(po.initialQuantity);
    const remain = asNumber(po.remainQuantity);
    if (initial !== undefined && remain !== undefined && remain < initial) {
      const { requestQuantity } = asRecord(asRecord(row.currentClaim).cancel);
      report.partialCancels.push({ initial, remain, requestQuantity });
    }

    const unitPrice = asNumber(po.unitPrice);
    const optionPrice = asNumber(po.optionPrice);
    const amount = asNumber(po.initialProductAmount) ?? asNumber(po.totalProductAmount);
    if (initial && unitPrice !== undefined && optionPrice && amount !== undefined) {
      if (amount === unitPrice * initial) report.optionPrice.unitPriceIncludesIt++;
      else if (amount === (unitPrice + optionPrice) * initial) report.optionPrice.addedSeparately++;
      else report.optionPrice.neither++;
    }
  }
  return report;
}

/** zod 오류는 칸 경로와 사유만 뽑는다. 그 밖의 오류 문구에는 번호가 들어갈 수 있어 숫자를 지운다. */
function failureReason(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'issues' in error && Array.isArray(error.issues)) {
    return error.issues
      .map(asRecord)
      .map((issue) => `${Array.isArray(issue.path) ? issue.path.join('.') : ''}: ${String(issue.code)}`)
      .join('; ');
  }
  return (error instanceof Error ? error.message : String(error)).replace(/\d{6,}/g, '<번호>');
}
