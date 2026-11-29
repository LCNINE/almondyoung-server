/**
 * 재고 배정 — 한 (창고, SKU)의 나눌 재고를 수요 줄에 나누는 순수 함수.
 * 설계: docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md §2
 *
 * 같은 입력이면 언제 계산해도 같은 결과다. DB·시계·난수를 모르고, 입력에 예약 행이나 그 이력이 없다 —
 * «누가 먼저 잡았나»가 순서에 끼어들면 순수 함수가 아니게 된다(`allocation-purity.guard.spec.ts`).
 * 이 파일은 아무것도 import 하지 않는다.
 */

/** 우선 · 보통(기본) · 후순위 · 보류. 보류는 재고가 남아도 받지 않는다. */
export type AllocationTier = 'priority' | 'normal' | 'low' | 'hold';

/** 수요 줄 — draft 창고 상자의 줄 하나. */
export interface DemandLine {
  /** shipment_lines.id */
  lineId: string;
  shipmentId: string;
  fulfillmentOrderItemId: string;
  /** 양의 정수 */
  qty: number;
  tier: AllocationTier;
  /** 셀메이트에 넘긴 주문의 줄 — 순위와 상관없이 맨 앞이고 보류여도 받는다(실물은 셀메이트가 내보낸다) */
  handedOver: boolean;
  /** core 가 그 주문을 발견한 시각 */
  discoveredAt: Date;
  /** 한 항목이 여러 상자에 줄을 가질 때의 순서. 작은 쪽이 먼저 받는다 */
  fillOrder: number;
}

const TIER_RANK: Record<Exclude<AllocationTier, 'hold'>, number> = { priority: 0, normal: 1, low: 2 };

/** 이 줄이 재고를 받을 자격이 있는가 — 보류 줄은 재고가 남아도 받지 않고, 넘긴 주문의 줄은 보류여도 받는다. 목록 계산도 이 규칙 하나를 쓴다 */
export function receivesStock(line: Pick<DemandLine, 'tier' | 'handedOver'>): boolean {
  return line.handedOver || line.tier !== 'hold';
}

/** 넘긴 줄은 순위를 보지 않는다 — 전부 같은 자리(맨 앞)에 선다. */
function rankOf(line: DemandLine): number {
  if (line.handedOver) return -1;
  return line.tier === 'hold' ? Number.POSITIVE_INFINITY : TIER_RANK[line.tier];
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareLines(a: DemandLine, b: DemandLine): number {
  return (
    rankOf(a) - rankOf(b) ||
    a.discoveredAt.getTime() - b.discoveredAt.getTime() ||
    compareText(a.fulfillmentOrderItemId, b.fulfillmentOrderItemId) ||
    a.fillOrder - b.fillOrder ||
    compareText(a.lineId, b.lineId)
  );
}

/**
 * 줄마다 배정 수량. 모든 입력 줄의 id 가 키로 들어 있다(0 포함).
 * 나눌 재고가 음수(원장이 고정분보다 적다)면 0 으로 본다 — 던지지 않는다.
 */
export function allocate(freeQty: number, lines: readonly DemandLine[]): Map<string, number> {
  const result = new Map<string, number>(lines.map((line) => [line.lineId, 0]));
  let left = Math.max(0, freeQty);
  const receiving = lines.filter(receivesStock).sort(compareLines);
  for (const line of receiving) {
    if (left <= 0) break;
    const qty = Math.min(line.qty, left);
    result.set(line.lineId, qty);
    left -= qty;
  }
  return result;
}
