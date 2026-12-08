import { buildConfidentQuery, buildConfidentTextQuery, NoriTokens } from './confident-query.builder';

const noNori: NoriTokens = new Map();
const nori = (pairs: Record<string, string[]>): NoriTokens => new Map(Object.entries(pairs));
const dsl = (value: unknown): string => JSON.stringify(value);

// DSL 을 훑어 {필드: …} 꼴 절이 어느 필드에 걸렸는지 모은다.
function fieldsOf(value: unknown, kind: string, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item) => fieldsOf(item, kind, out));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === kind && child && typeof child === 'object') out.push(...Object.keys(child));
      fieldsOf(child, kind, out);
    }
  }
  return out;
}

describe('buildConfidentTextQuery', () => {
  it('description 필드가 어디에도 없다', () => {
    expect(dsl(buildConfidentTextQuery('테이프', nori({ 테이프: ['테이프'] })))).not.toContain('description');
  });

  it('오타 허용이 어디에도 없다', () => {
    expect(dsl(buildConfidentTextQuery('테이프', nori({ 테이프: ['테이프'] })))).not.toContain('fuzz');
  });

  it('낱말 수만큼 must 절이 생긴다 — 모든 낱말이 발견돼야 한다', () => {
    const query = buildConfidentTextQuery('노몬드 글루', noNori) as { bool: { must: unknown[] } };
    expect(query.bool.must).toHaveLength(2);
  });

  it('낱말마다 하나만 맞으면 된다', () => {
    const query = buildConfidentTextQuery('테이프', noNori) as {
      bool: { must: { bool: { minimum_should_match: number } }[] };
    };
    expect(query.bool.must[0].bool.minimum_should_match).toBe(1);
  });

  it('한 글자 토큰이 섞이면 흩어진 일치를 쓰지 않고 붙어 있는 일치만 쓴다', () => {
    const query = buildConfidentTextQuery('테잎', nori({ 테잎: ['테', '잎'] }));
    expect(dsl(query)).not.toContain('cross_fields');
    expect(fieldsOf(query, 'match_phrase')).toEqual(expect.arrayContaining(['name', 'brand', 'tags']));
  });

  it('토큰이 전부 두 글자 이상이면 필드를 넘나드는 일치를 허용한다', () => {
    const query = dsl(buildConfidentTextQuery('노몬드글루', nori({ 노몬드글루: ['노몬드', '글루'] })));
    expect(query).toContain('"type":"cross_fields"');
    expect(query).toContain('"operator":"and"');
  });

  it('뭉갠 낱말(오샤레 → 오)은 nori 필드에 걸지 않는다', () => {
    const query = buildConfidentTextQuery('오샤레', nori({ 오샤레: ['오'] }));
    expect(dsl(query)).not.toContain('cross_fields');
    const phraseFields = fieldsOf(query, 'match_phrase');
    expect(phraseFields).not.toContain('name');
    expect(phraseFields).not.toContain('brand');
    expect(phraseFields).toContain('name.standard');
  });

  it('뭉갠 낱말도 브랜드에는 글자 그대로(자모) 걸린다', () => {
    expect(fieldsOf(buildConfidentTextQuery('오샤레', nori({ 오샤레: ['오'] })), 'match')).toContain('brand_jamo');
  });

  it('토큰을 모르는 낱말은 붙어 있는 일치만 쓴다', () => {
    const query = buildConfidentTextQuery('테이프', noNori);
    expect(dsl(query)).not.toContain('cross_fields');
    expect(fieldsOf(query, 'match_phrase')).toContain('name');
  });

  it('13자 이상 붙여 쓴 낱말은 name_compact.ngram 절을 넣지 않는다', () => {
    expect(dsl(buildConfidentTextQuery('가나다라마바사아자차카타파', noNori))).not.toContain('name_compact.ngram');
  });

  it('한 글자 낱말도 name_compact.ngram 절을 넣지 않는다', () => {
    expect(dsl(buildConfidentTextQuery('솜', noNori))).not.toContain('name_compact.ngram');
  });

  it('검색어 전체 가점은 should 에 있어 일치 여부를 바꾸지 않는다', () => {
    const query = buildConfidentTextQuery('노몬드 글루', noNori) as {
      bool: { should: unknown[]; minimum_should_match?: unknown };
    };
    expect(query.bool.should.length).toBeGreaterThan(0);
    expect(query.bool.minimum_should_match).toBeUndefined();
  });

  it('빈 검색어는 match_none', () => {
    expect(buildConfidentTextQuery('   ', noNori)).toEqual({ match_none: {} });
  });
});

describe('buildConfidentQuery', () => {
  it('대안이 하나면 그 절 그대로', () => {
    expect(buildConfidentQuery(['테이프'], new Map())).toEqual(buildConfidentTextQuery('테이프', noNori));
  });

  it('대안이 둘이면 어느 하나만 맞으면 되고, 원래 검색어의 가중치가 더 높다', () => {
    const query = buildConfidentQuery(['알콜', '에탄올'], new Map()) as {
      bool: { should: { bool: { boost: number } }[]; minimum_should_match: number };
    };
    expect(query.bool.should).toHaveLength(2);
    expect(query.bool.minimum_should_match).toBe(1);
    expect(query.bool.should[0].bool.boost).toBeGreaterThan(query.bool.should[1].bool.boost);
  });

  it('대안마다 자기 토큰을 쓴다', () => {
    const query = buildConfidentQuery(
      ['노몬드글루', '테잎'],
      new Map([
        ['노몬드글루', nori({ 노몬드글루: ['노몬드', '글루'] })],
        ['테잎', nori({ 테잎: ['테', '잎'] })],
      ]),
    ) as { bool: { should: unknown[] } };
    expect(dsl(query.bool.should[0])).toContain('cross_fields');
    expect(dsl(query.bool.should[1])).not.toContain('cross_fields');
  });

  it('빈 대안 목록은 match_none', () => {
    expect(buildConfidentQuery([], new Map())).toEqual({ match_none: {} });
  });
});
