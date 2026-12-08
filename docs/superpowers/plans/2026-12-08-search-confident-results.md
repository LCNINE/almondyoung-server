# 검색 결과 두 단계(확실한 결과 / 비슷한 상품) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 검색 결과의 건수와 본 목록에 「확실한 결과」만 넣고, 오타·유사도로 찾은 것은 20건 미만일 때만 「비슷한 상품」 구획으로 따로 보여 준다.

**Architecture:** `ProductIndexService.searchProducts` 의 strict ∪ fallback 합집합과 RRF 융합을 걷어 내고, 순수 함수 네 조각으로 나눈다 — ① 검색어를 사전으로 푼다 ② 확실한 절을 만든다 ③ 0건이면 순서대로 고쳐 찾는다 ④ 비슷한 상품을 따로 조회한다. 서비스는 이 넷을 잇기만 한다. 스토어프론트는 응답의 새 필드 `similarItems` 로 구획을 그린다.

**Tech Stack:** NestJS 11, `@opensearch-project/opensearch`, es-hangul, Jest(검색 앱·루트), Next.js + vitest(스토어프론트), Python 3(0건 리포트 도구).

**Spec:** `docs/superpowers/specs/2026-12-08-search-quality-design.md` — 이 계획은 §8 의 1번(§4.1, §4.2, §6, §8 의 「사전으로 푸는 자리」)만 다룬다. 사전 DB·관리자 화면(§4.3)과 행동 기록(§4.4)은 별도 계획.

> **실행 뒤 바뀐 것(2026-12-08):** Task 5(비슷한 상품 조회)와 Task 8(스토어프론트 구획)은 만들었다가 뺐다 —
> 라이브 사본 실측에서 구획에 무관한 상품이 섞였고, 그 자리는 카테고리 바로가기·선반으로 다시 설계한다.
> 경위는 스펙 §0. 아래 Task 5·8 과 「비슷한 상품」 관련 제약은 기록으로 남긴다.

## Global Constraints

- 본 목록·`pagination.total`·모든 정렬(가격순·최신순·리뷰순)은 확실한 결과만 쓴다.
- 확실한 결과에 오타 허용(fuzzy) 절과 `description` 필드가 들어가지 않는다. `description` 은 색인에는 남긴다.
- 비슷한 상품은 **1페이지 · `sort=relevance` · 확실한 결과 20건 미만 · `correct !== false`** 일 때만 조회한다. 최대 10건, 건수에 넣지 않는다. 확실한 결과가 0건이고 고쳐 찾기도 실패한 경우에도 같은 규칙으로 연다.
- 검색 저장소 매핑 변경은 추가만 한다. 재색인이 필요한 변경 금지.
- 라이브 검색 저장소는 **읽기만** 한다. 로컬 검색 앱을 라이브 저장소에 붙이지 않는다. 라이브 관리자 자격은 색인 복사(Task 1)에만 쓰고 파일·커밋·로그에 남기지 않는다.
- 평가 조회는 통계에 남기지 않는다(`track=false`).
- 응답의 `score` 필드를 유지한다(스토어프론트 `pin-own-brand` 가 1위 대비 비율로 쓴다).
- 검색 앱 층 규칙: Service 는 흐름만, `HttpException`·drizzle import 금지. 새 HTTP 라우트는 만들지 않는다.
- 검증 게이트: `npm run type-check` 에러 0, `npx jest --maxWorkers=2` 실패 0. 로컬 E2E 스택이 떠 있으면 전체 jest·type-check 를 돌리지 않는다. 워크트리에는 `node_modules` 가 없다 — 시작할 때 `npm ci`(루트)와 `web/almondyoung-storefront` 의 `npm ci` 를 돌린다.
- 공개 레포다. 커밋·PR 에 테넌트 값·자격증명·라이브 엔드포인트를 적지 않는다.
- 커밋 메시지는 한국어 한 줄 요약 `[search] …` 꼴, 끝에 `Claude-Session:` 줄.

## Review Focus

1. **붙여 쓴 검색어가 조각으로 쪼개져 무관한 상품에 걸린다** — 「테잎」이 nori 에서 한 글자 조각으로 갈려 「테라조, 나뭇잎」에 걸리면 0건 → 교정 순서를 타지 못한다. 기대: 확실한 결과 0건 → 「테이프」로 고쳐 찾음. (Task 3)
2. **영문 검색어가 영타로 오인된다** — 「led」·「md」·「ph」처럼 진짜 영문 검색어는 확실한 결과가 있으면 교정 안내가 뜨지 않아야 한다. (Task 4, Task 6)
3. **OpenSearch 의 일부 실패** — 임베딩 API 나 비슷한 상품 조회가 실패해도 본 목록은 그대로 나가야 한다. 본 목록 조회 실패를 0건으로 위장하지 않는다. (Task 5, Task 6)
4. **깊은 페이지** — `from + size` 가 5,000 을 넘는 요청. 지금처럼 상한에서 빈 페이지를 주고 500 을 내지 않는다. (Task 6)
5. **공백·특수문자뿐인 검색어, 아주 긴 검색어(붙여 쓴 13자 이상)** — 예외 없이 0건 또는 정상 결과. `name_compact.ngram` 은 12자까지만 색인돼 있다. (Task 3)

---

## 파일 구조

| 파일 | 역할 |
|---|---|
| `apps/search/src/query/search-dictionary.service.ts` (신규) | 검색어를 사전으로 풀어 대안 검색어 목록을 준다. 이번엔 코드 상수가 출처 |
| `apps/search/src/query/confident-query.builder.ts` (신규) | 확실한 절을 만드는 순수 함수 |
| `apps/search/src/query/query-rescue.ts` (신규) | 0건일 때 고쳐 찾는 순서(영타 → 오타 교정)와 그 자리 |
| `apps/search/src/query/similar-query.builder.ts` (신규) | 비슷한 상품용 절(자모 오타, 벡터 하한)과 합치기 |
| `apps/search/src/product-index.service.ts` (수정) | 위 넷을 잇는다. fallback·RRF·합집합 집계 삭제 |
| `apps/search/src/dto/product-search-response.dto.ts` (수정) | `similarItems`, `resolution`, `correctedMatchCount` |
| `apps/search/src/search.service.ts`, `search-keyword*.ts`, `opensearch-keyword.repository.ts`, `types/query-keyword-document.type.ts`, `dto/admin-keyword-ops.dto.ts`, `search-keyword-ops.service.ts` (수정) | 검색 기록에 「고쳐 찾은 말·건수」, 0건 화면에 「고쳐서 찾음」 |
| `apps/search/scripts/eval-search.ts` (신규), `apps/search/test/eval-keywords.json` (수정) | 전후 비교 |
| `web/almondyoung-storefront/src/domains/search/**`, `src/lib/types/dto/search.ts`, `src/i18n/messages/{ko,en,ja}/search.json` (수정) | 「비슷한 상품」 구획 |
| `apps/admin-web/src/features/statistics/template/keywords.tsx`, `src/lib/api/domains/search/index.ts` (수정) | 0건 목록의 「고쳐서 찾음」 표시 |
| `scripts/ops/search-zero-hit/{collect,build}.py` (수정) | 고쳐서 찾은 검색어를 소싱 후보에서 가른다 |

---

### Task 1: 로컬 평가 환경과 기준선

**Files:**
- Create: `apps/search/scripts/eval-search.ts`
- Create: `apps/search/scripts/eval-search.lib.ts`, `apps/search/scripts/eval-search.lib.spec.ts`
- Modify: `apps/search/test/eval-keywords.json`, `package.json`(scripts), `.gitignore`

**Interfaces:**
- Produces: `npm run search:eval -- --base-url=<url> --out=<file.json>` 와 `npm run search:eval -- --compare <before.json> <after.json>`. 스냅샷 한 줄의 모양:
  ```ts
  type EvalRow = {
    q: string; total: number; keywordMatchCount: number | null;
    correctedQuery: string | null; resolution: string | null;
    mainIds: string[];          // 본 목록 상품 id, 최대 500
    mainNames: string[];        // 같은 순서의 이름
    similarIds: string[]; similarNames: string[];
    tookMs: number;
  };
  ```

- [ ] **Step 1: 라이브 상품 색인을 로컬로 복사한다 (코드 변경 없음)**

  로컬 검색 저장소: `docker compose up -d opensearch` (9200, 보안 꺼짐).
  라이브 접속 정보는 `docs/runbooks/opensearch-railway-to-aws.md` 의 터널·자격 조회 절(도메인 태그 `sst:ref:password` → Secrets Manager)을 그대로 따른다. `sst tunnel --stage live` 가 떠 있어야 하며, 터널은 사용자가 띄운다. 자격은 셸 환경변수로만 들고 있는다.

  ```bash
  SOURCE_OPENSEARCH_NODE=<라이브 엔드포인트> SOURCE_OPENSEARCH_USERNAME=… SOURCE_OPENSEARCH_PASSWORD=… \
  TARGET_OPENSEARCH_NODE=http://localhost:9200 \
  npm run search:migrate-opensearch -- --indices=search_products
  ```
  `search_products` 는 기본 이름이다. 라이브가 다른 이름을 쓰면(`SEARCH_PRODUCTS_INDEX`) 그 이름을 `--indices` 와 양쪽 환경변수에 맞춘다. 검색 기록 인덱스는 복사하지 않는다.
  확인: `curl -s localhost:9200/search_products/_count` 가 라이브 활성 상품 수(2026-12-08 기준 10,855)에 가깝다.

- [ ] **Step 2: 비교 로직의 실패하는 테스트를 쓴다** (`eval-search.lib.spec.ts`)

  ```ts
  describe('compareSnapshots', () => {
    it('이름·브랜드에 검색어가 든 상품이 본 목록에서 빠지면 lostExact 로 잡는다', () => {
      const before = [row({ q: '테이프', mainIds: ['a', 'b'], mainNames: ['유키반 테이프', '테이블'] })];
      const after = [row({ q: '테이프', mainIds: [], mainNames: [] })];
      expect(compareSnapshots(before, after).lostExact).toEqual([{ q: '테이프', id: 'a', name: '유키반 테이프' }]);
    });
    it('결과가 있다가 0건이 된 검색어를 becameZero 로 잡는다 — 고쳐 찾은 것은 뺀다', () => {
      const before = [row({ q: 'x', total: 3 }), row({ q: 'y', total: 3 })];
      const after = [row({ q: 'x', total: 0 }), row({ q: 'y', total: 5, correctedQuery: 'z' })];
      expect(compareSnapshots(before, after).becameZero).toEqual(['x']);
    });
  });
  describe('checkCase', () => {
    it('must 가 본 목록 topN 안에 없으면 실패', () => {
      expect(checkCase({ q: 'q', must: ['a'], topN: 2 }, row({ mainIds: ['b', 'c', 'a'] })).ok).toBe(false);
    });
    it('mustNotName 이 본 목록 이름에 있으면 실패', () => {
      expect(checkCase({ q: 'q', mustNotName: ['테이블'] }, row({ mainNames: ['네일 테이블'] })).ok).toBe(false);
    });
    it('maxTotal 초과면 실패, expectCorrected 가 다르면 실패', () => { /* 각각 단언 */ });
  });
  ```
  `row()` 는 스펙 파일 안의 기본값 채우는 헬퍼.

- [ ] **Step 3: 실패 확인** — `npx jest apps/search/scripts/eval-search.lib.spec.ts` → FAIL(모듈 없음).

- [ ] **Step 4: `eval-search.lib.ts` 구현**

  ```ts
  export type EvalCase = { q: string; must?: string[]; mustNotName?: string[]; maxTotal?: number; expectCorrected?: string; topN?: number /* 기본 20 */ };
  export function checkCase(c: EvalCase, r: EvalRow): { ok: boolean; reasons: string[] };
  export function compareSnapshots(before: EvalRow[], after: EvalRow[]): {
    lostExact: { q: string; id: string; name: string }[];   // before 본 목록에서 이름에 q(공백 제거·소문자)가 든 상품이 after 본 목록에 없음
    becameZero: string[];                                    // before.total>0, after.total===0 && !after.correctedQuery
    totals: { q: string; before: number; after: number }[];
    slower: { q: string; beforeMs: number; afterMs: number }[]; // afterMs > beforeMs*1.5 && afterMs-beforeMs > 100
  };
  ```

- [ ] **Step 5: `eval-search.ts` 구현** — `eval-keywords.json` 의 `regression`·`target`·`cases` 검색어를 `GET {base-url}/search/products?q=&size=100&track=false` 로 순차 조회(페이지 최대 5)해 스냅샷을 쓴다. `--compare` 는 두 스냅샷과 `cases` 를 받아 표를 출력하고, `lostExact`·실패한 case 가 있으면 종료코드 1. `package.json` 에 `"search:eval": "ts-node -r tsconfig-paths/register apps/search/scripts/eval-search.ts"`. `.gitignore` 에 `apps/search/eval-out/`.

- [ ] **Step 6: `eval-keywords.json` 에 `cases` 를 더한다**

  ```json
  "cases": [
    { "q": "테이프", "maxTotal": 60, "mustNotName": ["테이크", "세이프", "케이프", "테이블", "트레이"] },
    { "q": "테잎", "expectCorrected": "테이프" },
    { "q": "노몬드 굴루", "topN": 5 },
    { "q": "박스테이프", "mustNotName": ["정리박스", "악어 박스"] },
    { "q": "살롱지은", "maxTotal": 40 },
    { "q": "얼리밤", "maxTotal": 3 },
    { "q": "롤리킹", "maxTotal": 10 },
    { "q": "xpdlvm", "expectCorrected": "테이프" },
    { "q": "노몬드글루" }, { "q": "노몬드" }, { "q": "shahsem", "expectCorrected": "노몬드" },
    { "q": "rmffn", "expectCorrected": "글루" }, { "q": "shahsemrmffn", "expectCorrected": "노몬드글루" }
  ]
  ```
  `must` 는 로컬 사본에서 상품 id 를 조회해 채운다: 「노몬드 굴루」·「노몬드글루」·`shahsemrmffn` 에는 「노몬드 … 글루」 상품 id 3개, 「테잎」·`xpdlvm` 에는 「유키반 3511 테이프」의 id. `maxTotal` 은 로컬 사본에서 「이름·브랜드·태그·카테고리에 검색어가 든 상품 수 × 1.3」으로 다시 계산해 덮어쓴다(위 값은 2026-12-08 라이브 기준).

- [ ] **Step 7: 기준선 스냅샷** — 변경 전 코드로 로컬 검색 앱을 띄워(`OPENSEARCH_NODE=http://localhost:9200 PORT=3060 npm run start:search:dev`; `OPENAI_API_KEY` 는 `apps/search/.env` 의 것을 쓴다 — 없으면 벡터 없이 잰다는 사실을 기록) `npm run search:eval -- --base-url=http://localhost:3060 --out=apps/search/eval-out/before.json`.

- [ ] **Step 8: 테스트 통과 확인 후 커밋**

  ```bash
  npx jest apps/search/scripts/eval-search.lib.spec.ts
  git add apps/search/scripts/eval-search* apps/search/test/eval-keywords.json package.json .gitignore
  git commit -m "[search] 검색 결과 전후 비교 스크립트와 판정 사례"
  ```

---

### Task 2: 검색어를 사전으로 푸는 자리

**Files:**
- Create: `apps/search/src/query/search-dictionary.service.ts`, `…/search-dictionary.service.spec.ts`
- Modify: `apps/search/src/search.module.ts` (provider 등록)

**Interfaces:**
- Produces:
  ```ts
  export type DictionaryEntry = { from: string; to: string[] };   // from·to 는 정규화(소문자·공백 제거) 전의 표시형
  export const MAX_ALTERNATIVES = 6;
  export function expandWithEntries(q: string, entries: DictionaryEntry[]): string[];  // [원래 검색어, ...대안]
  @Injectable() export class SearchDictionaryService { expand(q: string): string[] }
  ```

- [ ] **Step 1: 실패하는 테스트**

  ```ts
  const entries = [{ from: '글루', to: ['접착제'] }, { from: '쌍테', to: ['쌍꺼풀 테이프'] }, { from: '코스', to: ['코스메틱'] }];
  it('원래 검색어가 항상 첫 번째', () => expect(expandWithEntries('글루', entries)[0]).toBe('글루'));
  it('검색어 전체가 일치하면 푼다', () => expect(expandWithEntries('쌍테', entries)).toEqual(['쌍테', '쌍꺼풀 테이프']));
  it('공백으로 나뉜 낱말 하나가 일치하면 그 낱말만 바꾼다', () =>
    expect(expandWithEntries('노몬드 글루', entries)).toEqual(['노몬드 글루', '노몬드 접착제']));
  it('낱말 속 부분일치는 풀지 않는다', () => expect(expandWithEntries('코스메틱', entries)).toEqual(['코스메틱']));
  it('대소문자·앞뒤 공백을 무시한다', () => expect(expandWithEntries('  ALCOHOL ', [{ from: 'alcohol', to: ['알콜'] }])).toEqual(['ALCOHOL', '알콜']));
  it(`대안은 원래 검색어 포함 ${MAX_ALTERNATIVES}개까지`, () => { /* to 가 10개인 항목으로 길이 단언 */ });
  it('빈 검색어는 빈 배열', () => expect(expandWithEntries('   ', entries)).toEqual([]));
  it('SearchDictionaryService 는 코드의 동의어 11줄을 묶음으로 푼다', () =>
    expect(new SearchDictionaryService().expand('알콜')).toEqual(expect.arrayContaining(['알콜', '에탄올', '알코올'])));
  ```

- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/query/search-dictionary.service.spec.ts`

- [ ] **Step 3: 구현** — `PRODUCT_SEARCH_SYNONYMS`(`types/product-document.type.ts`)의 각 줄 `a,b,c` 를 `{from:a,to:[b,c]}, {from:b,to:[a,c]}, …` 로 편 것이 `SearchDictionaryService` 의 항목이다. 일치 키는 소문자·공백 제거. 상수 자체는 지우지 않는다(인덱스 settings 가 참조한다).

- [ ] **Step 4: 통과 확인 후 커밋** — `[search] 검색어를 사전으로 푸는 자리 — 출처는 아직 코드의 동의어 11줄`

---

### Task 3: 확실한 절

**Files:**
- Create: `apps/search/src/query/confident-query.builder.ts`, `…/confident-query.builder.spec.ts`

**Interfaces:**
- Consumes: `COMPACT_NGRAM_MIN/MAX`, `compactText`.
- Produces:
  ```ts
  /** 낱말(공백 기준) → nori 가 자른 토큰. 분석 실패·건너뜀이면 그 낱말은 키가 없다. */
  export type NoriTokens = ReadonlyMap<string, readonly string[]>;
  export const CONFIDENT_FIELDS = ['name^8', 'brand^5', 'category_names^3', 'tags^3', 'seo_keywords^2'] as const;
  export function buildConfidentTextQuery(q: string, nori: NoriTokens): Record<string, unknown>;        // 대안 하나
  export function buildConfidentQuery(alternatives: string[], noriByAlt: ReadonlyMap<string, NoriTokens>): Record<string, unknown>;
  ```

**규칙 (이 태스크가 정하는 것):**

검색어를 공백으로 낱말로 나눈다. **모든 낱말이** 아래 중 하나로 발견돼야 한다(`bool.must` 에 낱말마다 `bool.should`, `minimum_should_match: 1`).

| 절 | 뜻 |
|---|---|
| `match_phrase` `name.standard` | 이름에 글자 그대로 |
| `match` `name.ngram` (`operator: and`) | 이름 낱말의 앞부분 |
| `match` `name_compact.ngram` (낱말 길이 2~12일 때만) | 붙여 쓴 이름 속 |
| `match_phrase` `brand`, `category_names`, `tags`, `seo_keywords`, `seo_keywords.standard` | 다른 필드에 글자 그대로 |
| nori 절 | 아래 |

nori 절은 그 낱말의 토큰으로 정한다.
- 토큰이 없거나(키 없음) 토큰 길이 합이 낱말 길이의 0.6 미만(뭉갬 — 지금의 `NORI_COLLAPSE_RATIO_THRESHOLD`)이면 nori 절을 넣지 않는다.
- 토큰 중 한 글자짜리가 **하나라도** 있으면: `CONFIDENT_FIELDS` 각각에 `match_phrase`(토큰이 붙어서 순서대로). 흩어진 조각 일치를 막는다.
- 전부 두 글자 이상이면: `multi_match` `type: cross_fields`, `operator: and`, `CONFIDENT_FIELDS`. 「노몬드글루」가 브랜드의 「노몬드」와 이름의 「글루」로 맞는다.

검색어 전체에 대한 순위용 가점은 `bool.should`(일치 여부에 영향 없음): `match_phrase name.standard ^25`, `name_compact.ngram ^18`(전체 길이 2~12), `match_phrase name ^10`.

`buildConfidentQuery` 는 대안마다 `buildConfidentTextQuery` 를 만들어 `bool.should`(`minimum_should_match: 1`)로 묶고, 첫 번째(원래 검색어)는 boost 1, 나머지는 0.8.

- [ ] **Step 1: 실패하는 테스트** — 만든 DSL 을 JSON 문자열로 펴서 단언한다.

  ```ts
  const noNori: NoriTokens = new Map();
  it('description 필드가 어디에도 없다', () =>
    expect(JSON.stringify(buildConfidentTextQuery('테이프', new Map([['테이프', ['테이프']]])))).not.toContain('description'));
  it('fuzziness 가 어디에도 없다', () => expect(JSON.stringify(buildConfidentTextQuery('테이프', noNori))).not.toContain('fuzz'));
  it('낱말 수만큼 must 절이 생긴다', () => expect((buildConfidentTextQuery('노몬드 글루', noNori) as any).bool.must).toHaveLength(2));
  it('한 글자 토큰이 섞이면 cross_fields 를 쓰지 않고 match_phrase 만 쓴다', () => {
    const dsl = JSON.stringify(buildConfidentTextQuery('테잎', new Map([['테잎', ['테', '잎']]])));
    expect(dsl).not.toContain('cross_fields');
  });
  it('토큰이 전부 두 글자 이상이면 cross_fields and', () => {
    const dsl = JSON.stringify(buildConfidentTextQuery('노몬드글루', new Map([['노몬드글루', ['노몬드', '글루']]])));
    expect(dsl).toContain('cross_fields');
  });
  it('뭉갠 낱말(오샤레 → [오])은 nori 절이 없다', () => { /* cross_fields 없음 + "오" 를 query 로 가진 match_phrase 없음 */ });
  it('13자 이상 붙여 쓴 낱말은 name_compact.ngram 절을 넣지 않는다', () => { /* … */ });
  it('대안이 둘이면 should 둘, 원래 검색어의 boost 가 더 높다', () => { /* buildConfidentQuery(['알콜','에탄올'], …) */ });
  it('빈 대안 목록은 match_none', () => expect(buildConfidentQuery([], new Map())).toEqual({ match_none: {} }));
  ```

- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/query/confident-query.builder.spec.ts`
- [ ] **Step 3: 구현** (위 규칙 그대로)
- [ ] **Step 4: 통과 확인 후 커밋** — `[search] 확실한 결과의 절 — 오타 허용과 상세설명 없이, 낱말마다 발견돼야 한다`

---

### Task 4: 0건일 때 고쳐 찾는 순서

**Files:**
- Create: `apps/search/src/query/query-rescue.ts`, `…/query-rescue.spec.ts`

**Interfaces:**
- Consumes: `qwertyToHangul`, `SpellCorrectionService.suggest(query): string | null`.
- Produces:
  ```ts
  export type RescueName = 'qwerty' | 'spell';
  export interface QueryRescuer {
    readonly name: RescueName;
    /** true 면 「찾을 줄 아는 말」 — 찾은 건수를 0건 통계에 그대로 남긴다. false 면 추측이라 0 으로 남긴다. */
    readonly countsAsFound: boolean;
    propose(q: string): string[];
  }
  export function buildRescueOrder(spell: Pick<SpellCorrectionService, 'suggest'>): QueryRescuer[];  // [qwerty, spell]
  ```
  나중에 묘사형 검색의 해석을 넣을 때는 이 배열 끝에 항목 하나를 더한다(주석으로 그 자리를 표시).

- [ ] **Step 1: 실패하는 테스트**

  ```ts
  const spell = { suggest: jest.fn((w: string) => ({ 테잎: '테이프', 굴루: '글루' })[w] ?? null) };
  const [qwerty, sp] = buildRescueOrder(spell);
  it('순서는 영타 → 오타 교정', () => expect([qwerty.name, sp.name]).toEqual(['qwerty', 'spell']));
  it('영타는 찾은 것으로 세고 오타 교정은 세지 않는다', () => expect([qwerty.countsAsFound, sp.countsAsFound]).toEqual([true, false]));
  it('영타: xpdlvm → 테이프', () => expect(qwerty.propose('xpdlvm')).toEqual(['테이프']));
  it('영타: 진짜 영문(Perma)·이미 한글은 제안 없음', () => { expect(qwerty.propose('Perma')).toEqual([]); expect(qwerty.propose('테이프')).toEqual([]); });
  it('오타: 검색어 전체 교정', () => expect(sp.propose('테잎')).toEqual(['테이프']));
  it('오타: 낱말 단위 — 맞는 낱말은 두고 틀린 낱말만 고친다', () => expect(sp.propose('노몬드 굴루')).toEqual(['노몬드 글루']));
  it('오타: 고칠 게 없으면 빈 배열, 제안은 중복 없이', () => expect(sp.propose('노몬드')).toEqual([]));
  ```

- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/query/query-rescue.spec.ts`
- [ ] **Step 3: 구현** — `spell.propose` 는 `[suggest(전체), 낱말마다 suggest(낱말) ?? 낱말 을 이어 붙인 것]` 에서 null·원문과 같은 것·중복을 뺀다.
- [ ] **Step 4: 통과 확인 후 커밋** — `[search] 0건일 때 고쳐 찾는 순서를 한 곳에 모은다`

---

### Task 5: 비슷한 상품 조회

**Files:**
- Create: `apps/search/src/query/similar-query.builder.ts`, `…/similar-query.builder.spec.ts`

**Interfaces:**
- Consumes: `toJamo`, `compactText`.
- Produces:
  ```ts
  export const SIMILAR_THRESHOLD = 20;       // 확실한 결과가 이보다 적을 때만 연다
  export const SIMILAR_LIMIT = 10;
  export const SIMILAR_VECTOR_POOL = 30;
  /** lucene cosinesimil 점수 = (1+cos)/2. 0.72 ≈ cos 0.44. Task 9 에서 평가로 확정한다. */
  export const SIMILAR_VECTOR_MIN_SCORE = 0.72;
  export function buildTypoSimilarQuery(q: string): Record<string, unknown> | null;   // 자모 오타 절. 1음절이면 null
  export function mergeSimilar<T extends { _id: string }>(typoHits: T[], vectorHits: T[], excludeIds: ReadonlySet<string>): T[];
  ```
  `buildTypoSimilarQuery` 는 지금의 `buildJamoTypoClauses`(`name_jamo^6`, `brand_jamo^4`, `prefix_length 0`, `max_expansions 25`, `minimum_should_match 100%`; 편집거리 1, 5음절 이상이면 2 도) 를 옮긴 것이다.
  `mergeSimilar` 는 자모 오타 → 벡터 순으로 잇고, 본 목록에 있는 id 와 중복을 빼고, `SIMILAR_LIMIT` 에서 자른다.

- [ ] **Step 1: 실패하는 테스트**

  ```ts
  it('1음절 검색어는 자모 절을 만들지 않는다', () => expect(buildTypoSimilarQuery('솜')).toBeNull());
  it('2~4음절은 편집거리 1 만', () => { const s = JSON.stringify(buildTypoSimilarQuery('테이프')); expect(s).toContain('"fuzziness":1'); expect(s).not.toContain('"fuzziness":2'); });
  it('5음절 이상은 편집거리 2 도', () => expect(JSON.stringify(buildTypoSimilarQuery('마이크로면봉'))).toContain('"fuzziness":2'));
  it('자모 오타가 앞, 벡터가 뒤', () => expect(mergeSimilar([h('a')], [h('b')], new Set()).map((x) => x._id)).toEqual(['a', 'b']));
  it('본 목록에 있는 상품과 중복을 뺀다', () => expect(mergeSimilar([h('a'), h('m')], [h('a'), h('b')], new Set(['m'])).map((x) => x._id)).toEqual(['a', 'b']));
  it(`${SIMILAR_LIMIT}건에서 자른다`, () => { /* 15건 넣고 길이 단언 */ });
  ```

- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/query/similar-query.builder.spec.ts`
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인 후 커밋** — `[search] 비슷한 상품용 절과 합치기`

---

### Task 6: `searchProducts` 를 다시 잇는다

**Files:**
- Modify: `apps/search/src/product-index.service.ts`, `apps/search/src/dto/product-search-response.dto.ts`, `apps/search/src/product-index.service.spec.ts`

**Interfaces:**
- Consumes: Task 2~5 의 전부.
- Produces — 응답:
  ```ts
  export type SearchResolution = 'original' | 'qwerty' | 'spell';
  class ProductSearchResponseDto {
    items; pagination; relatedKeywords?;
    correctedQuery?: string;         // resolution 이 qwerty·spell 일 때만
    resolution?: SearchResolution;   // 검색어가 있을 때만
    /** 0건 통계에 남길 값. original·qwerty: 확실한 결과 건수. spell: 0 */
    keywordMatchCount?: number;
    /** spell 일 때 고쳐 찾은 말의 확실한 결과 건수 */
    correctedMatchCount?: number;
    /** 건수에 넣지 않는 비슷한 상품. 없으면 필드 자체가 없다 */
    similarItems?: ProductSearchItemDto[];
  }
  ```

**흐름 (검색어가 있을 때):**

1. `alternatives = dictionary.expand(q)`; 대안의 낱말마다 nori 토큰을 구한다(`indices.analyze`, 지금의 캐시 재사용 — `isNoriCollapsed` 를 `analyzeNori(word): Promise<string[] | null>` 로 바꾼다. 실패는 null).
2. 확실한 조회 **한 번**: `buildConfidentQuery` + 필터, `from`/`size`, `track_total_hits: true`, `_source: SEARCH_ITEM_SOURCE_FIELDS`. 관련도순이면 지금의 `wrapWithReviewBoost` 를 씌운다. `total = min(5000, hits.total)`. `from + size > 5000` 이면 `size: 0` 으로 건수만 조회하고 `items` 는 빈 배열로 준다(화면의 페이지 수가 흔들리지 않게, 500 을 내지 않게).
3. `total === 0 && correct !== false` 이면 `buildRescueOrder` 를 순서대로, 제안마다 1~2 를 다시 돌려(같은 페이지·정렬·필터) `total > 0` 인 첫 번째를 쓴다. `resolution`·`correctedQuery` 를 채우고, `countsAsFound` 가 false 면 `keywordMatchCount = 0`, `correctedMatchCount = total`.
4. 비슷한 상품: `page === 1 && sort === 'relevance' && correct !== false && total < SIMILAR_THRESHOLD` 이면, 최종으로 쓴 검색어로 ① `buildTypoSimilarQuery` + 필터, `size: SIMILAR_LIMIT` ② 임베딩이 켜져 있으면 k-NN(`k: SIMILAR_VECTOR_POOL`, 필터, `min_score: SIMILAR_VECTOR_MIN_SCORE`) 을 조회해 `mergeSimilar` 한다. 어느 쪽이든 실패하면 경고 로그만 남기고 그쪽을 빈 배열로 친다.
5. 지운다: `buildStrictTextQuery`, `buildFallbackTextQuery`, `buildCompactClauses`, `buildJamoTypoClauses`, `buildQwertyClauses`, `resolveFallbackMinimumShouldMatch`, `fuseWithRrf`, `mergeHitsWithPriority`, `fetchPageSources`, `retryWithCorrection`, `keyword_pool` 집계, 상수 `VECTOR_FILL_*`·`RRF_*`·`VECTOR_POOL_LIMIT`·`JAMO_*`. `getKeywordMatchEvidence` 는 `JAMO_*` 값을 `similar-query.builder.ts` 에서 가져오게 고친다(동작 불변).

검색어가 없을 때의 흐름은 건드리지 않는다.

- [ ] **Step 1: 스펙을 새 흐름으로 다시 쓴다.** 지울 describe: `nori collapse guard`(Task 3 스펙이 대신한다), `RRF 융합`, `키워드 0건일 때 벡터·계측`, `page source loading`, `bounded keyword candidates`, `global count scope`. `검색어 교정` 은 아래로 바꾼다. `sort=review`·`relevance with keyword (function_score)` 는 조회가 한 번이라는 점만 고쳐 유지한다. 새로 쓰는 것:

  ```ts
  describe('searchProducts - 확실한 결과', () => {
    it('건수와 본 목록은 확실한 조회 한 번에서 나온다', async () => { /* search 1회, total=hits.total.value, items 순서 = hits 순서 */ });
    it('가격순에서도 같은 확실한 절을 쓴다 — fuzziness·description 없음', async () => { /* 보낸 body 를 문자열로 펴서 단언 */ });
    it('사전으로 푼 대안이 한 요청에 should 로 들어간다', async () => { /* q=알콜 → body 에 "에탄올" */ });
    it('from+size 가 5000 을 넘으면 건수만 조회한다', async () => { /* page=251,size=20 → 보낸 body 의 size 가 0, items=[], pagination.total=목이 준 건수 */ });
    it('특수문자뿐인 검색어(!!!)는 예외 없이 0건', async () => { /* 목은 빈 hits → items=[], total=0, 던지지 않음 */ });
  });
  ```

  ```ts
  describe('searchProducts - 0건일 때 고쳐 찾기', () => {
    it('영타로 찾으면 resolution=qwerty, correctedQuery 가 붙고 keywordMatchCount 는 찾은 건수', …);
    it('오타 교정으로 찾으면 resolution=spell, keywordMatchCount=0, correctedMatchCount=찾은 건수', …);
    it('영타가 먼저다 — 영타로 찾으면 오타 교정을 부르지 않는다', …);
    it('확실한 결과가 1건이라도 있으면 고쳐 찾지 않는다 (led)', …);
    it('correct=false 면 고쳐 찾지 않고 비슷한 상품도 조회하지 않는다', …);
    it('전부 실패하면 0건, resolution=original, correctedQuery 없음', …);
  });
  describe('searchProducts - 비슷한 상품', () => {
    it('확실한 결과가 20건 이상이면 조회하지 않는다', …);
    it('19건이면 조회하고 similarItems 로 준다 — pagination.total 은 19 그대로', …);
    it('0건이고 고쳐 찾기도 실패해도 조회한다', …);
    it('2페이지·가격순에서는 조회하지 않고 임베딩도 부르지 않는다', …);
    it('벡터 조회에 min_score 하한이 실린다', …);
    it('임베딩이 실패해도 본 목록과 자모 오타 결과는 나간다', …);
    it('비슷한 상품 조회가 통째로 실패해도 본 목록은 나간다', …);
    it('본 목록 조회가 실패하면 예외가 그대로 올라간다 — 0건으로 위장하지 않는다', …);
    it('비슷한 상품이 없으면 similarItems 필드가 없다', …);
  });
  ```
  목은 지금 스펙의 `makeOpenSearchClient` 를 쓰되 `search` 를 호출 순서가 아니라 **body 모양**으로 갈라 응답하게 한다(확실한 조회 / 자모 조회 / knn 조회).

- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/product-index.service.spec.ts`
- [ ] **Step 3: 구현** (위 흐름)
- [ ] **Step 4: 통과 확인** — `npx jest apps/search` 전부 PASS. `search.service.spec.ts`·`search-keyword-ops.service.spec.ts` 가 깨지면 응답 모양 변경에 맞춰 고친다.
- [ ] **Step 5: 커밋** — `[search] 검색 결과를 확실한 것과 비슷한 것으로 나눈다 — 건수와 정렬은 확실한 것만`

---

### Task 7: 검색 기록과 0건 화면 — 「고쳐서 찾음」

**Files:**
- Modify: `apps/search/src/types/query-keyword-document.type.ts`, `search-keyword.repository.ts`, `opensearch-keyword.repository.ts`, `search-keyword.service.ts`, `search.service.ts`, `dto/admin-keyword-ops.dto.ts`, `search-keyword-ops.service.ts` 와 각 스펙
- Modify: `apps/admin-web/src/lib/api/domains/search/index.ts`, `apps/admin-web/src/features/statistics/template/keywords.tsx`
- Modify: `scripts/ops/search-zero-hit/collect.py`, `build.py`, `README.md`

**Interfaces:**
- Consumes: Task 6 의 `resolution`, `correctedQuery`, `keywordMatchCount`, `correctedMatchCount`.
- Produces:
  - 검색 기록 문서에 `corrected_query: keyword`, `corrected_count: integer` (둘 다 선택). `QUERY_EVENTS_INDEX_MAPPINGS` 에 더하고, `initIndex` 가 기존 인덱스에 `putMapping` 으로 붙인다(실패는 경고만 — 상품 인덱스의 추가 매핑과 같은 방식).
  - `SearchKeywordService.recordSearchKeyword(rawKeyword: string, resultCount: number, corrected?: { query: string; count: number })`
  - `ZeroHitKeywordRowDto.foundByCorrection: { query: string; count: number } | null` — 그 검색어의 가장 최근 기록에 `corrected_query` 가 있으면 채운다.

**규칙:** `SearchService` 는 `resultCount = keywordMatchCount` 를 남기고, `resolution === 'spell'` 일 때만 `corrected` 를 함께 넘긴다. 영타는 찾은 건수가 `result_count` 에 그대로 들어가므로 0건 목록에 나오지 않는다.

- [ ] **Step 1: 실패하는 테스트**
  - `search.service.spec.ts`: 「오타 교정으로 찾은 검색은 0 과 함께 고쳐 찾은 말·건수를 남긴다」, 「영타로 찾은 검색은 찾은 건수를 남기고 corrected 를 넘기지 않는다」, 「2페이지·track=false 는 남기지 않는다」(기존 유지).
  - `search-keyword.service.spec.ts`: `corrected` 가 저장소 `record` 에 `correctedQuery`·`correctedCount` 로 전달된다.
  - `search-keyword-ops.service.spec.ts`: 0건 목록의 행에 `foundByCorrection` 이 실린다 / 기록에 없으면 null.
- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/search.service.spec.ts apps/search/src/search-keyword.service.spec.ts apps/search/src/search-keyword-ops.service.spec.ts`
- [ ] **Step 3: 검색 앱 구현.** 0건 집계(`getZeroHitKeywords`)의 키워드 버킷에 `top_hits`(`size: 1`, `sort: searched_at desc`, `_source: ['corrected_query','corrected_count']`) 를 더해 `ZeroHitKeywordAggRow.correctedQuery/correctedCount` 로 올린다.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS.
- [ ] **Step 5: 관리자 화면.** `ZeroHitKeywordRow` 타입에 `foundByCorrection` 을 더하고, 0건 목록 행의 검색어 옆에 값이 있을 때만 `→ {query} {count}건` 을 작게 보인다. 값이 없으면 아무것도 그리지 않는다. 새 문구·설명 줄을 더하지 않는다. `npm run test:admin-web` PASS, `(cd apps/admin-web && npx tsc --noEmit)` 에러 0.
- [ ] **Step 6: 0건 리포트 도구.** `collect.py` 의 0건 집계에 같은 `top_hits` 를 더해 `collected.json` 항목에 `corrected` 를 싣고, `build.py` 는 `corrected` 가 있는 키워드를 소싱 후보 시트에서 빼 새 시트 「고쳐서 찾음」에 모은다. README 의 시트 설명에 한 줄 더한다. (기본 주소가 이관 전 것인 문제는 이 계획 범위 밖이다. 건드리지 않는다.)
- [ ] **Step 7: 커밋** — `[search] 오타를 고쳐서 찾은 검색은 0건으로 남기되 고쳐 찾은 말을 함께 적는다`

---

### Task 8: 스토어프론트 「비슷한 상품」 구획

**Files:**
- Create: `web/almondyoung-storefront/src/domains/search/utils/split-search-products.ts`, `…/split-search-products.test.ts`
- Modify: `src/lib/types/dto/search.ts`, `src/domains/search/data/search-results.ts`, `src/domains/search/templates/results.tsx`, `src/i18n/messages/{ko,en,ja}/search.json`

**Interfaces:**
- Consumes: 검색 응답의 `similarItems?: SearchServiceProductItem[]`.
- Produces:
  ```ts
  export function splitSearchProducts<T extends { handle?: string | null }>(
    products: T[], mainIds: string[], similarIds: string[],
  ): { main: T[]; similar: T[] };   // 각자 id 배열의 순서를 복원. 본 목록에 있는 상품은 similar 에서 뺀다. Medusa 가 안 준 상품은 빠진다
  // SearchProductResult 에 similarItems: HttpTypes.StoreProduct[] 추가 (없으면 빈 배열)
  ```

- [ ] **Step 1: 실패하는 테스트** (`split-search-products.test.ts`, vitest)

  ```ts
  const p = (h: string) => ({ handle: h });
  it('각 목록이 자기 id 순서를 따른다', () =>
    expect(splitSearchProducts([p('c'), p('a'), p('b')], ['a', 'b'], ['c'])).toEqual({ main: [p('a'), p('b')], similar: [p('c')] }));
  it('본 목록에 있는 상품은 비슷한 상품에서 뺀다', () =>
    expect(splitSearchProducts([p('a')], ['a'], ['a']).similar).toEqual([]));
  it('Medusa 가 안 준 상품은 빠진다', () => expect(splitSearchProducts([p('a')], ['a', 'x'], ['y'])).toEqual({ main: [p('a')], similar: [] }));
  ```

- [ ] **Step 2: 실패 확인** — `(cd web/almondyoung-storefront && npx vitest run src/domains/search/utils/split-search-products.test.ts)`
- [ ] **Step 3: 구현.**
  - `fetchSearchResults`: Medusa `listProducts` 를 **한 번** 부른다(handle = 끼워 넣기까지 끝난 본 목록 id ∪ 비슷한 상품 id). `splitSearchProducts` 로 가르고, 양쪽 모두 `filterProductsByMembershipVisibility` 를 통과시킨다. 자사 상품 끼워 넣기(`resolveOwnBrandPin`)는 본 목록에만 한다.
  - `results.tsx`: 본 목록 아래(페이지네이션 위)에 `similarItems.length > 0` 일 때만 구획을 그린다. 제목은 문구 키 `search.result.similarTitle`(ko 「비슷한 상품」, en "Similar products", ja 「類似商品」). 카드는 본 목록과 같은 `ProductCard`·같은 그리드. 건수·설명 문구를 더하지 않는다.
  - 본 목록이 비어 있고 비슷한 상품이 있으면: 지금의 제목·건수 줄(0개)과 교정 안내를 그리고 그 아래에 구획. 둘 다 비면 지금의 `SearchEmptyState`.
  - GA: 비슷한 상품을 누르면 `select_item` 의 `item_list_id: "search_similar"`, `item_list_name: "Search Similar"`. `view_search_results` 의 `search_results_count` 는 `pagination.total` 그대로.
- [ ] **Step 4: 통과 확인** — `(cd web/almondyoung-storefront && npx vitest run && npx tsc --noEmit)` PASS·에러 0. `pin-own-brand.test.ts`·`match-brand.test.ts` 가 그대로 초록.
- [ ] **Step 5: 화면 확인.** 로컬 검색 앱(로컬 사본)과 스토어프론트 dev 서버를 띄워 「테이프」(구획 없음)·「얼리밤」(구획 있음)·없는 말 하나(0개 + 구획 또는 빈 화면)·「테이프」 가격순(구획 없음)을 본다. 브라우저 로그인이 필요한 화면은 아니다.
- [ ] **Step 6: 커밋** — `[storefront] 검색 결과 아래에 비슷한 상품을 따로 보여 준다`

---

### Task 9: 전후 비교와 값 확정

**Files:**
- Modify: `apps/search/src/query/similar-query.builder.ts`(하한 값), 필요하면 `confident-query.builder.ts`, `apps/search/test/eval-keywords.json`

- [ ] **Step 1: 변경 뒤 스냅샷** — 로컬 검색 앱을 새 코드로 띄워 `npm run search:eval -- --base-url=http://localhost:3060 --out=apps/search/eval-out/after.json`, 이어서 `--compare before.json after.json`.
- [ ] **Step 2: `lostExact` 를 0 으로 만든다.** 이름·브랜드에 검색어가 든 상품이 본 목록에서 빠졌다면 Task 3 의 규칙이 놓친 것이다. 규칙을 고치고 그 사례를 `confident-query.builder.spec.ts` 에 테스트로 더한다.
- [ ] **Step 3: `cases` 를 전부 통과시킨다.** 「테잎」·「노몬드 굴루」가 통과하지 못하면 원인을 `_analyze`(로컬 사본)로 확인하고 Task 3·4 의 규칙을 고친다. 규칙을 바꿀 때마다 Step 1 을 다시 돌려 `lostExact` 가 0 인지 본다.
- [ ] **Step 4: `becameZero` 목록을 판정한다.** 검색어마다 「이름·브랜드·태그·카테고리·SEO 키워드 어디에도 그 말이 없다」가 맞는지 확인한다. 맞으면(상세설명에만 있었거나 닮은 글자였던 것) 받아들이고 목록을 PR 본문에 싣는다 — 사전(다음 PR)의 첫 후보다. 틀리면 Step 2 와 같이 규칙의 결함으로 다룬다.
- [ ] **Step 5: 벡터 하한을 확정한다.** `similarNames` 를 `regression` 중 본 목록 20건 미만인 검색어에서 훑어, 「얼리밤」 뒤의 다른 밤 제품은 남고 「롤리킹」 뒤의 「천기석롤러」는 빠지는 가장 낮은 값으로 `SIMILAR_VECTOR_MIN_SCORE` 를 정한다. 그런 값이 없으면(두 무리가 겹치면) 무관한 쪽이 빠지는 값을 고르고 그 사실을 PR 본문에 적는다. 임베딩 키가 없어 벡터를 못 쟀다면 0.72 를 두고 「미확정」으로 적는다.
- [ ] **Step 6: 응답 시간.** `compare` 의 `slower` 가 비어 있지 않으면 원인을 본다(대안이 많은 검색어의 analyze 왕복, 비슷한 상품 조회). 받아들일지 PR 본문에 근거와 함께 적는다.
- [ ] **Step 7: 검증 게이트** — `npm run type-check`(에러 0), `npx jest --maxWorkers=2`(실패 0), `npm run lint`.
- [ ] **Step 8: 커밋** — `[search] 평가로 확정한 값과 판정 사례` . PR 본문에는 전후 표(검색어별 건수), `becameZero` 목록, 확정한 하한 값, 배포 순서(검색 앱 → 스토어프론트·관리자 화면, 마이그 없음)를 적는다.

---

## 배포 메모 (PR 본문에 옮긴다)

- DB 마이그 없음. 검색 저장소 매핑은 검색 앱 부팅이 추가로 붙인다.
- 순서: Search → Storefront·AdminWeb. 옛 스토어프론트는 새 필드를 무시하므로 사이 구간에도 동작한다(그 구간에는 비슷한 상품이 안 보일 뿐이다).
- 되돌리기: 직전 `deploy/live/…` 태그 재배포. 추가된 매핑 필드는 남아도 해가 없다.
- 배포 뒤 확인: 라이브에서 「테이프」 건수, 「테잎」 교정 안내, 「얼리밤」 구획, 0건 화면의 「고쳐서 찾음」.
