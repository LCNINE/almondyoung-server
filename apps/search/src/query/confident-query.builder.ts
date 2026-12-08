import { COMPACT_NGRAM_MAX, COMPACT_NGRAM_MIN } from '../types/product-document.type';
import { compactText, toJamo } from '../utils/text.utils';

/**
 * 「확실한 결과」의 절.
 *
 * 검색어의 모든 낱말이 상품의 이름·브랜드·카테고리 이름·태그·SEO 키워드 안에서 발견돼야 한다.
 * 오타 허용도, 상세설명도, 낱말 일부만 맞는 것도 없다 — 본 목록에 들어온 상품은 「왜 들어왔는지」
 * 를 언제나 설명할 수 있어야 한다. 닮은 글자로 찾는 것은 similar-query.builder 의 몫이다.
 */

type Dsl = Record<string, unknown>;

/** 낱말(공백 기준) → nori 가 자른 토큰. 분석을 못 한 낱말은 키가 없다. */
export type NoriTokens = ReadonlyMap<string, readonly string[]>;

export const CONFIDENT_FIELDS = ['name^8', 'brand^5', 'category_names^3', 'tags^3', 'seo_keywords^2'] as const;

// nori 가 미등록 고유명사를 동사 활용형으로 오분석해 토큰을 통째로 날리는 경우가 있다.
// 예: "오샤레" → 오(VV) + 샤(E) + 레(E) → 어미가 걸러져 ["오"] 만 남고, 그 "오" 가 무관한 상품에 걸린다.
// 토큰 길이 합이 낱말의 이 비율 미만이면 뭉갠 것으로 보고 nori 필드에 걸지 않는다.
// (측정: 오샤레 0.33 / 타사와라 0.75 / 그 외 대표 검색어 1.00)
const NORI_COLLAPSE_RATIO_THRESHOLD = 0.6;
// 1~2음절 낱말은 정상이어도 비율이 튀기 쉬워 뭉갬 판정에서 뺀다.
const NORI_COLLAPSE_MIN_LENGTH = 3;

const ALTERNATIVE_BOOST = 0.8;

function isCollapsed(word: string, tokens: readonly string[]): boolean {
  if (word.length < NORI_COLLAPSE_MIN_LENGTH) {
    return false;
  }
  const analyzedLength = tokens.reduce((sum, token) => sum + token.length, 0);
  return analyzedLength / word.length < NORI_COLLAPSE_RATIO_THRESHOLD;
}

function splitBoost(field: string): { name: string; boost: number } {
  const [name, boost] = field.split('^');
  return { name, boost: boost ? Number(boost) : 1 };
}

// 토큰이 붙어서 순서대로 나와야 맞는다. 필드 하나 안에서만 본다.
function adjacentClauses(word: string): Dsl[] {
  return CONFIDENT_FIELDS.map((field) => {
    const { name, boost } = splitBoost(field);
    return { match_phrase: { [name]: { query: word, boost } } };
  });
}

function compactClause(compact: string, boost: number): Dsl[] {
  // 색인된 ngram 은 MIN~MAX 글자뿐이다. 범위 밖이면 어차피 안 맞는다.
  if (compact.length < COMPACT_NGRAM_MIN || compact.length > COMPACT_NGRAM_MAX) {
    return [];
  }
  return [{ match: { 'name_compact.ngram': { query: compact, boost } } }];
}

function noriClauses(word: string, tokens: readonly string[] | undefined): Dsl[] {
  // 토큰을 모르면(분석 실패) 흩어진 일치를 허용할 근거가 없다. 붙어 있는 일치만 쓴다.
  if (!tokens) {
    return adjacentClauses(word);
  }
  if (tokens.length === 0 || isCollapsed(word, tokens)) {
    return [];
  }
  // 한 글자 조각이 섞였다면 nori 가 모르는 말을 억지로 쪼갠 것일 수 있다 — "테잎" → 테 + 잎 이
  // "테라조, 나뭇잎" 에 흩어져 맞으면 안 된다. 조각이 붙어서 나올 때만 인정한다.
  if (tokens.some((token) => token.length < 2)) {
    return adjacentClauses(word);
  }
  // 전부 온전한 낱말이면 필드를 넘나들어도 된다 — "노몬드글루" 가 브랜드의 노몬드 + 이름의 글루.
  return [{ multi_match: { query: word, type: 'cross_fields', fields: [...CONFIDENT_FIELDS], operator: 'and' } }];
}

function wordClause(word: string, tokens: readonly string[] | undefined): Dsl {
  return {
    bool: {
      should: [
        // 이름에 글자 그대로
        { match_phrase: { 'name.standard': { query: word, boost: 8 } } },
        // 이름 낱말의 앞부분 ("테이" → 테이프)
        { match: { 'name.ngram': { query: word, operator: 'and', boost: 6 } } },
        // 붙여 쓴 이름 속 ("젤리테이프" 안의 테이프)
        ...compactClause(compactText(word), 6),
        // 브랜드에 글자 그대로. nori 를 타지 않아 뭉갠 낱말도 브랜드로는 찾는다.
        { match: { brand_jamo: { query: toJamo(word), operator: 'and', boost: 5 } } },
        { match_phrase: { 'seo_keywords.standard': { query: word, boost: 2 } } },
        ...noriClauses(word, tokens),
      ],
      minimum_should_match: 1,
    },
  };
}

/** 대안 검색어 하나에 대한 확실한 절. */
export function buildConfidentTextQuery(q: string, nori: NoriTokens): Dsl {
  const words = q.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return { match_none: {} };
  }

  const phrase = words.join(' ');
  const anyCollapsed = words.some((word) => {
    const tokens = nori.get(word);
    return tokens !== undefined && (tokens.length === 0 || isCollapsed(word, tokens));
  });

  return {
    bool: {
      must: words.map((word) => wordClause(word, nori.get(word))),
      // 순위용 가점. 일치 여부는 must 가 정한다.
      should: [
        { match_phrase: { 'name.standard': { query: phrase, boost: 25 } } },
        ...compactClause(compactText(phrase), 18),
        ...(anyCollapsed ? [] : [{ match_phrase: { name: { query: phrase, boost: 10 } } }]),
      ],
    },
  };
}

/** 사전으로 푼 대안 전부에 대한 확실한 절. 첫 번째가 원래 검색어다. */
export function buildConfidentQuery(alternatives: string[], noriByAlt: ReadonlyMap<string, NoriTokens>): Dsl {
  const empty: NoriTokens = new Map();
  const queries = alternatives
    .map((alternative) => buildConfidentTextQuery(alternative, noriByAlt.get(alternative) ?? empty))
    .filter((query) => !('match_none' in query));

  if (queries.length === 0) {
    return { match_none: {} };
  }
  if (queries.length === 1) {
    return queries[0];
  }

  return {
    bool: {
      should: queries.map((query, index) => ({
        bool: { ...(query.bool as Dsl), boost: index === 0 ? 1 : ALTERNATIVE_BOOST },
      })),
      minimum_should_match: 1,
    },
  };
}
