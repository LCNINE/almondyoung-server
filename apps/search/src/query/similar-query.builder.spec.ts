import { buildTypoSimilarQuery, mergeSimilar, SIMILAR_LIMIT } from './similar-query.builder';

const h = (id: string) => ({ _id: id });
const dsl = (value: unknown): string => JSON.stringify(value);

describe('buildTypoSimilarQuery', () => {
  it('1음절 검색어는 자모 절을 만들지 않는다', () => {
    expect(buildTypoSimilarQuery('솜')).toBeNull();
  });

  it('빈 검색어는 null', () => {
    expect(buildTypoSimilarQuery('  ')).toBeNull();
  });

  it('2음절 검색어도 만들지 않는다 — "태그" 가 "택1" 상품으로 구획을 채운다', () => {
    expect(buildTypoSimilarQuery('태그')).toBeNull();
    expect(buildTypoSimilarQuery('젤 루')).toBeNull();
  });

  it('3~4음절은 편집거리 1 만', () => {
    const query = dsl(buildTypoSimilarQuery('테이프'));
    expect(query).toContain('"fuzziness":1');
    expect(query).not.toContain('"fuzziness":2');
  });

  it('5음절 이상은 편집거리 2 도', () => {
    expect(dsl(buildTypoSimilarQuery('마이크로면봉'))).toContain('"fuzziness":2');
  });

  it('자모 필드에만 건다 — 완성형 필드에 오타 허용을 풀면 후보가 폭증한다', () => {
    const query = dsl(buildTypoSimilarQuery('테이프'));
    expect(query).toContain('name_jamo');
    expect(query).toContain('brand_jamo');
    expect(query).not.toContain('"name^');
    expect(query).not.toContain('description');
  });

  it('검색어를 자모로 펴서 보낸다', () => {
    expect(dsl(buildTypoSimilarQuery('테이푸'))).toContain('ㅌㅔㅇㅣㅍㅜ');
  });
});

describe('mergeSimilar', () => {
  it('자모 오타가 앞, 벡터가 뒤', () => {
    expect(mergeSimilar([h('a')], [h('b')], new Set()).map((x) => x._id)).toEqual(['a', 'b']);
  });

  it('본 목록에 있는 상품과 중복을 뺀다', () => {
    const merged = mergeSimilar([h('a'), h('m')], [h('a'), h('b')], new Set(['m']));
    expect(merged.map((x) => x._id)).toEqual(['a', 'b']);
  });

  it(`${SIMILAR_LIMIT}건에서 자른다`, () => {
    const many = Array.from({ length: 15 }, (_, i) => h(`p${i}`));
    expect(mergeSimilar(many, [], new Set())).toHaveLength(SIMILAR_LIMIT);
  });

  it('둘 다 비면 빈 배열', () => {
    expect(mergeSimilar([], [], new Set())).toEqual([]);
  });
});
