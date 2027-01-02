# 고객 장부 3단계 — 화면 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 관리자 화면에서 예시 질문을 누르면 답(숫자·묶음 막대·추이·격자)과 그 답을 만든 고객들의 격자가 나오고, 명단을 내려받을 수 있다. 질문을 글로 묻는 것은 4단계다 — 이 단계의 질문은 서버가 주는 예시 목록이다.

**Architecture:** 두 부분이다. **A(서버, analytics)** 는 화면에 필요한데 계산기에 아직 없는 것 넷을 더한다: 예시 목록, 돌린 쿼리 글, 패턴에 걸린 상품 이름, 격자 칸의 내역. **B(admin-web)** 는 화면이다 — 계산은 전부 서버가 하고 화면은 받은 모양을 그린다. 판단이 드는 로직(기간 축, 색, 숫자 표기, CSV)은 순수 함수로 빼서 스펙으로 지키고, 컴포넌트는 얇게 둔다.

**Tech Stack:** A — NestJS, postgres.js, zod, jest. B — Next.js 15(App Router), React 19, TanStack Query 5, Tailwind 4, `src/components/ui`(기존 부품), recharts(추이 막대만), jest(순수 함수 스펙).

**Spec:** `docs/superpowers/specs/2026-12-20-customer-ledger-query-design.md` (§2 목표, §5 답의 모양과 화면, §8 안전). 앞 단계 계획: `…-stage1-load.md`, `…-stage2-engine.md`.

**누가 만드는가:** A 는 2단계를 만든 세션이 이어서 한다(전용 계정으로 도는 쿼리가 늘어난다). B 는 다른 세션이 맥락 없이 만들 수 있게 썼다 — B 를 만드는 사람은 아래 «B 가 알아야 할 서버 계약» 과 스펙 §5 만 읽으면 된다.

## Global Constraints

- 공개 레포다. 고객 이름·번호, 판매처 실명, 실제 고객 수·매출 숫자를 코드·테스트·문서·커밋에 적지 않는다. 테스트 값은 지어낸다.
- 화면에 고객은 **고객 키**로만 보인다(`C-` 로 시작하는 코드나 `u:` 로 시작하는 회원 표시). 이름·연락처를 부르는 API 를 이 화면에서 부르지 않는다.
- 화면은 계산하지 않는다. 합계·비율·순위는 서버가 준 값을 그대로 보인다. 화면이 하는 셈은 표기(억·만)와 색 농도뿐이다.
- 연·분기·월 바꾸기, 묶음 고르기, 명단 받기는 같은 명세를 다시 보내는 것이다. 화면이 명세를 고치지 않는다.
- 작은 글씨를 늘리지 않는다. 정상 상태의 안내문은 숨기고, 조심할 점·쿼리·걸린 상품 이름은 눌러야 펼쳐진다.
- 새 HTTP 경로는 `@RequirePermission('analytics.ledger.read')`. 경로를 더하면 가드 명단 넷을 함께 고친다: `scripts/security/idor-reviewed.spec.ts`(항목과 개수 둘), `scripts/security/route-classification.spec.ts` 의 `READ_VIA_WRITE_VERB`(POST 인 조회만).
- 새 화면 경로는 `RouteGuard screen="…"` 과 `apps/admin-web/src/lib/auth/screen-access.ts` 한 줄. 역할 이름으로 가리지 않는다.
- jest 는 `--runInBand` 로, 패턴은 폴더 경계까지 쓴다(`features/customer-ledger/`). **이 워크트리 폴더 이름에 `ledger-query` 가 들어 있어 `--testPathPattern="ledger-query"` 는 저장소 전체를 돌린다.**
- 검증 게이트: 루트 `npm run type-check` 0, `(cd apps/admin-web && npx tsc --noEmit)` 0, `npx jest --maxWorkers=2` 에서 새 실패 0(이 컴퓨터에서 원래 빨간 한국어 시각 표기 스펙 7개는 그대로다).

## Review Focus

1. 명세에 상품 패턴이 없으면 걸린 상품 이름 요청은 DB 에 가지 않고 빈 답이다 → Task A3.
2. 격자 칸 내역의 고객 키·기간은 바인드 변수로 가고, 기간 글자가 날짜 모양이 아니면 400 이다 → Task A4.
3. 답이 0 이거나 근거 고객이 없을 때 화면이 깨지지 않는다(빈 격자, `0`, 막대 없음) → Task B2 의 순수 함수 스펙.
4. 기간 축이 해·분기 경계를 바르게 넘는다(12월 → 1월, Q4 → Q1), 칸이 없는 기간도 축에 있다 → Task B2.
5. 금액 하나가 유난히 커도 나머지 칸의 색이 다 같은 색이 되지 않는다 → Task B2.
6. 서버가 400(식 오류)·429(바쁨)·503(꺼짐)을 줄 때 화면이 그 뜻을 한 줄로 보이고 앞의 답을 지우지 않는다 → Task B3.

---

## Part A — 서버 (analytics)

A 의 파일은 전부 `apps/analytics/src/features/ledger-query/` 아래다. 실행은 모두 `LedgerQueryRunner` 의 줄 세우기·견적·시간 제한을 탄다.

### Task A1: 예시 질문 목록을 서버가 준다

**Files:**
- Move: `scripts/ops/customer-ledger/example-specs.ts` → `apps/analytics/src/features/ledger-query/domain/ledger-examples.ts` (이름 `LEDGER_EXAMPLES`)
- Modify: `scripts/ops/customer-ledger/try-specs.ts`(가져오는 곳), `api/ledger-query.controller.ts`, `ledger-query.service.ts`
- Test: `domain/ledger-examples.spec.ts`

**Interfaces:**
- Produces: `LEDGER_EXAMPLES: readonly { id: string; question: string; spec: Record<string, unknown> }[]` (`id` 는 `gone-big` 같은 영문 소문자·하이픈, 겹치지 않는다) / `GET /ledger/examples` → 그 배열.

- [ ] **Step 1: 스펙** — 예시마다 `parseLedgerSpec(spec)` 이 throw 하지 않는다 / `id` 가 겹치지 않고 `^[a-z0-9-]+$` / 예시마다 `title` 과 `reading` 이 있다(화면이 «이렇게 읽었습니다» 를 그린다).
- [ ] **Step 2: 실패 확인 → Step 3: 옮기고 `id`·빠진 `reading` 을 채운다 → Step 4: 통과 확인** — `npx jest --runInBand --testPathPattern="ledger-query/domain/ledger-examples"`.
- [ ] **Step 5: 경로를 더하고 가드 명단을 고친다**(GET 이라 `READ_VIA_WRITE_VERB` 는 아니다). `npx jest --runInBand scripts/security libs/authorization`.
- [ ] **Step 6: Commit** — `[analytics] 고객 장부 예시 질문 목록`

### Task A2: 답에 돌린 쿼리 글을 싣는다

**Files:** Modify `read-model/ledger-query.runner.ts`, Test `read-model/ledger-query.runner.integration.spec.ts`

**Interfaces:**
- Produces: `LedgerResult.query: string` — 돌린 쿼리 글. 바인드 변수 자리는 `$1::date` 꼴 그대로다(값은 싣지 않는다 — 상품 패턴은 명세에 이미 있다).

- [ ] **Step 1: 스펙** — `run` 결과의 `query` 가 `with l as` 로 시작하고 세미콜론이 없으며 `ledger_lines_itest_…`(테스트 원본 이름)를 담는다.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인** — `DATABASE_URL=<스크래치> npx jest --runInBand --testPathPattern="ledger-query/read-model/"`.
- [ ] **Step 5: Commit** — `[analytics] 고객 장부 답에 돌린 쿼리 글을 싣는다`

### Task A3: 패턴에 걸린 상품 이름

**Files:** Modify `domain/ledger-sql.ts`, `read-model/ledger-query.runner.ts`, `ledger-query.service.ts`, `api/ledger-query.controller.ts`, `api/ledger-query.dto.ts` / Test `domain/ledger-sql.spec.ts`, `read-model/ledger-query.runner.integration.spec.ts`, `ledger-query.service.spec.ts`

**Interfaces:**
- Produces:
  - `compileLedgerMatched(spec, { today, limit, source? }): { text; params }` — `l`(명세의 `lines_where`·패턴 그대로)에서 `is_match` 인 줄을 상품 이름으로 묶는다. 결과 한 줄·한 칸 `result json` = `{ count, names: [{ name, amount, customers }] }`, `names` 는 금액 큰 순 `limit` 개, `count` 는 걸린 이름 전체 수.
  - `LedgerQueryRunner.matched(spec, { source? }): Promise<{ count: number; names: { name: string; amount: number; customers: number }[] }>` — `spec.product_pattern` 이 없으면 DB 에 가지 않고 `{ count: 0, names: [] }`. 한도 60.
  - `POST /ledger/matched` 본문 `{ spec }` → 위 모양.

- [ ] **Step 1: 스펙** — 통합(2단계 픽스처: 테이프 T, 글루 G): 패턴 `테이프` → `count` 1, `names[0]` 은 `{ name: '테이프 T', customers: 2 }` 이고 금액은 A·C 의 테이프 줄 합 / 패턴 `테이프|글루` → `count` 2, 금액 큰 순 / 패턴 없음 → 빈 답(가짜 실행부가 불리지 않는다) / 깨진 정규식 → `BadRequestError`. 문자열 수준: 패턴이 글에 섞이지 않는다.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 → Step 5: 경로·가드 명단(POST 조회 → `READ_VIA_WRITE_VERB`)**
- [ ] **Step 6: Commit** — `[analytics] 고객 장부 — 상품 패턴에 걸린 이름을 보여 준다`

### Task A4: 격자 칸의 내역

**Files:** A3 과 같은 파일들.

**Interfaces:**
- Produces:
  - `LedgerQueryRunner.cell(input: { key: string; period: string; zoom: LedgerZoom; source? }): Promise<{ count: number; amount: number; items: { name: string; amount: number; qty: number }[] }>` — 그 고객의 그 기간(`period` 는 기간 시작일, `period ≤ ordered_on < period + 1 단위`) 줄을 상품 이름으로 묶어 금액 큰 순 8개. `count` 는 상품 이름 수, `amount` 는 기간 합.
  - `POST /ledger/cell` 본문 `{ key: string(1~255자); period: 'YYYY-MM-DD'; zoom: 'y'|'q'|'m' }`.
- 고객 키·기간은 바인드 변수다. 쿼리는 고정 글이라 식 검사 대상이 없다. 격자와 같은 금액이 나오게 `lines_where`·패턴은 적용하지 않는다 — 칸 내역은 «그 기간에 산 것 전부» 다(스펙 §2).

- [ ] **Step 1: 스펙** — 통합: 고객 A·8달 전·`m` → `items` 1개(테이프 T, 100,000) / 고객 A·그 해 1월 1일·`y` → 그 해 줄 합 / 없는 고객 → `{ count: 0, amount: 0, items: [] }` / `period: '2026-13-01'` 이나 `'x'` → DTO 검증 400(컨트롤러 스펙이 아니라 서비스 스펙에서 `BadRequestError`) / 키에 따옴표가 있어도 오류 없이 빈 답.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 → Step 5: 경로·가드 명단** — `idor-reviewed` 의 근거: 「관리자 고객 장부 — 고객 키는 코드이고 전 고객을 보는 것이 기능이다. 응답은 상품 이름·금액뿐이다」.
- [ ] **Step 6: 전체 게이트**(Global Constraints) **→ Commit** — `[analytics] 고객 장부 — 격자 칸의 내역`

---

## B 가 알아야 할 서버 계약

analytics 를 admin-web 은 `/api/proxy/analytics`(코드에서는 `ANALYTICS_SERVICE_BASE_URL`, `src/const/api-const.ts`)로 부른다. 기존 예: `src/lib/api/domains/analytics/customer-purchases.ts`.

```ts
type Scalar = number | string | null;
type Zoom = 'y' | 'q' | 'm';                       // 연 · 분기 · 월

// GET /ledger/examples
type LedgerExample = { id: string; question: string; spec: LedgerSpecView };

// 화면이 읽는 명세의 칸만 적는다. 나머지 칸은 그대로 서버에 되돌려 보낸다 — 화면이 명세를 고치지 않는다.
type LedgerSpecView = Record<string, unknown> & {
  title?: string;
  reading?: [label: string, text: string][];       // «이렇게 읽었습니다» 줄
  caveats?: string[];                               // 이 질문의 조심할 점
  shape: 'number' | 'bars' | 'trend' | 'grid';
  product_pattern?: string;                         // 있으면 «걸린 상품 이름» 을 보일 수 있다
  product_exclude?: string;
  trend?: { value: 'amount' | 'customers' | 'orders' };
};

// POST /ledger/run   { spec, zoom?: Zoom (기본 'm'), bin?: number | string }
type LedgerResult = {
  today: string;                                    // 'YYYY-MM-DD' 한국 날짜. reading·caveats 글의 '{today}' 를 이 값으로 바꿔 보인다
  measures: { name: string; label: string; unit?: string; money?: boolean }[];
  // 묶음이 없으면 measures 와 같은 순서의 값들. 묶음이 있으면 묶음마다 한 줄(빈 묶음은 없다, 200개까지).
  answer: Scalar[] | { bin: number | string; label: string; values: Scalar[] }[];
  total: number;                                    // 근거 고객 수
  columns: { name: string; label: string; money?: boolean }[];   // 격자 왼쪽 값 칸
  rows: { key: string; cols: Scalar[] }[];          // 근거 고객 위 300, 정렬돼 있다. cols 는 columns 순서
  cells: [key: string, period: string, amount: number][];        // period = 기간 시작일 'YYYY-MM-DD'. 0 인 칸은 없다
  trend: [period: string, value: number][];         // 근거 고객 전체의 기간별 값(오름차순). 값의 뜻은 spec.trend.value
  query: string;                                    // 돌린 쿼리 글
  ms: number;
};

// POST /ledger/list  { spec, bin? }  →  { columns: string[]; rows: Scalar[][] }   // 첫 칸 'customer_key'. 10만 줄까지
// POST /ledger/matched { spec }      →  { count: number; names: { name: string; amount: number; customers: number }[] }  // 60개까지
// POST /ledger/cell  { key, period, zoom }  →  { count: number; amount: number; items: { name: string; amount: number; qty: number }[] }  // 8개까지
```

- `bin` 은 묶음 답의 `answer[i].bin` 을 그대로 보낸다(수일 수도 글자일 수도 있다). 묶음을 골라도 `answer` 는 전체 묶음 그대로 오고 `total`·`rows`·`cells`·`trend` 만 그 묶음으로 좁혀진다.
- 오류: 400 은 «식이 틀렸다 / 질문이 무겁다» 이고 본문의 문구를 그대로 보인다. 429 는 «다른 질문을 계산하고 있습니다. 잠시 뒤 다시», 503 은 «고객 장부 질의가 꺼져 있습니다». 한 번에 하나만 도는 서버라 응답이 몇 초 걸릴 수 있다.
- 권한: `analytics.ledger.read`.

---

## Part B — admin-web

파일은 `apps/admin-web/src/` 아래다. 기존 화면 `features/customer-purchases/` 와 `app/(admin)/statistics/customers/page.tsx` 가 본보기다.

### Task B1: API 와 조회 훅

**Files:**
- Create: `lib/api/domains/analytics/ledger.ts`(위 타입과 호출 다섯), `lib/services/analytics/ledger.ts`(훅)
- Modify: `lib/api/domains/analytics/index.ts`, `lib/services/analytics/index.ts`(다른 도메인이 내보내는 방식 그대로)
- Test: `lib/services/analytics/ledger-keys.spec.ts`

**Interfaces:**
- Produces:
  - `ledgerApi.examples()`, `.run(spec, zoom, bin)`, `.list(spec, bin)`, `.matched(spec)`, `.cell(key, period, zoom)`
  - `ledgerQueryKeys.run(specId: string, zoom: Zoom, bin: number | string | null)` 등 — **키에 `undefined` 를 넣지 않는다**(없으면 `null`). `undefined` 가 든 키는 무효화가 조용히 안 먹는다.
  - `useLedgerExamples()`, `useLedgerRun(example | null, zoom, bin)`(`placeholderData: keepPreviousData` — 확대 단위·묶음을 바꾸는 동안 앞 답을 남긴다, `staleTime` 5분, `retry: false`), `useLedgerMatched(example | null, enabled)`, `useLedgerCell(key, period, zoom, enabled)`.
  - 명단은 훅이 아니라 `ledgerApi.list` 를 버튼에서 부른다(조회라 뮤테이션 훅을 만들지 않는다 — 뮤테이션 훅은 권한 선언 게이트 대상이다).

- [ ] **Step 1: 스펙** — 키 함수가 `bin` 없음을 `null` 로 넣는다 / `bin: 0` 과 `bin: null` 의 키가 다르다 / 같은 인자는 같은 키.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인** — `npx jest --runInBand --testPathPattern="services/analytics/ledger-keys"`.
- [ ] **Step 5: Commit** — `[admin-web] 고객 장부 API 와 조회 훅`

### Task B2: 순수 함수 — 기간 축·색·표기·CSV

**Files:**
- Create: `features/customer-ledger/lib/periods.ts`, `heat.ts`, `format.ts`, `ledger-csv.ts`, `answer-model.ts`
- Test: 같은 폴더 `*.spec.ts`

**Interfaces:**
- Produces:
  - `periodsBetween(first: string, last: string, zoom: Zoom): { key: string; year: number; label: string; startsYear: boolean }[]` — `first` 가 든 기간부터 `last` 가 든 기간까지 빠짐없이. `key` 는 기간 시작일(`cells`·`trend` 의 `period` 와 같은 글자). `label`: 월 `'3'`, 분기 `'Q1'`, 연 `'2025'`. `startsYear` 는 그 해의 첫 칸.
  - `gridRange(result: LedgerResult): { first: string; last: string } | null` — `first` 는 `trend`·`cells` 의 가장 이른 기간, `last` 는 `result.today`. 둘 다 비면 `null`.
  - `heatScale(amounts: number[]): (amount: number) => 0|1|2|3|4|5|6` — 상위 2% 값(98 백분위)에서 자르고 제곱근으로 7단계. 빈 배열이면 늘 0.
  - `won(n: Scalar): string` — `null` 은 `'–'`, 절댓값 1억 이상 `'1.2억'`, 1만 이상 `'1,234만'`, 그 밖 `'9,900'`. `formatScalar(v, { money?, unit? })` — 돈이면 `won` + `'원'`, 수면 천 단위 쉼표 + 단위, 글자면 그대로.
  - `withToday(text: string, today: string): string` — `'{today}'` 를 날짜로.
  - `ledgerListCsv(list: { columns: string[]; rows: Scalar[][] }): string` — 머리글은 첫 칸 `'고객 키'` + 나머지 `columns`, 본문은 그대로. `@/lib/csv/build-csv` 의 `buildCsv` 를 쓴다.
  - `answerModel(spec, result)` — 답 영역이 그릴 것을 한 모양으로: `{ kind: 'number'; items: { label; text }[] } | { kind: 'bars'; groups: { bin; label; ratio: number; texts: string[] }[] } | { kind: 'trend'; points: { key; value }[]; valueLabel: string } | { kind: 'grid'; total: number }`. `bars` 의 `ratio` 는 첫 값 ÷ 가장 큰 첫 값(0~1, 전부 0 이면 0). `shape` 이 `bars` 인데 `answer` 가 묶음 모양이 아니면 `number` 로 떨어진다.

- [ ] **Step 1: 스펙을 쓴다**

```ts
// periods
periodsBetween('2025-11-15', '2026-02-03', 'm').map(p => p.key)   // ['2025-11-01','2025-12-01','2026-01-01','2026-02-01']
periodsBetween('2025-11-15', '2026-02-03', 'm')[2]                 // { key:'2026-01-01', year:2026, label:'1', startsYear:true }
periodsBetween('2025-11-15', '2026-02-03', 'q').map(p => p.label)  // ['Q4','Q1']
periodsBetween('2025-11-15', '2026-02-03', 'y').map(p => p.key)    // ['2025-01-01','2026-01-01']
periodsBetween('2026-03-01', '2026-03-31', 'm')                    // 한 칸
gridRange({ trend: [], cells: [], today: '2026-12-20' })           // null
gridRange({ trend: [['2024-05-01', 3]], cells: [], today: '2026-12-20' })  // { first:'2024-05-01', last:'2026-12-20' }
// heat
const scale = heatScale([...Array(99).fill(10000), 100000000]);   // 하나만 유난히 크다
scale(10000) > 0                                                    // 나머지가 전부 0단계로 뭉개지지 않는다
scale(100000000) === 6
heatScale([])(5) === 0
// format
won(null) === '–'; won(9900) === '9,900'; won(12340000) === '1,234만'; won(120000000) === '1.2억'; won(-50000) === '-5만'
formatScalar(31.3, { unit: '%' }) === '31.3%'; formatScalar(4321, { unit: '명' }) === '4,321명'; formatScalar(1500000, { money: true }) === '150만원'
formatScalar('2026-11-03', {}) === '2026-11-03'; formatScalar(null, {}) === '–'
withToday('오늘({today}) 기준', '2026-12-20') === '오늘(2026-12-20) 기준'
// csv
ledgerListCsv({ columns: ['customer_key', '누적'], rows: [['C-AAAAAAAAAAAA', 1200000]] })  // 첫 줄 '고객 키,누적', 둘째 줄 'C-AAAAAAAAAAAA,1200000'
// answer
answerModel({ shape: 'number' }, { measures: [{ label:'끊긴 고객', unit:'명' }, { label:'비율', unit:'%' }], answer: [320, 24] })
  // { kind:'number', items:[{ label:'끊긴 고객', text:'320명' }, { label:'비율', text:'24%' }] }
answerModel({ shape: 'bars' }, { measures:[{ label:'고객 수' }], answer:[{ bin:0, label:'100000 미만', values:[10] }, { bin:2, label:'1000000 이상', values:[40] }] })
  // groups[0].ratio === 0.25, groups[1].ratio === 1
answerModel({ shape: 'bars' }, { …, answer: [] })                  // { kind:'bars', groups: [] }
answerModel({ shape: 'bars' }, { …, answer: [{ …values:[0] }] })    // ratio 0 (0 으로 나누지 않는다)
answerModel({ shape: 'grid' }, { total: 0, … })                    // { kind:'grid', total: 0 }
```
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인** — `npx jest --runInBand --testPathPattern="features/customer-ledger/"`.
- [ ] **Step 5: Commit** — `[admin-web] 고객 장부 화면의 기간 축·색·표기·명단`

### Task B3: 화면

**Files:**
- Create: `features/customer-ledger/template.tsx`, `components/question-bar.tsx`, `components/reading.tsx`, `components/answer.tsx`, `components/evidence-grid.tsx`, `components/cell-details.tsx`
- Create: `app/(admin)/statistics/ledger/page.tsx`
- Modify: `lib/auth/screen-access.ts`(`'/statistics/ledger': any('analytics.ledger.read')`), `features/statistics/components/shell.tsx`(`TABS` 에 `{ href: '/statistics/ledger', label: '고객 장부', question: '누가 언제 얼마나 샀나 — 묻고 명단으로 받는다' }`, 「고객 분석」 다음), `lib/utils/menu.ts`(통계 메뉴에 다른 탭이 하나씩 적혀 있으면 같은 식으로)
- Test: `features/customer-ledger/lib/screen-state.spec.ts`(아래 `screenMessage`)

**Interfaces:**
- Consumes: B1 의 훅, B2 의 순수 함수.
- Produces: `screenMessage(error: unknown): string | null` (`features/customer-ledger/lib/screen-state.ts`) — 상태 400 이면 서버 문구, 429 면 `'다른 질문을 계산하고 있습니다. 잠시 뒤 다시 눌러 주세요'`, 503 이면 `'고객 장부 질의가 꺼져 있습니다'`, 403 이면 `null`(공용 권한 안내가 처리한다), 그 밖은 `'답을 가져오지 못했습니다'`. 오류에서 상태·문구를 꺼내는 법은 `lib/api/client.ts` 와 `customError.ts` 를 따른다.

화면은 위에서 아래로 세 층이다(스펙 §5 의 그림).

1. **질문** — 예시 질문을 누르는 단추 줄(`question-bar`). 고른 질문의 글을 크게. 처음에는 첫 예시가 골라져 있다. 그 아래 «이렇게 읽었습니다» 한 줄(`reading`): `spec.reading` 의 `[이름, 글]` 을 이름은 옅게·글은 강조 조각으로. 조각 안의 `{today}` 는 `result.today` 로 바꾼다. 그 아래 접힌 것 둘: 「조심할 점」(`spec.caveats` + 아래 «늘 붙는 한계»), 「걸린 상품 이름 N개」(`spec.product_pattern` 이 있을 때만. 펼칠 때 `useLedgerMatched` 를 켠다. 이름·금액을 여러 단으로).
2. **답** (`answer`, `answerModel` 의 `kind` 대로)
   - `number`: 앞의 두 값은 크게, 나머지는 작게. 값 위에 `label`.
   - `bars`: 묶음마다 한 줄 — 이름, 막대(너비 = `ratio`), 값들. 줄을 누르면 그 묶음을 고르고(`bin`), 다시 누르면 푼다. 고른 줄은 테두리로 표시.
   - `trend`: 기간별 막대(recharts, `components/ui/chart.tsx` 가 있으면 그것으로). 가로축은 B2 의 `periodsBetween`.
   - `grid`: 「조건에 맞는 고객 N」 한 줄뿐. 답은 아래 격자다.
   - 오른쪽 위에 걸린 시간을 작게 두지 않는다(정상 상태의 숫자다).
3. **근거** (`evidence-grid`) — 머리줄: 「고객 N」(300 을 넘으면 「N 중 위 300」, 묶음을 골랐으면 그 이름), 오른쪽에 연·분기·월 단추, 「명단 내려받기」, 「쿼리 보기」.
   - 표: 왼쪽에 고객 키와 `columns` 값 칸, 오른쪽에 기간 칸. **가로로 밀어도 고객 키와 값 칸은 남는다**(시험판은 값 칸이 밀려 안 보였다). 처음 그릴 때 가장 최근 기간이 보이게 오른쪽 끝으로 민다.
   - 기간 칸: 금액이 있으면 `heatScale` 의 단계로 배경색 7단계(옅음 → 진함, 한 색 계열), 없으면 옅은 회색. 월 단위는 색만, 분기·연 단위는 칸 안에 `won` 값도. 머리줄은 해가 바뀌는 칸에 해를 적는다.
   - 칸에 마우스를 올리면 0.15초 뒤 `useLedgerCell` 로 내역을 받아 작은 상자에: 고객 키 · 기간 · 금액, 그 아래 상품 이름과 금액 8개까지, 더 있으면 「외 N」(`cell-details`).
   - 줄이 없으면 「조건에 맞는 고객이 없습니다」.
   - 「명단 내려받기」: `ledgerApi.list` → `ledgerListCsv` → 파일 `고객명단-YYYYMMDD.csv`. 받는 동안 단추를 잠근다. 단추의 도움말(title): 「고객 키 명단입니다. 연락처는 로컬 추출기로 붙입니다」.
   - 「쿼리 보기」: `result.query` 를 접힌 `<pre>` 로.
- **늘 붙는 한계**(「조심할 점」 안, 상수 `LEDGER_STANDING_CAVEATS`): 「과거 주문(마켓·옛 자사몰)은 취소·반품이 빠지지 않았습니다」, 「과거 주문의 날짜는 주문한 날이 아니라 수집한 날일 수 있어 월보다 잘게 보지 않습니다」, 「안심번호로만 들어온 주문은 고객을 묶을 수 없어 빠졌습니다」.
- 불러오는 동안: 처음에는 자리 표시, 확대 단위·묶음을 바꿀 때는 앞 답을 흐리게 남긴다. 오류는 `screenMessage` 한 줄을 답 영역 위에 띄우고 **앞 답은 지우지 않는다**.
- 색·여백·글씨는 통계 탭의 다른 화면(`features/statistics/`)과 맞춘다. 새 색 이름을 만들지 않는다.

- [ ] **Step 1: `screenMessage` 스펙** — 위 다섯 경우.
- [ ] **Step 2: 실패 확인 → Step 3: `screen-state.ts` 구현 → Step 4: 통과 확인.**
- [ ] **Step 5: 컴포넌트·템플릿·페이지를 쓰고 세 곳에 등록한다.**
- [ ] **Step 6: 게이트** — `(cd apps/admin-web && npx tsc --noEmit)` 0, `(cd apps/admin-web && npx eslint src/features/customer-ledger src/app/\(admin\)/statistics/ledger)` 0, `npx jest --runInBand apps/admin-web/src/lib/auth apps/admin-web/src/lib/pii` 초록(화면 게이트. 개인정보 화면 게이트가 이 화면을 요구하면 `PII_SCREEN_NOT_SHOWN` 에 「고객 키만 보인다 — 이름·연락처 API 를 부르지 않는다」).
- [ ] **Step 7: Commit** — `[admin-web] 고객 장부 화면`

### Task B4: 눈으로 확인

admin-web 은 컴포넌트 테스트를 돌리지 않는다. 화면은 띄워서 본다.

- [ ] **Step 1:** 로컬에서 analytics 를 스크래치 DB(과거 줄을 실은)와 `LEDGER_READER_DATABASE_URL` 로 띄우고 admin-web 개발 서버를 띄운다. 로그인은 사람이 한다. 띄울 수 없으면 **멈추고 그 사실을 적는다** — 본 것처럼 쓰지 않는다.
- [ ] **Step 2: 볼 것** — 예시 여덟을 하나씩 눌러 네 모양이 다 나오는가 / 연·분기·월 / 묶음 누르기·풀기 / 칸에 올렸을 때 내역 / 걸린 상품 이름 펼치기 / 명단 파일의 첫 줄과 줄 수 / 가로로 밀었을 때 왼쪽 칸이 남는가 / 근거 0명인 묶음 / 창 너비 1280 에서 넘치지 않는가.
- [ ] **Step 3:** 본 것·못 본 것·고친 것을 PR 본문에 적는다. 화면 갈무리에 실제 숫자가 보이면 공개 레포에 올리지 않는다.

---

## 이 계획에 없는 것

글로 묻기와 질문 기록(4단계), 명세 조각을 화면에서 고치기, 회원 이름 보이기·과거 주문과 회원 잇기(5단계), 명단을 저장해 다음 질문의 조건으로 쓰기, 기존 `/account/customer-purchases` 와 합치기.
