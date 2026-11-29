import type { DemandLine } from '../allocate';

/**
 * 재고를 받는 순서의 «독립된» 정의 — 성질 검사(`allocate.properties.spec.ts`)와 목록 정렬 SQL 검사
 * (`allocation-order.sql.integration.spec.ts`)가 함께 쓴다. 구현(`allocate.ts` 의 비교 함수)을 가져다 쓰면
 * 구현으로 구현을 검사하게 되므로 설계 §2 를 여기에 따로 적는다.
 *
 * 넘긴 줄 → 순위(보류는 맨 뒤) → 발견 시각 → 항목 → 줄 순서 → 줄 id.
 */
export function orderKey(line: DemandLine): Array<number | string> {
  const tierRank = line.handedOver ? 0 : { priority: 1, normal: 2, low: 3, hold: 4 }[line.tier];
  return [tierRank, line.discoveredAt.getTime(), line.fulfillmentOrderItemId, line.fillOrder, line.lineId];
}

export function comesBefore(a: DemandLine, b: DemandLine): boolean {
  const keyA = orderKey(a);
  const keyB = orderKey(b);
  for (let index = 0; index < keyA.length; index += 1) {
    if (keyA[index] !== keyB[index]) return keyA[index] < keyB[index];
  }
  return false;
}
