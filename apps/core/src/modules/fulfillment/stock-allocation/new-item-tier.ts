import type { AllocationTier } from './allocate';

/**
 * 나중에 생긴 항목의 순위(설계 §3).
 * - 기존 항목을 대신해 생겼으면(상품 교체 등) 그 항목의 순위
 * - 아니면 그 주문의 살아 있는 항목이 모두 같은 순위일 때 그 순위, 섞였거나 없으면 'normal'
 *
 * 보류한 주문에 항목이 더해져 조용히 재고를 잡는 일을 막는다. 항목을 만드는 길마다 이 함수를 지난다.
 */
export function tierForNewItem(input: {
  replaces?: AllocationTier;
  siblings: readonly AllocationTier[];
}): AllocationTier {
  if (input.replaces !== undefined) return input.replaces;
  const [first, ...rest] = input.siblings;
  if (first === undefined) return 'normal';
  return rest.every((tier) => tier === first) ? first : 'normal';
}
