import { OPERATION_REASONS } from '@/features/order/fulfillments/detail/operation-reasons';
import { TIER_REASON_CODES, tierReasonCodes } from './allocation-tier-reasons';

describe('순위 변경 사유', () => {
  it('바꾸는 방향마다 맞는 사유만 보인다', () => {
    expect(TIER_REASON_CODES).toEqual({
      priority: ['customer_urgent', 'promised_next_arrival', 'other'],
      unpriority: ['can_wait', 'undo', 'other'],
      hold: ['exclude_from_allocation', 'can_wait', 'other'],
      unhold: ['resume_allocation', 'undo', 'other'],
    });
  });

  it('모든 코드가 순위 사유 표에 있다', () => {
    const known = OPERATION_REASONS.allocation_tier.map((o) => o.code);

    for (const codes of Object.values(TIER_REASON_CODES)) {
      expect(known).toEqual(expect.arrayContaining([...codes]));
    }
  });

  it('바꿀 순위와 지금 순위로 사유를 고른다', () => {
    expect(tierReasonCodes('priority')).toBe(TIER_REASON_CODES.priority);
    expect(tierReasonCodes('hold', 'priority')).toBe(TIER_REASON_CODES.hold);
    expect(tierReasonCodes('normal', 'priority')).toBe(
      TIER_REASON_CODES.unpriority
    );
    expect(tierReasonCodes('normal', 'hold')).toBe(TIER_REASON_CODES.unhold);
  });

  it('어디서 오는지 모르면 사유를 전부 보인다', () => {
    expect(tierReasonCodes('normal')).toBeUndefined();
    expect(tierReasonCodes('normal', 'mixed')).toBeUndefined();
    expect(tierReasonCodes('normal', null)).toBeUndefined();
    expect(tierReasonCodes('low', 'priority')).toBeUndefined();
  });
});
