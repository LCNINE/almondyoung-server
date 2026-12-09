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

// 사전으로 푼 말("글루" → "접착제")로 찾은 상품은 입력한 말로 찾은 상품 뒤에 온다.
// 0.8 로는 부족했다 — 이름이 짧은 「수염 접착제」가 글루 상품들 위로 올라왔다(필드 길이 보정이 그 차이를 넘는다).
const DICTIONARY_ALTERNATIVE_BOOST = 0.3;

// 검색어가 카테고리 이름과 통째로 같을 때 그 카테고리 상품에 주는 글자 점수. 0 이다 — 상품을 본 목록에 넣기만 하고
// 글자 점수는 보태지 않는다. 1 만 줘도 이름으로 맞은 상품끼리의 순서가 바뀌었다(「테이프」·「핀셋」 등 11개
// 검색어의 상위 20건, 2026-12-08 로컬 실측). 카테고리로만 들어온 상품은 관련도순에서 리뷰·판매량 가점만
// 받아(1점 안팎) 이름으로 맞은 상품(수백 점) 뒤에, 저희끼리는 잘 팔리는 순으로 선다.
export const CATEGORY_EXACT_BOOST = 0;

// nori 는 이 업계의 낱말을 모른다. 모르는 말을 동사 활용형으로 읽어 글자를 버리거나 바꾼다 —
// "오샤레" → [오], "젤루" → [젤], "펌제" → [펌], "퍼마" → [푸, 말] (2026-12-08 로컬 실측).
// 남은 조각은 무관한 상품에 걸린다("젤루" 가 「젤」이 든 모든 상품에). 토큰을 이어 붙여 원래 낱말이
// 되지 않으면 nori 가 그 말을 못 읽은 것이다. 그런 낱말은 nori 필드에 걸지 않는다.
function isCollapsed(word: string, tokens: readonly string[]): boolean {
  return tokens.join('') !== word.toLowerCase();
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

// 한 글자 낱말은 낱말의 끝에서도 찾는다 — 우리말 합성어는 뒤가 뜻의 중심이다("쫀쪼니랩" 은 랩이다).
// name.ngram 은 앞부분만, name_compact.ngram 은 두 글자부터라 한 글자는 여기서만 잡힌다.
function suffixClause(word: string): Dsl[] {
  if (word.length !== 1 || !/[가-힣]/.test(word)) {
    return [];
  }
  return [{ wildcard: { 'name.standard': { value: `*${word}`, boost: 4 } } }];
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
        ...suffixClause(word),
        // 브랜드에 글자 그대로. nori 를 타지 않아 뭉갠 낱말도 브랜드로는 찾는다.
        { match: { brand_jamo: { query: toJamo(word), operator: 'and', boost: 5 } } },
        { match_phrase: { 'seo_keywords.standard': { query: word, boost: 2 } } },
        ...noriClauses(word, tokens),
      ],
      minimum_should_match: 1,
    },
  };
}

/**
 * 대안 검색어 하나에 대한 확실한 절.
 *
 * @param categoryNames 이 말과 통째로 같은 카테고리 이름들(색인에 적힌 그대로). nori 가 이름을 못 읽으면
 *   ("펌제" → 펌) 낱말 절로는 그 카테고리의 상품이 다 나오지 않는다. 분석기를 거치지 않는 칸으로 메운다.
 */
export function buildConfidentTextQuery(q: string, nori: NoriTokens, categoryNames: readonly string[] = []): Dsl {
  const byWords = buildWordsQuery(q, nori);
  if (categoryNames.length === 0 || 'match_none' in byWords) {
    return byWords;
  }
  return {
    bool: {
      should: [byWords, { terms: { 'category_names.keyword': [...categoryNames], boost: CATEGORY_EXACT_BOOST } }],
      minimum_should_match: 1,
    },
  };
}

function buildWordsQuery(q: string, nori: NoriTokens): Dsl {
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

/**
 * 대안 전부에 대한 확실한 절. 어느 하나로 찾으면 확실한 결과다.
 *
 * @param sameWordsCount 앞에서부터 몇 개가 「입력한 말과 같은 글자」인가(입력한 말, 그것을 띄어 읽은 말).
 *   그 뒤는 사전으로 푼 다른 말이라 순위에서 뒤로 민다.
 */
export function buildConfidentQuery(
  alternatives: string[],
  noriByAlt: ReadonlyMap<string, NoriTokens>,
  sameWordsCount = 1,
  categoryNamesByAlt: ReadonlyMap<string, readonly string[]> = new Map(),
): Dsl {
  const empty: NoriTokens = new Map();
  const queries = alternatives
    .map((alternative) =>
      buildConfidentTextQuery(alternative, noriByAlt.get(alternative) ?? empty, categoryNamesByAlt.get(alternative)),
    )
    .filter((query) => !('match_none' in query));

  if (queries.length === 0) {
    return { match_none: {} };
  }
  if (queries.length === 1) {
    return queries[0];
  }

  // 점수를 더하지 않고 가장 높은 쪽을 쓴다. 더하면 두 말이 다 든 상품("접착제 글루")이
  // 입력한 말만 든 상품을 언제나 이긴다.
  return {
    dis_max: {
      queries: queries.map((query, index) => ({
        bool: { ...(query.bool as Dsl), boost: index < sameWordsCount ? 1 : DICTIONARY_ALTERNATIVE_BOOST },
      })),
    },
  };
}
