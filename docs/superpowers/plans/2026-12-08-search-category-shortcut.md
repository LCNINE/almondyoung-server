# 검색 카테고리 바로가기 · 카테고리 이름 구멍 메우기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 검색어가 카테고리 이름과 통째로 같으면 (1) 그 카테고리 상품이 빠짐없이 본 목록에 들어가고 (2) 결과 위에 그 카테고리로 가는 카드가 뜬다.

**Architecture:** 검색 앱은 색인에서 카테고리 이름 목록을 집계해 메모리에 들고, 검색어(와 그 대안)가 이름과 같으면 확실한 결과 절에 `category_names.keyword` 정확 일치를 OR 로 더한다. 스토어프론트는 이미 캐시된 Medusa 카테고리 트리에서 이름이 같은 카테고리를 순수 함수로 찾아 브랜드 카드 자리에 카드를 그린다. 두 쪽은 서로 기대지 않는다.

**Tech Stack:** NestJS + OpenSearch(`apps/search`, jest) · Next.js 서버 컴포넌트 + next-intl(`web/almondyoung-storefront`, vitest)

**Spec:** `docs/superpowers/specs/2026-12-08-search-category-shortcut-design.md`

**작업 위치:** 워크트리 `.claude/worktrees/search-category-shortcut`, 브랜치 `feat/search-category-shortcut`. 스토어프론트 테스트 전에 `web/almondyoung-storefront/node_modules` 가 연결돼 있는지 확인한다.

## Global Constraints

- 맞추는 법은 양쪽이 같다: 검색어와 카테고리 이름을 각각 **소문자화 + 공백 제거**한 뒤 **통째로 같을 때**만. 부분 일치 없음. 정규화한 검색어가 2글자 미만이면 맞추지 않는다.
- 색인 매핑 변경·재색인·마이그 없음. 새 HTTP 라우트 없음.
- 검색 앱: 낱말 단위로는 맞추지 않는다 — 대안(alternative) 문자열 전체가 이름과 같을 때만.
- 카테고리로만 들어온 상품은 이름·브랜드로 맞은 상품 뒤에 온다.
- 카테고리 이름과 안 맞는 검색어의 결과는 바뀌지 않는다.
- 바로가기 실패는 삼킨다(카드 없음). 검색 페이지를 죽이지 않는다.
- 공개 레포다 — 테넌트 값·실제 고객 정보를 코드·테스트에 적지 않는다. 테스트의 카테고리 이름은 업계 일반어(펌제·핀셋)만 쓴다.
- 게이트: `npm run type-check` 0, `npx jest --maxWorkers=2` 실패 0(로컬 E2E 스택이 떠 있으면 전체 실행 금지 — 대상 스펙만), 스토어프론트 `npx vitest run` 실패 0.
- 커밋 메시지는 `[search]`·`[storefront]` 머리말의 한국어 한 줄 + 끝에 `Claude-Session:` 줄(세션이 주는 값).

## Review Focus

1. **카테고리 이름 목록을 아직 못 읽었을 때(부팅 직후·검색 저장소 장애)** — 검색은 그 절 없이 지금처럼 동작해야 한다. → Task 1 테스트 `ready 전에는 빈 배열`, Task 2 테스트 `이름 목록이 비면 쿼리가 지금과 같다`.
2. **표기만 다른 같은 이름이 여럿**(「MAST 마스트」·「mast 마스트」) — 전부 절에 들어가야 한다. → Task 1 테스트 `정규화가 같은 이름을 전부 돌려준다`.
3. **같은 이름·같은 부모의 카테고리가 여럿**(「부자재」 5개) — 똑같은 글자의 카드가 줄줄이 뜨면 안 된다. → Task 3 테스트 `글자가 같은 카드는 하나만`.
4. **브랜드 카드와 카테고리 카드가 동시에** — 브랜드 카드만. → Task 4 Step 3 의 분기, Task 3 테스트 `브랜드관 아래는 제외`.
5. **고쳐 찾은 검색**(「펌재」→「펌제」) — 고친 말로 카드가 떠야 한다. → Task 3 테스트 `검색어 여러 개 중 하나라도 맞으면`.

---

### Task 1: 카테고리 이름 목록 서비스 (검색 앱)

**Files:**
- Create: `apps/search/src/query/category-name-index.service.ts`
- Test: `apps/search/src/query/category-name-index.service.spec.ts`
- Modify: `apps/search/src/search.module.ts` (providers 에 추가)

**Interfaces:**
- Produces:
  - `normalizeCategoryName(value: string): string` — `value.toLowerCase().replace(/\s+/g, '')`
  - `class CategoryNameIndexService` (`@Injectable`, 생성자 `(openSearchService: OpenSearchService)`)
    - `build(): Promise<void>` — 색인에서 이름을 집계해 통째로 갈아 끼운다. 실패하면 warn 로그만 남기고 기존 목록을 유지한다(throw 안 함).
    - `refreshIfStale(): Promise<void>` — `SpellCorrectionService.refreshIfStale` 와 같은 규칙(성공 뒤 30분, 실패 뒤 60초, 진행 중이면 그 Promise 재사용).
    - `resolve(keyword: string): string[]` — 정규화가 같은 **원래 표기의 이름들**. 준비 전·2글자 미만·없음이면 `[]`.

- [ ] **Step 1: 실패하는 테스트 작성**

`OpenSearchService` 는 `{ getProductsIndex: () => 'idx', getClient: () => ({ search }) }` 로 흉내 낸다. `search` 는 `{ body: { aggregations: { names: { buckets: [{ key: '펌제' }, { key: '립 브러쉬' }, { key: 'MAST 마스트' }, { key: 'mast 마스트' }] } } } }` 를 돌려준다.

```ts
it('ready 전에는 빈 배열', () => expect(service.resolve('펌제')).toEqual([]));
it('통째로 같은 이름을 돌려준다', async () => { await service.build(); expect(service.resolve('펌제')).toEqual(['펌제']); });
it('공백·대소문자를 무시한다', async () => { await service.build(); expect(service.resolve('립브러쉬')).toEqual(['립 브러쉬']); });
it('정규화가 같은 이름을 전부 돌려준다', async () => { await service.build(); expect(service.resolve('Mast마스트').sort()).toEqual(['MAST 마스트', 'mast 마스트']); });
it('부분 일치는 안 한다', async () => { await service.build(); expect(service.resolve('브러쉬')).toEqual([]); });
it('2글자 미만은 안 맞춘다', async () => { /* buckets 에 '젤' 추가 */ expect(service.resolve('젤')).toEqual([]); });
it('집계 실패는 삼키고 기존 목록을 지킨다', async () => { await service.build(); search.mockRejectedValueOnce(new Error('down')); await service.build(); expect(service.resolve('펌제')).toEqual(['펌제']); });
it('집계 요청은 status=active 인 문서의 category_names.keyword terms 다', async () => { /* search 호출 body 의 aggs.names.terms.field === 'category_names.keyword', size >= 2000, query.term.status === 'active', size(hits) === 0 */ });
```

- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/query/category-name-index.service.spec.ts` → FAIL(모듈 없음)

- [ ] **Step 3: 구현** — 집계 요청 body: `{ size: 0, query: { term: { status: 'active' } }, aggs: { names: { terms: { field: 'category_names.keyword', size: 2000 } } } }`. 내부 자료구조는 `Map<정규화, 원래 이름[]>`. `search.module.ts` providers 의 `SearchDictionaryService` 다음 줄에 등록.

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS

- [ ] **Step 5: 커밋** — `[search] 색인의 카테고리 이름 목록을 메모리에 들고 검색어와 통째로 맞춘다`

---

### Task 2: 확실한 결과 절에 카테고리 정확 일치를 더한다 (검색 앱)

**Files:**
- Modify: `apps/search/src/query/confident-query.builder.ts`
- Modify: `apps/search/src/query/confident-query.builder.spec.ts`
- Modify: `apps/search/src/product-index.service.ts` (생성자, `onModuleInit`, `searchProducts`, `searchConfident`)
- Modify: `apps/search/src/product-index.service.spec.ts` 및 `new ProductIndexService(` 를 부르는 다른 스펙(`grep -rn "new ProductIndexService" apps/search`)
- Modify: `apps/search/test/eval-keywords.json`, `apps/search/scripts/eval-search.lib.ts`, `apps/search/scripts/eval-search.lib.spec.ts`

**Interfaces:**
- Consumes: Task 1 의 `CategoryNameIndexService.resolve / refreshIfStale / build`
- Produces:
  - `export const CATEGORY_EXACT_BOOST = 0` (실측 뒤 0 — 1 은 상위 순서를 바꿨다)
  - `buildConfidentTextQuery(q: string, nori: NoriTokens, categoryNames: readonly string[] = []): Dsl`
  - `buildConfidentQuery(alternatives: string[], noriByAlt: ReadonlyMap<string, NoriTokens>, sameWordsCount = 1, categoryNamesByAlt: ReadonlyMap<string, readonly string[]> = new Map()): Dsl`
  - `ProductIndexService` 생성자 6번째 인자 `categoryNameIndexService: CategoryNameIndexService`

- [ ] **Step 1: 빌더 테스트 추가(실패)**

```ts
it('이름 목록이 비면 쿼리가 지금과 같다', () => {
  expect(buildConfidentTextQuery('펌제', nori, [])).toEqual(buildConfidentTextQuery('펌제', nori));
});
it('이름이 있으면 낱말 절과 카테고리 정확 일치 중 하나로 찾는다', () => {
  const base = buildConfidentTextQuery('펌제', nori);
  expect(buildConfidentTextQuery('펌제', nori, ['펌제'])).toEqual({
    bool: {
      should: [base, { terms: { 'category_names.keyword': ['펌제'], boost: CATEGORY_EXACT_BOOST } }],
      minimum_should_match: 1,
    },
  });
});
it('대안마다 제 이름만 붙는다', () => {
  const q = buildConfidentQuery(['립브러쉬', '립 브러쉬'], noriByAlt, 2, new Map([['립브러쉬', ['립 브러쉬']]])) as any;
  expect(JSON.stringify(q.dis_max.queries[0])).toContain('category_names.keyword');
  expect(JSON.stringify(q.dis_max.queries[1])).not.toContain('category_names.keyword');
});
```

- [ ] **Step 2: 실패 확인** — `npx jest apps/search/src/query/confident-query.builder.spec.ts` → FAIL

- [ ] **Step 3: 빌더 구현** — `buildConfidentTextQuery` 는 낱말이 없으면(match_none) 이름이 있어도 match_none 그대로. `buildConfidentQuery` 의 `dis_max` 분기가 `query.bool` 을 펼쳐 boost 를 얹는 것은 감싼 bool 에도 그대로 통한다.

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS

- [ ] **Step 5: 서비스 배선**
  - 생성자에 `CategoryNameIndexService` 주입.
  - `onModuleInit` 끝의 `void this.spellCorrectionService.buildDictionary();` 옆에 `void this.categoryNameIndexService.build();`
  - `searchProducts` 의 `void this.spellCorrectionService.refreshIfStale()…` 옆에 같은 꼴로 `categoryNameIndexService.refreshIfStale()` (기다리지 않는다).
  - `searchConfident`: `alternatives` 각각에 `resolve(alternative)` 를 불러 비어 있지 않은 것만 Map 에 담아 `buildConfidentQuery` 4번째 인자로 넘긴다. `rescue`·`covers` 는 `searchConfident`/`textQuery` 를 그대로 쓰므로 손대지 않는다.
  - 스펙들의 `new ProductIndexService(...)` 에 `{ resolve: () => [], refreshIfStale: async () => undefined, build: async () => undefined }` 꼴의 가짜를 6번째로 넘긴다. `product-index.service.spec.ts` 에 한 건 추가: 가짜 `resolve` 가 `['펌제']` 를 주면 검색 저장소로 나간 쿼리 JSON 에 `category_names.keyword` 가 들어 있다.

- [ ] **Step 6: 스펙·타입 확인** — `npx jest apps/search --maxWorkers=2` → PASS, `npm run type-check` → 0

- [ ] **Step 7: 평가 사례 추가** — 평가 도구의 `must` 는 상위 `topN` 안만 보는데, 카테고리로만 들어온 상품은 일부러 뒤에 온다. 그래서 건수 하한을 새로 둔다.
  - `apps/search/scripts/eval-search.lib.ts`: `EvalCase` 에 `minTotal?: number` 를 더하고 `checkCase` 에서 `r.total < c.minTotal` 이면 사유 `건수 ${r.total} < 하한 ${c.minTotal}` 을 넣는다. `eval-search.lib.spec.ts` 에 통과·실패 한 건씩.
  - `apps/search/test/eval-keywords.json` 의 `cases` 에 (2026-12-08 로컬 사본 기준 — 지금 83건·34건이고 카테고리의 비회원 노출 상품 9개·16개가 빠져 있다):

```json
{ "q": "펌제", "minTotal": 92 },
{ "q": "고무판", "minTotal": 50 }
```

- [ ] **Step 8: 로컬 사본으로 전후 비교** — 로컬 OpenSearch(9200)의 `search_products_v2` 가 대상이다. 연습용 서버 `smoke-server.ts` 는 gitignore 된 `apps/search/eval-out/` 에 둔다(없으면 `../search-quality/apps/search/eval-out/smoke-server.ts` 를 복사하고 생성자에 `new CategoryNameIndexService(os)` 를 더한 뒤 `await` 로 `build()` 를 한 번 부른다).

```bash
# 바꾸기 전 기준선: Step 1 이전 커밋(Task 1 끝)에서 한 번 떠 둔다. 이미 지났으면 git worktree 로 그 커밋을 꺼내 돌린다.
OPENSEARCH_NODE=http://localhost:9200 SEARCH_PRODUCTS_INDEX=search_products_v2 \
  npx ts-node -T -r tsconfig-paths/register apps/search/eval-out/smoke-server.ts   # 3061
npm run search:eval -- --base-url=http://localhost:3061 --out=apps/search/eval-out/after.json
npm run search:eval -- --compare apps/search/eval-out/before.json apps/search/eval-out/after.json
```

기대: 새 사례 2개 통과(「펌제」 83→92 안팎, 「고무판」 34→50 안팎). `regression` 120개 중 건수가 바뀐 것은 카테고리 이름과 통째로 같은 검색어뿐이고 전부 **늘기만** 한다. 「니들」·「테이프」·「핀셋」 상위 20건의 순서가 그대로다 — 달라졌으면 `CATEGORY_EXACT_BOOST` 를 낮춘다. 바뀐 검색어 목록과 전후 건수를 PR 본문에 적는다.

- [ ] **Step 9: 커밋** — `[search] 검색어가 카테고리 이름과 같으면 그 카테고리 상품을 빠짐없이 본 목록에 넣는다`

---

### Task 3: 검색어 ↔ 카테고리 맞추기 순수 함수 (스토어프론트)

**Files:**
- Create: `web/almondyoung-storefront/src/domains/search/utils/match-category.ts`
- Test: `web/almondyoung-storefront/src/domains/search/utils/match-category.test.ts`

**Interfaces:**
- Produces:

```ts
export interface ShortcutCategoryNode {
  id: string
  name: string
  handle: string
  category_children?: ShortcutCategoryNode[] | null
}
export interface CategoryShortcut<T extends ShortcutCategoryNode> {
  category: T
  /** 루트부터 이 카테고리까지의 handle 경로 */
  handlePath: string[]
  /** 바로 위 카테고리 이름. 루트면 null */
  parentName: string | null
}
export const MAX_CATEGORY_SHORTCUTS = 3
export function matchCategoriesForQuery<T extends ShortcutCategoryNode>(
  roots: T[],
  queries: string[],            // 입력한 말, (있으면) 고쳐 찾은 말
  excludeRootHandles: string[]  // 이 handle 의 루트 아래는 통째로 건너뛴다
): CategoryShortcut<T>[]
```

규칙: 트리를 주어진 순서대로 깊이 우선으로 돈다. 정규화(Global Constraints)한 이름이 `queries` 중 하나의 정규화와 같으면 담는다. `parentName`+`name` 글자가 이미 담긴 것과 같으면 건너뛴다. `MAX_CATEGORY_SHORTCUTS` 개에서 멈춘다.

- [ ] **Step 1: 실패하는 테스트 작성** (`match-brand.test.ts` 의 모양을 따른다)

```ts
const TREE = [
  { id: "r1", name: "속눈썹펌", handle: "lash-perm", category_children: [
    { id: "c1", name: "펌제", handle: "perm" },
    { id: "c2", name: "핀셋", handle: "tweezer-a" },
    { id: "c3", name: "립 브러쉬", handle: "lip-brush" },
  ]},
  { id: "r2", name: "부자재", handle: "supplies", category_children: [
    { id: "c4", name: "핀셋", handle: "tweezer-b" },
    { id: "c5", name: "핀셋", handle: "tweezer-c" },
  ]},
  { id: "r3", name: "브랜드관", handle: "brands", category_children: [
    { id: "b1", name: "펌제", handle: "brand-perm" },
  ]},
]
it("통째로 같은 이름을 찾고 경로와 부모 이름을 준다", () => {
  expect(matchCategoriesForQuery(TREE, ["펌제"], ["brands"])).toEqual([
    { category: TREE[0].category_children![0], handlePath: ["lash-perm", "perm"], parentName: "속눈썹펌" },
  ])
})
it("공백·대소문자를 무시한다", () => { /* ["립브러쉬"] → c3 */ })
it("부분 일치는 안 한다", () => { /* ["브러쉬"], ["속눈썹펌 펌제"] → [] */ })
it("루트 카테고리는 parentName 이 null", () => { /* ["부자재"] → r2, handlePath ["supplies"], parentName null */ })
it("같은 이름이 여럿이면 트리 순서대로", () => { /* ["핀셋"] → c2, c4 (handle tweezer-a, tweezer-b) */ })
it("글자가 같은 카드는 하나만", () => { /* ["핀셋"] 결과에 c5 없음 — c4 와 부모·이름이 같다 */ })
it("브랜드관 아래는 제외", () => { /* ["펌제"] 결과에 b1 없음, ["브랜드관"] → [] */ })
it("검색어 여러 개 중 하나라도 맞으면", () => { /* ["펌재", "펌제"] → c1 */ })
it("최대 3개", () => { /* 서로 다른 부모 아래 같은 이름 4개 → 길이 3 */ })
it("2글자 미만 검색어는 안 맞춘다", () => { /* 이름 "젤" 카테고리가 있어도 ["젤"] → [] */ })
```

- [ ] **Step 2: 실패 확인** — `cd web/almondyoung-storefront && npx vitest run src/domains/search/utils/match-category.test.ts` → FAIL

- [ ] **Step 3: 구현**

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS

- [ ] **Step 5: 커밋** — `[storefront] 검색어와 이름이 통째로 같은 카테고리를 트리에서 찾는다`

---

### Task 4: 카테고리 바로가기 카드와 검색 화면 배선 (스토어프론트)

**Files:**
- Create: `web/almondyoung-storefront/src/domains/search/components/search-category-shortcuts.tsx`
- Create: `web/almondyoung-storefront/src/domains/search/data/category-shortcuts.tsx`
- Modify: `web/almondyoung-storefront/src/domains/search/templates/index.tsx`
- Modify: `web/almondyoung-storefront/src/domains/search/templates/results.tsx` (prop 주석만)
- Modify: `web/almondyoung-storefront/src/i18n/messages/{ko,en,ja}/search.json`

**Interfaces:**
- Consumes: Task 3 의 `matchCategoriesForQuery`, `CategoryShortcut`; 기존 `listRootCategoriesCached`(`@/lib/data/category`), `BRAND_CATEGORY_HANDLE`(`@/lib/constants/brand`), `getCategoryThumbnail`, `getThumbnailUrl`
- Produces: `resolveCategoryShortcuts(queries: string[]): Promise<React.ReactNode>` — 맞는 것이 없거나 실패하면 `null`

- [ ] **Step 1: 문구 추가** — 세 언어의 `search.json` 에 `brandBanner` 와 같은 깊이로:

| 키 | ko | en | ja |
|---|---|---|---|
| `categoryShortcut.cta` | 전체 보기 | View all | すべて見る |

카드의 나머지 글은 카테고리 이름 그대로다(번역 키 없음).

- [ ] **Step 2: 카드 컴포넌트** — `SearchCategoryShortcuts({ items }: { items: { label: string; href: string; thumbnailUrl: string | null }[] })`, 서버 컴포넌트. `search-brand-banner.tsx` 의 카드 한 장(테두리·여백·썸네일 칸·오른쪽 화살표)을 항목마다 한 장씩 세로로 쌓는다. 제목 줄은 `label`(「속눈썹펌 › 펌제」 또는 「펌제」), 오른쪽은 `cta` + 화살표. 보조 설명 줄(hint)은 두지 않는다. 마지막 카드 아래 여백은 브랜드 카드와 같게(`mb-6`), 카드 사이는 `gap-2`.

- [ ] **Step 3: 데이터 함수** — `resolveCategoryShortcuts`: `brand-banner.tsx` 와 같은 틀(`"server-only"`, try/catch 로 `console.error("[search] 카테고리 바로가기 매칭 실패:", error)` 뒤 `null`). `queries` 에서 빈 값을 걸러 `matchCategoriesForQuery(roots, queries, [BRAND_CATEGORY_HANDLE])`. 항목 변환: `label = parentName ? \`${parentName} › ${name}\` : name`, `href = \`/category/${handlePath.join("/")}\``, 썸네일은 브랜드 카드와 같은 두 함수.

- [ ] **Step 4: 템플릿 배선** — `templates/index.tsx`: 기존 `Promise.all`(위시리스트·검색·브랜드 카드)은 그대로 두고, 그 뒤에

```ts
const topCard =
  brandBanner ??
  (await resolveCategoryShortcuts([keyword, searchResult.correctedQuery ?? ""]))
```

를 구해 `<SearchResults brandBanner={topCard} … />` 로 넘긴다(트리는 요청 범위로 캐시돼 왕복이 늘지 않는다). `results.tsx` 의 `brandBanner` prop 주석을 「검색어가 브랜드관 브랜드나 카테고리 이름과 맞을 때 최상단에 띄우는 카드」로 고친다. prop 이름은 바꾸지 않는다.

- [ ] **Step 5: 확인** — `cd web/almondyoung-storefront && npx vitest run && npx tsc --noEmit` → 실패 0. 로컬 스토어프론트를 띄울 수 있으면 로컬 카테고리 이름 하나로 `/kr/search?q=<이름>` 을 열어 카드·링크를 눈으로 본다(0건 화면 포함). 못 띄우면 「화면 미확인」을 PR 본문에 적는다.

- [ ] **Step 6: 커밋** — `[storefront] 검색어가 카테고리 이름과 같으면 결과 위에 그 카테고리로 가는 카드를 둔다`

---

### Task 5: 마무리

- [ ] **Step 1:** 루트에서 `npm run type-check` → 0, `npx jest apps/search --maxWorkers=2` → 실패 0.
- [ ] **Step 2:** PR 을 연다(base `develop`). 본문: 무엇이 바뀌나 두 줄, Task 2 Step 8 의 전후 표, 화면 확인 여부, 배포 메모 — 「마이그 없음. Search·스토어프론트 순서 무관」. 설계·계획 문서는 이 브랜치에 실려 간다.
