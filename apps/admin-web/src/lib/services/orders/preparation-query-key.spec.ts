import { isUnfilteredPreparation, orderQueryKeys } from './query-keys';

describe('송장 출력 내역의 조회 키', () => {
  it('검색어가 걸린 내역은 메뉴 배지 숫자로 쓰지 않는다', () => {
    expect(isUnfilteredPreparation({ keyword: '가나' })).toBe(false);
    expect(
      orderQueryKeys.outboundPreparationSummary('w1', { keyword: '가나' })
    ).not.toEqual(orderQueryKeys.outboundPreparationSummary('w1'));
  });
});
