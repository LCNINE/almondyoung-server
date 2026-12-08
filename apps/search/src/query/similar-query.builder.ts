import { compactText, toJamo } from '../utils/text.utils';

/**
 * 「비슷한 상품」 구획의 재료. 본 목록(확실한 결과)에 섞지 않고 건수에도 넣지 않는다.
 * 닮은 글자(자모 오타)와 뜻이 가까운 상품(벡터) 두 가지로 찾는다.
 */

type Dsl = Record<string, unknown>;

// 확실한 결과가 한 화면(20건)을 못 채울 때만 구획을 연다.
export const SIMILAR_THRESHOLD = 20;
export const SIMILAR_LIMIT = 10;
export const SIMILAR_VECTOR_POOL = 30;
// lucene cosinesimil 점수 = (1 + cos) / 2. k-NN 은 하한이 없으면 항상 k 개를 채워 오므로 점수로 끊는다.
//
// 2026-12-08 라이브 사본 실측(상품 11,136건, 검색어 13개):
//   남겨야 할 것 — "얼리밤" 뒤의 에루샤 화이트밤 0.794 · 블랙밤 0.791
//   빼야 할 것   — "롤리킹" 뒤의 천기석롤러 0.742 · 롤빗 브러쉬 0.736, "헤이즈" 뒤의 헤이보이 0.769
// 0.78 이 그 사이다. 완벽히 갈리지는 않는다 — 이 임베딩은 짧은 상품명에서 뜻보다 글자 모양을 따라가서
// "탑키니" 뒤의 탑코트(0.812), "실키롤즈" 뒤의 실키듀(0.793)는 남는다. 올리면 밤 제품이 같이 빠진다.
export const SIMILAR_VECTOR_MIN_SCORE = 0.78;
// 비슷한 상품은 덤이다. 임베딩 API 나 조회가 이보다 오래 걸리면 본 목록만 내보낸다.
export const SIMILAR_DEADLINE_MS = 800;

// 관리자 0건 화면의 「자모 유사」 근거가 쓰는 최소 길이(공백 제외 음절 수). 1음절은 자모로 펴도
// 3자모 이하라 편집거리 1 이 인덱스를 통째로 긁는다.
export const JAMO_TYPO_MIN_LENGTH = 2;
// 편집거리 2 를 허용할 최소 길이. 짧은 검색어에서 열면 후보가 폭증한다.
export const JAMO_FUZZY2_MIN_LENGTH = 5;
// 손님에게 보이는 구획은 3음절부터 연다. 2음절은 편집거리 1 도 다른 말이 된다 —
// "태그" 의 닮은 글자가 "…9종 택1" 상품 열 개였다(2026-12-08 로컬 실측). 2음절 오타는
// 고쳐 찾기(상품명 낱말로 교정)가 맡는다.
const SIMILAR_TYPO_MIN_LENGTH = 3;

/**
 * "룰러킹" 으로 "롤러킹" 을 찾는다. 완성형 토큰은 2~4글자라 오타 허용을 풀면 정상 검색어의
 * 85.8% 가 5000건으로 폭증한다(실측). 자모로 편 필드(6~12자)에서만 푼다.
 */
export function buildTypoSimilarQuery(q: string): Dsl | null {
  const length = compactText(q).length;
  if (length < SIMILAR_TYPO_MIN_LENGTH) {
    return null;
  }

  const jamoQuery = toJamo(q.trim());
  const clause = (fuzziness: number, boost: number): Dsl => ({
    multi_match: {
      query: jamoQuery,
      fields: ['name_jamo^6', 'brand_jamo^4'],
      fuzziness,
      prefix_length: 0,
      max_expansions: 25,
      minimum_should_match: '100%',
      boost,
    },
  });

  const should = [clause(1, 1)];
  if (length >= JAMO_FUZZY2_MIN_LENGTH) {
    should.push(clause(2, 0.3));
  }

  return { bool: { should, minimum_should_match: 1 } };
}

/** 자모 오타 → 벡터 순으로 잇고, 본 목록에 있는 상품과 중복을 빼고, 상한에서 자른다. */
export function mergeSimilar<T extends { _id: string }>(
  typoHits: T[],
  vectorHits: T[],
  excludeIds: ReadonlySet<string>,
): T[] {
  const seen = new Set<string>(excludeIds);
  const merged: T[] = [];

  for (const hit of [...typoHits, ...vectorHits]) {
    if (merged.length >= SIMILAR_LIMIT) break;
    if (seen.has(hit._id)) continue;
    seen.add(hit._id);
    merged.push(hit);
  }

  return merged;
}
