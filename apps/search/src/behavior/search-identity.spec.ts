import { SEARCH_ID_PATTERN, deriveSearchId, parseVisitId } from './search-identity';

const VISIT = '3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90';

describe('parseVisitId', () => {
  it('UUID 는 소문자로 돌려준다', () => {
    expect(parseVisitId(VISIT.toUpperCase())).toBe(VISIT);
  });
  it.each([undefined, null, '', 'abc', 123, ['a'], `${VISIT}x`, ' '.repeat(36)])(
    'UUID 가 아니면 undefined: %p',
    (raw) => {
      expect(parseVisitId(raw)).toBeUndefined();
    },
  );
});

describe('deriveSearchId', () => {
  it('같은 방문·같은 검색어는 같은 값이고 형식이 맞다', () => {
    const id = deriveSearchId(VISIT, '테이프');
    expect(id).toBe(deriveSearchId(VISIT, '테이프'));
    expect(id).toMatch(SEARCH_ID_PATTERN);
  });
  it('검색어가 다르면 다른 값', () => {
    expect(deriveSearchId(VISIT, '테이프')).not.toBe(deriveSearchId(VISIT, '테잎'));
  });
  it('방문이 다르면 다른 값', () => {
    expect(deriveSearchId(VISIT, '테이프')).not.toBe(deriveSearchId('00000000-0000-4000-8000-000000000000', '테이프'));
  });
  it('방문 값과 검색어의 경계가 섞이지 않는다', () => {
    expect(deriveSearchId(VISIT, 'a\nb')).not.toBe(deriveSearchId(`${VISIT}\na`, 'b'));
  });
});
