/**
 * 쿠폰 할인의 원 단위 내림과 최대 할인금액(`promotion_meta.max_discount_amount`)의 **순수 로직** (#488 A4 / P10-B).
 *
 * Medusa 프로모션 엔진은 금액 상한 개념이 없다(2.13.4 · 2.19.0 · 2.20-preview 전부 확인).
 * 그래서 엔진이 만든 adjustment 를 **뒤에서 깎는다.** 이 파일은 「얼마로 깎을지」만 정하고
 * 어디서 읽고 어디에 쓰는지는 모른다 — 컨테이너를 아는 순간 유닛이 안 닿는다(#488 P1 교훈).
 *
 * 캡의 단위는 **「한 카트 × 한 프로모션」**이다. 라인별이 아니다. 같은 `promotion_id` 가 만든
 * 라인아이템·배송수단 adjustment 를 전부 합쳐 캡과 비교한다.
 */

export interface CappableAdjustment {
  id: string;
  promotion_id?: string | null;
  amount: number;
  /** 할인이 붙은 상품 줄·배송수단. 쿠폰이 겹칠 때 한 줄의 할인이 그 금액을 넘지 않게 한다. */
  line_id?: string;
}

/** 되써야 하는 adjustment 만. 안 바뀌는 것은 담기지 않는다. */
export interface CapWriteback {
  id: string;
  amount: number;
}

/** 백스톱이 보는 것 — 「이 프로모션이 캡보다 얼마나 더 깎고 있는가」. */
export interface CapViolation {
  promotion_id: string;
  total: number;
  cap: number;
}

/** 프로모션별로 adjustment 를 모은다. 음수·0 은 애초에 안 담는다. */
function groupByPromotion(adjustments: readonly CappableAdjustment[]): Map<string, CappableAdjustment[]> {
  const grouped = new Map<string, CappableAdjustment[]>();
  for (const adjustment of adjustments) {
    const promotionId = adjustment.promotion_id;
    if (!promotionId) continue;
    if (!Number.isFinite(adjustment.amount) || adjustment.amount <= 0) continue;
    grouped.set(promotionId, [...(grouped.get(promotionId) ?? []), adjustment]);
  }
  return grouped;
}

function validCap(cap: number | undefined): number | undefined {
  return cap != null && Number.isFinite(cap) && cap >= 0 ? cap : undefined;
}

function sumAmount(adjustments: readonly CappableAdjustment[]): number {
  return adjustments.reduce((sum, adjustment) => sum + adjustment.amount, 0);
}

/** 정액 할인을 나눈 합은 999.9999999 처럼 나온다. 그대로 내리면 1원이 사라지므로 오차를 먼저 지운다. */
function floorWon(amount: number): number {
  return Math.floor(Number(amount.toFixed(6)));
}

/**
 * 프로모션별 할인 합계를 **원 단위 정수로 내리고**, 캡이 있으면 캡까지 줄인다.
 * wallet 은 정수 금액만 받으므로 할인에 소수가 남으면 결제를 시작하지 못한다.
 *
 * 줄마다 내린 뒤 남는 금액을 **버려진 소수부가 큰 순**으로 1원씩 되돌린다.
 * 동률은 금액 큰 순 → `id` 오름차순으로 깨서 **같은 입력이 항상 같은 출력**을 내게 한다
 * (카트 재계산이 잦아 결정성이 없으면 금액이 미세하게 진동한다).
 */
export function planPromotionCap(
  adjustments: readonly CappableAdjustment[],
  capByPromotionId: ReadonlyMap<string, number>,
): CapWriteback[] {
  const plans = [...groupByPromotion(adjustments)].map(([promotionId, group]) => {
    const cap = validCap(capByPromotionId.get(promotionId)) ?? Infinity;
    const total = sumAmount(group);
    const shares = group.map((adjustment) => {
      const exact = total > cap ? (adjustment.amount * cap) / total : adjustment.amount;
      const floored = Math.floor(exact);
      return { adjustment, line: adjustment.line_id ?? adjustment.id, exact, floored, fraction: exact - floored };
    });
    return { target: floorWon(Math.min(total, cap)), shares };
  });

  // 줄마다 더 얹을 수 있는 금액. 쿠폰들이 같은 줄에 1원씩 얹어 상품 금액을 넘기는 것을 막는다.
  const exactByLine = new Map<string, number>();
  const flooredByLine = new Map<string, number>();
  for (const { line, exact, floored } of plans.flatMap(({ shares }) => shares)) {
    exactByLine.set(line, (exactByLine.get(line) ?? 0) + exact);
    flooredByLine.set(line, (flooredByLine.get(line) ?? 0) + floored);
  }
  const roomByLine = new Map(
    [...exactByLine].map(([line, exact]) => [
      line,
      Math.ceil(Number(exact.toFixed(6))) - (flooredByLine.get(line) ?? 0),
    ]),
  );

  const writebacks: CapWriteback[] = [];
  for (const { target, shares } of plans) {
    shares.sort(
      (a, b) =>
        b.fraction - a.fraction ||
        b.adjustment.amount - a.adjustment.amount ||
        (a.adjustment.id < b.adjustment.id ? -1 : 1),
    );

    let remainder = target - shares.reduce((sum, share) => sum + share.floored, 0);
    for (const { adjustment, line, floored } of shares) {
      const room = roomByLine.get(line) ?? 0;
      const bonus = remainder > 0 && room > 0 ? 1 : 0;
      remainder -= bonus;
      roomByLine.set(line, room - bonus);
      const next = floored + bonus;
      if (next !== adjustment.amount) {
        writebacks.push({ id: adjustment.id, amount: next });
      }
    }
  }

  return writebacks;
}

/**
 * 캡이 지켜지고 있는지 본다. **고치지 않는다** — 주문 확정 백스톱이 쓴다.
 */
export function findCapViolations(
  adjustments: readonly CappableAdjustment[],
  capByPromotionId: ReadonlyMap<string, number>,
): CapViolation[] {
  const violations: CapViolation[] = [];
  for (const [promotionId, group] of groupByPromotion(adjustments)) {
    const cap = validCap(capByPromotionId.get(promotionId));
    const total = sumAmount(group);
    if (cap != null && total > cap) violations.push({ promotion_id: promotionId, total, cap });
  }
  return violations;
}
