# 고객 장부 2단계 — 계산기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 명세(JSON)를 받아 `ledger_lines_v` 한 곳만 읽는 쿼리 하나로 답·근거 고객·격자 칸·추이를 돌려주는 계산기를 analytics 에 만든다. 손으로 쓴 명세로 답이 나오는 데까지다(AI·화면은 뒤 단계).

**Architecture:** 순수 층 둘(명세 검증·식 검사, 명세→SQL)과 실행 층 하나(전용 읽기 계정으로 붙는 별도 접속, 비용 견적·시간 제한·줄 세우기)로 나눈다. 식은 «식»만 받고 «쿼리»는 받지 않는다. 전용 계정은 뷰 하나만 읽는 로그인 계정이고, 접속 정보가 없으면 기능은 꺼진 채 앱이 뜬다.

**Tech Stack:** NestJS(Controller → Service → Runner), zod 4, postgres.js(별도 클라이언트), Drizzle 마이그, jest(+ `describeIfDb`), tsx 운영 스크립트.

**Spec:** `docs/superpowers/specs/2026-12-20-customer-ledger-query-design.md` (§4 틀, §5 답의 모양, §8 안전, §10 의 2단계). 1단계 계획: `docs/superpowers/plans/2026-12-20-customer-ledger-stage1-load.md`.

## Global Constraints

- 공개 레포다. 고객 이름·번호, 판매처 실명, 실제 고객 수·매출 숫자를 코드·테스트·문서·커밋에 적지 않는다.
- 계산기가 읽는 것은 `ledger_lines_v` 하나다. 대상은 `customer` 뿐이다.
- AI 가 쓸 식은 SQL 조각이지만 **쿼리 낱말이 들어가면 거절**한다: `select` `from` `join` `union` `with` `into` (낱말 단위, 대소문자 무시).
- 실행 제한: 쿼리 시간 10초, 전용 계정 접속 2개, 앱에서 한 번에 하나, 기다리는 줄 5개까지, 병렬 실행 끔.
- 근거 고객은 300줄까지, 명단은 100,000줄까지.
- 「오늘」은 한국 날짜의 오늘이다. 식 안의 `{today}` 는 바인드 변수로 들어간다.
- 기간 확대(zoom)는 `y`·`q`·`m`. `per_period.unit` 은 `day`·`week`·`month`·`quarter`·`year`.
- `LEDGER_READER_DATABASE_URL` 이 없으면 경로는 503(`ServiceUnavailableError`)을 내고 앱 기동은 막지 않는다.
- 새 HTTP 경로는 `@RequirePermission('analytics.ledger.read')`. 컨트롤러는 try/catch 로 상태를 매기지 않는다 — `@app/shared` 의 도메인 예외를 던진다.
- 스키마 변경은 추가뿐이다. 1단계 마이그는 아직 어디에도 적용하지 않았으므로 **지우고 다시 생성**한다(마이그 파일을 손으로 고치지 않는다).
- 검증 게이트: `npm run type-check` 0, `npx jest --maxWorkers=2` 에서 새 실패 0(이 컴퓨터에서 원래 빨간 한국어 시각 표기 스펙 7개는 그대로다).

## Review Focus

1. 식에 쿼리 낱말·세미콜론·주석·시스템 함수가 있으면 DB 에 닿기 전에 400 으로 거절된다 → Task 2.
2. 상품 이름 패턴에 따옴표나 깨진 정규식이 와도 SQL 이 깨지지 않고, 깨진 정규식은 400 이다 → Task 3·4.
3. 식이 0 으로 나누거나 없는 이름을 써서 DB 가 오류를 내면 500 이 아니라 그 문구를 담은 400 이다. 그 뒤 다음 질문은 정상으로 돈다 → Task 4.
4. 너무 무거운 질문은 견적 단계나 시간 제한에서 「질문이 너무 무겁습니다」로 끝난다 → Task 4.
5. 전용 계정으로는 뷰 밖의 표를 못 읽고 아무것도 못 쓴다 → Task 5.
6. 조건에 맞는 고객이 0명이어도 답은 0·빈 배열로 온다(오류가 아니다) → Task 4.

---

### Task 1: 과거 줄의 두 값을 실을 때 계산해 둔다

**Files:**
- Modify: `apps/analytics/src/schema.ts` (`ledgerImportLines`, `ledgerLinesView`)
- Delete + regenerate: `apps/analytics/drizzle/<timestamp>_add-customer-ledger.sql`, `meta/<timestamp>_snapshot.json`, `meta/_journal.json`(base 로 되돌린 뒤 생성)
- Modify: `scripts/ops/customer-ledger/load-lines.ts`
- Create: `scripts/ops/customer-ledger/order-facts.ts`
- Test: `scripts/ops/customer-ledger/order-facts.integration.spec.ts`, `apps/analytics/src/datasets/customer-ledger/ledger-lines-view.integration.spec.ts`(고침)

**Interfaces:**
- Produces:
  - 표 칸 추가: `order_amount bigint not null default 0`, `first_in_order_product boolean not null default false`.
  - 뷰: 과거 갈래는 두 칸을 표에서 그대로 읽고, 창 함수는 자사몰 갈래에만 건다. 칸 이름·타입은 1단계와 같다.
  - `recomputeOrderFacts(sql: postgres.Sql, orders: { channel: string; orderNo: string }[]): Promise<void>` — 그 주문들의 모든 줄에 `order_amount = 그 주문 줄 금액 합`, `first_in_order_product = 그 주문·그 상품 이름에서 금액이 가장 크고(같으면 줄 번호가 작은) 줄` 을 적는다. 1,000 주문씩 나눠 돈다.

- [ ] **Step 1: 스펙을 쓴다.** `order-facts.integration.spec.ts`(`describeIfDb`, 꼬리표 붙인 줄만 넣고 지운다): 주문 `o1` 에 줄 셋(상품 A 3000, 상품 A 2000, 상품 B 500)을 두 칸 기본값으로 넣고 `recomputeOrderFacts` → 세 줄 모두 `order_amount` 5500, `first_in_order_product` 는 A 3000 줄과 B 줄만 참. 이어서 같은 주문에 줄 하나(상품 A 9000)를 더 넣고 다시 부르면 → 네 줄 모두 14500, 참은 A 9000 줄과 B 줄. 뷰 스펙은 과거 줄 픽스처에 두 칸 값을 직접 넣고(`orderAmount: 15000`, 첫 줄 참) 기대값은 그대로 둔다.
- [ ] **Step 2: 실패 확인** — `DATABASE_URL=<스크래치> npx jest --testPathPattern="order-facts.integration|ledger-lines-view.integration"` → 칸·함수 없음으로 FAIL.
- [ ] **Step 3: 스키마와 뷰를 고치고 마이그를 다시 만든다.** 1단계 마이그 SQL·스냅샷을 지우고 `_journal.json` 을 `develop` 것으로 되돌린 뒤 `npm run db:generate:analytics -- --name add-customer-ledger`. 스크래치 DB 는 지우고 새로 만들어 전체 마이그를 적용한다.
- [ ] **Step 4: `order-facts.ts` 를 쓰고 `load-lines.ts` 가 `--apply` 에서 넣은 줄의 주문에 대해 부르게 한다.** 출력에 「다시 계산한 주문 N」 을 더한다.
- [ ] **Step 5: 통과 확인 + 속도 재기** — 같은 jest → PASS. 스크래치 DB 에 리허설 규모(수십만 줄)를 싣고 `select count(*), sum(order_amount) from ledger_lines_v` 가 1초 안인지 `\timing` 으로 본다. 넘으면 멈추고 원인을 본다.
- [ ] **Step 6: Commit** — `[analytics] 고객 장부 — 과거 줄의 주문 금액·첫 줄 표시를 실을 때 계산한다`

---

### Task 2: 명세 검증과 식 검사 (순수)

**Files:**
- Create: `apps/analytics/src/features/ledger-query/domain/ledger-spec.ts`
- Test: `apps/analytics/src/features/ledger-query/domain/ledger-spec.spec.ts`

**Interfaces:**
- Produces:
  - `type LedgerSpec` (zod 에서 추론). 필드: `title?`, `reading?: [string, string][]`, `caveats?: string[]`, `entity: 'customer'`, `product_pattern?`, `product_exclude?`, `lines_where?`, `per_period?: { unit: 'day'|'week'|'month'|'quarter'|'year'; values: Named[]; windows?: Named[] }`, `values: Named[]`(1개 이상), `derived?: Named[]`, `filter?`, `rank?: Named[]`, `rank_filter?`, `bins?: { on: string; edges: number[] }`(edges 는 1개 이상·오름차순), `group_by?`, `measures?: Measure[]`, `focus?`, `shape: 'number'|'bars'|'trend'|'grid'`, `trend?: { value: 'amount'|'customers'|'orders' }`, `grid?: { sort?: string; columns?: Column[]; match_only?: boolean }`.
    `Named = { name: string; expr: string; label?: string }`, `Measure = Named & { unit?: string; money?: boolean }`, `Column = { name: string; label?: string; money?: boolean }`.
  - `parseLedgerSpec(input: unknown): LedgerSpec` — 어긋나면 `BadRequestError`(어느 필드가 왜인지 한 문장).
  - `assertSafeExpr(expr: string, where: string): void`

검사 규칙:
- `name` 은 `^[a-z_][a-z0-9_]{0,40}$`. 예약 이름 `id`·`bin`·`t` 는 `values`·`derived`·`rank` 의 이름으로 못 쓴다. 한 명세 안에서 이름이 겹치면 거절.
- 식(모든 `expr`, `lines_where`, `filter`, `rank_filter`, `focus`, `group_by`, `bins.on`, `grid.sort`)은 1~2000자, 그리고 다음이 있으면 거절: `;` · `--` · `/*` · `$$` 나 `$이름$` · 역슬래시 · 낱말 `select|from|join|union|with|into|copy|grant|set|do|call` · `pg_`·`lo_`·`dblink`·`current_setting`·`set_config`·`query_to_xml`·`table_to_xml`·`database_to_xml`·`txid`·`nextval` 로 시작하는 식별자 · `information_schema`.
- `bins` 와 `group_by` 를 함께 쓰면 거절. `shape: 'bars'` 인데 둘 다 없으면 거절.
- `product_pattern`·`product_exclude` 는 1~200자(식 검사 대상이 아니다 — 바인드 변수로 간다).
- `{today}` 말고 다른 `{…}` 자리표시가 있으면 거절.
- 알 수 없는 필드는 거절(`strict`).

- [ ] **Step 1: 스펙을 쓴다.** 최소: 정상 명세 둘(숫자형·묶음형)이 통과 / 위 거절 규칙마다 한 케이스씩 `toThrow(BadRequestError)` — 특히 `expr: "(select count(*) from fact_customer_orders)"`, `"sum(amount); drop table x"`, `"pg_sleep(20)"`, `"SUM(amount) /* x */"`, `"set_config('role','postgres',true)"`, 대문자 `SELECT` / 이름 `total; drop` / `entity: 'product'` / 낱말 경계: `expr: "sum(amount) filter (where product_name ~* 'selection')"` 은 **통과**(`selection` 은 `select` 가 아니다).
- [ ] **Step 2: 실패 확인** — `npx jest --testPathPattern="ledger-spec.spec"` → FAIL.
- [ ] **Step 3: 구현.**
- [ ] **Step 4: 통과 확인.**
- [ ] **Step 5: Commit** — `[analytics] 고객 장부 명세 검증과 식 검사`

---

### Task 3: 명세 → 쿼리 하나 (순수)

**Files:**
- Create: `apps/analytics/src/features/ledger-query/domain/ledger-sql.ts`
- Test: `apps/analytics/src/features/ledger-query/domain/ledger-sql.spec.ts`

**Interfaces:**
- Consumes: `LedgerSpec`.
- Produces:
  - `type LedgerRunOptions = { today: string; zoom: 'y'|'q'|'m'; bin: number | string | null; limit: number; source?: string }` (`source` 기본 `'ledger_lines_v'`, 테스트만 바꾼다. `^[a-z_][a-z0-9_]*$` 만 받는다)
  - `compileLedgerQuery(spec: LedgerSpec, options: LedgerRunOptions): { text: string; params: unknown[] }` — 한 문장. 결과는 한 줄·한 칸(`result json`)이고 모양은 `{ answer, total, rows, cells, trend }`.
  - `compileLedgerList(spec: LedgerSpec, options: Pick<LedgerRunOptions,'today'|'bin'|'source'> & { limit: number }): { text: string; params: unknown[] }` — 근거 고객 전체의 `customer_key` 와 `grid.columns` 값.

CTE 순서(시험판 `engine.py` 와 같다. 이름 고정):
`l`(줄 + `is_match`) → [`p0`(고객×기간) → `p`(창)] → `e`(고객별 값) → `d0..dn`(derived 하나씩) → `f0`(filter) → `f1`(rank) → `f as materialized`(rank_filter + `bin`) → `ev`(focus·고른 bin) → `top`(sort·limit).
- `is_match`: 패턴이 없으면 `true`, 있으면 `product_name ~* $n [and product_name !~* $m]`.
- `{today}` → `$n::date`.
- `bin`: `bins` 면 `case when <on> < e0 then 0 … else N end`(정수), `group_by` 면 `(<식>)::text`, 둘 다 없으면 `null`.
- `answer`: 묶음이 있으면 `[{bin, values[]}]`(bin 순), 없으면 `values[]`. `measures` 가 없으면 `count(*)` 하나.
- `rows`: `top` 의 `{key, cols[]}`, `grid.sort` 순. `total`: `ev` 의 수.
- `cells`: `top` 고객 × `date_trunc(zoom)` 의 금액 합(`match_only` 면 `is_match` 줄만). `trend`: `ev` 고객 전체의 기간별 값(`trend.value` 가 `customers` 면 고객 수, `orders` 면 주문 수, 아니면 금액).
- 묶음에서 `options.bin` 이 주어지면 `ev` 에 `bin = $n` 을 더한다.

- [ ] **Step 1: 스펙을 쓴다(문자열 수준, DB 없음).** `product_pattern: "a'b"` 가 `text` 에 그대로 나타나지 않고 `params` 에 있다 / `{today}` 가 `text` 에 남지 않는다 / `source: 'x; drop'` 은 throw / `per_period` 가 없으면 `p0` 가 없다 / `text` 에 세미콜론이 없다 / `bins` 와 `options.bin = 2` 면 params 에 2 가 있다.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인** — `npx jest --testPathPattern="ledger-sql.spec"`. (계산이 맞는지는 Task 4 의 DB 스펙이 본다.)
- [ ] **Step 5: Commit** — `[analytics] 고객 장부 명세를 쿼리 하나로 옮긴다`

---

### Task 4: 실행기 — 견적·시간 제한·줄 세우기

**Files:**
- Create: `apps/analytics/src/features/ledger-query/read-model/ledger-query.runner.ts`
- Test: `apps/analytics/src/features/ledger-query/read-model/ledger-query.runner.integration.spec.ts`, `…/ledger-query.runner.spec.ts`

**Interfaces:**
- Consumes: Task 2·3.
- Produces:
  - `type LedgerResult = { today: string; measures: { name: string; label: string; unit?: string; money?: boolean }[]; answer: Scalar[] | { bin: number | string; label: string; values: Scalar[] }[]; total: number; columns: { name: string; label: string; money?: boolean }[]; rows: { key: string; cols: Scalar[] }[]; cells: [string, string, number][]; trend: [string, number][]; ms: number }` (`Scalar = number | string | null`)
  - `class LedgerQueryRunner` (`@Injectable`): `run(spec: LedgerSpec, options: { zoom: 'y'|'q'|'m'; bin: number | string | null; source?: string }): Promise<LedgerResult>`, `list(spec, options: { bin: number | string | null; source?: string }): Promise<{ columns: string[]; rows: Scalar[][] }>`, `onModuleDestroy()`.
  - 상수 `LEDGER_MAX_COST`(Task 7 에서 실측으로 정한다. 처음 값 5_000_000), `LEDGER_QUEUE_LIMIT = 5`, `LEDGER_ROW_LIMIT = 300`, `LEDGER_LIST_LIMIT = 100_000`.

동작:
- 접속: `process.env.LEDGER_READER_DATABASE_URL` 로 `postgres(url, { max: 1 })` 를 처음 쓸 때 만든다 — 값이 없으면 `ServiceUnavailableError('고객 장부 질의가 켜져 있지 않습니다')`. 테스트는 생성자 인자로 접속 문자열을 넘길 수 있다.
- 한 번에 하나: 접속이 하나라 자연히 줄 선다. 기다리는 수가 5 를 넘으면 `TooManyRequestsError('다른 질문을 계산하고 있습니다. 잠시 뒤 다시 물어 주세요')`.
- 한 요청 = 읽기 전용 트랜잭션 하나: `set local statement_timeout = '10s'` → `explain (format json) <text>` 의 `Total Cost` 가 `LEDGER_MAX_COST` 를 넘으면 `BadRequestError('질문이 너무 무겁습니다. 조건을 좁혀 주세요')` → 본 쿼리.
- DB 오류 매핑: 시간 제한(`57014`) → 위와 같은 「너무 무겁습니다」 / 권한 없음(`42501`) → `BadRequestError('읽을 수 없는 곳을 가리키는 식입니다')` / 그 밖의 SQL 오류(문법 `42601`, 없는 칸 `42703`, 0 나누기 `22012`, 깨진 정규식 `2201B`, 타입 등 클래스 `22`·`42`) → `BadRequestError('식을 계산하지 못했습니다: ' + DB 문구)` / 나머지는 그대로 던진다(500).
- `bins` 의 `label` 은 `"<e0> 미만"`, `"<e_i> ~ <e_i+1>"`, `"<e_n> 이상"`. `group_by` 의 `label` 은 값 그대로. 빈 구간은 답에 넣지 않는다.
- `today` 는 한국 날짜(`Asia/Seoul`)의 오늘.

- [ ] **Step 1: DB 스펙을 쓴다**(`describeIfDb`, 접속은 `DATABASE_URL`). `beforeAll` 에서 꼬리표 붙인 과거 줄을 넣고(`recomputeOrderFacts` 는 쓰지 않고 두 칸을 직접 넣는다) 그 줄만 보는 뷰 `ledger_lines_itest_<tag>` 를 만들어 `source` 로 넘긴다. 끝에 뷰와 줄을 지운다. 픽스처(오늘을 기준으로 날짜를 만든다):
  - 고객 A: 20개월 전부터 매달 100,000 씩 12번, 마지막 주문 8개월 전. 상품 `테이프 T`.
  - 고객 B: 지난달까지 매달 200,000 씩 6번. 상품 `글루 G`.
  - 고객 C: 3개월 전 한 번 50,000. 상품 `테이프 T`.
  - 기대:
```ts
it('숫자: 100만원 이상 쓴 고객 중 최근 6개월 주문이 없는 고객', …)   // answer [1, 2, 50] (끊긴 1, 분모 2, 50%), total 1, rows[0].key === A
it('묶음: 누적 금액 구간별 고객 수', …)                              // bins edges [100000, 1000000] → bin 0: C, bin 2: A·B. 빈 구간(1)은 없다
it('묶음을 고르면 근거가 그 구간만 남는다', …)                       // bin: 0 → total 1, rows[0].key === C
it('상품 패턴은 줄을 거르지 않고 표시만 한다', …)                    // pattern '테이프' , values: tape = count(*) filter (where is_match), total = sum(amount) → A 의 total 은 1,200,000 그대로
it('순위: 누적 상위 1명', …)                                         // rank row_number() over (order by total desc), rank_filter 'rk <= 1' → rows 는 A 또는 B 중 금액 큰 쪽 하나
it('기간별 값: 가장 많이 산 달의 금액', …)                           // per_period month, values max(amt) → B 200000
it('격자 칸은 고른 단위로 묶인다', …)                                // zoom 'y' 일 때 A 의 cells 기간 수 ≤ 3, 합 1,200,000
it('추이: 달마다 주문한 고객 수', …)                                 // trend.value 'customers', 지난달 값 1
it('조건에 맞는 고객이 없으면 0 과 빈 배열이다', …)                  // filter 'total > 999999999' → answer [0], total 0, rows []
it('0 으로 나누는 식은 400 이고 다음 질문은 정상이다', …)            // derived '1 / (total - total)' → BadRequestError(/식을 계산하지 못했습니다/); 곧바로 정상 명세가 답을 낸다
it('없는 칸을 쓰는 식은 400 이다', …)
it('깨진 정규식 패턴은 400 이다', …)                                 // product_pattern '(' 
it('패턴의 따옴표는 그대로 글자다', …)                               // "a'b" → 오류 없이 0건
it('견적이 한도를 넘으면 돌리지 않는다', …)                          // 생성자에 maxCost 1 을 주면 BadRequestError(/너무 무겁습니다/)
it('명단은 근거 고객 전체다', …)                                     // list → rows 의 첫 칸이 customer_key
```
- [ ] **Step 2: 단위 스펙** (`ledger-query.runner.spec.ts`, DB 없음): 접속 문자열이 없으면 `run` 이 `ServiceUnavailableError` / 기다리는 줄이 5 를 넘으면 `TooManyRequestsError`(실행부를 느린 가짜로 바꿔서).
- [ ] **Step 3: 실패 확인 → Step 4: 구현 → Step 5: 통과 확인** — `DATABASE_URL=<스크래치> npx jest --testPathPattern="ledger-query.runner"`.
- [ ] **Step 6: Commit** — `[analytics] 고객 장부 실행기 — 견적·시간 제한·줄 세우기`

---

### Task 5: 전용 읽기 계정

**Files:**
- Create: `scripts/ops/customer-ledger/create-reader-role.ts`, `scripts/ops/customer-ledger/reader-role.sql.ts`
- Test: `scripts/ops/customer-ledger/reader-role.integration.spec.ts`
- Modify: `deployments/lcnine/services/infra/services.ts`(analytics 환경변수), `scripts/ops/customer-ledger/README.md`

**Interfaces:**
- Produces:
  - `readerRoleStatements(database: string, password: string): string[]` — 순서대로 돌릴 문장들. 계정 이름은 `ledger_reader` 고정.
  - 환경변수 `LEDGER_READER_DATABASE_URL`(analytics).

문장이 하는 일: 계정이 없으면 `create role ledger_reader login`, 있으면 그대로 / `alter role … password` / `connection limit 2` / 계정 설정 `statement_timeout = '10s'`, `default_transaction_read_only = on`, `max_parallel_workers_per_gather = 0`, `work_mem = '32MB'`, `temp_file_limit = '256MB'`, `idle_in_transaction_session_timeout = '30s'` / `revoke all on all tables in schema public from ledger_reader` / `grant connect on database <db>`, `grant usage on schema public`, `grant select on ledger_lines_v` 만. 비밀번호는 문장에 따옴표 처리해 넣고 화면에 찍지 않는다.

`create-reader-role.ts`: 접속은 `load-lines.ts` 와 같은 방식. 비밀번호는 환경변수 `LEDGER_READER_PASSWORD`(없으면 거절, 16자 미만이면 거절). 기본은 «돌릴 문장 수와 대상 DB» 만 찍고, `--apply` 로 돌린다.

배포 설정: `analyticsEnv` 에 `LEDGER_READER_DATABASE_URL` 을 더한다 — 호스트·포트·DB 는 `dbUrl('analytics')` 와 같고 사용자 `ledger_reader`, 비밀번호는 새 SST Secret `LedgerReaderDbPassword`. **Secret 이 비어 있으면 변수를 넣지 않는다**(기능이 꺼진 채 뜬다). 이 파일에서 다른 Secret 을 선택적으로 다루는 방식이 있으면 그대로 따른다. 없으면 이 줄을 README 의 «켜는 법» 으로만 남기고 코드에는 넣지 않는다 — 그 판단을 진행 기록에 적는다.

- [ ] **Step 1: DB 스펙을 쓴다**(`describeIfDb`, `DATABASE_URL` 이 계정을 만들 수 있는 사용자여야 한다. 계정 이름이 고정이라 스위트는 `--runInBand` 로 돈다). `readerRoleStatements` 를 돌린 뒤 `ledger_reader` 로 새 접속을 열어:
```ts
it('뷰는 읽는다', …)                                   // select count(*) from ledger_lines_v
it('뷰 밖의 표는 못 읽는다', …)                         // fact_customer_orders, ledger_import_lines → 42501
it('아무것도 못 쓴다', …)                               // insert into ledger_import_lines … → 오류, create table x → 오류
it('시간 제한이 계정에 걸려 있다', …)                   // show statement_timeout === '10s'
it('다시 돌려도 같다', …)                               // 문장들을 한 번 더 돌려도 오류 없음
```
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인** — `DATABASE_URL=<스크래치> npx jest --runInBand --testPathPattern="reader-role.integration"`.
- [ ] **Step 5: Task 4 의 DB 스펙을 이 계정으로도 한 번 돈다** — 실행기 생성자에 `ledger_reader` 접속 문자열을 넘기는 케이스 하나를 Task 4 스펙에 더한다(`LEDGER_READER_TEST_URL` 이 있을 때만): 권한 밖을 가리키게 `source` 를 `fact_customer_orders` 로 주면 `BadRequestError(/읽을 수 없는/)`.
- [ ] **Step 6: Commit** — `[ops] 고객 장부 전용 읽기 계정`

---

### Task 6: 경로와 권한

**Files:**
- Create: `apps/analytics/src/features/ledger-query/api/ledger-query.controller.ts`, `api/ledger-query.dto.ts`, `ledger-query.service.ts`
- Modify: `apps/analytics/src/analytics.module.ts`, `libs/authorization/src/permissions/permission-catalog.ts`
- Test: `apps/analytics/src/features/ledger-query/ledger-query.service.spec.ts`

**Interfaces:**
- Consumes: `parseLedgerSpec`, `LedgerQueryRunner`.
- Produces:
  - `POST /ledger/run` 본문 `{ spec: object; zoom?: 'y'|'q'|'m'; bin?: number | string }` → `LedgerResult`
  - `POST /ledger/list` 본문 `{ spec: object; bin?: number | string }` → `{ columns: string[]; rows: Scalar[][] }`
  - 권한 `analytics.ledger.read` — 이름 「고객 장부 질의」, 설명 「고객 주문 장부에 질문해 답과 명단을 본다(고객은 코드로만 보인다)」, `owners: ['analytics']`, `grant: ADMIN`, `requires: ['analytics.report.read']`.

- 서비스는 두세 줄이다: `parseLedgerSpec(body.spec)` → `runner.run(…)`. `source` 는 밖에서 받지 않는다.
- 응답에 이름·번호가 없으므로 `@PiiResponse` 대상이 아니다.
- 경로를 더한 뒤 권한·경로 가드 스펙이 초록인지 본다: `npx jest libs/authorization scripts/security`.

- [ ] **Step 1: 서비스 스펙** — 가짜 실행기로: 잘못된 명세면 실행기를 부르지 않고 `BadRequestError` / `zoom` 이 없으면 `'m'`, `bin` 이 없으면 `null` 로 넘긴다 / 본문에 `source` 가 있어도 실행기에 넘기지 않는다.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인** + 가드 스펙.
- [ ] **Step 5: Commit** — `[analytics] 고객 장부 질의 경로와 권한`

---

### Task 7: 실제 규모 리허설과 한도 정하기

**Files:**
- Create: `scripts/ops/customer-ledger/example-specs.ts`(손으로 쓴 명세 여섯: 끊긴 큰 고객 / 첫 주문 연도별 거래 중 비율 / 누적 구간별 고객 수·금액 / 상위 50명 / 상품 패턴으로 산 적 있고 최근 6개월 안 산 고객 / 달마다 주문한 고객 수), `scripts/ops/customer-ledger/try-specs.ts`
- Modify: `apps/analytics/src/features/ledger-query/read-model/ledger-query.runner.ts`(`LEDGER_MAX_COST`), `scripts/ops/customer-ledger/README.md`, 스펙 문서 §9

- [ ] **Step 1: `try-specs.ts`** — `LEDGER_READER_DATABASE_URL` 로 실행기를 만들어 예시 명세 여섯을 돌리고 명세마다 「견적 비용 · 걸린 ms · total」 만 찍는다(답의 숫자는 찍지 않는다).
- [ ] **Step 2: 스크래치 DB 에 리허설 규모를 싣고**(1단계 절차, 임시 대응표) 전용 계정을 만든 뒤 `try-specs.ts` 를 돈다. 여섯 모두 5초 안이어야 한다. 넘는 것이 있으면 멈추고 원인을 본다(색인·CTE).
- [ ] **Step 3: `LEDGER_MAX_COST` 를 정한다** — 여섯 가운데 가장 큰 견적의 10배(자릿수 하나로 반올림). 그 값과 근거를 실행기 상수의 주석과 진행 기록에 적는다.
- [ ] **Step 4: README 에 «계산기 켜는 법»**(Secret 넣기 → `create-reader-role.ts --apply` → 배포)과 스펙 §9 에 2단계 실측 한 단락을 더한다. 숫자는 시간·줄 수의 자릿수까지만 적는다.
- [ ] **Step 5: 전체 게이트** — `npm run type-check` 0, `npx jest --maxWorkers=2` 새 실패 0, 파이썬 `unittest` OK.
- [ ] **Step 6: Commit** — `[ops] 고객 장부 계산기 리허설 — 예시 명세와 견적 한도`

---

## 이 계획에 없는 것

질문 기록 표(`ledger_queries`)와 AI(4단계), 화면(3단계), 회원 짝짓기·지우기(5단계), ai → analytics 의 시험 실행 경로(4단계에서 `/ledger/run` 에 `limit` 을 줄여 쓰는 식으로 더한다).
