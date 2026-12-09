# 검색 뒤 행동 기록 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 검색마다 「누가(익명 방문) 무슨 말로 찾아 몇 건을 봤고 무엇을 눌렀는지」를 남겨, 뒤 PR 의 사전 후보 뽑기와 「결과가 적을 때 손님이 떠나는가」 판단의 재료를 쌓는다.

**Architecture:** 스토어프론트 미들웨어가 30분짜리 익명 방문 값을 자사 쿠키에 두고 요청 헤더로 서버 컴포넌트에 넘긴다. 검색 앱은 방문 값과 정규화한 검색어로 검색 식별값을 «계산»해(저장 상태 없음) 응답으로 돌려주고 검색 기록에 함께 적는다. 누름은 브라우저 → 스토어프론트 라우트 핸들러 → 검색 앱의 공개 라우트 순으로 가서 검색 저장소의 새 인덱스에 쌓인다.

**Tech Stack:** NestJS(Fastify) · OpenSearch · Next.js(스토어프론트, 미들웨어·라우트 핸들러) · Jest · Vitest

**Spec:** `docs/superpowers/specs/2026-12-08-search-quality-design.md` §4.4 (§0·§7·§9, `2026-12-08-search-category-shortcut-design.md`, `docs/superpowers/plans/2026-12-09-search-dictionary.md` 의 「실행하며 달라진 것」을 함께 읽는다)

## 이 PR 의 범위 (사용자 결정 2026-12-09)

- **넣는다:** 익명 방문 값(쿠키), 검색 식별값, 검색 기록의 새 칸 넷, 누름 기록(새 인덱스·공개 라우트), 스토어프론트의 누름 전송.
- **뺀다(뒤 PR 「후보 뽑기 + 후보 화면」):** `@CronOnce` 후보 뽑기, 관리자 사전 탭의 후보 목록·승인·거절, 사전 규칙 변경. 기록이 쌓인 뒤 출발값(2분 안·2번 이상)을 보고 따로 계획한다.
- **건드리지 않는다:** 관리자 화면, 검색 DB(Postgres), 사전 코드, AI 후보 스킬, 개인정보처리방침 화면(고지 영향 없음 — 사용자 판단).
- **누름으로 치는 것(사용자 확정):** 결과 카드에서 상품 상세로 들어감 `detail`, 카드에서 찜을 켬 `wish`, 카드에서 장바구니에 담음 `cart`.
- **검색 식별값의 단위(사용자 확정):** 「방문 값 + 정규화한 검색어」에 하나. 2페이지·정렬·필터 재조회는 같은 값이다.

### 설계와 달라지는 것

- §4.4 의 「비슷한 상품 건수」와 누름의 「비슷한 상품 구획」은 남기지 않는다 — 그 구획이 §0 에서 빠졌다. 구획 값은 `main`(본 목록)·`pinned`(끼워 넣은 자사 상품) 둘이다.
- §4.4 의 「확실한 결과 건수」는 `shown_count`(손님이 본 건수 = `pagination.total`)로 남긴다. 지금 있는 `result_count` 는 오타를 고쳐 찾으면 0 이라 「몇 건을 봤나」를 말해 주지 못한다.
- 1페이지에서 정렬·필터만 바꾼 재조회도 지금처럼 검색 기록 한 줄이 더 남는다(인기 검색어 셈을 바꾸지 않는다). 재검색으로 세지 않는 것은 읽는 쪽이 `search_id` 로 묶어서 한다.
- 이 PR 에는 마이그가 없다. `cron_runs` 표와 `CronOnceModule` 은 뒤 PR 의 일이다(아래 「뒤 PR 로 넘기는 것」).

## Global Constraints

- 공개 레포다. 방문 값·누름 기록에 계정·연락처·IP·User-Agent 를 싣지 않는다. 방문 값은 무작위 UUID 이고 로그인 상태와 잇지 않는다.
- 방문 값은 30분(`1800`초) 움직임이 없으면 새 값이 된다. 검색 통계에만 쓴다.
- 크롤러는 지금 검색 기록과 같은 기준으로 뺀다: `x-crawler: 1` 헤더 또는 UA 가 `/bot|crawl|spider|slurp|bingpreview/i`. 크롤러에게는 쿠키를 심지 않고(CDN 캐시를 깨지 않는다) 방문 값도 보내지 않는다.
- 기록 실패는 검색·화면에 영향을 주지 않는다. 기록 경로의 어떤 실패도 검색 응답·페이지 이동·찜·장바구니를 막거나 늦추지 않는다.
- 새 라우트는 `@Public`. 컨트롤러에 try/catch 없음. 층 규칙: Controller → Service → Repository.
- 검색 저장소 매핑은 추가만 한다(`putMapping`). 재색인이 필요한 변경 금지.
- 옛 스토어프론트가 새 검색 앱과 그대로 돌아야 한다: 새 요청 값(`visitId`)은 선택이고 응답에는 필드가 늘 뿐이다. 배포 순서 **Search → Storefront**, 마이그 없음.
- 스펙에서 `dotenv.config()` 금지. 검색 저장소를 요구하는 스펙은 만들지 않는다(저장소는 얇게 두고 가짜로 판정).
- 커밋 메시지는 `[search] …`·`[storefront] …` 꼴의 한국어 한 문장. 서비스·테넌트 값은 적지 않는다.
- 워크트리 `.claude/worktrees/search-behavior-log`, 브랜치 `feat/search-behavior-log`. 전체 `npx jest` 는 `--maxWorkers=2`, 로컬 E2E 스택이 떠 있으면 전체 jest·type-check 를 돌리지 않는다.

### 판정 명령

| 트리 | 명령 | 기준 |
|---|---|---|
| 검색 앱 | `npx jest apps/search --maxWorkers=2` | 실패 0 |
| 루트 | `npm run type-check` · `npx jest scripts/security --maxWorkers=2`(라우트 권한 선언 게이트 `route-classification.spec.ts`) | 에러·실패 0 |
| 스토어프론트 | `cd web/almondyoung-storefront && npm test` | 실패 0 |
| 스토어프론트 타입 | `cd web/almondyoung-storefront && npx tsc --noEmit` | **기준선보다 늘지 않고**, 건드린 파일의 에러 0 |

스토어프론트는 루트 게이트 밖이고 CI 도 없다 — 위 두 줄이 유일한 방어선이다. 워크트리에는 스토어프론트 `node_modules` 가 없으니 Task 4 의 첫 걸음에서 링크를 걸고 `tsc` 기준선(에러 줄 수)을 먼저 적어 둔다. `yarn.lock` 이 바뀌면 커밋하지 말고 되돌린다(의존성은 더하지 않는다).

## Review Focus

1. **방문 값이 없거나 망가진 요청** — 옛 스토어프론트, 쿠키를 막은 브라우저, `visitId=abc` 같은 값. 검색은 평소대로 200 이고 `searchId` 만 없어야 한다. 400 이 되면 옛 스토어프론트의 검색이 죽는다. → Task 2
2. **누름 저장 실패(검색 저장소 먹통·인덱스 준비 실패)** — 라우트는 그래도 204 이고 스토어프론트의 이동·찜·담기는 그대로여야 한다. → Task 3, Task 6
3. **공개 라우트에 들어오는 쓰레기 본문** — 긴 문자열, 음수 순번, 모르는 종류, 없는 검색 식별값. 형식이 틀리면 400 으로 버리고, 형식은 맞지만 없는 식별값은 받아 둔다(읽는 쪽이 검색 기록과 짝이 맞는 것만 쓴다). → Task 3
4. **크롤러·프리페치** — 크롤러 요청에 쿠키가 실리면 CDN 캐시가 깨지고, 크롤러의 방문 값이 기록에 섞인다. 크롤러에게는 쿠키도 `visitId` 도 없어야 한다. → Task 4, Task 5
5. **`searchId` 가 없는 화면의 누름** — 검색 앱이 아직 옛 판이거나 검색이 실패해 `searchId` 가 없을 때 카드를 눌러도 전송을 시도하지 않고 오류도 없어야 한다. → Task 6

---

## File Structure

검색 앱(`apps/search/src`):

| 파일 | 책임 |
|---|---|
| `behavior/search-identity.ts` (신규) | 순수 함수: 방문 값 판정, 검색 식별값 계산 |
| `behavior/search-click.repository.ts` (신규) | 누름 인덱스 준비·쓰기 |
| `behavior/search-click.service.ts` (신규) | 누름 기록의 포트. 실패를 삼킨다 |
| `behavior/search-click.controller.ts` (신규) | `POST search/products/clicks` |
| `dto/search-click.dto.ts` (신규) | 누름 본문 |
| `types/click-event-document.type.ts` (신규) | 누름 인덱스 이름·매핑·문서 타입 |
| `types/query-keyword-document.type.ts` (수정) | 검색 기록의 새 칸 넷과 추가 매핑 |
| `dto/product-search-query.dto.ts` · `dto/product-search-response.dto.ts` (수정) | `visitId` / `searchId`·`dictionaryApplied` |
| `product-index.service.ts` (수정) | `dictionaryApplied` 를 응답에 |
| `search.service.ts` · `search-keyword.service.ts` · `search-keyword.repository.ts` · `opensearch-keyword.repository.ts` (수정) | 식별값 계산, 새 칸 기록 |
| `opensearch.service.ts` · `search.module.ts` (수정) | 누름 인덱스 이름, 배선 |

스토어프론트(`web/almondyoung-storefront/src`):

| 파일 | 책임 |
|---|---|
| `lib/search-visit.ts` (신규) | 쿠키·헤더 이름, 방문 값 판정, 크롤러 UA 판정(순수) |
| `middleware.ts` (수정) | 방문 값 쿠키 굴리기, 요청 헤더로 넘기기 |
| `lib/api/pim/search.ts` · `lib/types/dto/search.ts` (수정) | `visitId` 전달, `searchId` 타입 |
| `domains/search/data/search-results.ts` (수정) | 방문 값 읽어 넘기기, `searchId`·`pinnedHandles` 돌려주기 |
| `domains/search/utils/search-click.ts` (신규) | 누름 본문 만들기(순수)·보내기 |
| `app/api/search/click/route.ts` (신규) | 브라우저의 누름을 검색 앱으로 넘김 |
| `domains/search/templates/results.tsx` (수정) | 카드 누름에 전송 물리기 |
| `domains/products/components/product-card/index.tsx` · `product-quick-actions/index.tsx` (수정) | 찜·담기 성공을 위로 알리는 선택 prop |

---

### Task 1: 방문 값 판정과 검색 식별값 (검색 앱, 순수 함수)

**Files:**
- Create: `apps/search/src/behavior/search-identity.ts`
- Test: `apps/search/src/behavior/search-identity.spec.ts`

**Interfaces:**
- Produces:
  - `parseVisitId(raw: unknown): string | undefined` — 소문자로 만든 UUID(8-4-4-4-12 hex)면 그 값, 아니면 `undefined`.
  - `deriveSearchId(visitId: string, keywordNorm: string): string` — `sha256(visitId + '\n' + keywordNorm)` 의 hex 앞 32자.
  - `SEARCH_ID_PATTERN = /^[0-9a-f]{32}$/`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
import { SEARCH_ID_PATTERN, deriveSearchId, parseVisitId } from './search-identity';

const VISIT = '3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90';

describe('parseVisitId', () => {
  it('UUID 는 소문자로 돌려준다', () => {
    expect(parseVisitId(VISIT.toUpperCase())).toBe(VISIT);
  });
  it.each([undefined, null, '', 'abc', 123, ['a'], `${VISIT}x`, ' '.repeat(36)])('UUID 가 아니면 undefined: %p', (raw) => {
    expect(parseVisitId(raw)).toBeUndefined();
  });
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
    expect(deriveSearchId(VISIT, '테이프')).not.toBe(
      deriveSearchId('00000000-0000-4000-8000-000000000000', '테이프'),
    );
  });
  it('방문 값과 검색어의 경계가 섞이지 않는다', () => {
    expect(deriveSearchId(VISIT, 'a\nb')).not.toBe(deriveSearchId(`${VISIT}\na`, 'b'));
  });
});
```

마지막 케이스는 두 번째 인자가 UUID 가 아니어도 함수가 던지지 않음을 함께 본다(검증은 `parseVisitId` 의 일).

- [ ] **Step 2:** `npx jest apps/search/src/behavior/search-identity.spec.ts` → 모듈 없음으로 실패.
- [ ] **Step 3:** 위 시그니처대로 구현한다. `node:crypto` 의 `createHash`. 경계 케이스가 통과하도록 `visitId` 길이를 앞에 붙이는 식(`${visitId.length}:${visitId}\n${keywordNorm}`)으로 섞는다.
- [ ] **Step 4:** 같은 명령 → 통과.
- [ ] **Step 5:** 커밋 `[search] 익명 방문 값과 검색어로 검색 식별값을 계산한다`

---

### Task 2: 검색 응답의 `searchId`·`dictionaryApplied` 와 검색 기록의 새 칸

**Files:**
- Modify: `apps/search/src/dto/product-search-query.dto.ts`, `dto/product-search-response.dto.ts`, `product-index.service.ts`(`searchProducts` 의 return), `search.service.ts`, `search-keyword.service.ts`, `search-keyword.repository.ts`, `opensearch-keyword.repository.ts`, `types/query-keyword-document.type.ts`
- Test: `apps/search/src/search.service.spec.ts`, `apps/search/src/product-index.service.spec.ts`, `apps/search/src/search.controller.spec.ts`

**Interfaces:**
- Consumes: `parseVisitId`, `deriveSearchId` (Task 1). `normalizeKeyword` (`search-keyword.service.ts`, 이미 있음).
- Produces:
  - 요청: `ProductSearchQueryDto.visitId?: string` — `@IsOptional() @Transform(({ value }) => parseVisitId(value)) @IsString()`. 형식이 틀리면 **400 이 아니라 값이 없는 것**으로 친다.
  - 응답: `ProductSearchResponseDto.searchId?: string`, `dictionaryApplied?: boolean`.
  - `SearchKeywordService.recordSearchKeyword(rawKeyword, resultCount, corrected?, behavior?: SearchBehaviorFields)` 와
    `type SearchBehaviorFields = { shownCount: number; dictionaryApplied: boolean; visitId?: string; searchId?: string }`.
  - 검색 기록 문서의 새 칸: `shown_count: integer`, `dictionary_applied: boolean`, `visit_id: keyword`, `search_id: keyword`.

정한 것:

- `dictionaryApplied` 는 `ProductIndexService.searchProducts` 가 정한다: 결과를 찾은 말(`usedKeyword`)에 대해 `searchDictionaryService.expand(usedKeyword).length > 1` 이면 `true`. 검색어가 없으면 필드를 넣지 않는다. `resolution` 의 값은 바꾸지 않는다(스토어프론트·0건 통계가 기댄다).
- `searchId` 는 `SearchService.searchProducts` 가 정한다: `query.visitId` 가 있고 검색어가 있으면 `deriveSearchId(query.visitId, normalizeKeyword(query.q))`. **페이지·`track` 과 무관하게** 응답에 넣는다(2페이지의 누름도 같은 값을 써야 한다).
- 기록은 지금처럼 1페이지·`track !== false` 일 때만. `shownCount` 는 `response.pagination.total`, `dictionaryApplied` 는 응답 값(없으면 `false`). `visitId`·`searchId` 는 있을 때만 문서에 넣는다.
- `CORRECTION_FIELDS_MAPPINGS` 의 이름을 `QUERY_EVENTS_ADDED_MAPPINGS` 로 바꾸고 새 칸 넷을 더한다. `QUERY_EVENTS_INDEX_MAPPINGS` 에도 같은 넷을 더한다. `initIndex` 의 `putMapping` 은 그대로(실패해도 기록은 간다).

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `search.service.spec.ts` 에 더한다(이 파일의 가짜 `productIndexService`·`searchKeywordService` 를 그대로 쓴다).

```ts
const VISIT = '3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90';

it('방문 값이 있으면 검색 식별값을 돌려주고 기록에 함께 남긴다', async () => {
  productIndexService.searchProducts.mockResolvedValue({
    items: [], pagination: { page: 1, size: 20, total: 7, totalPages: 1 },
    resolution: 'original', keywordMatchCount: 7, dictionaryApplied: true,
  });
  const res = await service.searchProducts({ q: ' 테이프 ', page: 1, size: 20, sort: 'relevance', visitId: VISIT });
  expect(res.searchId).toBe(deriveSearchId(VISIT, '테이프'));
  expect(searchKeywordService.recordSearchKeyword).toHaveBeenCalledWith(' 테이프 ', 7, undefined, {
    shownCount: 7, dictionaryApplied: true, visitId: VISIT, searchId: res.searchId,
  });
});

it('오타를 고쳐 찾으면 result 는 0 이어도 shownCount 는 손님이 본 건수다', async () => {
  productIndexService.searchProducts.mockResolvedValue({
    items: [], pagination: { page: 1, size: 20, total: 46, totalPages: 3 },
    resolution: 'spell', correctedQuery: '테이프', keywordMatchCount: 0, correctedMatchCount: 46,
  });
  await service.searchProducts({ q: '테잎', page: 1, size: 20, sort: 'relevance' });
  expect(searchKeywordService.recordSearchKeyword).toHaveBeenCalledWith(
    '테잎', 0, { query: '테이프', count: 46 }, { shownCount: 46, dictionaryApplied: false },
  );
});

it('방문 값이 없으면 searchId 가 없고 검색은 그대로다', async () => {
  const res = await service.searchProducts({ q: '테이프', page: 1, size: 20, sort: 'relevance' });
  expect(res.searchId).toBeUndefined();
});

it('2페이지도 같은 searchId 를 돌려주지만 기록은 남기지 않는다', async () => {
  const res = await service.searchProducts({ q: '테이프', page: 2, size: 20, sort: 'relevance', visitId: VISIT });
  expect(res.searchId).toBe(deriveSearchId(VISIT, '테이프'));
  expect(searchKeywordService.recordSearchKeyword).not.toHaveBeenCalled();
});

it('검색어가 없으면 방문 값이 있어도 searchId 가 없다', async () => {
  const res = await service.searchProducts({ page: 1, size: 20, sort: 'relevance', visitId: VISIT });
  expect(res.searchId).toBeUndefined();
});
```

이미 있는 「오타를 고쳐서 찾은 검색은…」·「영타로 찾은 검색은…」·「records keyword…」 기대값은 넷째 인자가 생기는 만큼 고친다.

`product-index.service.spec.ts` 에 둘을 더한다(파일에 있는 가짜 사전·가짜 클라이언트 방식 그대로):

```ts
it('사전에 든 말로 찾으면 dictionaryApplied 가 true 다', async () => { /* expand → ['알콜','에탄올'] */
  expect(res.dictionaryApplied).toBe(true);
  expect(res.resolution).toBe('original');
});
it('사전에 없는 말이면 false 다', async () => { /* expand → ['테이프'] */
  expect(res.dictionaryApplied).toBe(false);
});
```

`search.controller.spec.ts`(또는 DTO 변환을 보는 자리 — 없으면 `plainToInstance` + `validateSync` 로 DTO 스펙을 `dto/product-search-query.dto.spec.ts` 에 만든다):

```ts
it.each(['abc', '', '123'])('visitId 가 UUID 가 아니면 오류 없이 비운다: %p', (raw) => {
  const dto = plainToInstance(ProductSearchQueryDto, { q: '테이프', visitId: raw });
  expect(validateSync(dto)).toHaveLength(0);
  expect(dto.visitId).toBeUndefined();
});
```

- [ ] **Step 2:** `npx jest apps/search --maxWorkers=2` → 새 케이스 실패 확인.
- [ ] **Step 3:** 위 「정한 것」대로 구현한다. `opensearch-keyword.repository.ts` 의 `record` 는 `SearchKeywordRecord` 의 새 선택 칸(`shownCount`, `dictionaryApplied`, `visitId`, `searchId`)이 `undefined` 가 아닐 때만 문서에 넣는다.
- [ ] **Step 4:** `npx jest apps/search --maxWorkers=2` 통과, `npm run type-check` 에러 0.
- [ ] **Step 5:** 커밋 `[search] 검색 기록에 방문 값·검색 식별값·본 건수·사전으로 풀렸는지를 남긴다`

---

### Task 3: 누름 기록 — 새 인덱스와 공개 라우트 (검색 앱)

**Files:**
- Create: `apps/search/src/types/click-event-document.type.ts`, `dto/search-click.dto.ts`, `behavior/search-click.repository.ts`, `behavior/search-click.service.ts`, `behavior/search-click.controller.ts`
- Modify: `apps/search/src/opensearch.service.ts`(`getClickEventsIndex()`), `apps/search/src/search.module.ts`
- Test: `apps/search/src/behavior/search-click.service.spec.ts`, `apps/search/src/dto/search-click.dto.spec.ts`

**Interfaces:**
- Consumes: `SEARCH_ID_PATTERN` (Task 1).
- Produces:
  - 라우트 `POST /search/products/clicks` — `@Public()`, `@HttpCode(204)`, 본문 `SearchClickDto`.
  - `SearchClickDto { searchId: string; productId: string; position: number; section: 'main' | 'pinned'; kind: 'detail' | 'wish' | 'cart' }`
    검증: `searchId` 는 `@Matches(SEARCH_ID_PATTERN)`, `productId` 는 문자열 1~64자, `position` 은 정수 1~10000(1부터 세는 전체 순번), `section`·`kind` 는 `@IsIn`.
  - `export const SEARCH_CLICK_SECTIONS = ['main', 'pinned'] as const`, `SEARCH_CLICK_KINDS = ['detail', 'wish', 'cart'] as const` (DTO 파일).
  - `SearchClickService.record(dto: SearchClickDto): Promise<void>` — 던지지 않는다.
  - `SearchClickRepository.record(doc: SearchClickEventDocument): Promise<void>`
  - 인덱스 `DEFAULT_CLICK_EVENTS_INDEX = 'search_click_events'`(env `SEARCH_CLICK_EVENTS_INDEX` 가 덮는다). 문서:
    `{ search_id: keyword, product_id: keyword, position: integer, section: keyword, kind: keyword, clicked_at: date }`. 설정은 `QUERY_EVENTS_INDEX_SETTINGS` 와 같다.

정한 것:

- 누름 문서에 방문 값·검색어를 넣지 않는다. 검색 기록과는 `search_id` 로 잇는다(브라우저가 방문 값을 알 필요가 없게 한다).
- 저장소의 인덱스 준비는 `OpenSearchKeywordRepository` 의 `ensureQueryEventsIndex`/`initIndex` 방식(거절된 promise 를 캐시하지 않음, `onModuleInit` 실패가 부팅을 막지 않음)을 그대로 따른다.
- 서비스는 `clicked_at` 을 서버 시각으로 찍고, 저장소가 던지면 `logger.warn` 한 줄 남기고 끝낸다. 컨트롤러는 `return this.service.record(dto)` 한 줄.
- 검색 식별값이 실제로 있는지는 확인하지 않는다(요청마다 조회하지 않는다).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`search-click.service.spec.ts`:

```ts
const dto = { searchId: 'a'.repeat(32), productId: 'pm_123', position: 3, section: 'main', kind: 'detail' } as const;

it('문서로 옮겨 저장한다', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-09T01:02:03.000Z'));
  await service.record(dto);
  expect(repository.record).toHaveBeenCalledWith({
    search_id: dto.searchId, product_id: 'pm_123', position: 3, section: 'main', kind: 'detail',
    clicked_at: '2026-12-09T01:02:03.000Z',
  });
});

it('저장이 실패해도 던지지 않는다', async () => {
  repository.record.mockRejectedValue(new Error('opensearch down'));
  await expect(service.record(dto)).resolves.toBeUndefined();
});
```

`search-click.dto.spec.ts`(`plainToInstance` + `validateSync`):

```ts
const ok = { searchId: 'a'.repeat(32), productId: 'pm_123', position: 1, section: 'pinned', kind: 'cart' };
it('맞는 본문은 통과한다', () => expect(errors(ok)).toHaveLength(0));
it.each([
  { searchId: 'A'.repeat(32) }, { searchId: 'a'.repeat(31) }, { searchId: undefined },
  { productId: '' }, { productId: 'x'.repeat(65) }, { productId: 12 },
  { position: 0 }, { position: 10001 }, { position: 1.5 }, { position: '3' },
  { section: 'similar' }, { kind: 'view' },
])('틀린 값은 막는다: %p', (patch) => expect(errors({ ...ok, ...patch }).length).toBeGreaterThan(0));
```

- [ ] **Step 2:** `npx jest apps/search/src/behavior apps/search/src/dto/search-click.dto.spec.ts` → 실패 확인.
- [ ] **Step 3:** 구현하고 `search.module.ts` 의 `controllers` 에 `SearchClickController`, `providers` 에 `SearchClickService`·`SearchClickRepository` 를 더한다.
- [ ] **Step 4:** `npx jest apps/search --maxWorkers=2` 통과. `npx jest scripts/security --maxWorkers=2` 통과(새 라우트의 `@Public` 선언을 `route-classification.spec.ts` 가 본다). `npm run type-check` 에러 0.
- [ ] **Step 5:** 커밋 `[search] 검색 결과에서 누른 상품을 받아 남기는 공개 라우트를 둔다`

---

### Task 4: 익명 방문 값 쿠키 (스토어프론트 미들웨어)

**Files:**
- Create: `web/almondyoung-storefront/src/lib/search-visit.ts`
- Test: `web/almondyoung-storefront/src/lib/search-visit.test.ts`
- Modify: `web/almondyoung-storefront/src/middleware.ts`, `web/almondyoung-storefront/src/domains/search/data/search-results.ts`(크롤러 판정을 새 파일 것으로 바꿈)

**Interfaces:**
- Produces (`lib/search-visit.ts`, 의존성 없는 순수 모듈 — 미들웨어(edge)와 서버 양쪽에서 import 한다):
  - `SEARCH_VISIT_COOKIE = "_ay_sv"`, `SEARCH_VISIT_HEADER = "x-search-visit"`, `SEARCH_VISIT_MAX_AGE = 60 * 30`
  - `resolveSearchVisit(existing: string | undefined, create: () => string): string` — `existing` 이 UUID 꼴이면 소문자로 그대로, 아니면 `create()`.
  - `isCrawlerUserAgent(userAgent: string | null | undefined): boolean` — `/bot|crawl|spider|slurp|bingpreview/i`.

- [ ] **Step 1: 게이트를 연다** — 워크트리에 스토어프론트 `node_modules` 를 건다.

```bash
ln -sfn /home/pauseb/workspace/almondyoung-server/web/almondyoung-storefront/node_modules web/almondyoung-storefront/node_modules
cd web/almondyoung-storefront && npm test 2>&1 | tail -5 && npx tsc --noEmit 2>&1 | grep -c "error TS"
```

`npm test` 는 전부 통과여야 하고, `tsc` 의 숫자가 이 PR 의 **기준선**이다. 계획 끝의 「실행하며 달라진 것」에 적어 둔다.

- [ ] **Step 2: 실패하는 테스트를 쓴다**

```ts
import { isCrawlerUserAgent, resolveSearchVisit } from "./search-visit"

const VISIT = "3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90"
const fresh = () => "00000000-0000-4000-8000-000000000000"

describe("resolveSearchVisit", () => {
  it("쿠키에 UUID 가 있으면 그 값을 잇는다", () => {
    expect(resolveSearchVisit(VISIT, fresh)).toBe(VISIT)
  })
  it.each([undefined, "", "abc", `${VISIT}; x=1`, "../../etc"])(
    "없거나 UUID 가 아니면 새 값: %p",
    (raw) => expect(resolveSearchVisit(raw, fresh)).toBe(fresh())
  )
})

describe("isCrawlerUserAgent", () => {
  it.each(["Mozilla/5.0 (compatible; bingbot/2.0)", "Googlebot", "Yeti spider", "BingPreview/1.0b"])(
    "크롤러: %s", (ua) => expect(isCrawlerUserAgent(ua)).toBe(true)
  )
  it.each([null, undefined, "", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"])(
    "사람: %p", (ua) => expect(isCrawlerUserAgent(ua)).toBe(false)
  )
})
```

- [ ] **Step 3:** `npm test -- src/lib/search-visit.test.ts` → 실패 확인 뒤 구현.

- [ ] **Step 4: 미들웨어에 물린다.** `middleware.ts` 에서 `requestHeaders` 를 만들어 `NextResponse.next` 로 넘기는 두 갈래(「country code 가 있고 cache id 가 있거나 크롤러」, 「country code 가 있고 cache id 가 없음」) 모두에 같은 처리를 넣는다. 두 번 쓰지 말고 미들웨어 파일 안의 작은 함수 하나로 묶는다:

```ts
// 방문 값은 서버만 안다 — 브라우저가 실어 보낸 헤더는 믿지 않고 지운다.
function carrySearchVisit(request: NextRequest, requestHeaders: Headers, isCrawler: boolean): string | null
// → requestHeaders.delete(SEARCH_VISIT_HEADER) 는 언제나.
// → 크롤러(x-crawler 가 "1" 이거나 isCrawlerUserAgent(UA))면 null.
// → 아니면 resolveSearchVisit(쿠키 값, crypto.randomUUID) 를 헤더에 싣고 그 값을 돌려준다.
```

돌려받은 값이 있으면 응답에 쿠키를 굴린다: `response.cookies.set(SEARCH_VISIT_COOKIE, visit, { maxAge: SEARCH_VISIT_MAX_AGE, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" })`. 크롤러 응답에는 `Set-Cookie` 가 없어야 한다(그 갈래의 `cache-control` 처리 앞뒤를 건드리지 않는다). 리다이렉트 갈래에는 넣지 않는다.

- [ ] **Step 5:** `search-results.ts` 의 `CRAWLER_UA` 상수를 지우고 `isCrawlerRequest` 가 `isCrawlerUserAgent` 를 쓰게 한다(동작 같음).
- [ ] **Step 6:** `npm test` 통과, `npx tsc --noEmit 2>&1 | grep -c "error TS"` 가 기준선과 같고 `npx tsc --noEmit 2>&1 | grep -E "search-visit|middleware\.ts|search-results"` 가 비어 있다.
- [ ] **Step 7:** 커밋 `[storefront] 검색 통계용 익명 방문 값을 30분짜리 쿠키로 둔다`

---

### Task 5: 방문 값을 검색에 넘기고 `searchId` 를 화면까지 가져온다 (스토어프론트)

**Files:**
- Modify: `web/almondyoung-storefront/src/lib/api/pim/search.ts`, `src/lib/types/dto/search.ts`, `src/domains/search/data/search-results.ts`
- Create: `web/almondyoung-storefront/src/domains/search/utils/search-visit-param.ts`
- Test: `web/almondyoung-storefront/src/domains/search/utils/search-visit-param.test.ts`

**Interfaces:**
- Consumes: `SEARCH_VISIT_HEADER` (Task 4). 검색 앱의 `visitId` 요청 값과 `searchId` 응답 필드 (Task 2).
- Produces:
  - `searchProducts(params)` 에 `visitId?: string` — 있으면 `searchParams.set("visitId", …)`.
  - `SearchServiceProductsResponse.searchId?: string`, `dictionaryApplied?: boolean`.
  - `visitIdForSearch(input: { isCrawler: boolean; headerValue: string | null }): string | undefined` — 크롤러면 `undefined`, 헤더 값이 비었으면 `undefined`, 아니면 그 값.
  - `SearchProductResult.searchId?: string`, `SearchProductResult.pinnedHandles: string[]` (`emptyResult` 는 `[]`).

정한 것:

- `fetchSearchResults` 의 본 검색 호출에만 `visitId` 를 싣는다. 자사 상품 끼워 넣기 조회(`findOwnBrandProducts`, `track: false`)와 `getCategoryFallbackThumbnail` 에는 싣지 않는다.
- `pinnedHandles` 는 `resolveOwnBrandPin` 이 돌려준 id 그대로다(검색 앱의 `productId` = Medusa `handle`).
- 헤더 읽기는 지금 `isCrawlerRequest` 가 쓰는 `headers()` 한 번을 같이 쓴다. `headers()` 가 던지면 방문 값 없음으로 간다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
import { visitIdForSearch } from "./search-visit-param"

const VISIT = "3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90"

it("사람 요청이면 헤더의 방문 값을 쓴다", () => {
  expect(visitIdForSearch({ isCrawler: false, headerValue: VISIT })).toBe(VISIT)
})
it("크롤러면 헤더에 값이 있어도 보내지 않는다", () => {
  expect(visitIdForSearch({ isCrawler: true, headerValue: VISIT })).toBeUndefined()
})
it.each([null, ""])("헤더가 비었으면 보내지 않는다: %p", (headerValue) => {
  expect(visitIdForSearch({ isCrawler: false, headerValue })).toBeUndefined()
})
```

- [ ] **Step 2:** `npm test -- src/domains/search/utils/search-visit-param.test.ts` → 실패 확인 뒤 구현하고 위 「정한 것」대로 잇는다.
- [ ] **Step 3:** `npm test` 통과, `tsc` 줄 수가 기준선과 같고 `grep -E "pim/search|dto/search|search-results|search-visit-param"` 이 비어 있다.
- [ ] **Step 4:** 커밋 `[storefront] 검색 요청에 방문 값을 싣고 검색 식별값을 받아 온다`

---

### Task 6: 누름을 보낸다 (스토어프론트)

**Files:**
- Create: `web/almondyoung-storefront/src/domains/search/utils/search-click.ts`, `src/app/api/search/click/route.ts`
- Test: `web/almondyoung-storefront/src/domains/search/utils/search-click.test.ts`
- Modify: `src/domains/search/templates/results.tsx`, `src/domains/products/components/product-card/index.tsx`, `src/domains/products/components/product-quick-actions/index.tsx`

**Interfaces:**
- Consumes: `SearchProductResult.searchId`·`pinnedHandles` (Task 5). 검색 앱 `POST /search/products/clicks` (Task 3). `isCrawlerUserAgent` (Task 4).
- Produces:
  - `type SearchClickKind = "detail" | "wish" | "cart"`
  - `type SearchClickPayload = { searchId: string; productId: string; position: number; section: "main" | "pinned"; kind: SearchClickKind }`
  - `buildSearchClick(input: { searchId?: string; handle?: string | null; index: number; page: number; size: number; pinnedHandles: string[]; kind: SearchClickKind }): SearchClickPayload | null`
    — `searchId` 나 `handle` 이 없으면 `null`. `position = (page - 1) * size + index + 1`. `section` 은 `pinnedHandles` 에 `handle` 이 있으면 `"pinned"`.
  - `sendSearchClick(payload: SearchClickPayload | null): void` — `null` 이면 아무것도 안 한다. `navigator.sendBeacon("/api/search/click", new Blob([JSON.stringify(payload)], { type: "application/json" }))`, `sendBeacon` 이 없거나 `false` 를 돌려주면 `fetch(…, { method: "POST", keepalive: true })`. 전체를 `try/catch` 로 감싸고 던지지 않는다. `await` 하지 않는다.
  - `ProductCard` 의 선택 prop `onQuickAction?: (kind: "wish" | "cart") => void`. `ProductQuickActions` 의 선택 prop `onAddedToCart?: () => void`(지금 있는 `onWishlistChange` 옆).
  - 라우트 핸들러 `POST /api/search/click` — 언제나 `204`.

정한 것:

- 라우트 핸들러: `runtime = "nodejs"`, `dynamic = "force-dynamic"`. UA 가 크롤러면(`isCrawlerUserAgent`) 넘기지 않고 204. 본문은 `request.json()` 을 그대로 `api("search", "/search/products/clicks", { method: "POST", withAuth: false, body })` 로 넘기고(검증은 검색 앱이 한다) 어떤 실패든 삼켜 204. 계정 쿠키·토큰은 싣지 않는다(`withAuth: false`). 본문 크기가 2KB 를 넘으면 넘기지 않는다.
- `results.tsx`: `handleProductSelect`(지금 GA `select_item` 을 보내는 자리)에서 `kind: "detail"` 을 보낸다. `ProductCard` 에 `onQuickAction={(kind) => sendSearchClick(buildSearchClick({ …, kind }))}` 를 넘긴다.
- `ProductCard` 는 `onQuickAction` 이 있을 때만 `ProductQuickActions` 에 `onWishlistChange={(on) => on && onQuickAction("wish")}`(찜을 **켤 때만**), `onAddedToCart={() => onQuickAction("cart")}` 를 넘긴다. `ProductQuickActions` 는 `addToCart` 가 성공해 GA `add_to_cart` 를 보내는 바로 그 자리에서 `onAddedToCart?.()` 를 부른다. 다른 화면의 카드는 prop 을 안 넘기므로 동작이 같다.
- `ProductCard` 가 이미 `onWishlistChange` 를 바깥에서 받아 넘기고 있으면 그 호출을 지우지 말고 둘 다 부른다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`search-click.test.ts`)

```ts
import { afterEach, describe, expect, it, vi } from "vitest"
import { buildSearchClick, sendSearchClick } from "./search-click"

const base = { searchId: "a".repeat(32), handle: "pm_1", index: 0, page: 1, size: 20, pinnedHandles: [], kind: "detail" as const }

describe("buildSearchClick", () => {
  it("1페이지 첫 카드는 1번째다", () => {
    expect(buildSearchClick(base)).toEqual({
      searchId: base.searchId, productId: "pm_1", position: 1, section: "main", kind: "detail",
    })
  })
  it("3페이지 다섯째 카드는 45번째다", () => {
    expect(buildSearchClick({ ...base, page: 3, index: 4 })?.position).toBe(45)
  })
  it("끼워 넣은 자사 상품은 구획이 pinned 다", () => {
    expect(buildSearchClick({ ...base, pinnedHandles: ["pm_1"] })?.section).toBe("pinned")
  })
  it.each([{ searchId: undefined }, { handle: null }, { handle: "" }])("식별값이나 상품이 없으면 null: %p", (patch) => {
    expect(buildSearchClick({ ...base, ...patch })).toBeNull()
  })
})

describe("sendSearchClick", () => {
  afterEach(() => vi.unstubAllGlobals())
  const payload = buildSearchClick(base)

  it("null 이면 아무것도 보내지 않는다", () => {
    const sendBeacon = vi.fn()
    vi.stubGlobal("navigator", { sendBeacon })
    sendSearchClick(null)
    expect(sendBeacon).not.toHaveBeenCalled()
  })
  it("sendBeacon 으로 보낸다", () => {
    const sendBeacon = vi.fn().mockReturnValue(true)
    vi.stubGlobal("navigator", { sendBeacon })
    sendSearchClick(payload)
    expect(sendBeacon).toHaveBeenCalledWith("/api/search/click", expect.any(Blob))
  })
  it("sendBeacon 이 거절하면 fetch keepalive 로 보낸다", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal("navigator", { sendBeacon: () => false })
    vi.stubGlobal("fetch", fetchMock)
    sendSearchClick(payload)
    expect(fetchMock).toHaveBeenCalledWith("/api/search/click", expect.objectContaining({ method: "POST", keepalive: true }))
  })
  it("보내다 터져도 던지지 않는다", () => {
    vi.stubGlobal("navigator", { sendBeacon: () => { throw new Error("blocked") } })
    vi.stubGlobal("fetch", () => { throw new Error("offline") })
    expect(() => sendSearchClick(payload)).not.toThrow()
  })
  it("fetch 가 거절돼도 잡히지 않은 거절이 남지 않는다", async () => {
    vi.stubGlobal("navigator", {})
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")))
    sendSearchClick(payload)
    await Promise.resolve()
  })
})
```

- [ ] **Step 2:** `npm test -- src/domains/search/utils/search-click.test.ts` → 실패 확인.
- [ ] **Step 3:** `search-click.ts` 와 라우트 핸들러를 구현한다.
- [ ] **Step 4:** `results.tsx`·`ProductCard`·`ProductQuickActions` 를 위 「정한 것」대로 잇는다.
- [ ] **Step 5:** `npm test` 통과, `tsc` 줄 수가 기준선과 같고 `grep -E "search-click|api/search/click|templates/results|product-card/index|product-quick-actions"` 가 비어 있다.
- [ ] **Step 6:** 커밋 `[storefront] 검색 결과 카드의 상세 진입·찜·담기를 검색 통계에 남긴다`

---

### Task 7: 로컬에서 끝까지 본다

**Files:** 없음(확인만). 결과를 이 문서 끝 「실행하며 달라진 것」에 적는다.

로컬 평가 환경은 메모 `search-quality-redesign` 그대로다: docker compose 의 `opensearch`(9200)에 라이브 색인 사본 `search_products_v2` 가 있다. 워크트리에서 `nest start search` 는 죽으므로(연결된 `node_modules` 로 nestjs-cls 가 두 벌) 저장소 수준에서 본다.

- [ ] **Step 1: 추가 매핑이 기존 인덱스에 붙는지** — 로컬 9200 에 `search_query_events` 가 없으면 옛 매핑(지금 develop 의 `QUERY_EVENTS_INDEX_MAPPINGS`)으로 먼저 만들고, 가드가 걸린 통합 스펙을 돌린다.

```bash
SEARCH_ITEST_OPENSEARCH_NODE=http://localhost:9200 npx jest apps/search/src/opensearch-keyword.repository.integration.spec.ts --runInBand
curl -s localhost:9200/search_query_events/_mapping | grep -o '"shown_count"\|"dictionary_applied"\|"visit_id"\|"search_id"'
```

네 칸이 다 찍히고 재색인 없이 끝나야 한다. 이 스펙이 쓰는 인덱스 이름이 `search_query_events` 가 아니면 `curl` 의 이름을 그 값으로 바꾼다.

- [ ] **Step 2: 검색 품질이 안 변했는지** — `npm run search:eval` 전후 비교(`--compare`). 이 PR 은 쿼리를 건드리지 않으므로 차이 0 이어야 한다. 연습용 서버는 `.claude/worktrees/search-quality/apps/search/eval-out/smoke-server.ts` 를 이 워크트리의 `apps/search/eval-out/`(gitignore)로 복사해 쓴다.
- [ ] **Step 3: 전체 게이트** — `npm run type-check`, `npx jest --maxWorkers=2`(로컬 E2E 스택이 떠 있으면 끄고), 스토어프론트 `npm test`·`tsc` 기준선. 로컬 전체 jest 의 ICU 빨강 4개(근태 2·차수 1·waybill-failure-text 1)는 이 PR 과 무관하다.
- [ ] **Step 4: 사람 확인(브라우저)** — 스택이 떠 있을 때 사용자가 본다. 계획 실행자는 건너뛰고 「안 했다」고 적는다: 검색 → 카드 누름 → `search_click_events` 에 한 줄, 같은 방문의 두 검색이 같은 `visit_id`, 2페이지의 누름이 같은 `search_id`.

---

## 이 기록으로 답할 수 있는 것

**「결과가 적을 때 손님이 그냥 떠나는가」(보류한 카테고리 선반의 재검토 조건):** 남는다. 검색 기록 한 줄에 `shown_count`(본 건수)·`visit_id`·`search_id`·`searched_at` 이 있고, 누름은 `search_id` 로 붙는다. `shown_count` 를 구간(0 / 1~7 / 8~19 / 20 이상)으로 나눠 구간마다 ① 누름이 하나라도 있는 검색의 비율 ② 누름이 없고 같은 방문에 뒤 검색도 없는 검색의 비율을 세면 된다.

한계: 방문 값은 검색 기록에만 실리므로 「검색을 그만두고 메뉴로 갔다」와 「사이트를 떠났다」는 가르지 못한다. 둘 다 「이 검색에서 아무것도 못 얻었다」로 읽는다. 가를 필요가 생기면 그때 페이지 이동 기록을 따로 본다.

**사전 후보의 쌍(A 는 0건이거나 안 눌렀고, 곧이어 B 를 찾아 눌렀다):** `visit_id` 로 묶어 `searched_at` 순으로 늘어놓고 `search_id` 로 누름을 붙이면 나온다. 끼워 넣은 자사 상품의 누름은 `section = pinned` 로 갈라져 있다.

## 뒤 PR 로 넘기는 것 (후보 뽑기 + 후보 화면)

이번에 확인하고 정한 것을 적어 둔다. 다시 묻지 않는다.

- **크론 배선:** 검색 앱 루트 모듈에 `CronOnceModule` 도 `ScheduleModule` 도 없다. `apps/search/drizzle.config.ts` 의 schema 목록에 `libs/cron-once/src/cron-runs.schema.ts` 가 없어 `cron_runs` 표 마이그가 필요하다(`migrate → deploy`). 빠지면 크론이 조용히 안 돈다.
- **후보와 키 규칙(사용자 결정):** A 가 «사용» 중인 항목의 키면 후보를 올리지 않는다. 같은 A 의 후보는 횟수가 큰 쪽 하나만 둔다.
- **거절 항목(사용자 결정):** 키 겹침(409)은 «사용» 항목끼리만 견준다 — 지금 `findKeyClash` 는 상태와 무관하게 견주므로 고쳐야 한다. 거절·후보 행은 사람의 등록을 막지 않고, 로그가 같은 쌍을 다시 올리는 것만 막는다(횟수만 갱신). 사람이 같은 A 를 등록하면 그 A 의 후보 행은 지운다.
- **근거에서 빼는 것:** `section = pinned` 누름. 검색 기록과 짝이 안 맞는 `search_id` 의 누름(공개 라우트에 들어온 쓰레기).
- **`search_id` 는 방문 + 검색어에 하나**라, 같은 방문에서 A → B → A 로 돌아오면 두 A 가 같은 값이다. 순서는 `searched_at` 으로 본다.
- **AI 후보 스킬**은 여전히 따로다.

## 배포

- 마이그 없음. 순서 **Search → Storefront**. 관리자 화면은 변경 없음.
- 앞의 세 PR(#1746·#1750·#1751)이 아직 배포 전이다(`deploy/live/20261208-1449` 에 없음). 함께 실리면 #1751 의 `migrate → Search → AdminWeb` 순서가 먼저다. 배포 전 `npm run deploy:preflight -- --stage live`.
- 검색 앱 배포 뒤 첫 부팅이 `search_click_events` 인덱스를 만들고 `search_query_events` 에 네 칸을 붙인다. 새 인덱스 이름을 SST 설정에 더할 필요는 없다(기본값을 쓴다).
- 배포 뒤 볼 것: 검색 한 번 뒤 `search_query_events` 최신 문서에 `visit_id`·`search_id`·`shown_count`, 카드 누름 뒤 `search_click_events` 에 문서. 크롤러 UA 로 받은 응답에 `Set-Cookie: _ay_sv` 가 없는 것.

## 실행하며 달라진 것

- **스토어프론트 기준선(develop fddb083e9):** `tsc` 에러 48줄, vitest 는 **이미 빨강**(6 파일·20 테스트 — pending-downloads·admin-grant·mobile-actions 등 검색과 무관). 판정을 「실패 0」에서 「기준선에서 늘지 않는다」로 바꿨다. 끝난 뒤에도 48 / 6·20 그대로다. `tsc` 의 2줄은 `lib/api/pim/search.ts` 의 `getPopularKeywords`(손대지 않은 코드)다.
- **새 공개 라우트를 IDOR 점검 목록에 선언했다.** `scripts/security/idor-reviewed.spec.ts` 에 `search POST /search/products/clicks` 한 줄(N/A — 공개·쓰기 전용·204, 계정 자료 없음)과 대상 수 +1. 계획에 없던 파일이다.
- **미들웨어는 `() => crypto.randomUUID()` 로 감싸 부르고, 방문 값 경로 전체가 실패를 삼킨다.** 묶지 않은 `crypto.randomUUID` 는 edge 런타임에서 던질 수 있다는 리뷰 지적.
- **옵션을 고르는 담기(QuickAddDrawer)도 `cart` 로 남긴다.** 계획은 단일 옵션 담기만 적었다. 드로어에 선택 prop `onAdded` 를 더했다.
- **누름 저장은 요청 2초·재시도 없음**(검색 앱 저장소), 스토어프론트 라우트 핸들러의 전달도 2초 상한이다. `content-length` 가 2KB 를 넘으면 본문을 읽기 전에 버린다. 라우트 핸들러 테스트 8개를 더했다.
- **`deriveSearchId` 는 방문 값 길이를 앞에 붙여 해시한다**(Task 1 Step 3 대로). 머리말 Interfaces 의 식보다 이쪽이 맞다.
- **`position` 은 화면 순번이다.** 끼워 넣은 자사 상품·멤버십 가림이 있으면 검색 순위와 어긋나고, 1페이지 카드가 20개를 넘으면 2페이지 첫 카드와 번호가 겹친다. 뒤 PR 은 순번을 순위로 읽지 않는다.
- **Task 7:** 옛 매핑 인덱스에 새 칸이 `putMapping` 으로 붙는 것을 로컬에서 확인했다. `search:eval` 전후 비교는 돌리지 않았다 — 검색 쿼리 쪽 변경이 응답 칸 한 줄뿐이고 `query/` 는 그대로다. `type-check` 0, 전체 jest 의 빨강은 알려진 ICU 4개뿐.
- **하지 않은 것(사람 확인):** Task 7 Step 4 의 브라우저 한 바퀴. 배포 뒤에는 「배포 뒤 볼 것」에 더해 ① 사람 응답이 CDN 에 캐시되지 않는지(이제 매 응답에 `Set-Cookie: _ay_sv` 가 실린다 — 캐시되면 한 사람의 방문 값이 퍼진다) ② 라이브 `search_query_events` 의 `visit_id`·`search_id` 가 `keyword` 로 붙었는지 ③ 앱 웹뷰에서 누름이 나가는지를 본다.
- **미룬 것:** 누름 인덱스의 보존 기한·공개 라우트의 속도 제한, 가운데 버튼(새 탭) 클릭은 `detail` 로 안 잡힘, 미들웨어 배선 자체의 테스트.
