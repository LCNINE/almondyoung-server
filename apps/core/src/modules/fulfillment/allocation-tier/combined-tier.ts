import type { AllocationTier } from '../stock-allocation/allocate';

/** 여러 출고주문 항목을 한 줄로 보일 때의 순위 — 상자 하나, 주문 하나. 순위가 갈리면 'mixed' */
export type CombinedAllocationTier = AllocationTier | 'mixed';

/** 항목 순위가 모두 같으면 그 값, 갈리면 'mixed'. 항목이 없으면 null(보일 순위가 없다) */
export function combinedTierOf(tiers: Iterable<AllocationTier>): CombinedAllocationTier | null {
  let combined: CombinedAllocationTier | null = null;
  for (const tier of tiers) {
    if (combined === null) combined = tier;
    else if (combined !== tier) return 'mixed';
  }
  return combined;
}
