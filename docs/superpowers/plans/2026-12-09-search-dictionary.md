# 검색 사전 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 「손님이 하는 말 → 찾을 말」 사전을 코드 상수에서 검색 DB 의 표로 옮기고, 관리자 키워드 화면의 「사전」 탭에서 배포 없이 고치게 한다.

**Architecture:** 검색 DB(Postgres)에 `search_dictionary_entries` 표를 만들고 코드의 동의어 11줄을 마이그로 옮긴다. 검색 앱의 `SearchDictionaryService`(이미 있는 「사전으로 푸는 자리」)는 상태가 「사용」인 행을 메모리에 올려 60초마다 다시 읽고, 못 읽으면 가진 사전으로 계속 간다. 관리자 라우트(목록·미리보기·등록·수정·삭제)는 Controller → Service → Reader/Manager → Repository 로 두고, admin-web 은 `/statistics/keywords` 안에 탭을 더한다.

**Tech Stack:** NestJS · Drizzle(postgres.js) · OpenSearch · Next.js(admin-web) · TanStack Query · Jest

**Spec:** `docs/superpowers/specs/2026-12-08-search-quality-design.md` §4.3 (§0·§7·§9 와 `2026-12-08-search-category-shortcut-design.md` 를 함께 읽는다)

## 이 PR 의 범위 (사용자 결정 2026-12-09)

- **넣는다:** 표 + 11줄 이관, 메모리 사전, 상수·분석기 정의 삭제, 관리자 라우트, 사전 탭(목록·등록·수정·삭제·미리보기), 0건 검색어 상세의 「사전에 등록」.
- **뺀다(뒤 PR):** AI 후보 스킬, 「후보 올리기」, 후보 승인·거절 화면. 표에는 상태 `candidate`·`rejected` 와 출처 `log`·`ai` 값만 미리 둔다 — 이번 PR 에서 그 값을 쓰는 코드는 없다.
- **건드리지 않는다:** 상품 SEO 키워드 칸(오타·영타·타사 브랜드명이 적혀 있다 — 어떻게 할지 미정). 스토어프론트. `own-brand-aliases.ts`.
- **권한:** 쓰기는 새 키 `analytics.dictionary.write`, 조회는 `analytics.report.read`. 권한 영역 목록(`PERMISSION_DOMAINS`)이 닫힌 집합이고 `search` 영역이 없어 `analytics.keyword.write` 옆에 둔다.
- **화면 자리:** 새 페이지가 아니라 `/statistics/keywords` 안의 탭. `screen-access.ts`·`pii-screens.ts`·메뉴는 바뀌지 않는다.

## Global Constraints

- 맞추는 단위는 검색어 전체(공백 제거·소문자) 또는 공백으로 나뉜 낱말 하나. 낱말 속 부분일치 금지. (`expandWithEntries` 가 이미 그렇게 한다 — 동작을 바꾸지 않는다.)
- 상태가 `active` 인 행만 검색에 쓰인다.
- 검색 요청마다 DB 를 읽지 않는다. DB 를 못 읽어도 검색은 죽지 않고 마지막으로 읽은 사전으로 간다.
- 대안은 원래 검색어 포함 `MAX_ALTERNATIVES = 6` 개까지(지금 값 유지).
- 스키마 변경은 추가만. 배포 순서 **`migrate → deploy`**, 앱은 Search → AdminWeb.
- 층 규칙: Service 는 흐름만, 검증·DB 쓰기는 Manager, 조회는 Reader, DB 접근은 Repository. 실패는 `@app/shared` 의 `BadRequestError`·`NotFoundError`·`ConflictError`. 컨트롤러에 try/catch 없음.
- 새 라우트는 전부 `@RequirePermission`. 새 뮤테이션 훅은 `useX.permission` 을 선언하고 화면은 `run={useX}` 로 판정한다.
- 스펙에서 `dotenv.config()` 금지. DB 를 요구하는 스펙은 만들지 않는다(저장소는 얇게 두고 Manager·규칙을 가짜 저장소로 판정).
- 화면 글은 필요한 것만. 정상 상태 설명 문구를 넣지 않는다.
- 공개 레포다. 커밋 메시지는 `[search] …`·`[admin-web] …` 꼴의 한국어 한 문장.
- 워크트리: `.claude/worktrees/search-dictionary`, 브랜치 `feat/search-dictionary`. 전체 `npx jest` 는 `--maxWorkers=2` 로, 로컬 E2E 스택이 떠 있으면 전체 jest·type-check 를 돌리지 않는다.

## Review Focus

1. **부팅 직후 DB 를 못 읽는 경우** — 사전이 빈 채로 검색이 나가고(「알콜」이 에탄올을 못 찾음) 60초 뒤 다시 읽어 회복해야 한다. 검색이 500 이 되면 안 된다. → Task 3
2. **읽기 실패가 이미 올린 사전을 비우는 경우** — 한 번 읽은 뒤의 실패는 가진 사전을 그대로 둬야 한다. → Task 3
3. **같은 손님 말을 두 번 등록** — 한쪽 방향 항목의 손님 말(정규화)이 이미 있으면 409. 「쌍테」와 「쌍 테」는 같은 말이다. → Task 4
4. **자기 자신으로 푸는 항목·빈 낱말·한 글자 낱말** — `쌍테 → 쌍테`, `["글루", " "]`, `젤 → 젤네일` 은 400. 한 글자 낱말은 낱말 단위로 풀릴 때 범위가 너무 넓다. → Task 2
5. **잘못된 항목이 조용히 무관한 결과를 만드는 경우** — 등록 전 미리보기가 「찾을 말」 하나하나의 건수와 상품명을 보여 줘야 하고, 미리보기는 통계에 남지 않아야 한다. → Task 5

---

## File Structure

검색 앱(`apps/search/src`):

| 파일 | 책임 |
|---|---|
| `db/schema.ts` (수정) | `search_dictionary_entries` 표·enum 3개 |
| `dictionary/dictionary-entry.rules.ts` (신규) | 순수 함수: 정규화, 입력 검증, 행 → `DictionaryEntry[]` |
| `dictionary/search-dictionary.repository.ts` (신규) | 표 접근 |
| `dictionary/search-dictionary.reader.ts` (신규) | 목록·미리보기 조회 |
| `dictionary/search-dictionary.manager.ts` (신규) | 등록·수정·삭제 검증과 쓰기, 쓴 뒤 메모리 사전 다시 읽기 |
| `dictionary/search-dictionary-admin.service.ts` (신규) | 관리자 라우트의 포트 |
| `dictionary/admin-dictionary.controller.ts` (신규) | `search/admin/dictionary` 라우트 |
| `dto/admin-dictionary.dto.ts` (신규) | 요청·응답 DTO |
| `query/search-dictionary.service.ts` (수정) | 출처를 저장소로, 주기 갱신 |
| `product-index.service.ts` (수정) | 갱신 호출 한 줄, `previewTerms` |
| `types/product-document.type.ts` (수정) | 상수·동의어 필터·분석기 정의 삭제 |

admin-web(`apps/admin-web/src`):

| 파일 | 책임 |
|---|---|
| `lib/api/domains/search/index.ts` (수정) | 사전 API·타입 |
| `lib/services/search/{queries,query-keys}.ts` (수정) | 훅·쿼리 키 |
| `features/keyword-ops/dictionary/entry-form.ts` (신규) | 순수 함수: 폼 값 ↔ 요청 본문, 입력 오류 |
| `features/keyword-ops/components/DictionaryPanel.tsx` (신규) | 사전 탭(목록·폼·미리보기) |
| `features/statistics/template/keywords.tsx` (수정) | 탭, 상세의 「사전에 등록」 |

---

### Task 1: 표와 11줄 이관 마이그

**Files:**
- Modify: `apps/search/src/db/schema.ts`
- Create: `apps/search/drizzle/<timestamp>_search-dictionary-entries.sql` (generate), `apps/search/drizzle/<timestamp>_seed-code-synonyms.sql` (generate --custom), `apps/search/drizzle/meta/*`

**Interfaces:**
- Produces (schema.ts export):
  - `searchDictionaryKindEnum` = `pgEnum('search_dictionary_kind', ['one_way', 'group'])`
  - `searchDictionaryStatusEnum` = `pgEnum('search_dictionary_status', ['candidate', 'active', 'rejected'])`
  - `searchDictionaryOriginEnum` = `pgEnum('search_dictionary_origin', ['human', 'log', 'ai'])`
  - `searchDictionaryEntries` = `pgTable('search_dictionary_entries', …)`, 타입 `SearchDictionaryEntry`·`NewSearchDictionaryEntry`
  - `searchDbSchema = { searchKeywordIssues, searchDictionaryEntries }`

- [ ] **Step 1: `schema.ts` 에 표를 더한다**

| 컬럼(TS / DB) | 타입 | 뜻 |
|---|---|---|
| `id` / `id` | `uuid` PK `defaultRandom()` | |
| `kind` / `kind` | kind enum, not null | `one_way`: 손님 말 → 찾을 말. `group`: 서로 같은 말 묶음 |
| `sourceTerm` / `source_term` | `text` null | `one_way` 의 손님 말(입력한 그대로). `group` 은 null |
| `sourceNorm` / `source_norm` | `text` null | `sourceTerm` 을 공백 제거·소문자로 만든 것. `group` 은 null |
| `terms` / `terms` | `text[]` not null | `one_way`: 찾을 말들(1개 이상). `group`: 같은 말들(2개 이상) |
| `status` / `status` | status enum, not null | |
| `origin` / `origin` | origin enum, not null | |
| `evidenceCount` / `evidence_count` | `integer` null | 로그에서 온 항목의 횟수(뒤 PR 이 쓴다) |
| `memo` / `memo` | `text` null | |
| `createdBy`·`updatedBy` / `created_by`·`updated_by` | `text` null | user-service 관리자 계정 id. 마이그가 넣은 행은 null |
| `createdAt`·`updatedAt` | `timestamp with time zone` not null `defaultNow()` | |

인덱스: `uniqueIndex('search_dictionary_entries_source_norm_uq').on(sourceNorm).where(sql\`kind = 'one_way'\`)`, `index('search_dictionary_entries_status_idx').on(status)`.

- [ ] **Step 2: 표 마이그 생성**

Run: `npm run db:generate:search -- --name search-dictionary-entries`
Expected: `apps/search/drizzle/` 에 `CREATE TYPE` 3개 + `CREATE TABLE` + 인덱스 2개만 든 SQL 한 개. `search_keyword_issues` 를 건드리는 줄이 있으면 버리고 schema 를 고친다.

- [ ] **Step 3: 이관 마이그 생성(같은 초에 돌리면 스냅샷이 덮인다)**

Run: `sleep 2 && npm run db:generate:search -- --custom --name seed-code-synonyms`

생성된 빈 SQL 에 `kind='group'`, `status='active'`, `origin='human'`, `memo='코드 동의어에서 옮김'` 인 행 11개를 한 `INSERT` 로 적는다. `terms` 는 `apps/search/src/types/product-document.type.ts` 의 `PRODUCT_SEARCH_SYNONYMS` 각 줄을 쉼표로 나눈 배열 그대로다(예: `ARRAY['알콜','알코올','에탄올','ethanol','alcohol']`).

- [ ] **Step 4: 스크래치 DB 에서 두 마이그를 돌려 본다**

Run (로컬 postgres 가 떠 있을 때):
```bash
psql "$LOCAL_PG_ADMIN_URL" -c 'CREATE DATABASE search_dict_scratch'
DATABASE_URL="<스크래치 DB 주소>" npx drizzle-kit migrate --config apps/search/drizzle.config.ts
psql "<스크래치 DB 주소>" -c "SELECT kind, status, origin, array_length(terms,1) FROM search_dictionary_entries ORDER BY created_at"
```
Expected: 11행, 전부 `group | active | human`, 길이 합 30. 확인 뒤 스크래치 DB 를 지운다. (`drizzle.config.ts` 가 `apps/search/.env` 를 읽으므로 `DATABASE_URL` 을 명령 앞에 줘서 덮는다 — 로컬 `search` DB 를 실수로 고치지 않게 주소를 눈으로 확인한다.)

- [ ] **Step 5: 게이트와 커밋**

Run: `npm run type-check` → 에러 0.
```bash
git add apps/search/src/db/schema.ts apps/search/drizzle
git commit -m "[search] 검색 사전 표를 만들고 코드에 있던 동의어 11줄을 옮긴다"
```

---

### Task 2: 사전 항목 규칙(순수 함수)

**Files:**
- Create: `apps/search/src/dictionary/dictionary-entry.rules.ts`
- Test: `apps/search/src/dictionary/dictionary-entry.rules.spec.ts`
- Modify: `apps/search/src/query/search-dictionary.service.ts` (정규화·묶음 펴기를 이 파일로 옮기고 가져다 쓴다)

**Interfaces:**
- Consumes: Task 1 의 `SearchDictionaryEntry`; 기존 `DictionaryEntry`(`{ from: string; to: string[] }`), `MAX_ALTERNATIVES`
- Produces:
  - `normalizeTerm(value: string): string` — 공백 전부 제거 + 소문자
  - `type DictionaryEntryInput = { kind: 'one_way' | 'group'; sourceTerm?: string | null; terms: string[] }`
  - `type CleanDictionaryEntry = { kind: 'one_way' | 'group'; sourceTerm: string | null; sourceNorm: string | null; terms: string[] }`
  - `cleanEntryInput(input: DictionaryEntryInput): CleanDictionaryEntry` — 틀리면 `BadRequestError`
  - `groupKey(terms: string[]): string` — 정규화한 낱말을 정렬해 이은 값(같은 묶음인지 견주는 데 쓴다)
  - `toDictionaryEntries(rows: Array<Pick<SearchDictionaryEntry, 'kind' | 'sourceTerm' | 'terms'>>): DictionaryEntry[]`
  - 상수 `MIN_TERM_LENGTH = 2`, `MAX_TERM_LENGTH = 50`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
describe('cleanEntryInput', () => {
  it('한쪽 방향: 앞뒤 공백을 지우고 손님 말의 정규화 값을 만든다', () => {
    expect(cleanEntryInput({ kind: 'one_way', sourceTerm: ' 쌍 테 ', terms: [' 쌍꺼풀 테이프 '] })).toEqual({
      kind: 'one_way', sourceTerm: '쌍 테', sourceNorm: '쌍테', terms: ['쌍꺼풀 테이프'],
    });
  });
  it('묶음: 손님 말은 null, 정규화해서 같은 낱말은 하나만 남긴다', () => {
    expect(cleanEntryInput({ kind: 'group', terms: ['브러시', '브러쉬', ' 브러 시'] })).toEqual({
      kind: 'group', sourceTerm: null, sourceNorm: null, terms: ['브러시', '브러쉬'],
    });
  });
  it.each([
    ['손님 말 없음', { kind: 'one_way', sourceTerm: ' ', terms: ['테이프'] }],
    ['찾을 말 없음', { kind: 'one_way', sourceTerm: '쌍테', terms: [' '] }],
    ['자기 자신으로 푼다', { kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍 테'] }],
    ['한 글자 손님 말', { kind: 'one_way', sourceTerm: '젤', terms: ['젤네일'] }],
    ['묶음이 한 낱말', { kind: 'group', terms: ['브러시', '브러 시'] }],
    ['한 글자 낱말이 든 묶음', { kind: 'group', terms: ['젤', '젤네일'] }],
    ['51자 낱말', { kind: 'group', terms: ['가'.repeat(51), '브러시'] }],
    ['찾을 말이 6개(대안 상한을 넘는다)', { kind: 'one_way', sourceTerm: '롯드', terms: ['a1', 'b1', 'c1', 'd1', 'e1', 'f1'] }],
    ['묶음이 7개', { kind: 'group', terms: ['a1', 'b1', 'c1', 'd1', 'e1', 'f1', 'g1'] }],
  ] as const)('%s 는 BadRequestError', (_name, input) => {
    expect(() => cleanEntryInput(input as DictionaryEntryInput)).toThrow(BadRequestError);
  });
});

describe('groupKey', () => {
  it('순서·공백·대소문자가 달라도 같은 묶음이면 같다', () => {
    expect(groupKey(['Alcohol', '알 콜'])).toBe(groupKey(['알콜', 'alcohol']));
  });
});

describe('toDictionaryEntries', () => {
  it('한쪽 방향은 한 줄, 묶음은 낱말마다 나머지로 편다', () => {
    expect(
      toDictionaryEntries([
        { kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'] },
        { kind: 'group', sourceTerm: null, terms: ['알콜', '알코올', '에탄올'] },
      ]),
    ).toEqual([
      { from: '쌍테', to: ['쌍꺼풀 테이프'] },
      { from: '알콜', to: ['알코올', '에탄올'] },
      { from: '알코올', to: ['알콜', '에탄올'] },
      { from: '에탄올', to: ['알콜', '알코올'] },
    ]);
  });
  it('손님 말이 빈 한쪽 방향 행은 건너뛴다', () => {
    expect(toDictionaryEntries([{ kind: 'one_way', sourceTerm: null, terms: ['테이프'] }])).toEqual([]);
  });
});
```

- [ ] **Step 2: 실패 확인**

Run: `npx jest apps/search/src/dictionary/dictionary-entry.rules.spec.ts`
Expected: FAIL — 모듈을 찾지 못한다.

- [ ] **Step 3: `dictionary-entry.rules.ts` 를 쓴다**

상한: `one_way` 의 찾을 말은 `MAX_ALTERNATIVES - 1` 개, `group` 은 `MAX_ALTERNATIVES` 개까지. 길이는 정규화한 값으로 잰다. `search-dictionary.service.ts` 의 `normalize` 와 `entriesFromSynonymGroups` 는 지우고 `normalizeTerm` 을 가져다 쓴다(`expandWithEntries` 의 동작은 그대로).

- [ ] **Step 4: 통과 확인**

Run: `npx jest apps/search/src/dictionary apps/search/src/query`
Expected: 새 스펙 PASS. `search-dictionary.service.spec.ts` 의 `SearchDictionaryService` 묶음은 Task 3 에서 고치므로 이 단계에서는 서비스가 아직 상수를 읽게 둔다(상수 줄을 `{ kind: 'group', sourceTerm: null, terms }` 로 바꿔 `toDictionaryEntries` 에 넘긴다) — 전부 PASS.

- [ ] **Step 5: 커밋**

```bash
git add apps/search/src/dictionary apps/search/src/query/search-dictionary.service.ts
git commit -m "[search] 사전 항목의 입력 규칙과 행을 검색용 모양으로 펴는 함수를 둔다"
```

---

### Task 3: 메모리 사전의 출처를 DB 로 바꾸고 상수를 지운다

**Files:**
- Create: `apps/search/src/dictionary/search-dictionary.repository.ts`
- Modify: `apps/search/src/query/search-dictionary.service.ts`, `apps/search/src/query/search-dictionary.service.spec.ts`, `apps/search/src/product-index.service.ts`, `apps/search/src/product-index.service.spec.ts`(생성자 인자·목), `apps/search/src/search.module.ts`, `apps/search/src/types/product-document.type.ts`

**Interfaces:**
- Consumes: Task 1 스키마, Task 2 `toDictionaryEntries`
- Produces:
  - `SearchDictionaryRepository` (`@InjectTypedDb<SearchDbSchema>()`, `KeywordIssueRepository` 와 같은 꼴)
    - `findActive(): Promise<SearchDictionaryEntry[]>` — `status = 'active'`
    - (Task 4 가 더한다: `list`, `findById`, `insert`, `update`, `remove`)
  - `SearchDictionaryService implements OnModuleInit`
    - `onModuleInit(): void` — `void this.load()` (부팅을 기다리게 하지 않는다)
    - `load(): Promise<void>` — 읽어서 통째로 갈아 끼운다. 실패하면 `logger.warn` 만 하고 가진 사전을 그대로 둔다. 던지지 않는다.
    - `refreshIfStale(): Promise<void>` — 마지막 시도에서 `REFRESH_INTERVAL_MS = 60_000` 이 지났으면 `load()`. 읽는 중이면 그 읽기를 돌려준다(`CategoryNameIndexService.refreshIfStale` 과 같은 모양).
    - `expand(q: string): string[]` — 시그니처·동작 그대로

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`search-dictionary.service.spec.ts` 의 `SearchDictionaryService` 묶음을 갈아 쓴다)

```ts
const row = (over: Partial<SearchDictionaryEntry>) => ({ kind: 'group', sourceTerm: null, terms: [], ...over }) as SearchDictionaryEntry;
const repo = { findActive: jest.fn<Promise<SearchDictionaryEntry[]>, []>() };
const make = () => new SearchDictionaryService(repo as unknown as SearchDictionaryRepository);

beforeEach(() => { jest.useFakeTimers(); repo.findActive.mockReset(); });
afterEach(() => jest.useRealTimers());

it('읽기 전에는 원래 검색어만 돌려준다', () => {
  expect(make().expand('알콜')).toEqual(['알콜']);
});
it('읽은 뒤에는 사용 중인 항목으로 푼다', async () => {
  repo.findActive.mockResolvedValue([row({ terms: ['알콜', '에탄올'] }), row({ kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'] })]);
  const service = make();
  await service.load();
  expect(service.expand('알콜')).toEqual(['알콜', '에탄올']);
  expect(service.expand('쌍테')).toEqual(['쌍테', '쌍꺼풀 테이프']);
});
it('읽기에 실패해도 던지지 않고 가진 사전을 그대로 쓴다', async () => {
  repo.findActive.mockResolvedValueOnce([row({ terms: ['알콜', '에탄올'] })]).mockRejectedValueOnce(new Error('db down'));
  const service = make();
  await service.load();
  await expect(service.load()).resolves.toBeUndefined();
  expect(service.expand('알콜')).toEqual(['알콜', '에탄올']);
});
it('첫 읽기가 실패하면 60초 뒤 다시 읽어 회복한다', async () => {
  repo.findActive.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce([row({ terms: ['알콜', '에탄올'] })]);
  const service = make();
  await service.load();
  await service.refreshIfStale();
  expect(repo.findActive).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(60_000);
  await service.refreshIfStale();
  expect(service.expand('알콜')).toEqual(['알콜', '에탄올']);
});
it('60초 안에는 다시 읽지 않는다', async () => {
  repo.findActive.mockResolvedValue([]);
  const service = make();
  await service.load();
  jest.advanceTimersByTime(59_000);
  await service.refreshIfStale();
  expect(repo.findActive).toHaveBeenCalledTimes(1);
});
it('지운 항목은 다음 읽기에서 사라진다', async () => {
  repo.findActive.mockResolvedValueOnce([row({ terms: ['알콜', '에탄올'] })]).mockResolvedValueOnce([]);
  const service = make();
  await service.load();
  await service.load();
  expect(service.expand('알콜')).toEqual(['알콜']);
});
```

`product-index.service.spec.ts` 에 한 줄: 검색어가 있는 `searchProducts` 가 `searchDictionaryService.refreshIfStale` 을 부르고, 그 약속이 거절돼도 검색 응답이 나온다.

- [ ] **Step 2: 실패 확인**

Run: `npx jest apps/search/src/query/search-dictionary.service.spec.ts`
Expected: FAIL — 생성자가 저장소를 받지 않는다 / `load` 가 없다.

- [ ] **Step 3: 구현**

- `SearchDictionaryRepository.findActive` 를 쓴다.
- `SearchDictionaryService` 를 위 인터페이스대로 바꾼다. 시각은 `Date.now()` 로 잰다(가짜 타이머가 먹는다).
- `product-index.service.ts` 의 `searchProducts` 에서 다른 두 갱신 옆에 `void this.searchDictionaryService.refreshIfStale().catch(() => undefined);` 를 더한다.
- `search.module.ts` providers 에 `SearchDictionaryRepository` 를 더한다.
- `types/product-document.type.ts` 에서 `PRODUCT_SEARCH_SYNONYMS`, 그 위 주석, `filter.search_synonym_graph`, `analyzer.nori_search_synonym` 을 지운다. 이 설정은 색인을 새로 만들 때만 쓰이고(`initIndex`), 어떤 매핑 칸도 그 분석기를 가리키지 않는다 — 이미 있는 색인에는 정의가 남아 있어도 해가 없다.

- [ ] **Step 4: 통과 확인 + 상수가 남지 않았는지**

Run: `npx jest apps/search && grep -rn "PRODUCT_SEARCH_SYNONYMS\|nori_search_synonym\|search_synonym_graph" apps scripts libs --include=*.ts`
Expected: jest PASS, grep 결과 0줄.

- [ ] **Step 5: 게이트와 커밋**

Run: `npm run type-check` → 에러 0.
```bash
git add apps/search
git commit -m "[search] 검색어를 푸는 사전을 코드 상수 대신 DB 에서 읽고 1분마다 다시 읽는다"
```

---

### Task 4: 관리자 라우트 — 목록·등록·수정·삭제

**Files:**
- Create: `apps/search/src/dictionary/search-dictionary.reader.ts`, `search-dictionary.manager.ts`, `search-dictionary-admin.service.ts`, `admin-dictionary.controller.ts`, `apps/search/src/dto/admin-dictionary.dto.ts`
- Test: `apps/search/src/dictionary/search-dictionary.manager.spec.ts`
- Modify: `apps/search/src/dictionary/search-dictionary.repository.ts`, `apps/search/src/search.module.ts`, `libs/authorization/src/permissions/permission-catalog.ts`, `libs/authorization/src/permissions/permission-catalog.spec.ts`(첫 부여 표에 한 줄)

**Interfaces:**
- Consumes: Task 2 `cleanEntryInput`·`groupKey`, Task 3 `SearchDictionaryService.load`
- Produces:
  - 권한: `permission('analytics.dictionary.write', '검색 사전 관리', '검색어를 다른 말로 풀어 찾는 사전을 고친다', { owners: ['search'], grant: ADMIN, requires: ['analytics.report.read'] })`
  - 저장소 추가: `list(status?: SearchDictionaryEntry['status']): Promise<SearchDictionaryEntry[]>`(최근 수정순) · `findById(id: string): Promise<SearchDictionaryEntry | undefined>` · `insert(values: NewSearchDictionaryEntry): Promise<SearchDictionaryEntry>` · `update(id: string, set: Partial<NewSearchDictionaryEntry>): Promise<SearchDictionaryEntry | undefined>`(`updatedAt` 은 저장소가 `now()` 로) · `remove(id: string): Promise<boolean>`
  - `SearchDictionaryManager`
    - `create(input: DictionaryEntryInput & { memo?: string | null }, actorId: string): Promise<SearchDictionaryEntry>` — 언제나 `status: 'active'`, `origin: 'human'`
    - `update(id: string, input: DictionaryEntryInput & { memo?: string | null }, actorId: string): Promise<SearchDictionaryEntry>` — `kind` 는 바꿀 수 없다(다르면 `BadRequestError`)
    - `remove(id: string): Promise<void>`
  - `SearchDictionaryReader.list(status?)` (Task 5 가 `preview` 를 더한다)
  - `SearchDictionaryAdminService` — `list`, `create`, `update`, `remove` 를 그대로 넘긴다
  - 라우트 (`@UseGuards(JwtAuthGuard, PermissionGuard)`, `@Controller('search/admin/dictionary')`):

| 메서드·경로 | 권한 | 본문 / 응답 |
|---|---|---|
| `GET /` `?status=` | `analytics.report.read` | `DictionaryEntryDto[]` |
| `POST /` | `analytics.dictionary.write` | `UpsertDictionaryEntryDto` → `DictionaryEntryDto` |
| `PATCH /:id` (`ParseUUIDPipe`) | `analytics.dictionary.write` | `UpsertDictionaryEntryDto` → `DictionaryEntryDto` |
| `DELETE /:id` (`ParseUUIDPipe`) | `analytics.dictionary.write` | 204 |

  - `UpsertDictionaryEntryDto`: `kind` (`@IsIn(['one_way','group'])`), `sourceTerm?` (`@IsOptional @IsString @MaxLength(200)`), `terms` (`@IsArray @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(200, { each: true })`), `memo?` (`@IsOptional @IsString @MaxLength(500)`, null 허용). 뜻 검증은 DTO 가 아니라 `cleanEntryInput` 이 한다.
  - `DictionaryEntryDto`: `id, kind, sourceTerm, terms, status, origin, evidenceCount, memo, updatedAt(ISO 문자열)`.
  - 행위자 id 는 `@User() user: { userId: string }`(`User` 는 `@app/authorization` 의 데코레이터 — `apps/ai` 의 컨트롤러가 같은 꼴로 쓴다)의 `userId`.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (가짜 저장소 + `{ load: jest.fn() }`)

```ts
it('등록: 정리한 값으로 사용·사람 상태의 행을 넣고 메모리 사전을 다시 읽는다', async () => {
  repo.list.mockResolvedValue([]);
  repo.insert.mockImplementation(async (v) => ({ id: 'e1', ...v }));
  await manager.create({ kind: 'one_way', sourceTerm: ' 쌍 테 ', terms: ['쌍꺼풀 테이프'] }, 'admin-1');
  expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'one_way', sourceTerm: '쌍 테', sourceNorm: '쌍테', terms: ['쌍꺼풀 테이프'],
    status: 'active', origin: 'human', createdBy: 'admin-1', updatedBy: 'admin-1',
  }));
  expect(dictionary.load).toHaveBeenCalledTimes(1);
});
it('같은 손님 말(정규화)이 이미 있으면 ConflictError — 거절된 항목이어도', async () => {
  repo.list.mockResolvedValue([entry({ id: 'e0', kind: 'one_way', sourceNorm: '쌍테', status: 'rejected' })]);
  await expect(manager.create({ kind: 'one_way', sourceTerm: '쌍 테', terms: ['테이프'] }, 'a')).rejects.toThrow(ConflictError);
  expect(repo.insert).not.toHaveBeenCalled();
});
it('낱말이 같은 묶음이 이미 있으면 ConflictError', async () => {
  repo.list.mockResolvedValue([entry({ id: 'e0', kind: 'group', terms: ['알콜', 'Alcohol'] })]);
  await expect(manager.create({ kind: 'group', terms: ['alcohol', '알 콜'] }, 'a')).rejects.toThrow(ConflictError);
});
it('수정: 자기 자신과는 겹침으로 치지 않는다', async () => {
  const existing = entry({ id: 'e0', kind: 'one_way', sourceTerm: '쌍테', sourceNorm: '쌍테', terms: ['테이프'] });
  repo.findById.mockResolvedValue(existing);
  repo.list.mockResolvedValue([existing]);
  repo.update.mockResolvedValue({ ...existing, terms: ['쌍꺼풀 테이프'] });
  await manager.update('e0', { kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'] }, 'admin-2');
  expect(repo.update).toHaveBeenCalledWith('e0', expect.objectContaining({ terms: ['쌍꺼풀 테이프'], updatedBy: 'admin-2' }));
  expect(dictionary.load).toHaveBeenCalledTimes(1);
});
it('수정: 없는 id 는 NotFoundError, 종류를 바꾸면 BadRequestError', async () => {
  repo.findById.mockResolvedValueOnce(undefined);
  await expect(manager.update('x', { kind: 'group', terms: ['가나', '다라'] }, 'a')).rejects.toThrow(NotFoundError);
  repo.findById.mockResolvedValueOnce(entry({ id: 'e0', kind: 'one_way' }));
  await expect(manager.update('e0', { kind: 'group', terms: ['가나', '다라'] }, 'a')).rejects.toThrow(BadRequestError);
});
it('삭제: 없는 id 는 NotFoundError, 지우면 메모리 사전을 다시 읽는다', async () => {
  repo.remove.mockResolvedValueOnce(false);
  await expect(manager.remove('x')).rejects.toThrow(NotFoundError);
  repo.remove.mockResolvedValueOnce(true);
  await manager.remove('e0');
  expect(dictionary.load).toHaveBeenCalledTimes(1);
});
it('입력이 틀리면 저장소를 부르기 전에 BadRequestError', async () => {
  await expect(manager.create({ kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍 테'] }, 'a')).rejects.toThrow(BadRequestError);
  expect(repo.list).not.toHaveBeenCalled();
});
```

겹침 검사는 `repo.list()`(상태 전부)를 읽어 메모리에서 견준다 — 표가 작다. 한쪽 방향의 겹침은 DB 의 부분 유니크 인덱스가 한 번 더 막는다(동시 등록).

- [ ] **Step 2: 실패 확인**

Run: `npx jest apps/search/src/dictionary/search-dictionary.manager.spec.ts`
Expected: FAIL — 모듈을 찾지 못한다.

- [ ] **Step 3: 구현** — 저장소 메서드, Manager, Reader(`list`), Service, DTO, 컨트롤러, 모듈 등록(controllers 에 `AdminDictionaryController`, providers 에 넷), 권한 카탈로그 한 줄(`analytics.keyword.write` 바로 아래)과 카탈로그 스펙의 첫 부여 표에 `'analytics.dictionary.write': ['admin']`.

- [ ] **Step 4: 통과 확인**

Run: `npx jest apps/search libs/authorization scripts/security`
Expected: PASS — `route-classification.spec.ts`·`permission-dependencies.spec.ts`·`permission-catalog.spec.ts` 포함. 권한 키 목록을 박아 둔 다른 스펙이 빨개지면 그 목록에 새 키를 더한다.

- [ ] **Step 5: 게이트와 커밋**

Run: `npm run type-check` → 에러 0.
```bash
git add apps/search libs/authorization
git commit -m "[search] 관리자가 검색 사전을 보고 등록·수정·삭제하는 경로를 둔다"
```

---

### Task 5: 등록 전 미리보기

**Files:**
- Modify: `apps/search/src/product-index.service.ts`, `apps/search/src/product-index.service.spec.ts`, `apps/search/src/dictionary/search-dictionary.reader.ts`, `search-dictionary-admin.service.ts`, `admin-dictionary.controller.ts`, `apps/search/src/dto/admin-dictionary.dto.ts`

**Interfaces:**
- Produces:
  - `ProductIndexService.previewTerms(terms: string[]): Promise<Array<{ term: string; count: number; names: string[] }>>`
    - 낱말마다 **그 말 하나만**을 대안으로 한 확실한 결과 절(`buildConfidentQuery([term], …, 1, …)`)로 찾는다. 사전으로 풀지 않고 고쳐 찾지 않는다 — 사전이 푼 「찾을 말」은 실제 검색에서도 다시 풀리지 않는다. 띄어 읽기(`spacingVariant`)도 하지 않는다.
    - 필터는 조건 없는 비회원 검색과 같다(`buildFilterClauses` 에 `q` 만 든 질의). 손님이 보게 될 건수여야 한다.
    - 관련도순 상위 `PREVIEW_SAMPLE_SIZE = 5` 개의 상품명, `count` 는 `RESULT_WINDOW_LIMIT` 로 자른 건수.
    - 낱말들은 `msearch` 한 번이나 `Promise.all` 로 — 낱말은 최대 7개다.
    - 통계(`search_query_events`)에 남기지 않는다. 이 메서드는 `SearchService` 의 기록 경로를 거치지 않는다.
  - `SearchDictionaryReader.preview(terms: string[])` → 위 호출. 빈 문자열은 걸러 내고, 걸러 낸 뒤 0개면 `BadRequestError`.
  - 라우트 `GET search/admin/dictionary/preview?terms=쌍테&terms=쌍꺼풀 테이프` — `analytics.report.read`. `PreviewDictionaryQueryDto.terms`: `@Transform` 으로 한 개일 때도 배열로, `@IsArray @ArrayMinSize(1) @ArrayMaxSize(7) @IsString({ each: true }) @MaxLength(50, { each: true })`. 응답 `DictionaryPreviewRowDto[]`(`term`, `count`, `names`). `:id` 라우트보다 위에 선언한다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`product-index.service.spec.ts`, 그 파일의 기존 목 클라이언트를 쓴다)

```ts
describe('previewTerms', () => {
  it('낱말마다 건수와 상품명 다섯 개까지를 돌려준다', async () => {
    // 목: 「쌍테」→ hits 0, 「쌍꺼풀 테이프」→ total 12, 이름 6개
    expect(await service.previewTerms(['쌍테', '쌍꺼풀 테이프'])).toEqual([
      { term: '쌍테', count: 0, names: [] },
      { term: '쌍꺼풀 테이프', count: 12, names: ['이름1', '이름2', '이름3', '이름4', '이름5'] },
    ]);
  });
  it('사전으로 풀지 않는다', async () => {
    searchDictionaryService.expand.mockReturnValue(['알콜', '에탄올']);
    await service.previewTerms(['알콜']);
    expect(searchDictionaryService.expand).not.toHaveBeenCalled();
  });
  it('검색 기록을 남기지 않는다', async () => {
    await service.previewTerms(['알콜']);
    // 이 스펙 파일이 쓰는 기록 목(있다면)이 불리지 않았음을 단언한다. ProductIndexService 가 기록을
    // 직접 하지 않는 구조면, 색인(products index) 밖의 인덱스로 나간 호출이 없음을 단언한다.
  });
});
```

- [ ] **Step 2: 실패 확인**

Run: `npx jest apps/search/src/product-index.service.spec.ts -t previewTerms`
Expected: FAIL — `previewTerms` 가 없다.

- [ ] **Step 3: 구현** — `searchConfident` 에서 「대안 목록 → 확실한 절」을 만드는 부분을 private 메서드로 떼어 `searchConfident` 와 `previewTerms` 가 함께 쓴다(대안을 구하는 `alternativesOf` 는 `searchConfident` 쪽에만 남는다). Reader·Service·컨트롤러·DTO 를 잇는다.

- [ ] **Step 4: 통과 확인**

Run: `npx jest apps/search scripts/security && npm run type-check`
Expected: PASS, 에러 0.

- [ ] **Step 5: 커밋**

```bash
git add apps/search
git commit -m "[search] 사전에 등록하기 전에 그 말로 몇 건이 어떤 상품으로 나오는지 보여 준다"
```

---

### Task 6: 로컬 사본으로 판정

코드 변경 없음(평가셋 한 줄만 커밋). 로컬 OpenSearch 의 라이브 색인 사본 `search_products_v2` 와 `search:eval` 을 쓴다. 다시 복사하지 않는다.

**Files:**
- Modify: `apps/search/test/eval-keywords.json` (`cases` 에 「쌍테」)
- 로컬 전용(gitignore): `apps/search/eval-out/smoke-server.ts` — `.claude/worktrees/search-quality/apps/search/eval-out/` 에서 이 워크트리로 복사해 고친다

- [ ] **Step 1: 기준선** — 워크트리 `.claude/worktrees/search-category-shortcut`(develop 의 #1750 과 같은 코드)에서 연습용 서버를 띄워 뽑는다. 거기에 `eval-out/smoke-server.ts` 가 없으면 `search-quality` 워크트리 것을 복사해 `CategoryNameIndexService` 인자를 맞춘다.

```bash
OPENSEARCH_NODE=http://localhost:9200 SEARCH_PRODUCTS_INDEX=search_products_v2 \
  npx ts-node -T -r tsconfig-paths/register apps/search/eval-out/smoke-server.ts   # 3061
npm run search:eval -- --base-url=http://localhost:3061 --out=<이 워크트리>/apps/search/eval-out/dict-before.json
```

- [ ] **Step 2: 이 브랜치의 연습용 서버** — `smoke-server.ts` 에서 `SearchDictionaryService` 를 가짜 저장소로 만든다: `findActive` 가 Task 1 이관 마이그의 11묶음(`kind: 'group'`)을 돌려준다. 서버를 띄우기 전에 `await dictionary.load()` 를 부른다. (`nest start search` 는 워크트리에서 nestjs-cls 가 두 벌 로드돼 죽는다 — 쓰지 않는다.)

- [ ] **Step 3: 전후 비교**

```bash
npm run search:eval -- --base-url=http://localhost:3061 --out=apps/search/eval-out/dict-after.json
npm run search:eval -- --compare apps/search/eval-out/dict-before.json apps/search/eval-out/dict-after.json
```
Expected: `regression`·`target`·`cases` 전부 차이 0 — 출처만 바뀌었고 11줄은 같다. 차이가 있으면 이관 마이그의 낱말과 옛 상수를 한 줄씩 견준다.

- [ ] **Step 4: 「쌍테」** — 가짜 저장소에 `{ kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'] }` 를 더해 다시 띄우고 `curl 'http://localhost:3061/search/products?q=쌍테&track=false'`.
Expected: 0건이 아니고 상위가 쌍꺼풀 테이프 상품, `correctedQuery` 없음(고쳐 찾은 것이 아니다), `keywordMatchCount` = `pagination.total`. 「찾을 말」이 「쌍꺼풀 테이프」로 맞는지는 이 결과를 보고 정한다 — 상품명이 「쌍커풀」로 적혀 있으면 찾을 말을 둘로 둔다. 확인한 상품 id 로 `eval-keywords.json` 의 `cases` 에 「쌍테」 한 줄을 더한다(사전 항목이 있어야 통과한다는 것을 그 줄의 설명 칸에 적는다 — 기존 `cases` 줄의 모양을 따른다).

- [ ] **Step 5: 커밋**

```bash
git add apps/search/test/eval-keywords.json
git commit -m "[search] 검색 평가셋에 사전으로 풀리는 「쌍테」를 더한다"
```

---

### Task 7: admin-web — API·훅·폼 규칙

**Files:**
- Modify: `apps/admin-web/src/lib/api/domains/search/index.ts`, `apps/admin-web/src/lib/services/search/queries.ts`, `apps/admin-web/src/lib/services/search/query-keys.ts`
- Create: `apps/admin-web/src/features/keyword-ops/dictionary/entry-form.ts`
- Test: `apps/admin-web/src/features/keyword-ops/dictionary/entry-form.spec.ts`

**Interfaces:**
- Consumes: Task 4·5 의 라우트
- Produces:
  - 타입 `DictionaryEntryKind = 'one_way' | 'group'`, `DictionaryEntry`(`DictionaryEntryDto` 와 같은 칸), `DictionaryEntryInput = { kind; sourceTerm?: string | null; terms: string[]; memo?: string | null }`, `DictionaryPreviewRow = { term: string; count: number; names: string[] }`
  - `searchAdminApi.listDictionary(status?)`, `.previewDictionary(terms: string[])`, `.createDictionaryEntry(input)`, `.updateDictionaryEntry(id, input)`, `.deleteDictionaryEntry(id)`
  - 쿼리 키 `searchQueryKeys.dictionary()`, `.dictionaryPreview(terms)`
  - 훅 `useDictionaryEntries()`, `useDictionaryPreview(terms: string[], enabled: boolean)`, `useCreateDictionaryEntry()`, `useUpdateDictionaryEntry()`, `useDeleteDictionaryEntry()` — 뮤테이션 셋은 성공하면 `searchQueryKeys.dictionary()` 를 무효화하고 각각 `.permission = ['analytics.dictionary.write'] as const satisfies PermissionRequirement`
  - `entry-form.ts`:
    - `type EntryFormValue = { kind: DictionaryEntryKind; sourceTerm: string; termsText: string; memo: string }`
    - `emptyEntryForm(prefill?: { sourceTerm?: string; term?: string }): EntryFormValue` — 기본 `kind: 'one_way'`
    - `formFromEntry(entry: DictionaryEntry): EntryFormValue` — `termsText` 는 `', '` 로 이은 것
    - `parseTerms(termsText: string): string[]` — 쉼표·줄바꿈으로 나누고 앞뒤 공백 제거, 빈 것 제거
    - `toEntryInput(form: EntryFormValue): DictionaryEntryInput` — `group` 이면 `sourceTerm` 을 싣지 않는다. 빈 메모는 `null`
    - `entryFormError(form: EntryFormValue): string | null` — 서버 규칙의 앞단(같은 숫자: 낱말 2~50자, 한쪽 방향 찾을 말 1~5개, 묶음 2~6개, 자기 자신으로 풀기 금지). 문구는 한 줄.
    - `previewTermsOf(form: EntryFormValue): string[]` — 한쪽 방향이면 `[sourceTerm, ...terms]`, 묶음이면 `terms`. 오류가 있는 폼이면 `[]`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('쉼표와 줄바꿈으로 나눈다', () => {
  expect(parseTerms(' 알콜, 알코올\n에탄올 ,, ')).toEqual(['알콜', '알코올', '에탄올']);
});
it('한쪽 방향 폼을 요청 본문으로', () => {
  expect(toEntryInput({ kind: 'one_way', sourceTerm: ' 쌍테 ', termsText: '쌍꺼풀 테이프', memo: '' }))
    .toEqual({ kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'], memo: null });
});
it('묶음은 손님 말을 싣지 않는다', () => {
  expect(toEntryInput({ kind: 'group', sourceTerm: '남은 값', termsText: '브러시, 브러쉬', memo: '메모' }))
    .toEqual({ kind: 'group', terms: ['브러시', '브러쉬'], memo: '메모' });
});
it.each([
  [{ kind: 'one_way', sourceTerm: '', termsText: '테이프', memo: '' }],
  [{ kind: 'one_way', sourceTerm: '쌍테', termsText: '', memo: '' }],
  [{ kind: 'one_way', sourceTerm: '쌍테', termsText: '쌍 테', memo: '' }],
  [{ kind: 'one_way', sourceTerm: '젤', termsText: '젤네일', memo: '' }],
  [{ kind: 'group', sourceTerm: '', termsText: '브러시', memo: '' }],
  [{ kind: 'group', sourceTerm: '', termsText: 'a1,b1,c1,d1,e1,f1,g1', memo: '' }],
] as const)('틀린 폼은 오류 문구가 있다: %o', (form) => {
  expect(entryFormError(form)).toEqual(expect.any(String));
});
it('맞는 폼은 오류가 없고 미리볼 말을 낸다', () => {
  const form = { kind: 'one_way', sourceTerm: '쌍테', termsText: '쌍꺼풀 테이프, 쌍커풀 테이프', memo: '' } as const;
  expect(entryFormError(form)).toBeNull();
  expect(previewTermsOf(form)).toEqual(['쌍테', '쌍꺼풀 테이프', '쌍커풀 테이프']);
});
it('틀린 폼은 미리볼 말이 없다', () => {
  expect(previewTermsOf({ kind: 'one_way', sourceTerm: '', termsText: '테이프', memo: '' })).toEqual([]);
});
it('0건 상세에서 넘어온 값으로 폼을 채운다', () => {
  expect(emptyEntryForm({ sourceTerm: '테잎', term: '테이프' }))
    .toEqual({ kind: 'one_way', sourceTerm: '테잎', termsText: '테이프', memo: '' });
});
```

- [ ] **Step 2: 실패 확인**

Run: `npm run test:admin-web -- entry-form`
Expected: FAIL — 모듈을 찾지 못한다.

- [ ] **Step 3: 구현** — `entry-form.ts`, API 다섯, 쿼리 키 둘, 훅 다섯. `useDictionaryPreview` 는 `enabled && terms.length > 0` 일 때만 조회하고 쿼리 키에 `terms` 배열을 그대로 넣는다(`undefined` 가 키에 들어가지 않게 한다).

- [ ] **Step 4: 통과 확인**

Run: `npm run test:admin-web -- entry-form mutation-guard && (cd apps/admin-web && npx tsc --noEmit)`
Expected: PASS, 에러 0. (CI 는 admin-web tsc 를 돌리지 않는다 — 여기서 직접 본다.)

- [ ] **Step 5: 커밋**

```bash
git add apps/admin-web/src/lib apps/admin-web/src/features/keyword-ops/dictionary
git commit -m "[admin-web] 검색 사전 API 와 등록 폼의 입력 규칙을 둔다"
```

---

### Task 8: admin-web — 사전 탭과 「사전에 등록」

**Files:**
- Create: `apps/admin-web/src/features/keyword-ops/components/DictionaryPanel.tsx`
- Modify: `apps/admin-web/src/features/statistics/template/keywords.tsx`

**Interfaces:**
- Consumes: Task 7 의 훅·`entry-form.ts`
- Produces: `DictionaryPanel({ prefill, onPrefillUsed }: { prefill: { sourceTerm: string; term?: string } | null; onPrefillUsed: () => void })`

- [ ] **Step 1: `DictionaryPanel` 을 쓴다** — 이 화면의 부품과 말투(`ChartCard`, `ZeroHitTable` 의 표·버튼 모양)를 따른다.

- 목록: 표 한 장. 열은 「손님 말」·「찾을 말」·「메모」·「수정일」·동작. 묶음은 「손님 말」 칸 없이 낱말을 ` = ` 로 이어 「찾을 말」 칸에 쓴다(`알콜 = 알코올 = 에탄올`). 한쪽 방향은 `쌍테` | `쌍꺼풀 테이프`. 상태가 `active` 인 행만 보인다. 0행이면 표 대신 「등록된 항목이 없습니다」 한 줄.
- 폼(목록 위, 한 장): 종류 고르기(「한쪽 방향」·「같은 말 묶음」), 손님 말(한쪽 방향일 때만), 찾을 말(쉼표로 여러 개), 메모, 「등록」/「수정」·「취소」. 행의 「수정」을 누르면 `formFromEntry` 로 폼을 채운다 — 수정 중에는 종류를 바꿀 수 없다.
- 미리보기(폼 바로 아래): `previewTermsOf(form)` 를 400ms 늦춰 `useDictionaryPreview` 에 준다. 낱말마다 한 줄 — `쌍꺼풀 테이프 12건 · 이름1, 이름2, …`. 0건인 줄은 건수를 붉은 글씨로. 설명 문구는 없다.
- `entryFormError(form)` 이 있으면 그 한 줄을 폼 아래에 보이고 「등록」을 막는다. 서버의 400·409 문구는 이 화면이 뮤테이션 오류를 보이는 기존 방식(같은 파일 `KeywordIssueEditor` 가 쓰는 것)으로 보인다.
- 쓰기 동작은 `<PermissionReadOnly run={useCreateDictionaryEntry}>` 로 폼을 감싸고, 행의 「수정」·「삭제」는 `<Can run={useUpdateDictionaryEntry}>`·`<Can run={useDeleteDictionaryEntry}>` 로 감싼다. 삭제는 한 번 더 묻는다 — 브라우저 `confirm` 이 아니라 이 앱의 확인 창 부품을 쓴다.
- `prefill` 이 들어오면 `emptyEntryForm(prefill)` 로 폼을 채우고 `onPrefillUsed()` 를 부른다.

- [ ] **Step 2: `keywords.tsx` 에 탭을 더한다**

- `const [tab, setTab] = useState<'keywords' | 'dictionary'>('keywords')` 와 `const [dictionaryPrefill, setDictionaryPrefill] = useState<{ sourceTerm: string; term?: string } | null>(null)`.
- `StatisticsShell` 안 맨 위에 「검색어」·「사전」 두 버튼(이 화면의 `StatusFilterChips` 와 같은 칩 모양). 「사전」이면 기존 내용 대신 `<DictionaryPanel prefill={dictionaryPrefill} onPrefillUsed={() => setDictionaryPrefill(null)} />` 만 그린다. 기간 고르기 등 셸의 나머지는 그대로 둔다.
- `KeywordDetailPanel` 에 `onRegister: (prefill: { sourceTerm: string; term?: string }) => void` 를 더하고, 상세에 「사전에 등록」 버튼을 `<Can run={useCreateDictionaryEntry}>` 로 감싸 둔다. 누르면 `{ sourceTerm: detail.keyword, term: detail.correctedQuery ?? undefined }` 를 올려 보내고, 템플릿은 `setDictionaryPrefill(…)` + `setTab('dictionary')`.

- [ ] **Step 3: 게이트**

Run: `npm run test:admin-web && (cd apps/admin-web && npx tsc --noEmit)`
Expected: PASS(`mutation-guard.gate.spec.ts`·`screen-access.gate.spec.ts`·`pii-screens.gate.spec.ts` 포함), tsc 에러 0.

- [ ] **Step 4: 화면 확인** — 로컬 스택이 떠 있으면 `/statistics/keywords` → 「사전」: 11묶음이 보이는지, 「쌍테 → 쌍꺼풀 테이프」를 치면 미리보기가 뜨는지, 등록 뒤 1분 안에 스토어프론트 검색 「쌍테」가 결과를 내는지, 0건 검색어 상세의 「사전에 등록」이 폼을 채우는지. 브라우저 로그인은 사용자가 직접 한다 — 스택을 못 띄우면 이 단계를 「눈 확인 안 함」으로 PR 본문에 적는다.

- [ ] **Step 5: 커밋**

```bash
git add apps/admin-web/src/features
git commit -m "[admin-web] 검색 키워드 화면에 사전 탭을 두고 0건 검색어에서 바로 등록하게 한다"
```

---

### Task 9: 전체 게이트와 PR

- [ ] **Step 1: 전체 게이트** (로컬 E2E 스택이 꺼져 있을 때)

Run: `npm run type-check && npx jest --maxWorkers=2`
Expected: 에러 0, 실패 0.

- [ ] **Step 2: PR** — 본문에 적을 것:
  - 배포: **`npm run db:migrate -- --stage live --deployment lcnine-services --yes` → Search 배포 → AdminWeb 배포.** 마이그 둘(표, 11줄 이관)은 추가뿐이다. 마이그 없이 Search 가 먼저 뜨면 사전 읽기가 실패해 빈 사전으로 검색한다(죽지는 않고 「알콜」류가 좁아진다) — 순서를 지킨다.
  - 새 권한 `analytics.dictionary.write` 는 다음 부팅에 `admin` 역할이 받는다. 라이브 역할에 직접 준 권한 구성이면 관리자 화면에서 따로 준다.
  - 배포 뒤 볼 것: 사전 탭에 11묶음, 「알콜」 검색이 배포 전과 같은 결과, 「쌍테」 등록 뒤 1분 안에 결과.
  - 하지 않은 것: AI 후보·후보 올리기·승인·거절(뒤 PR), SEO 키워드 칸 정리(미정).
  - Task 8 Step 4 의 눈 확인 여부.

---

## 설계와 달라진 것 · 미룬 것

- §4.3 의 「후보 승인·거절」·「AI 후보」는 이 PR 에 없다(사용자 결정). §8 의 2번 묶음에서 「AI 후보 도구」가 떨어져 나간다.
- §4.3 은 「fallback 의 `nori_search_synonym` 사용을 걷어 낸다」고 했는데, 그 사용은 첫 PR(#1746)에서 이미 없어졌다. 이번에는 남은 정의(설정의 필터·분석기)와 상수를 지운다.
- §4.3 의 「사전으로 풀린 검색은 푼 뒤 건수로 남긴다」도 첫 PR 이 이미 그렇게 만들었다(사전으로 푼 말은 확실한 결과의 대안이다). 이 PR 은 그 동작을 바꾸지 않는다.
- 권한 키는 `search.*` 가 아니라 `analytics.dictionary.write` 다(영역 목록에 `search` 가 없다).
- 사전 항목의 변경 이력 표는 두지 않는다. 행에 마지막으로 고친 사람·시각만 남는다.

## 실행하며 달라진 것 (2026-12-09)

- **한 낱말은 한 항목의 «키»로만 쓴다.** 키는 한쪽 방향 항목의 손님 말과 묶음의 모든 낱말이다(찾을 말은 키가 아니다). 겹치면 409. Task 4 의 「같은 손님 말」·「같은 묶음」 검사를 이 규칙이 대신한다 — 묶음에 든 말을 손님 말로 또 등록하면 대안 상한에 걸려 어느 쪽이 잘리는지가 행 순서에 달렸기 때문이다. 사용 중인 행은 만든 순서로 읽는다.
- **낱말은 원문 50자까지, 쉼표·줄바꿈 금지.** 서버 DTO·입력 규칙·화면 폼이 같은 기준이다. 메모는 500자.
- **미리보기가 실패하면 한 줄로 알린다**(「미리보기를 불러오지 못했습니다」). 등록은 막지 않는다.
- **Task 6 의 「쌍테」 평가 케이스는 넣지 않았다.** 로컬의 라이브 색인 사본에 쌍꺼풀·쌍커풀 상품이 없어 어떤 찾을 말로도 0건이다 — 사전이 아니라 소싱 문제다. 사전 경로는 대역 항목으로 확인했고(확실한 결과로 잡히고 「고쳐 찾음」 안내 없음), 11묶음의 전후 차이는 평가 146행에서 0이었다.
- 동시에 같은 낱말을 등록하는 경합은 409 가 아니라 500 일 수 있다(한쪽 방향은 DB 인덱스가 막고, 묶음은 못 막는다). 쓰기 직후 다른 읽기가 진행 중이면 그 태스크의 반영이 최대 60초 늦을 수 있다. 둘 다 미뤘다.
- Task 8 Step 4(화면 눈 확인)는 하지 않았다.
