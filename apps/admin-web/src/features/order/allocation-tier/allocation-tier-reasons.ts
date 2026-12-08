import type { AllocationTier } from '@/lib/types/dto/fulfillment';

export type TierMove = 'priority' | 'unpriority' | 'hold' | 'unhold';

/** 순위를 어디서 어디로 바꾸느냐에 따라 보일 사유 */
export const TIER_REASON_CODES: Record<TierMove, readonly string[]> = {
  priority: ['customer_urgent', 'promised_next_arrival', 'other'],
  unpriority: ['can_wait', 'undo', 'other'],
  hold: ['exclude_from_allocation', 'can_wait', 'other'],
  unhold: ['resume_allocation', 'undo', 'other'],
};

/** 지금 순위를 모르거나 섞여 있어 어느 쪽인지 정할 수 없으면 undefined(사유 전부) */
export function tierReasonCodes(
  to: AllocationTier,
  from?: AllocationTier | 'mixed' | null
): readonly string[] | undefined {
  if (to === 'priority') return TIER_REASON_CODES.priority;
  if (to === 'hold') return TIER_REASON_CODES.hold;
  if (to !== 'normal') return undefined;
  if (from === 'priority') return TIER_REASON_CODES.unpriority;
  if (from === 'hold') return TIER_REASON_CODES.unhold;

  return undefined;
}
