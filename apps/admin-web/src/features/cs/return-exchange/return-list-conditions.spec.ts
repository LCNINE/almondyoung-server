import { csOrderDateRange } from '@/features/cs/order-lookup/cs-date-presets';
import { periodStart } from './return-list-conditions';

describe('반품 목록 요청일', () => {
  it('일주일은 오늘을 포함한 7일이고 주문조회와 같다', () => {
    expect(periodStart('week', '2027-01-03')).toBe('2026-12-28');
    expect(periodStart('week', '2027-01-03')).toBe(
      csOrderDateRange('week', '2027-01-03').startDate
    );
  });

  it('오늘은 오늘부터, 전체는 시작일이 없다', () => {
    expect(periodStart('today', '2027-01-03')).toBe('2027-01-03');
    expect(periodStart('all', '2027-01-03')).toBeUndefined();
  });
});
