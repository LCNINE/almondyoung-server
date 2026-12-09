import {
  buildConfidentQuery,
  buildConfidentTextQuery,
  CATEGORY_EXACT_BOOST,
  NoriTokens,
} from './confident-query.builder';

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

  it('글자를 잃은 두 글자 낱말도 nori 필드에 걸지 않는다 (젤루 → 젤, 펌제 → 펌)', () => {
    const query = buildConfidentTextQuery('젤루', nori({ 젤루: ['젤'] }));
    expect(fieldsOf(query, 'match_phrase')).not.toContain('name');
    expect(JSON.stringify(query)).not.toContain('cross_fields');
  });

  it('다른 글자로 바뀐 낱말도 nori 필드에 걸지 않는다 (퍼마 → 푸 + 말)', () => {
    const query = buildConfidentTextQuery('퍼마', nori({ 퍼마: ['푸', '말'] }));
    expect(fieldsOf(query, 'match_phrase')).not.toContain('name');
    expect(JSON.stringify(query)).not.toContain('cross_fields');
  });

  it('영문은 대소문자가 달라도 토큰이 온전하면 nori 필드에 건다', () => {
    expect(JSON.stringify(buildConfidentTextQuery('LED', nori({ LED: ['led'] })))).toContain('cross_fields');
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

  it('한 글자 낱말은 낱말 끝에도 건다 — "랩" 으로 "쫀쪼니랩"', () => {
    const query = buildConfidentTextQuery('랩', nori({ 랩: ['랩'] }));
    expect(JSON.stringify(query)).toContain('"wildcard":{"name.standard":{"value":"*랩"');
  });

  it('두 글자 이상 낱말에는 와일드카드를 쓰지 않는다', () => {
    expect(JSON.stringify(buildConfidentTextQuery('테이프', noNori))).not.toContain('wildcard');
  });

  it('와일드카드 문자가 든 한 글자 낱말은 그대로 걸지 않는다', () => {
    expect(JSON.stringify(buildConfidentTextQuery('*', noNori))).not.toContain('wildcard');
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

  it('대안이 둘이면 어느 하나만 맞으면 되고, 점수는 더하지 않고 높은 쪽을 쓴다', () => {
    const query = buildConfidentQuery(['알콜', '에탄올'], new Map()) as { dis_max: { queries: unknown[] } };
    expect(query.dis_max.queries).toHaveLength(2);
  });

  it('사전으로 푼 말은 입력한 말보다 뒤에 오도록 가중치를 크게 낮춘다', () => {
    const query = buildConfidentQuery(['글루', '접착제'], new Map()) as {
      dis_max: { queries: { bool: { boost: number } }[] };
    };
    expect(query.dis_max.queries[0].bool.boost).toBe(1);
    expect(query.dis_max.queries[1].bool.boost).toBeLessThanOrEqual(0.3);
  });

  it('띄어 읽은 말은 입력한 말과 같은 가중치다 — 같은 글자다', () => {
    const query = buildConfidentQuery(['노몬드글루', '노몬드 글루', '노몬드 접착제'], new Map(), 2) as {
      dis_max: { queries: { bool: { boost: number } }[] };
    };
    expect(query.dis_max.queries.map((q) => q.bool.boost)).toEqual([1, 1, 0.3]);
  });

  it('대안마다 자기 토큰을 쓴다', () => {
    const query = buildConfidentQuery(
      ['노몬드글루', '테잎'],
      new Map([
        ['노몬드글루', nori({ 노몬드글루: ['노몬드', '글루'] })],
        ['테잎', nori({ 테잎: ['테', '잎'] })],
      ]),
    ) as { dis_max: { queries: unknown[] } };
    expect(dsl(query.dis_max.queries[0])).toContain('cross_fields');
    expect(dsl(query.dis_max.queries[1])).not.toContain('cross_fields');
  });

  it('빈 대안 목록은 match_none', () => {
    expect(buildConfidentQuery([], new Map())).toEqual({ match_none: {} });
  });
});

describe('카테고리 이름 정확 일치', () => {
  const tokens = nori({ 펌제: ['펌'] });

  it('이름 목록이 비면 쿼리가 지금과 같다', () => {
    expect(buildConfidentTextQuery('펌제', tokens, [])).toEqual(buildConfidentTextQuery('펌제', tokens));
  });

  it('이름이 있으면 낱말 절과 카테고리 정확 일치 중 하나로 찾는다', () => {
    const base = buildConfidentTextQuery('펌제', tokens);
    expect(buildConfidentTextQuery('펌제', tokens, ['펌제'])).toEqual({
      bool: {
        should: [base, { terms: { 'category_names.keyword': ['펌제'], boost: CATEGORY_EXACT_BOOST } }],
        minimum_should_match: 1,
      },
    });
  });

  it('낱말이 없으면 이름이 있어도 아무것도 찾지 않는다', () => {
    expect(buildConfidentTextQuery('  ', noNori, ['펌제'])).toEqual({ match_none: {} });
  });

  it('대안마다 제 이름만 붙는다', () => {
    const query = buildConfidentQuery(
      ['립브러쉬', '립 브러쉬'],
      new Map(),
      2,
      new Map([['립브러쉬', ['립 브러쉬']]]),
    ) as { dis_max: { queries: unknown[] } };
    expect(dsl(query.dis_max.queries[0])).toContain('category_names.keyword');
    expect(dsl(query.dis_max.queries[1])).not.toContain('category_names.keyword');
  });

  it('대안이 하나여도 이름이 붙는다', () => {
    expect(dsl(buildConfidentQuery(['펌제'], new Map(), 1, new Map([['펌제', ['펌제']]])))).toContain(
      '"category_names.keyword":["펌제"]',
    );
  });
});
