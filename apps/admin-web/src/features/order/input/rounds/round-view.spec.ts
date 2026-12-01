import type { OrderInputRound } from '@/lib/api/domains/orders/order-inputs.client';
import { isRoundOf, roundAtText, unsavedCount } from './round-view';

const round = (over: Partial<OrderInputRound> = {}): OrderInputRound => ({
  round: 1,
  kind: 'excel',
  at: '2026-12-01T01:42:00Z',
  channel: '3pl',
  vendorId: 'v',
  vendorName: '예시거래처',
  batchId: 'b',
  fileName: 'a.xlsx',
  totalCount: 5,
  createdBy: 'u',
  orderCount: 3,
  amount: 0,
  ...over,
});

describe('차수', () => {
  it('엑셀 차수만 저장 안 된 주문을 센다', () => {
    expect(unsavedCount(round())).toBe(2);
    expect(unsavedCount(round({ orderCount: 5 }))).toBe(0);
    expect(unsavedCount(round({ kind: 'direct', totalCount: null }))).toBe(0);
  });

  it('수기·사유 주문은 판매처가 없는 차수만 고른다', () => {
    const direct = round({ kind: 'direct', vendorId: null });

    expect(isRoundOf(direct, '3pl')).toBe(true);
    expect(isRoundOf(round(), '3pl')).toBe(false);
    expect(isRoundOf(round(), 'v')).toBe(true);
    expect(
      isRoundOf(round({ channel: 'naver', vendorId: null }), 'naver')
    ).toBe(true);
    expect(isRoundOf(direct, 'all')).toBe(true);
  });

  it('입력 시각은 한국 시간이다', () => {
    expect(roundAtText('2026-12-01T01:42:00Z')).toBe('12월 1일 오전 10:42');
  });
});
