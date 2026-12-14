import { listQueryFromParams } from './report-query';

describe('유출 피해제보 목록 쿼리', () => {
  it('아무것도 없으면 첫 쪽이다', () => {
    expect(listQueryFromParams({}, 50)).toEqual({ page: 1, limit: 50 });
  });

  it('검색어는 앞뒤 공백을 자르고, 피해 내용 거르기는 true 일 때만 싣는다', () => {
    expect(listQueryFromParams({ page: '3', q: ' 010-1234 ', damage: 'true' }, 50)).toEqual({
      page: 3,
      limit: 50,
      search: '010-1234',
      hasDamage: true,
    });
    expect(listQueryFromParams({ q: '   ', damage: 'false' }, 50)).toEqual({ page: 1, limit: 50 });
  });

  it('쪽 번호가 이상하면 첫 쪽이다', () => {
    expect(listQueryFromParams({ page: '0' }, 50).page).toBe(1);
    expect(listQueryFromParams({ page: 'abc' }, 50).page).toBe(1);
  });
});
