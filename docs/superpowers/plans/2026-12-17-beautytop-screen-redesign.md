# 뷰티탑 화면 개편 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 뷰티탑(`/beautytop`)을 한 화면에 질문 하나씩 묻고 답하는 흐름(모바일 12장, PC 11장)으로 바꾼다.

**Architecture:** 화면마다 주소를 하나씩 둔다(`/beautytop`, `/beautytop/search`, `/beautytop/[shopId]`, `/beautytop/[shopId]/rank` …). 숫자 판단은 전부 `src/domains/beautytop/flow/model/` 의 순수 함수에 모아 vitest 로 지키고, 화면 컴포넌트는 그 결과를 문구에 꽂기만 한다. 회원 자료는 기존 `queryBeautyTop`(회원 토큰), 동네 합계는 기존 `useArea`(서버 캐시), 비회원 미리보기는 기존 `/api/beautytop/teaser` 를 쓴다.

**Tech Stack:** Next.js 15 App Router, React 19, TanStack Query 5, next-intl, Tailwind, vitest(node 환경), 카카오맵 JavaScript SDK.

**Spec:** `docs/superpowers/specs/2026-12-16-beautytop-screen-redesign-design.md` (이하 설계). 화면 문구·동작은 설계 4~9절과 13절이 정본이다. 시안: 설계에 적힌 캔버스 두 개(채팅에서 받은 링크).

## Global Constraints

- 작업 위치: `web/almondyoung-storefront`. develop 에서 새 브랜치 `feat/beautytop-screen-redesign` 를 판다. 태스크마다 커밋한다. 커밋 제목은 `[storefront] …` 한국어, Claude 공동저자 줄 없음.
- 테스트: `npx vitest run <파일> --maxWorkers=2`. 바뀐 파일의 스펙만 돌린다. 마지막에 `npx tsc --noEmit` 과 `npm run build`.
- 새 화면 문구는 새 namespace `beautytopFlow` 에 넣고 `src/i18n/messages/{ko,en,ja}/beautytopFlow.json` 세 벌과 `src/i18n/load-messages.ts` 의 `MESSAGE_NAMESPACES` 를 함께 고친다. ko 문구는 설계 그대로, en·ja 는 같은 뜻으로 옮긴다.
- 문구에 특수 인용부호(겹꺾쇠·낫표)를 쓰지 않는다. 설명 주석을 달지 않는다(번역·로직 흐름 한 줄만 예외).
- 숫자에 날짜를 붙일 때 시각은 `Asia/Seoul`, 월 자료는 월까지만(설계 14번).
- 등수는 `ranks[].filters` 로만 찾는다. 배열 순서·한글 라벨에 기대지 않는다(설계 10번).
- 비교 대상 지역 이름(시·도)을 화면에 쓰지 않는다. 샵 하나당 주민의 비교값은 "평균", 가격의 중앙값은 "보통 가격"(설계 11번).
- 자료가 없는 줄은 빼지 않고 같은 자리에서 없다고 말한다(설계 6번). 예외는 설계가 숨기라고 한 것(리뷰 증감 줄, 인스타 줄, 근처 샵 문장, 지도 칸)뿐이다.
- 회원 토큰은 3번(`/beautytop/[shopId]`)에서 처음 받는다. 1·2번은 토큰을 받지 않는다(토큰 발급이 멤버십 혜택 사용으로 기록된다).
- 움직임은 `prefers-reduced-motion` 이면 전부 끈다.
- 기존 뷰티탑 컴포넌트(`src/domains/beautytop/components`, `area`, `growth`)와 `(main)/beautytop/opening` 화면은 지우지 않는다(설계 11절).
- 지도 키는 `NEXT_PUBLIC_KAKAO_MAP_JS_KEY`. 없거나 SDK 가 안 불러와지면 지도 칸을 통째로 뺀다(설계 18번).

## Review Focus

1. **샵의 지역·업종이 비어 `position` 에 구·군 같은 업종 범위가 없을 때**: 3번이 깨지지 않고 리뷰 0개와 같은 "아직 등수가 없어요" 카드로 보여야 한다. → Task 4 `resultCase` 테스트.
2. **우리 샵 가격표에 같은 시술 메뉴가 여러 개이거나 `service_id` 가 빈 메뉴가 섞였을 때**: 분류 없는 메뉴는 버리고, 같은 시술은 낮은 쪽 중앙값(실제 있는 메뉴 가격)을 우리 가격으로 쓴다. → Task 5 `orderedServices` 테스트.
3. **`lifecycle.monthly` 에 완료된 달이 셋보다 적거나 중간 달이 비었을 때**: "석 달 동안" 줄을 지어내지 않고 줄 자체를 뺀다. → Task 6 `recentQuarter` 테스트.
4. **하위 화면 주소로 바로 들어왔을 때**(`/beautytop/123/price` 를 새로 열기, 가입 완료에서 돌아오기): 3번과 같은 확인·잠금 판단을 거쳐야 한다. 그래서 판단은 `[shopId]/layout.tsx` 한 곳에 둔다. → Task 9 수동 확인 항목.
5. **429·503 에 `Retry-After` 가 없을 때**: 잠시 뒤 다시 화면이 5초로 센다. → Task 2 테스트.

---

## 파일 구조

새로 만드는 것 (`web/almondyoung-storefront/` 기준):

```
src/app/[countryCode]/(fullscreen)/beautytop/
  page.tsx                      1 샵 이름 넣기
  search/page.tsx               2 샵 고르기 (+ 못 찾았을 때)
  [shopId]/layout.tsx           회원 판단(확인·가린 결과·잠금·기다림)
  [shopId]/page.tsx             3 결과
  [shopId]/rank/page.tsx        4 등수 자세히
  [shopId]/top/page.tsx         부천시 1등 샵
  [shopId]/price/page.tsx       5 우리 샵 가격
  [shopId]/area/page.tsx        6 우리 동네 소식 (PC 는 두 칸)
  [shopId]/area/map/page.tsx    지도 크게 보기 (모바일만)
  [shopId]/lock/page.tsx        잠금 안내
src/domains/beautytop/flow/
  model/rank.ts  price.ts  area.ts  dates.ts  (+ 각 .test.ts)
  use-flow-data.ts              회원 자료 훅
  return-shop.ts                가입 뒤 돌아올 샵 번호(sessionStorage)
  parts/                        머리글, 화면 틀, 슬롯 숫자, 줄, 아래 버튼, 바닥 문구
  screens/                      화면별 컴포넌트
  kakao-map.tsx
src/i18n/messages/{ko,en,ja}/beautytopFlow.json
```

고치는 것: `src/lib/beautytop/teaser.ts`·`teaser-types.ts`·`src/app/api/beautytop/teaser/route.ts`, `src/lib/beautytop/client.ts`, `src/domains/beautytop/types.ts`, `src/i18n/load-messages.ts`, `src/app/[countryCode]/(mypage)/mypage/membership/subscribe/success/page.tsx`, `src/i18n/messages/{ko,en,ja}/mypage.json`(`withdrawNotice`), `.env.template`. 지우는 것: `src/app/[countryCode]/(main)/beautytop/page.tsx`(같은 주소를 새 화면이 받는다. `loading.tsx` 와 `opening/` 은 둔다).

---

### Task 1: 운영 API 응답 모양 확인과 타입 보강

설계 12절의 운영 연동 검증이다. 화면을 만들기 전에 이 계획이 기대는 필드가 실제로 오는지 본다.

**Files:**
- Modify: `src/domains/beautytop/types.ts`

**Interfaces:**
- Produces: 아래 타입. 이후 태스크는 이 이름을 그대로 쓴다.

```ts
export type BeautyTopShopPrice = { menu_name: string; service_id: string | null; price: number; price_max: number | null; price_kind: string; observed_at: string }
// BeautyTopShop 에 더함
latitude?: number | null; longitude?: number | null; sido?: string | null; gugun?: string | null
prices?: BeautyTopShopPrice[]
growth.metrics[] 에 previous_at?: string | null
posting 에 status?: string; handle?: string | null
// BeautyTopPosition 에 더함
metrics_updated_at?: string
// 새 타입
export type BeautyTopPriceComparison = { available: boolean; groups: (BeautyTopPriceGroup & { average: number | null; oldest_observed_at: string | null; newest_observed_at: string | null })[] }
export type BeautyTopMarketDetail = BeautyTopMarket & { population?: { available: boolean; total: number | null; period: string | null } }
export type BeautyTopLifecycleMonth = { month: string; opened: number; closed: number; partial: boolean }
export type BeautyTopMapTile = { mode: "points" | "clusters"; truncated: boolean; total: number; items: { id: number; latitude: number; longitude: number; count?: number }[] }
```

- [x] **Step 1: 로컬 스토어프론트를 운영 API 로 띄우고 멤버십 회원 계정으로 로그인한다.** 사용자에게 계정·기동을 먼저 묻는다(혜택 사용 기록이 남는다).
- [x] **Step 2: 브라우저 콘솔에서 `queryBeautyTop` 으로 `shop`, `position(sort=reviews)`, `ranking(sort=reviews, page_size=1)`, `price-comparison`(시·도·구·군·업종), `market`(구·군 / 시·도만), `lifecycle`, `map`(zoom 18 과 16) 을 한 번씩 부르고 위 필드가 있는지 표로 적는다.** 응답 원문은 커밋하지 않는다(공개 저장소, 실제 샵 이름).
- [x] **Step 3: 없는 필드가 있으면 멈추고 사용자에게 보고한다.** 있는 필드만 위 타입으로 `types.ts` 에 더한다.
- [x] **Step 4: `npx tsc --noEmit` 통과 확인 후 커밋** `[storefront] 뷰티탑 화면 개편: 새 화면이 쓰는 응답 필드를 타입에 더한다`

### Task 2: 클라이언트가 기다릴 시간을 넘기게 한다

**Files:**
- Modify: `src/lib/beautytop/client.ts`
- Test: `src/lib/beautytop/client.test.ts`

**Interfaces:**
- Produces: `BeautyTopError.retryAfterSeconds: number` (RATE_LIMITED·UNAVAILABLE 일 때만 의미, 기본 5)

- [x] **Step 1: 실패하는 테스트** — 기존 테스트 파일의 fetch 대역 방식을 따른다.

```ts
it("carries Retry-After seconds on 429", async () => { /* 429 + Retry-After: 12 */ expect(error.code).toBe("RATE_LIMITED"); expect(error.retryAfterSeconds).toBe(12) })
it("falls back to 5 seconds when 503 has no Retry-After", async () => { /* 503 네 번 */ expect(error.code).toBe("UNAVAILABLE"); expect(error.retryAfterSeconds).toBe(5) })
```

- [x] **Step 2: `npx vitest run src/lib/beautytop/client.test.ts --maxWorkers=2` → 새 두 건 FAIL**
- [x] **Step 3: 구현** — 생성자 세 번째 인자 `retryAfterSeconds = 5`. 숫자 초와 HTTP 날짜 둘 다 읽는다(`use-area.ts` 의 `retryAfterHeaderMs` 와 같은 규칙, 초로 올림). 토큰 발급(`issue`)의 429 에도 같은 값을 싣는다.
- [x] **Step 4: 같은 명령 → PASS**
- [x] **Step 5: 커밋** `[storefront] 뷰티탑: 잠시 뒤 다시 화면이 서버가 준 대기 시간을 쓰도록 오류에 싣는다`

### Task 3: 미리보기 검색을 전국으로, 미리보기 요약에 범위 필터를 싣는다

**Files:**
- Modify: `src/lib/beautytop/teaser.ts`, `src/lib/beautytop/teaser-types.ts`, `src/app/api/beautytop/teaser/route.ts`
- Test: `src/lib/beautytop/teaser.test.ts`

**Interfaces:**
- Produces: `TeaserSummary.scopes: Array<{ label: string; total: number; filters: { sido?: string; gugun?: string; category?: string } }>`; `searchTeaserShops(term: string, area: SearchArea | null)`; `GET /api/beautytop/teaser?search=…` 는 `sido`·`gugun` 없이도 된다.

- [x] **Step 1: 실패하는 테스트**

```ts
it("keeps scope filters", () => {
  const s = summarizeTeaser({}, { ranks: [{ label: "x", rank: 41, total: 212, filters: { sido: "경기", gugun: "부천시", category: "속눈썹" } }] })
  expect(s.scopes).toEqual([{ label: "x", total: 212, filters: { sido: "경기", gugun: "부천시", category: "속눈썹" } }])
})
it("never leaks rank", () => expect(JSON.stringify(summarizeTeaser({}, { ranks: [{ label: "x", rank: 41, total: 212 }] }))).not.toContain("41"))
it("accepts no area", () => expect(normalizeSearchArea(null, null)).toBeNull())
```

- [x] **Step 2: `npx vitest run src/lib/beautytop/teaser.test.ts --maxWorkers=2` → FAIL**
- [x] **Step 3: 구현** — `filters` 는 문자열 값만 골라 복사한다. 라우트는 `sido`·`gugun` 이 둘 다 없으면 전국, 하나만 있으면 400. 캐시 키는 `search:all:<term>`. `toTeaserShops` 가 `dong` 을 받으면 싣는다(2번 줄의 "부천시 중동 · 속눈썹"용, Task 1 에서 필드명 확인).
- [x] **Step 4: 같은 명령 → PASS**
- [x] **Step 5: 커밋** `[storefront] 뷰티탑 미리보기: 샵 검색을 전국으로 하고 요약에 등수 범위를 싣는다`

### Task 4: 등수 계산 모델

**Files:**
- Create: `src/domains/beautytop/flow/model/rank.ts`
- Test: `src/domains/beautytop/flow/model/rank.test.ts`

**Interfaces:**
- Consumes: `BeautyTopPosition`, `BeautyTopShop` (Task 1)
- Produces:

```ts
export type Area = { sido: string; gugun: string; category: string }
export type Rank = { rank: number; total: number }
export type RankScopes = { guCategory?: Rank; guAll?: Rank; nationCategory?: Rank; nationAll?: Rank }
export function pickRankScopes(position: BeautyTopPosition, area: Area): RankScopes
export function areaOf(position: BeautyTopPosition): Area | null        // 구·군 같은 업종 범위의 filters
export type ResultCase = "noRank" | "onlyShop" | "first" | "ranked"
export function resultCase(scopes: RankScopes, ourReviews: number | null): ResultCase
export function reviewsToPass(ours: number, above: number): number      // above − ours + 1
export function neighborRanks(c: ResultCase, rank: number, total: number): number[]
export function reviewChange(shop: BeautyTopShop): { delta: number; previousAt: string } | null
```

- [x] **Step 1: 실패하는 테스트** (값은 설계 4·10·13절)

```ts
const pos = { available: true, ranks: [
  { label: "a", rank: 13688, total: 36631, filters: {} },
  { label: "b", rank: 2104, total: 9300, filters: { category: "속눈썹" } },
  { label: "c", rank: 1203, total: 4880, filters: { sido: "경기", gugun: "부천시" } },
  { label: "d", rank: 41, total: 212, filters: { sido: "경기", gugun: "부천시", category: "속눈썹" } } ] }
expect(pickRankScopes(pos, area)).toEqual({ guCategory: { rank: 41, total: 212 }, guAll: { rank: 1203, total: 4880 }, nationCategory: { rank: 2104, total: 9300 }, nationAll: { rank: 13688, total: 36631 } })
expect(reviewsToPass(351, 355)).toBe(5)
expect(resultCase({ guCategory: { rank: 41, total: 212 } }, 351)).toBe("ranked")
expect(resultCase({ guCategory: { rank: 1, total: 212 } }, 400)).toBe("first")
expect(resultCase({ guCategory: { rank: 1, total: 1 } }, 30)).toBe("onlyShop")
expect(resultCase({ guCategory: { rank: 7, total: 9 } }, 0)).toBe("noRank")
expect(resultCase({}, 351)).toBe("noRank")                       // Review Focus 1
expect(neighborRanks("ranked", 41, 212)).toEqual([39, 40])
expect(neighborRanks("ranked", 2, 212)).toEqual([1])
expect(neighborRanks("first", 1, 2)).toEqual([2])
expect(reviewChange(shopWith({ key: "visitor_reviews", status: "READY", delta: 12, previous_at: "2026-11-30T20:00:00+09:00", current_at: "2026-12-14T09:00:00+09:00" }))).toEqual({ delta: 12, previousAt: "2026-11-30T20:00:00+09:00" })
expect(reviewChange(shopWith({ key: "visitor_reviews", status: "STALE", delta: null }))).toBeNull()
expect(reviewChange(shopWith({ key: "visitor_reviews", status: "READY", delta: 3, previous_at: null, current_at: "…" }))).toBeNull()
```

- [x] **Step 2: `npx vitest run src/domains/beautytop/flow/model/rank.test.ts --maxWorkers=2` → FAIL**
- [x] **Step 3: 구현** — 범위 판정은 `filters` 의 키 집합으로 한다(`{}` 전국 전체, `{category}` 전국 업종, `{sido,gugun}` 구·군 전체, `{sido,gugun,category}` 구·군 업종). `resultCase` 순서: 리뷰가 0 이거나 null 이거나 `guCategory` 가 없으면 `noRank` → total 1 이면 `onlyShop` → rank 1 이면 `first` → `ranked`. `neighborRanks`: ranked 는 rank−2, rank−1 중 1 이상, first 는 2, 3 중 total 이하, 나머지는 빈 배열.
- [x] **Step 4: 같은 명령 → PASS**
- [x] **Step 5: 커밋** `[storefront] 뷰티탑 화면 개편: 등수 범위·경우·리뷰 증감을 고르는 계산`

### Task 5: 가격 모델

**Files:**
- Create: `src/domains/beautytop/flow/model/price.ts`
- Test: `src/domains/beautytop/flow/model/price.test.ts`

**Interfaces:**
- Consumes: `BeautyTopPriceComparison`, `BeautyTopShopPrice` (Task 1)
- Produces:

```ts
export type ServiceOption = { serviceId: string; name: string; ourPrice: number; median: number | null; brands: number; newestObservedAt: string | null }
export function orderedServices(groups: BeautyTopPriceComparison["groups"], prices: BeautyTopShopPrice[]): ServiceOption[]
export function initialService(options: ServiceOption[]): ServiceOption | null
export function neighborhoodTop(groups: BeautyTopPriceComparison["groups"]): BeautyTopPriceComparison["groups"][number] | null
export type PriceVerdict = { kind: "cheaper" | "pricier" | "same"; gap: number } | null   // null = 비교 안 함
export function priceVerdict(option: ServiceOption): PriceVerdict
export type CalcLine = { kind: "same" } | { kind: "up"; lose: number } | { kind: "down"; need: number }
export function calculatorLine(current: number, next: number): CalcLine
export const PRICE_STEP = 1000, PRICE_MIN = 1000, PRICE_MAX = 200000
```

- [x] **Step 1: 실패하는 테스트** (설계 5절·12·22번)

```ts
const groups = [g("eyelash_perm", "속눈썹펌", 12, 50000), g("extension", "속눈썹 연장", 9, 55000), g("lower", "아래 속눈썹펌", 7, 20000)]
const prices = [p("extension", 60000), p("lower", 20000), p("nutrition", 30000), p(null, 99000)]
expect(orderedServices(groups, prices).map((o) => o.serviceId)).toEqual(["extension", "lower", "nutrition"])
expect(initialService(orderedServices(groups, prices))?.serviceId).toBe("extension")
expect(orderedServices(groups, [p("eyelash_perm", 40000), p("eyelash_perm", 45000), p("eyelash_perm", 50000), p("eyelash_perm", 60000)])[0].ourPrice).toBe(45000)   // Review Focus 2
expect(priceVerdict(opt(45000, 50000, 12))).toEqual({ kind: "cheaper", gap: 5000 })
expect(priceVerdict(opt(60000, 55000, 9))).toEqual({ kind: "pricier", gap: 5000 })
expect(priceVerdict(opt(20000, 20000, 7))).toEqual({ kind: "same", gap: 0 })
expect(priceVerdict(opt(30000, null, 2))).toBeNull()
expect(initialService([opt(30000, null, 2, "nutrition")])?.serviceId).toBe("nutrition")
expect(calculatorLine(45000, 45000)).toEqual({ kind: "same" })
expect(calculatorLine(45000, 50000)).toEqual({ kind: "up", lose: 10 })
expect(calculatorLine(45000, 40000)).toEqual({ kind: "down", need: 113 })
```

- [x] **Step 2: `npx vitest run src/domains/beautytop/flow/model/price.test.ts --maxWorkers=2` → FAIL**
- [x] **Step 3: 구현** — `orderedServices`: `service_id` 가 없거나 `price` 가 0 이하인 메뉴는 버린다. 같은 시술의 우리 가격은 가격을 정렬해 `(n−1)/2` 내림 자리(낮은 쪽 중앙값). 순서는 `groups` 순서로 우리 샵에 있는 것 먼저, 그다음 `groups` 에 없는 우리 시술을 가격표 순서로(median null, brands 0). `initialService`: `median !== null` 인 첫 항목, 없으면 첫 항목. `priceVerdict`: median 이 null 이면 null. `calculatorLine`: up 은 `floor((next−current)×100÷next)`, down 은 `ceil(current×100÷next)`(설계 5절 공식).
- [x] **Step 4: 같은 명령 → PASS**
- [x] **Step 5: 커밋** `[storefront] 뷰티탑 화면 개편: 처음 보여 줄 시술·보통 가격과의 차이·계산기 계산`

### Task 6: 동네 소식 모델과 날짜

**Files:**
- Create: `src/domains/beautytop/flow/model/area.ts`, `src/domains/beautytop/flow/model/dates.ts`
- Test: `src/domains/beautytop/flow/model/area.test.ts`, `src/domains/beautytop/flow/model/dates.test.ts`

**Interfaces:**
- Produces:

```ts
export type Crowd = "less" | "average" | "more"            // 덜 붐비는 편 / 평균쯤 / 붐비는 편
export function crowdVerdict(ours: number, average: number): Crowd
export function barWidths(ours: number, average: number): { ours: number; average: number }   // 큰 쪽 100, 정수 %
export function recentQuarter(monthly: BeautyTopLifecycleMonth[]): { opened: number; closed: number; firstMonth: number; lastMonth: number } | null
export function bboxAround(lat: number, lng: number, meters: number): [number, number, number, number]   // 서, 남, 동, 북
export function nearbyCount(center: { id: number; latitude: number; longitude: number }, tiles: BeautyTopMapTile[], radiusM?: number): number | null
// dates.ts
export function seoulDay(iso: string): { month: number; day: number }
export function periodMonth(period: string): number          // "2026-11" → 11
```

- [x] **Step 1: 실패하는 테스트** (설계 13·16·21번)

```ts
expect(crowdVerdict(1640, 1200)).toBe("less")
expect(crowdVerdict(1320, 1200)).toBe("average")
expect(crowdVerdict(1080, 1200)).toBe("average")
expect(crowdVerdict(980, 1200)).toBe("more")
expect(barWidths(1640, 1200)).toEqual({ ours: 100, average: 73 })
expect(recentQuarter([m("2026-09", 2, 3), m("2026-10", 8, 5), m("2026-11", 5, 1), m("2026-12", 1, 0, true)])).toEqual({ opened: 15, closed: 9, firstMonth: 9, lastMonth: 11 })
expect(recentQuarter([m("2026-09", 2, 3), m("2026-11", 5, 1), m("2026-12", 1, 0, true)])).toBeNull()        // Review Focus 3
expect(nearbyCount(center, [{ mode: "points", truncated: true, total: 401, items: [] }])).toBeNull()
expect(nearbyCount(center, [tileWith(center, at(0), at(250), at(310))])).toBe(1)        // 자기 자신·310m 제외
expect(seoulDay("2026-11-30T20:00:00Z")).toEqual({ month: 12, day: 1 })
expect(periodMonth("2026-11")).toBe(11)
```

- [x] **Step 2: 두 파일 vitest → FAIL**
- [x] **Step 3: 구현** — `crowdVerdict`: `ours > average × 1.1` 이면 less, `ours < average × 0.9` 이면 more, 그 밖은 average(경계 포함). `recentQuarter`: `partial: false` 인 마지막 세 달이 연달아(월이 하나씩) 있을 때만. `nearbyCount` 는 설계가 인용한 README 의 `nearbyCount` 와 같은 규칙(모든 타일이 `points`·`truncated: false`·`items.length === total` 이 아니면 null, id 로 중복 제거, 하버사인 거리). `seoulDay` 는 `Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" })` 의 `formatToParts`.
- [x] **Step 4: 같은 명령 → PASS**
- [x] **Step 5: 커밋** `[storefront] 뷰티탑 화면 개편: 동네 붐빔 판정·석 달 개폐업·근처 샵 수·날짜 계산`

### Task 7: 화면 틀, 공용 부품, 문구 namespace, 주소 옮기기

**Files:**
- Create: `src/domains/beautytop/flow/parts/{flow-frame,flow-header,slot-number,flow-row,bottom-button,footnote}.tsx`, `src/i18n/messages/{ko,en,ja}/beautytopFlow.json`, `src/app/[countryCode]/(fullscreen)/beautytop/page.tsx`(임시로 1번 자리 표시)
- Modify: `src/i18n/load-messages.ts`
- Delete: `src/app/[countryCode]/(main)/beautytop/page.tsx`

**Interfaces:**
- Produces:

```tsx
<FlowFrame variant="card" | "wide" shopName?: string header?: ReactNode>   // 모바일은 화면 전체, lg(1024px) 이상은 설계 8절: 흰 띠 64px(내용 1080) + 회색 바탕 가운데 520×784 흰 카드(모서리 24). wide 는 6번 두 칸
<FlowHeader brand?: boolean right?: ReactNode back?: string />           // brand: BrandLogo(appearance="light") + 세로선 + "뷰티탑"(→ /beautytop). 아몬드영 → "/". 모바일은 1·3번만 brand, 나머지는 뒤로 화살표 동그라미. PC 카드 안 뒤로는 "< 결과로 돌아가기" 같은 글자 링크
<SlotNumber value: number size?: "hero" | "title" | "row" />            // 자리마다 위아래로 돌다 왼쪽부터 0.25초씩 늦게 멈춤, aria-label 은 완성된 숫자
<FlowRow href? title sub? locked? delay? />                               // 회색 바탕 hover, 화살표 밀림, 아래에서 차례로 올라오기
<BottomButton disabled? onClick? href? tone?: "primary" | "gray" />       // 파란 #1b64da, 맨 아래 하나
<Footnote>…</Footnote>                                                     // 13px 회색 바닥 문구
```

- [x] **Step 1: 부품을 만든다.** 크기·색·움직임은 설계 2·6절과 시안 값(제목 26px/36px, 본문 16~17px, 등수 60px, 파랑 `#1b64da`, 글자 `#191f28`, 보조 `#4e5968`, 회색 바탕 `#f2f4f6`). 움직임 keyframes 는 `globals.css` 가 아니라 부품 옆 Tailwind arbitrary animation 또는 컴포넌트 CSS 모듈 하나에 둔다. `prefers-reduced-motion` 이면 끈다.
- [x] **Step 2: `beautytopFlow.json` 세 벌을 만들고 `MESSAGE_NAMESPACES` 에 더한다.** 키는 화면별 묶음(`main`, `search`, `missing`, `loading`, `wait`, `confirm`, `masked`, `lock`, `result`, `rank`, `top`, `price`, `area`, `map`, `common`). 문구는 설계 4·5절과 13절을 ICU 자리표시자로(`"{gugun} {category} 샵 {total}곳 중"`, `"{month}월 {day}일보다 리뷰가 {delta}개 늘었어요"` 등). 이후 태스크는 자기 화면 키를 이 파일에 더한다.
- [x] **Step 3: `(main)/beautytop/page.tsx` 를 지우고 `(fullscreen)/beautytop/page.tsx` 에 FlowFrame + FlowHeader(brand) 만 있는 1번 자리를 둔다.** `generateMetadata` 는 지운 파일의 것(`NOINDEX`)을 옮긴다.
- [x] **Step 4: `npm run dev` 로 `/kr/beautytop` 을 모바일 폭과 1280 폭에서 열어 쇼핑몰 머리글이 없고 로고 링크가 맞는지, `/kr/beautytop/opening` 이 그대로 뜨는지 본다.** 사용자가 띄워 둔 서버가 있으면 그것을 쓴다.
- [x] **Step 5: `npx tsc --noEmit` 후 커밋** `[storefront] 뷰티탑 화면 개편: 쇼핑몰 머리글 없는 화면 틀과 공용 부품`

### Task 8: 1번 샵 이름 넣기, 2번 샵 고르기, 못 찾았을 때

**Files:**
- Create: `src/domains/beautytop/flow/screens/{name-step,pick-step,missing-step}.tsx`, `src/app/[countryCode]/(fullscreen)/beautytop/search/page.tsx`
- Modify: `src/app/[countryCode]/(fullscreen)/beautytop/page.tsx`

**Interfaces:**
- Consumes: `/api/beautytop/teaser?search=` (Task 3), parts (Task 7)
- Produces: 2번 줄 링크 `/beautytop/{id}?name={샵 이름}` (가린 결과가 이름을 쓴다)

- [x] **Step 1: 1번** — 설계 4절 1번 + 13절 4번. `?q=` 가 있으면 입력칸에 채운다. 두 글자 미만이면 "다음" 불투명도 0.3·눌리지 않음, 칸 아래 "두 글자 이상 넣어 주세요". 다음 → `/beautytop/search?q=…`. 서버에서 `getBeautyTopAccess()` 가 `anonymous` 이면 다음은 `/login?redirect_to=/{countryCode}/beautytop/search?q=…`(인코딩)로 보낸다.
- [x] **Step 2: 2번** — 서버 페이지에서 로그인 확인(없으면 위 로그인 주소로 redirect). 클라이언트에서 teaser 검색. 제목 위 "**{q}** 검색 결과" + 파란 "고치기"(→ `/beautytop?q=`). 줄은 샵 이름 + "{gugun} {dong} · {category}"(dong 이 없으면 빼고). 맨 아래 "우리 샵이 안 보여요" → 못 찾았을 때. 결과 0곳이면 바로 못 찾았을 때 화면을 그린다. 503·BUSY 는 잠시 뒤 다시(Task 9 의 `WaitStep` 을 쓴다).
- [x] **Step 3: 못 찾았을 때** — 설계 5절. 다시 찾기 → `/beautytop?q=`.
- [x] **Step 4: dev 서버에서 로그아웃 상태·로그인 상태로 1 → 2 → 못 찾았을 때 → 고치기를 눌러 본다.** 두 글자 경계, 한글 조합 중 입력, 로그인 뒤 2번 복귀를 확인한다.
- [x] **Step 5: `npx tsc --noEmit` 후 커밋** `[storefront] 뷰티탑 화면 개편: 샵 이름 넣기·샵 고르기·못 찾았을 때`

### Task 9: 3번 앞의 판단 — 확인, 가린 결과, 잠금 안내, 가져오는 중, 잠시 뒤 다시

**Files:**
- Create: `src/app/[countryCode]/(fullscreen)/beautytop/[shopId]/layout.tsx`, `[shopId]/lock/page.tsx`, `src/domains/beautytop/flow/screens/{premium-gate,confirm-step,masked-result,lock-step,loading-step,wait-step}.tsx`, `src/domains/beautytop/flow/return-shop.ts`
- Test: `src/domains/beautytop/flow/return-shop.test.ts`

**Interfaces:**
- Consumes: `openPremium`, `acknowledgePremiumUse`, `BeautyTopError` (client.ts), teaser summary (Task 3), `areaOf` 와 같은 filters 판정(Task 4)
- Produces:

```ts
// return-shop.ts
export const RETURN_SHOP_KEY = "beautytop:return-shop"
export function rememberReturnShop(storage: Pick<Storage, "setItem">, shopId: number): void
export function takeReturnShop(storage: Pick<Storage, "getItem" | "removeItem">): number | null   // 읽고 지운다, 숫자 아니면 null
// premium-gate.tsx: 자식(3번 이하 화면)은 회원 토큰이 열린 뒤에만 그린다
```

- [x] **Step 1: `return-shop` 실패하는 테스트**

```ts
it("round-trips and clears", () => { const s = memoryStorage(); rememberReturnShop(s, 14187); expect(takeReturnShop(s)).toBe(14187); expect(takeReturnShop(s)).toBeNull() })
it("rejects junk", () => { const s = memoryStorage({ [RETURN_SHOP_KEY]: "1;alert(1)" }); expect(takeReturnShop(s)).toBeNull() })
```

- [x] **Step 2: vitest → FAIL, 구현(`teaser.ts` 의 `parseShopId` 와 같은 규칙), → PASS**
- [x] **Step 3: layout** — 서버에서 `shopId` 가 숫자가 아니면 `notFound()`. 접근을 `getBeautyTopAccess()` 로 나눈다: `anonymous` → 로그인으로 redirect(돌아올 곳은 지금 주소). `nonMember` → 가린 결과(자식 대신). `member` → `PremiumGate`.
- [x] **Step 4: `PremiumGate`** — 마운트 때 `openPremium()`. 성공이면 자식. `CONFIRMATION_REQUIRED` → `ConfirmStep`(설계 13절 2번 문구, 남은 날 `withdrawalDaysRemaining`, 왼쪽 회색 "나중에 볼게요" → 가린 결과, 오른쪽 파랑 "지금 볼게요" → `acknowledgePremiumUse()` → 자식). 이 회원의 가린 결과에서 가린 곳을 누르면 다시 ConfirmStep. `MEMBERSHIP_REQUIRED` → 가린 결과. `RATE_LIMITED`·`UNAVAILABLE` → `WaitStep`(설계 5절, `retryAfterSeconds` 를 1초마다 줄이고 0 이면 "다시 시도" 켜짐 → 다시 openPremium). `LOGIN_REQUIRED` → 로그인 redirect.
- [x] **Step 5: `MaskedResult`** — teaser summary 의 구·군 같은 업종 범위(filters 키 셋)로 "{gugun} {category} 샵 {total}곳 중", 등수 자리 흐린 "?등", 비회원은 등수 카드 아래 줄 없음·회원(확인 미룸)은 "멤버십 회원은 등수를 볼 수 있어요", 네 줄은 제목과 자물쇠만. 첫 줄 샵 이름은 `?name=`(없으면 생략). 누르면 비회원은 `/beautytop/{id}/lock`, 회원은 ConfirmStep.
- [x] **Step 6: `LockStep`** — 설계 5절 잠금 안내 문구(체크 둘째 줄은 "내 가격이 동네 보통 가격보다 싼지 비싼지"). 버튼 "멤버십 가입하고 보기" 누를 때 `rememberReturnShop(sessionStorage, id)` 후 기존 페이지와 같은 주소(`/login?redirect_to=/{countryCode}/mypage/membership`)로 간다.
- [x] **Step 7: `LoadingStep`** — 설계 4절 자료 가져오는 중(고른 샵 이름, 깜빡이는 회색 칸). 3번이 자료를 기다리는 동안 그린다(재생용 버튼 없음).
- [x] **Step 8: dev 서버에서 세 계정 상태(비회원, 가입 7일 안 회원, 7일 지난 회원)로 `/beautytop/{id}` 와 `/beautytop/{id}/price` 를 바로 열어 본다(Review Focus 4).** 7일 안 회원 계정이 없으면 사용자에게 묻는다. 지금 볼게요는 실제 혜택 사용 기록이 남으므로 누르기 전에 사용자에게 확인한다.
- [x] **Step 9: `npx tsc --noEmit` 후 커밋** `[storefront] 뷰티탑 화면 개편: 환불 확인·가린 결과·잠금 안내·기다림 화면`

### Task 10: 회원 자료 훅과 3번 결과

**Files:**
- Create: `src/domains/beautytop/flow/use-flow-data.ts`, `src/domains/beautytop/flow/screens/result-step.tsx`, `src/app/[countryCode]/(fullscreen)/beautytop/[shopId]/page.tsx`

**Interfaces:**
- Consumes: `useBeautyTop`(기존), `useArea`(기존), 모델(Task 4~6)
- Produces (이후 화면이 쓴다):

```ts
export function useFlowShop(id: number): UseQueryResult<BeautyTopShop>                 // resource shop, kind SHOP
export function useFlowPosition(id: number): UseQueryResult<BeautyTopPosition>         // sort reviews
export function useRankAt(area: Area | null, rank: number | null): UseQueryResult<BeautyTopRankItem | null>   // ranking sort reviews page_size 1 page rank
export function usePriceComparison(area: Area | null): UseQueryResult<BeautyTopPriceComparison>
export function useAreaMarket(area: Area | null): { gu: UseQueryResult<BeautyTopMarketDetail>; sido: UseQueryResult<BeautyTopMarketDetail> }   // useArea("market") 둘
export function useAreaLifecycle(area: Area | null): UseQueryResult<BeautyTopLifecycle & { monthly?: BeautyTopLifecycleMonth[] }>
```

`useRankAt` 은 `page_size: 1, page: rank` 로 그 등수 한 곳을 받는다. 결과 화면은 등수를 먼저 그리고 나머지를 둘씩 부른다(설계 10절, 클라이언트 동시 2개).

- [x] **Step 1: 훅을 만든다.** 쿼리 키는 기존 `useBeautyTop`·`useArea` 규칙을 따른다.
- [x] **Step 2: `ResultStep`** — 설계 4절 3번과 13절 5·6·9·10·14·17번. `resultCase` 별:
  - `ranked`: 카드 "{shop.name}" / "{gugun} {category} 샵 {total}곳 중" / SlotNumber(hero) "등" / 리뷰 증감 줄(`reviewChange` 가 null 이면 숨김; 0 은 변동 없음, 음수는 줄었어요). 등수 줄 "리뷰 {reviewsToPass}개만 더 받으면 {rank−1}등이에요"(바로 위 = `useRankAt(rank−1)`).
  - `first`: 카드 "1등" 그대로, 등수 줄 "2등보다 리뷰가 {n}개 많아요"(n = 우리 − 2등), 1등 샵 줄 "우리 샵이 동네 1등이에요" → 4번.
  - `onlyShop`: 카드 "{gugun}에 {category} 샵은 / 우리 샵뿐이에요"(눌리지 않음), 등수 줄 숨김, 1등 샵 줄은 first 와 같다.
  - `noRank`: 숫자 자리 "아직 등수가 없어요"(30px 굵게 + 회색 점 셋 차례로 뜀) / "리뷰가 생기면 등수를 알려 드려요"(14px 회색), 카드 눌리지 않음, 등수 줄 숨김.
  - 1등 샵 줄(ranked): "{gugun} 1등 샵" / "{1등 이름} · 리뷰 {n}개"(`useRankAt(1)`).
  - 가격 줄: Task 5 로 "{시술} {가격} · 보통보다 {gap} 싸요|비싸요" / "· 보통 가격과 같아요" / 비교 없음은 "{시술} {가격}" / 가격표 없음은 "가격이 아직 올라오지 않았어요".
  - 동네 소식 줄: "{category} 샵이 덜 붐비는 편이에요|평균쯤이에요|붐비는 편이에요". 주민 자료가 없고 `recentQuarter` 가 0·0 이면 "석 달 동안 바뀐 곳이 없어요", 둘 다 없으면 둘째 줄 없이 제목만.
  - 바닥 "등수는 {month}월 {day}일에 셌어요"(`position.metrics_updated_at`).
  - 머리글: brand + 오른쪽 "샵 바꾸기"(→ `/beautytop`).
- [x] **Step 3: dev 서버에서 회원으로 결과를 열고, 시안 3번 모바일·PC 와 나란히 놓고 문구·크기·움직임을 맞춘다.** 경우별 화면은 실제 샵을 못 찾으면 훅 결과를 임시로 바꿔 확인하고 되돌린다.
- [x] **Step 4: `npx tsc --noEmit` 후 커밋** `[storefront] 뷰티탑 화면 개편: 3번 결과 화면과 회원 자료 훅`

### Task 11: 4번 등수 자세히와 1등 샵

**Files:**
- Create: `src/domains/beautytop/flow/screens/{rank-step,top-step}.tsx`, `[shopId]/rank/page.tsx`, `[shopId]/top/page.tsx`

**Interfaces:**
- Consumes: `useFlowShop`, `useFlowPosition`, `useRankAt`, `pickRankScopes`, `neighborRanks`, `reviewsToPass`, `initialService`, `orderedServices`

- [x] **Step 1: `RankStep`** — 설계 4절 4번, 13절 5·10번. 제목 "리뷰 {n}개만 더 받으면 / {rank−1}등이에요"(n 은 SlotNumber), first·onlyShop 은 "{gugun}에서 / 1등이에요"(1등만 파랑) + "2등 샵보다 리뷰가 {n}개 많아요."(onlyShop 은 설명 없음). 설명 "지금 우리 샵 리뷰는 {n}개예요." 네 줄은 `pickRankScopes` 의 있는 것만 "{gugun} {category}", "{gugun} 모든 업종", "전국 {category}", "전국 모든 업종" 순으로 "{rank}등 / {total}곳". 아래 목록 제목은 "바로 위에 있는 샵"(first 는 "바로 아래 있는 샵"), 항목은 `neighborRanks` 로 `useRankAt` 각각, 비면 목록을 숨긴다. 바닥 "리뷰가 많은 순서예요. 매출이나 실력 순서가 아니에요 · 등수는 {month}월 {day}일에 셌어요".
- [x] **Step 2: `TopStep`** — 설계 4절 1등 샵, 13절 15번. 1등 = `useRankAt(area, 1)` 의 id 로 `useFlowShop`. 제목 "{gugun} 1등은 / {이름}이에요", 리뷰 막대 둘(왼쪽에서 자람). 비교 줄: "{시술} 가격 — 1등 샵 {가격} / 우리 샵 {가격}"(시술은 우리 `initialService`, 1등 샵에 같은 `service_id` 가 없으면 줄을 숨김), "인스타 올리는 간격 — 1등 샵 {n}일마다 / 우리 샵 {m}일마다"(`posting.median_gap_days`; 1등 샵 `posting.status === "STALE"` 이면 줄을 숨김, 우리 값이 없으면 "우리 샵 —"). 바닥 "공개된 숫자를 나란히 놓은 거예요. 잘되는 이유를 뜻하지는 않아요 · 등수는 {month}월 {day}일에 셌어요". first·onlyShop 으로 이 주소에 오면 4번으로 redirect.
- [x] **Step 3: dev 서버에서 시안과 나란히 맞춘다.**
- [x] **Step 4: `npx tsc --noEmit` 후 커밋** `[storefront] 뷰티탑 화면 개편: 등수 자세히와 1등 샵 화면`

### Task 12: 5번 우리 샵 가격

**Files:**
- Create: `src/domains/beautytop/flow/screens/{price-step,service-sheet,price-calculator}.tsx`, `[shopId]/price/page.tsx`

**Interfaces:**
- Consumes: `orderedServices`, `initialService`, `neighborhoodTop`, `priceVerdict`, `calculatorLine`, `PRICE_*`, `usePriceComparison`, `useFlowShop`, `seoulDay`

- [x] **Step 1: `PriceStep`** — 설계 4절 5번, 13절 7·12·22번. 칩 "{시술} ▾" → `ServiceSheet`(제목 "어떤 시술을 볼까요?", 설명 "동네에서 가격을 올린 샵이 많은 순서예요.", 줄 "{이름}" / "우리 샵 {가격} · 동네 {brands}곳" 또는 "· 동네 비교 없음", 고른 것에 체크, 바깥 누르면 닫힘, 모바일은 아래에서, PC 는 카드 안 아래에서). 제목: verdict 있으면 "{시술} {가격}은 / 동네 보통 가격보다 / {gap} 싸요|비싸요"(같으면 "동네 보통 가격과 / 같아요"), 설명 "{gugun} {category} 샵 {brands}곳의 가격으로 계산했어요 · {month}월 {day}일 확인"(`newest_observed_at`). verdict 가 null 이면 "우리 샵 {시술}은 / {가격}이에요" + "동네에 가격을 올린 샵이 3곳이 안 돼서 비교는 하지 않았어요." 우리 가격표가 비면 `neighborhoodTop` 으로 "동네 {시술}은 / 보통 {median}이에요" + "우리 샵 가격은 아직 올라오지 않았어요." + 계산기 숨김.
- [x] **Step 2: `PriceCalculator`** — − 가격 + (입력칸 없음), 1,000원씩 1,000~200,000, 시작은 고른 시술의 우리 가격, 시술을 바꾸면 다시 시작. `calculatorLine` 으로 "지금 가격이에요 / + 를 눌러 가격을 올려 보세요", "손님 100명 중 {lose}명이 안 와도 / 버는 돈은 지금과 같아요", "손님이 100명에서 {need}명으로 늘어야 / 버는 돈이 지금과 같아요". 금액은 누를 때마다 SlotNumber 로 다시 돈다. 바닥 "가격만 놓고 한 계산이에요. 실제 매출을 맞히는 건 아니에요."
- [x] **Step 3: dev 서버에서 시안(원래 캔버스 5번, 결정 캔버스 "처음 보여 줄 시술 고르기" 세 장)과 맞춘다.**
- [x] **Step 4: `npx tsc --noEmit` 후 커밋** `[storefront] 뷰티탑 화면 개편: 우리 샵 가격·시술 고르기·계산기`

### Task 13: 6번 우리 동네 소식, 지도, 지도 크게 보기

**Files:**
- Create: `src/domains/beautytop/flow/kakao-map.tsx`, `src/domains/beautytop/flow/screens/{area-step,area-map-step}.tsx`, `[shopId]/area/page.tsx`, `[shopId]/area/map/page.tsx`
- Modify: `.env.template` (`NEXT_PUBLIC_KAKAO_MAP_JS_KEY=` 한 줄)

**Interfaces:**
- Consumes: `useAreaMarket`, `useAreaLifecycle`, `usePriceComparison`, `crowdVerdict`, `barWidths`, `recentQuarter`, `bboxAround`, `nearbyCount`, `periodMonth`, `queryBeautyTop`(map)
- Produces:

```tsx
<KakaoMap center={{ lat, lng }} pins={{ id, lat, lng }[]} heat={{ lat, lng, count }[]} onUnavailable={() => void} interactive?: boolean onSearchHere?: (bbox) => void />
```

- [x] **Step 1: `KakaoMap`** — `next/script` 로 `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${key}&autoload=false`, `kakao.maps.load` 뒤 지도. 키가 없거나 스크립트 오류·로드 실패면 `onUnavailable`. 우리 샵은 검은 점 + "우리 샵" 이름표(CustomOverlay), 다른 샵은 파란 점, 몰린 곳은 진하기를 count 로 정한 파란 원(Circle). 움직여도 다시 부르지 않는다. `interactive` 일 때만 위 가운데 "이 근처 샵 다시 찾기"를 그리고 누르면 지금 범위로 `onSearchHere`.
- [x] **Step 2: `AreaStep`** — 설계 4절 6번, 13절 11·13·14·18·21번. 제목 "우리 동네는 {category} 샵이 / {덜 붐비는 편|평균쯤|붐비는 편}이에요"(판정 부분 파랑), 설명 "샵 하나에 주민 {ours}명이에요. 평균은 {avg}명이에요.", 막대 둘 "우리 동네 / 주민 {ours}명"(파랑), "평균 / 주민 {avg}명"(회색) `barWidths`. 지도 카드 200px(누르면 `/area/map`, 아래 띠 "진할수록 샵이 몰린 곳", "크게 보기 >"): 우리 샵 좌표가 없거나 `onUnavailable` 이면 칸과 링크를 통째로 뺀다. 줄: "우리 동네 {category} 샵 {gu.shops}곳", "{시술} 보통 가격 {median}원"(Task 5 `initialService` 의 median, 없으면 줄 숨김이 아니라 "아직 없어요"), lifecycle 이 `available` 이고 `recentQuarter` 가 있으면 "석 달 동안 / {opened}곳 생기고 {closed}곳 닫았어요"(0·0 이면 "바뀐 곳이 없어요"). 바닥 "주민 수는 {month}월 기준이에요" 또는 "주민 수는 {month}월, 개업·폐업은 {first}~{last}월 기준이에요". 주민 자료(`population.available`·`residents_per_shop`)가 없으면 제목·설명·막대 대신 "우리 동네 소식" 제목만 두고 줄은 그대로.
- [x] **Step 3: 지도 자료** — 카드: `bboxAround(lat, lng, 600)` zoom 16(clusters → heat) 과 `bboxAround(lat, lng, 300)` zoom 18(points → pins), `sido`·`category` 를 보낸다(`gugun` 은 뺀다, 원이 구 경계를 넘을 수 있다).
- [x] **Step 4: `AreaMapStep`(모바일만)** — 설계 4절 지도 크게 보기, 13절 16번. 위 흰 동그라미 뒤로(→ 6), 흰 알약 "우리 동네 {category} 샵", 검은 알약 "이 근처 샵 다시 찾기", 아래 판 "이 지도 안에 {total}곳이 있어요", `nearbyCount` 가 숫자면 "우리 샵 근처 300m 안에 {n}곳 넘게 있어요."(null 이면 숨김; `truncated` 면 bbox 를 넷으로 나눠 한 번 더 받고 그래도 불완전하면 숨김), 점 색 설명, 파란 "동네 소식으로 돌아가기". lg 이상에서 이 주소로 오면 `/area` 로 redirect.
- [x] **Step 5: PC 두 칸** — lg 이상에서 `AreaStep` 은 왼쪽 440px(결과로 돌아가기, 제목·설명, 막대, 줄, 점 색 설명, 바닥 문구) + 오른쪽 남은 폭 큰 지도(`interactive`, 오른쪽 아래 + − 확대). 지도 크게 보기 화면은 없다(설계 8절).
- [x] **Step 6: 카카오 키를 사용자에게 받아 로컬 `.env.local` 에만 넣고 dev 서버에서 지도·키 없음·좌표 없음 세 경우를 본다.** 키를 커밋하지 않는다.
- [x] **Step 7: `npx tsc --noEmit` 후 커밋** `[storefront] 뷰티탑 화면 개편: 우리 동네 소식·카카오 지도·지도 크게 보기`

### Task 14: 가입 완료 화면에서 돌아오기

**Files:**
- Create: `src/app/[countryCode]/(mypage)/mypage/membership/subscribe/success/beautytop-return.tsx`
- Modify: `src/app/[countryCode]/(mypage)/mypage/membership/subscribe/success/page.tsx`, `src/i18n/messages/{ko,en,ja}/mypage.json`

**Interfaces:**
- Consumes: `takeReturnShop`, `RETURN_SHOP_KEY` (Task 9)

- [x] **Step 1: `BeautytopReturn`(client)** — 마운트 때 `takeReturnShop(sessionStorage)`. 번호가 있으면 지금의 주황 "쇼핑 계속하기" 자리를 주황 "우리 샵 등수 보러 가기"(→ `/beautytop/{id}`)로 바꾸고 그 아래 회색 글자 링크 "쇼핑 계속하기"를 둔다. 없으면 지금 버튼 그대로. 페이지는 지금 버튼을 이 컴포넌트로 감싼다.
- [x] **Step 2: `withdrawNotice` 셋째 줄을 "멤버십가 구매·웰컴딜·전용 쿠폰·뷰티탑 등수 보기를 한 번이라도 쓰면 환불이 어려워요."로 바꾸고 en·ja 도 같은 뜻으로 고친다.**
- [x] **Step 3: dev 서버에서 잠금 안내 → 가입 완료(결제는 하지 않고 `/mypage/membership/subscribe/success` 를 직접 연다) → 등수 보러 가기 → 환불 확인까지 본다. 새로고침하면 버튼이 원래대로인지 본다.**
- [x] **Step 4: `npx tsc --noEmit` 후 커밋** `[storefront] 멤버십 가입 완료: 뷰티탑에서 왔으면 우리 샵 등수 보러 가기를 보여 준다`

### Task 15: 마무리 확인

- [x] **Step 1: `npx vitest run src/domains/beautytop src/lib/beautytop --maxWorkers=2` → 전부 PASS**
- [x] **Step 2: `npx tsc --noEmit` → 오류 0**(develop 에 원래 있던 오류 47건은 그대로, 뷰티탑 오류 0)
- [x] **Step 3: `npm run build` → 성공**(`"use server"` 파일, 라우트 충돌 `/beautytop` 확인)
- [ ] **Step 4: 시안 두 캔버스의 화면을 하나씩 열어 둔 채 dev 서버 화면과 대조한 목록을 사용자에게 보고한다.** 다른 점은 고치거나, 고치지 않을 이유를 적는다.
- [x] **Step 5: 설계와 달라진 점이 있으면 설계 문서를 같은 브랜치에서 고친다.** PR 은 사용자가 말할 때 올린다.
