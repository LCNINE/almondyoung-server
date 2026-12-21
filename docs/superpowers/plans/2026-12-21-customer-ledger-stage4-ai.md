# 고객 장부 4단계 — AI 로 묻기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 고객 장부 화면에서 질문을 글로 쓰면 AI 가 명세로 옮기고, 그 명세의 답과 근거 격자가 3단계 화면에 그대로 나온다. 물은 질문은 기록되어 다시 열 수 있다.

**Architecture:** 세 부분이다. **A(analytics)** 는 질문 기록 테이블과 경로 넷을 더한다 — AI 지시문의 재료(칸·허용 함수·예시)를 내주는 경로, 명세를 «검증 + 한 줄 돌려 보기 + 기록» 하는 경로, 내 최근 질문, 기록 하나. **B(ai)** 는 질문 하나를 Claude 한 번 호출로 명세로 옮기고 A 의 시험 경로에 부른 사람의 쿠키로 보낸다. **C(admin-web)** 는 질문 칸과 최근 질문을 더한다 — 답을 그리는 부분은 3단계 그대로다.

**Tech Stack:** A — NestJS, Drizzle(마이그), postgres.js, zod, jest. B — NestJS(Fastify), `@anthropic-ai/sdk` 0.115, jest. C — Next.js 15, React 19, TanStack Query 5, jest(순수 함수 스펙).

**Spec:** `docs/superpowers/specs/2026-12-20-customer-ledger-query-design.md` (§4 틀, §6 `ledger_queries`, §7 구성, §8 안전, §10 순서 4번). 앞 단계 계획: `2026-12-20-customer-ledger-stage{1,2,3}-*.md`.

**누가 만드는가:** A·B·C 를 순서대로. B 는 A 의 응답 모양에, C 는 B 의 응답 모양에 기댄다 — 각 Task 의 Interfaces 가 그 계약이다.

## 이 계획이 정한 것 (설계 문서가 열어 둔 곳)

1. **다시 묻기는 브라우저가 건다.** 설계는 «오류가 나면 오류 문구를 붙여 한 번 다시 묻는다» 까지만 정했다. ai 한 요청 안에서 두 번 돌면 `AI 호출 + 시험 실행` 이 두 벌이라 프록시 제한(60초, `apps/admin-web/src/app/api/proxy/ai/[...path]/route.ts`)을 넘길 수 있다. 그래서 ai 경로는 «한 번 시도» 만 하고, 화면이 `invalid` 를 받으면 앞 시도의 id 를 붙여 한 번 더 부른다.
2. **시험 실행과 기록은 analytics 경로 하나다.** ai 가 낸 결과(명세 · 못 담음 · 못 읽음)를 `POST /ledger/queries` 로 보내면 analytics 가 검증하고 한 줄 돌려 보고 그 결과째 적는다. 모든 시도가 남는다(사후 점검).
3. **지시문의 재료는 analytics 가 HTTP 로 준다.** 뷰의 칸·허용 낱말·허용 함수·예시는 analytics 의 검사 코드가 정본이다. ai 가 그 목록을 따로 들면 갈린다. ai 는 `GET /ledger/grammar` 로 받아 지시문을 만들고 10분 기억한다. ai 가 쓰는 글은 틀의 설명뿐이다.
4. **모델 출력은 구조화 출력(json_schema)으로 묶지 않는다.** 명세는 칸마다 선택이고 튜플·길이 제한이 있어 스키마 제약에 걸릴 수 있고, 진짜 검증은 어차피 analytics 의 zod 와 식 검사다. 답 글에서 JSON 객체 하나를 읽고, 못 읽으면 그것도 «틀린 시도» 로 센다.
5. **모델은 `claude-opus-5-5`**, `output_config.effort: 'medium'`, `max_tokens: 8000`. 환경변수 `LEDGER_AI_MODEL` 로 바꿀 수 있다. 거절(`stop_reason: 'refusal'`)에 대비해 서버 쪽 대체 모델(`fallbacks: 'default'`, 베타 `server-side-fallback-2026-07-01`)을 켠다.
6. **권한은 `analytics.ledger.read` 하나**(설계 §7 «조회·묻기 하나»). ai 경로도 이 권한으로 가린다.
7. **최근 질문은 «내 것» 20개.** 남의 질문은 보이지 않는다.
8. **질문 기록의 `user_id` 는 물은 관리자다.** 그 계정이 영구 삭제되면 그 사람의 기록을 지운다.
9. **알고 넘어가는 것:** 다시 물을 때 모델에 가는 오류 문구(Postgres 메시지)에 상품 이름 조각이 섞일 수 있다(형 변환 오류가 값을 인용한다). 고객 이름·번호는 뷰에 없어 섞일 수 없다. 오류 문구는 500자로 자른다.

## Global Constraints

- 공개 레포다. 고객 이름·번호, 판매처 실명, 실제 고객 수·매출 숫자를 코드·테스트·지시문·문서·커밋에 적지 않는다. 판매처는 일반 코드(`market`·`legacy-mall`·`mall`)로만 부른다. 테스트 값은 지어낸다.
- 모델에는 «칸 설명 · 허용 목록 · 예시 · 질문 · (다시 물을 때) 앞 명세와 오류 문구» 만 간다. 주문·고객 데이터를 지시문이나 메시지에 넣지 않는다.
- ai 는 analytics DB 를 읽지 않는다. HTTP 로만 부르고, 인증은 부른 사람의 쿠키·토큰을 그대로 싣는다(`callerAuthHeaders`). 서비스 계정·내부 키를 쓰지 않는다.
- 시스템 지시문은 요청마다 바이트가 같아야 한다(프롬프트 캐시). 오늘 날짜·질문·앞 시도는 사용자 턴에만 둔다.
- 새 HTTP 경로는 넷 중 하나를 단다 — 여기서는 전부 `@RequirePermission('analytics.ledger.read')`. 경로를 더하면 가드 명단을 함께 고친다: `scripts/security/idor-reviewed.spec.ts`(항목과 개수), `scripts/security/route-classification.spec.ts` 의 `READ_VIA_WRITE_VERB`(POST 인 조회만 — 기록을 쓰는 `POST /ledger/queries` 는 아니다).
- analytics 계층: Controller → Service → Reader/Manager → Repository. Service 는 흐름만, 검증·DB 는 Manager/Reader/Repository. 오류는 `@app/shared` 의 도메인 예외.
- 마이그는 추가뿐이다(`migrate → deploy`). `schema.ts` + SQL + `drizzle/meta` 를 한 커밋에.
- 작은 글씨를 늘리지 않는다. 정상 상태의 안내문은 두지 않는다.
- admin-web 의 새 뮤테이션 훅은 `useX.permission` 을 선언하고 화면은 `run={useX}` 로 판정한다(`mutation-guard.gate.spec.ts`).
- jest 는 `--runInBand`, 패턴은 폴더 경계까지(`features/ledger-query/`). **이 워크트리 폴더 이름에 `ledger-query` 가 들어 있어 `--testPathPattern="ledger-query"` 는 저장소 전체를 돌린다.**
- 검증 게이트: 루트 `npm run type-check` 0, `(cd apps/admin-web && npx tsc --noEmit)` 0, `npx jest --maxWorkers=2` 에서 새 실패 0.

## Review Focus

1. 모델이 JSON 앞뒤에 글이나 코드 울타리(```` ```json ````)를 붙여도 명세를 읽는다. 객체가 없으면 «못 읽음» 이다(던지지 않는다) → Task B1.
2. 모델이 `{"cannot": "…"}` 을 내면 시험 실행 없이 `cannot` 으로 적히고 화면은 이유를 오류가 아닌 안내로 보인다 → Task A3, C1.
3. 시험 실행이 429(바쁨)·503(꺼짐)·500 이면 «틀린 명세» 로 적지 않는다 — 기록 없이 그 상태 그대로 화면까지 간다. 400 만 `invalid` 다 → Task A3, B2.
4. `retryOf` 로 남의 기록 id 를 주면 404 다(내 기록만 읽는다) → Task A4.
5. 두 번째 시도도 `invalid` 면 화면은 세 번째를 부르지 않고 한 줄 오류를 보인다 → Task C1.
6. 질문이 비었거나 500자를 넘으면 ai 가 400 으로 막고 모델을 부르지 않는다 → Task B2.

---

## Part A — analytics

파일은 `apps/analytics/src/features/ledger-query/` 아래다. DB 주입·저장소 모양은 `apps/analytics/src/datasets/customer-purchases/customer-purchase-facts.service.ts`(`@InjectTypedDb<typeof analyticsSchema>()`)를 본으로 삼는다.

### Task A1: 질문 기록 테이블

**Files:**
- Modify: `apps/analytics/src/schema.ts` (고객 장부 테이블 옆, `analyticsSchema` 에 등록)
- Create: `apps/analytics/drizzle/<timestamp>_add-ledger-queries.sql` (생성물)

**Interfaces:**
- Produces: `ledgerQueries` 테이블 `ledger_queries`

| 칼럼 | 타입 | 뜻 |
|---|---|---|
| `id` | uuid PK, `defaultRandom()` | 시도 하나 |
| `user_id` | varchar(255) not null | 물은 관리자 |
| `question` | text not null | 질문 글(500자까지는 경로가 지킨다) |
| `status` | varchar(10) not null | `ok` · `invalid` · `cannot` |
| `spec` | jsonb null | 모델이 낸 명세(`ok`·`invalid`). 못 읽었으면 null |
| `detail` | text null | `invalid` 의 오류 문구, `cannot` 의 이유 |
| `model` | varchar(64) null | 답한 모델 id |
| `retry_of` | uuid null | 다시 물은 것이면 앞 시도의 id (FK 없음) |
| `created_at` | timestamp not null default now() | |

인덱스 `idx_ledger_queries_user_created` on (`user_id`, `created_at`).

- [ ] **Step 1:** `schema.ts` 에 테이블을 더한다. 주석에 «고객 이름·번호는 없다. `user_id` 는 물은 관리자» 를 적는다.
- [ ] **Step 2:** `npm run db:generate:analytics -- --name add-ledger-queries` → SQL 이 `CREATE TABLE` 과 `CREATE INDEX` 둘뿐인지 본다(뷰·다른 테이블을 건드리면 지우고 다시).
- [ ] **Step 3:** 로컬 스크래치 DB(`analytics_scratch`)에 적용해 본다. `npm run type-check` 0.
- [ ] **Step 4: Commit** — `[analytics] 고객 장부 질문 기록 테이블` (schema + SQL + meta 한 커밋)

### Task A2: 지시문 재료를 내준다 — `GET /ledger/grammar`

**Files:**
- Modify: `domain/ledger-expr.ts`(목록을 밖에서 읽게), `ledger-query.service.ts`, `api/ledger-query.controller.ts`
- Create: `domain/ledger-grammar.ts`, `domain/ledger-grammar.spec.ts`

**Interfaces:**
- Produces:

```ts
export type LedgerGrammar = {
  /** 뷰의 칸과 틀이 만드는 칸. FRAME_NAMES 와 같은 순서·같은 이름. */
  columns: { name: string; type: string; meaning: string }[];
  keywords: string[];   // 정렬됨
  functions: string[];  // 정렬됨
  limits: { exprChars: number; rows: number; timeoutSeconds: number };
  examples: { question: string; spec: Record<string, unknown> }[];
};
export function ledgerGrammar(): LedgerGrammar;
```

- `GET /ledger/grammar` → `LedgerGrammar`.
- `ledger-expr.ts` 는 `KEYWORDS`·`FUNCTIONS` 를 `LEDGER_KEYWORDS`·`LEDGER_FUNCTIONS` 로 export 한다(Set 그대로, 검사 동작은 안 바뀐다).

`meaning` 은 한국어 한 줄이다. 꼭 들어갈 것: `amount` «줄 금액(상품 값). 배송비·할인 없음», `order_amount` «그 주문 줄 금액의 합», `first_in_order_product` «그 주문에서 그 상품 이름의 첫 줄 — 주문 단위 값을 셀 때 이것으로 거른다», `is_match` «상품 이름 패턴에 걸린 줄», `channel` «`market`·`legacy-mall`·`mall`», `ordered_on` «주문일(date)», `customer_key` «고객 키», `id`·`t`·`bin` «틀이 만드는 칸» 과 그 쓰임(뜻은 `domain/ledger-sql.ts` 에서 확인해 적는다).

- [ ] **Step 1: 스펙** — `columns` 의 이름이 `FRAME_NAMES` 와 순서까지 같다 / 모든 `meaning` 이 비지 않았다 / `keywords`·`functions` 가 정렬돼 있고 `LEDGER_KEYWORDS`·`LEDGER_FUNCTIONS` 와 크기가 같다 / `examples` 가 `LEDGER_EXAMPLES` 와 같은 수이고 `id` 칸이 없다 / `ledgerGrammar()` 를 두 번 불러 `JSON.stringify` 가 같다(지시문이 바이트로 같아야 한다) / `limits.exprChars === MAX_EXPR`.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과** — `npx jest --runInBand --testPathPattern="features/ledger-query/domain/ledger-grammar"`.
- [ ] **Step 5:** 경로를 더하고 `idor-reviewed.spec.ts` 를 고친다(GET 이라 `READ_VIA_WRITE_VERB` 는 아니다). `npx jest --runInBand scripts/security libs/authorization`.
- [ ] **Step 6: Commit** — `[analytics] 고객 장부 — 식에 쓸 수 있는 칸·함수 목록을 내준다`

### Task A3: 시험 실행하고 적는다 — `POST /ledger/queries`

**Files:**
- Create: `ledger-question.manager.ts`, `ledger-question.manager.spec.ts`, `read-model/ledger-question.repository.ts`
- Modify: `read-model/ledger-query.runner.ts`(`check`), `read-model/ledger-query.runner.integration.spec.ts`, `ledger-query.service.ts`, `api/ledger-query.controller.ts`, `api/ledger-query.dto.ts`, `apps/analytics/src/analytics.module.ts`

**Interfaces:**
- Consumes: `parseLedgerSpec`, `LedgerQueryRunner`, `ledgerQueries`(A1).
- Produces:

```ts
// runner — 명세를 한 줄만 돌려 본다. 결과는 버린다. 오류는 run 과 같은 번역을 탄다.
check(spec: LedgerSpec): Promise<void>   // compileLedgerQuery(spec, { zoom: 'y', bin: null, limit: 1 })

// POST /ledger/queries  본문
class LedgerRecordBodyDto {
  question: string;                 // 1~500자
  spec?: Record<string, unknown>;   // 모델이 낸 명세
  cannot?: string;                  // 못 담는 이유, 1~400자. spec 과 함께 오면 400
  model?: string;                   // 64자까지
  retryOf?: string;                 // uuid
}
// 응답
type LedgerQuestionOutcome = { id: string; status: 'ok' | 'invalid' | 'cannot'; detail?: string };
```

판정(Manager):

| 본문 | 하는 일 | 적는 것 |
|---|---|---|
| `cannot` 있음 | 돌리지 않는다 | `cannot`, detail = 이유 |
| `spec` 있음 | `parseLedgerSpec` → `runner.check` | 통과 `ok` / `BadRequestError` 면 `invalid`, detail = 메시지(500자) |
| 둘 다 없음 | 돌리지 않는다 | `invalid`, spec null, detail = `답을 명세로 읽지 못했습니다` |

`BadRequestError` 가 아닌 오류(429·503·500)는 적지 않고 그대로 던진다. `user_id` 는 `@User()` 의 `userId`(없으면 `BadRequestError` 가 아니라 가드가 이미 막는다 — `revenue-report.controller.ts:137` 의 쓰임을 본다).

- [ ] **Step 1: Manager 스펙**(실행기·저장소는 가짜) — 위 표의 세 줄 / `spec` 과 `cannot` 이 함께면 `BadRequestError` 이고 아무것도 적지 않는다 / `runner.check` 가 `TooManyRequestsError` 를 던지면 그대로 던지고 적지 않는다(Review Focus 3) / `parseLedgerSpec` 이 던진 `BadRequestError` 는 `invalid` 로 적히고 응답 `detail` 이 그 메시지다 / detail 이 500자를 넘으면 잘린다.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과** — `npx jest --runInBand --testPathPattern="features/ledger-query/ledger-question"`.
- [ ] **Step 5: 실행기 통합 스펙에 `check` 를 더한다**(`describeIfDb` 가드 그대로) — 예시 명세 하나가 통과한다 / 없는 칸을 쓴 식은 `BadRequestError`(`식을 계산하지 못했습니다`).
- [ ] **Step 6:** 경로·DTO·모듈 등록, 가드 명단(`idor-reviewed`). `npx jest --runInBand scripts/security libs/authorization`.
- [ ] **Step 7: Commit** — `[analytics] 고객 장부 — 명세를 돌려 보고 질문을 적는다`

### Task A4: 내 질문을 다시 읽는다 — `GET /ledger/queries`, `GET /ledger/queries/:id`, 영구 삭제

**Files:**
- Create: `ledger-question.reader.ts`, `ledger-question.reader.integration.spec.ts`
- Modify: `read-model/ledger-question.repository.ts`, `ledger-query.service.ts`, `api/ledger-query.controller.ts`, `apps/analytics/src/datasets/customer-purchases/user-deletion-events.consumer.ts`(+ 스펙)

**Interfaces:**
- Produces:

```ts
// GET /ledger/queries → 내 것 중 status 'ok' 만, 새것부터 20개
type LedgerQuestionItem = { id: string; question: string; spec: Record<string, unknown>; createdAt: string };

// GET /ledger/queries/:id → 내 것 하나(상태 무관). 남의 것·없는 것은 NotFoundError. id 가 uuid 가 아니면 400
type LedgerQuestionDetail = { id: string; question: string; status: 'ok' | 'invalid' | 'cannot'; spec: Record<string, unknown> | null; detail: string | null };

// 저장소 — 영구 삭제된 계정의 기록을 지운다
deleteByUser(userId: string): Promise<void>
```

- [ ] **Step 1: 통합 스펙**(`describeIfDb`, 스위트 고유 `user_id` 로 넣고 그 `user_id` 만 지운다 — WHERE 없는 DELETE 금지) — 목록은 내 `ok` 만·새것부터·20개까지 / 남의 id 로 하나 읽기는 `NotFoundError`(Review Focus 4) / `deleteByUser` 뒤 그 사람 줄이 0.
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과.**
- [ ] **Step 5:** `UserDeletionEventsConsumer.onUserPermanentDeleted` 가 `forgetCustomer` 뒤에 `deleteByUser(payload.userId)` 도 부른다. 컨슈머 스펙에 한 줄 더한다.
- [ ] **Step 6:** 경로 둘, 가드 명단. `npx jest --runInBand scripts/security libs/authorization apps/analytics/src/datasets/customer-purchases/`.
- [ ] **Step 7: Commit** — `[analytics] 고객 장부 — 내 질문 기록 읽기와 영구 삭제`

---

## Part B — ai

새 폴더 `apps/ai/src/ledger-ask/`. `product-description/` 가 본이다(한 번짜리 경로, 클라이언트 재사용, 사용량 로그).

### Task B1: 지시문과 답 읽기 (순수 함수)

**Files:**
- Create: `apps/ai/src/ledger-ask/lib/ledger-prompt.ts`, `lib/ledger-prompt.spec.ts`, `lib/ledger-reply.ts`, `lib/ledger-reply.spec.ts`, `lib/ledger-grammar.ts`(타입)

**Interfaces:**
- Consumes: `LedgerGrammar`(A2 의 모양 — ai 는 analytics 코드를 import 하지 않으므로 `lib/ledger-grammar.ts` 에 같은 모양의 타입을 적는다).
- Produces:

```ts
export function buildLedgerSystemPrompt(grammar: LedgerGrammar): string;
export function buildLedgerUserTurn(input: {
  question: string;
  today: string;                                      // 'YYYY-MM-DD' 한국 날짜
  previous?: { spec: unknown | null; detail: string }; // 다시 물을 때
}): string;

export type LedgerReply =
  | { kind: 'spec'; spec: Record<string, unknown> }
  | { kind: 'cannot'; reason: string }
  | { kind: 'unreadable' };
export function parseLedgerReply(text: string): LedgerReply;
```

**지시문에 담을 것** (글은 만드는 사람이 쓴다 — 왜 그런지를 적고, 대문자 강조·겁주는 말은 쓰지 않는다):
- 하는 일: 고객에 대한 한국어 질문 하나를 명세(JSON 객체 하나)로 옮긴다. 답은 JSON 객체 하나뿐이다.
- 틀의 순서와 칸: 설계 §4 의 1~8 (줄 → 기간별 값 → 고객별 값·derived → 거르기 → 순위 → 묶기 → 세기 → 근거·모양). 칸 이름은 `apps/analytics/src/features/ledger-query/domain/ledger-spec.ts` 의 스키마와 글자까지 같아야 한다 — 그 파일을 보고 적는다.
- 식의 규칙: SQL «식» 이지 쿼리가 아니다. 허용 낱말·함수(재료에서 온 목록)만. 큰따옴표·세미콜론·`||`·묶음 값·하위 쿼리 없음. 오늘은 `{today}`. 값 이름은 영문 소문자·숫자·밑줄.
- 뷰의 칸(재료의 `columns`)과 금액의 뜻(줄 금액의 합, 배송비·할인 없음).
- 상품은 이름 패턴으로만 가리킨다(`product_pattern` 은 줄을 거르지 않고 `is_match` 만 붙인다).
- `reading` 에 질문을 어떻게 읽었는지 적는다. 「꾸준히」「큰 고객」처럼 뜻이 갈리는 낱말은 고른 뜻을 적는다. 끊긴 고객의 기본 뜻은 90일 주문 없음.
- `caveats` 에 그 질문에 걸리는 한계만 적는다(취소·반품 미반영 등 늘 붙는 것은 화면이 붙인다).
- 일 단위는 다루지 않는다. 가장 잘게는 월.
- 담을 수 없으면(상품이 대상인 질문, 고객 한 사람의 신상, 장부 밖 자료) `{"cannot": "이유"}`.
- 예시(재료의 `examples`)를 질문과 명세 짝으로 붙인다.

- [ ] **Step 1: 스펙(prompt)** — 같은 grammar 로 두 번 만들면 글이 같다 / grammar 의 모든 칸 이름·함수 이름·예시 질문이 글에 있다 / 글에 날짜 모양(`\d{4}-\d{2}-\d{2}`)이 없다(예시 명세 안의 것은 빼고 — 예시에 날짜 글자가 있으면 스펙을 그에 맞춘다) / `buildLedgerUserTurn` 은 질문과 `오늘: 2026-12-21` 을 담고, `previous` 가 있으면 앞 명세 JSON 과 오류 문구를 담는다 / `previous.spec` 이 null 이면 «앞 답을 JSON 으로 읽지 못했다» 는 뜻의 줄이 들어간다.
- [ ] **Step 2: 스펙(reply)** — `{"entity":"customer",…}` → `spec` / ```` ```json … ``` ```` 로 싸여도 `spec` / 앞뒤에 글이 붙어도 첫 `{` 부터 마지막 `}` 까지를 읽는다 / `{"cannot":"상품이 대상인 질문"}` → `cannot` / `cannot` 이 글자가 아니거나 비었으면 `unreadable` / 빈 글·JSON 아님·배열 → `unreadable`(던지지 않는다).
- [ ] **Step 3: 실패 확인 → Step 4: 구현 → Step 5: 통과** — `npx jest --runInBand apps/ai/src/ledger-ask/lib/`.
- [ ] **Step 6: Commit** — `[ai] 고객 장부 질문 — 지시문과 답 읽기`

### Task B2: 한 번 묻는 경로 — `POST /ledger/ask`

**Files:**
- Create: `apps/ai/src/ledger-ask/ledger-ask.module.ts`, `controllers/ledger-ask.controller.ts`, `dto/ledger-ask.dto.ts`, `services/ledger-ask.service.ts`, `services/ledger-ask.service.spec.ts`, `services/analytics-ledger.client.ts`
- Modify: `apps/ai/src/ai.module.ts`, `libs/authorization/src/permissions/permission-catalog.ts`(`analytics.ledger.read` 의 `owners` 에 `'ai'`), `deployments/lcnine/services/infra/services.ts`(ai 환경에 `ANALYTICS_SERVICE_URL: url('analytics')`), `env-templates/.env.ai.local.example`(`ANALYTICS_SERVICE_URL=http://localhost:3040`), 가드 명단(`scripts/security/*`)

**Interfaces:**
- Consumes: B1 의 함수들, A2~A4 의 경로.
- Produces:

```ts
// POST /ledger/ask  (@RequirePermission('analytics.ledger.read'))
class LedgerAskDto { question: string /* trim 뒤 1~500자 */; retryOf?: string /* uuid */ }

type LedgerAskResult =
  | { id: string; status: 'ok'; spec: Record<string, unknown> }
  | { id: string; status: 'invalid'; detail: string }
  | { id: string; status: 'cannot'; detail: string };

// analytics-ledger.client.ts — 전부 부른 사람의 헤더로. 주소는 urlEnv('ANALYTICS_SERVICE_URL', 'http://localhost:3040')
grammar(auth): Promise<LedgerGrammar>            // 10분 기억(프로세스 메모리)
record(auth, body): Promise<LedgerQuestionOutcome>
detail(auth, id): Promise<LedgerQuestionDetail>
```

흐름(`LedgerAskService.ask(dto, { authHeaders, signal })`):
1. `retryOf` 가 있으면 `detail(retryOf)` 로 앞 시도를 읽는다(404 는 그대로 404). `previous = { spec, detail }`.
2. `grammar()` → `buildLedgerSystemPrompt`.
3. Claude 한 번 호출:

```ts
client.beta.messages.create(
  {
    model: process.env.LEDGER_AI_MODEL || 'claude-opus-5-5',
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium' },
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: buildLedgerUserTurn({ question, today, previous }) }],
  },
  { signal, timeout: 40_000, maxRetries: 0 },
);
```

   `thinking`·`temperature` 는 보내지 않는다(이 모델은 thinking 이 늘 켜져 있고 샘플링 값은 400 이다). `today` 는 한국 날짜다(`assistant/lib/chat-datetime.ts` 에 쓸 만한 함수가 있으면 쓴다). 클라이언트는 `product-description/services/anthropic.ts` 의 `getAnthropicClient()` 를 쓴다.
4. `stop_reason === 'refusal'` → 422 `AI 가 이 질문을 처리하지 않았습니다`. 기록하지 않는다.
5. text 블록을 이어 `parseLedgerReply` → `record()` 에 보낸다(`spec` / `cannot` / 둘 다 없음). `model` 은 응답의 `model`, `retryOf` 는 그대로.
6. `record` 의 응답에 `status === 'ok'` 면 `spec` 을 붙여 돌려준다.

오류: Anthropic 쪽은 `toAnthropicErrorResponse` 와 같은 뜻으로(429 → 429, 그 밖 APIError → 502, 키 없음 → 503). analytics 가 준 4xx·5xx 는 상태와 `message` 를 그대로 넘긴다 — 화면의 `screenMessage` 가 429·503 문구를 이미 안다. 사용량은 `logUsage` 꼴로 한 줄 남긴다(`cache_read_input_tokens` 포함 — 두 번째 요청부터 0 이 아니어야 한다).

- [ ] **Step 1: 서비스 스펙**(Anthropic 클라이언트와 analytics 클라이언트는 가짜) — 명세를 낸 답 → `record` 가 `spec` 과 함께 불리고 결과가 `ok` + 그 명세 / `{"cannot":…}` → `record` 에 `cannot`, 결과 `cannot` / 못 읽는 답 → `record` 에 둘 다 없음, 결과 `invalid` / `retryOf` 가 있으면 사용자 턴에 앞 명세와 오류 문구가 들어간다 / 시스템 지시문이 두 요청에서 글자까지 같다 / `stop_reason: 'refusal'` 이면 `record` 를 부르지 않는다 / `record` 가 429 를 주면 그 상태가 나간다(Review Focus 3) / 요청에 `thinking`·`temperature` 키가 없다.
- [ ] **Step 2: DTO 스펙 또는 컨트롤러 스펙** — 빈 질문·501자 질문은 400 이고 Anthropic 을 부르지 않는다(Review Focus 6).
- [ ] **Step 3: 실패 확인 → Step 4: 구현 → Step 5: 통과** — `npx jest --runInBand apps/ai/src/ledger-ask/`.
- [ ] **Step 6:** 모듈 등록, 권한 `owners`, 환경변수 둘(SST·로컬 템플릿), 가드 명단. `npx jest --runInBand scripts/security libs/authorization libs/tenancy`. `npm run type-check` 0.
- [ ] **Step 7: 로컬에서 진짜로 한 번 묻는다** — analytics(스크래치 DB, 전용 읽기 계정)와 ai 를 띄우고 예시 질문 둘과 «담을 수 없는 질문» 하나를 `curl` 로 묻는다. 확인: `ok` 명세가 `/ledger/run` 에서 답을 낸다 / 두 번째 요청의 사용량 로그에 `cacheReadTokens > 0` / 한 요청이 60초 안. 캐시가 0 이면 지시문 길이가 모델의 최소 캐시 길이에 못 미친 것인지부터 본다. **이 걸음은 API 비용이 든다 — 묻는 횟수를 열 번 안으로.**
- [ ] **Step 8: Commit** — `[ai] 고객 장부 질문을 명세로 옮기는 경로`

---

## Part C — admin-web

### Task C1: 묻는 흐름과 API (순수 함수 + 훅)

**Files:**
- Create: `apps/admin-web/src/lib/api/domains/ai/ledger-ask.ts`, `apps/admin-web/src/features/customer-ledger/lib/ask-flow.ts`, `lib/ask-flow.spec.ts`
- Modify: `apps/admin-web/src/lib/api/domains/analytics/ledger.ts`(`recent`), `lib/services/analytics/ledger.ts`, `lib/services/analytics/ledger-keys.ts`(+ 스펙), `features/customer-ledger/lib/screen-state.ts`(+ 스펙)

**Interfaces:**
- Consumes: `POST /api/proxy/ai/ledger/ask`(B2), `GET {analytics}/ledger/queries`(A4).
- Produces:

```ts
// domains/ai/ledger-ask.ts — generate-ai-draft.ts 의 postJson 처럼 fetchWithRefresh 로 부른다
ledgerAskApi.ask(question: string, retryOf?: string): Promise<LedgerAskResult>

// ask-flow.ts
export type AskOutcome =
  | { kind: 'ok'; item: LedgerExample }        // { id: 기록 id, question, spec }
  | { kind: 'cannot'; reason: string }
  | { kind: 'failed'; detail: string };
export async function askLedger(
  ask: (question: string, retryOf?: string) => Promise<LedgerAskResult>,
  question: string,
): Promise<AskOutcome>;

// 훅
useLedgerAsk()      // useMutation(askLedger). 성공하면 recent 를 무효화. useLedgerAsk.permission = ['analytics.ledger.read']
useLedgerRecent()   // useQuery → LedgerExample[] (id·question·spec)
ledgerQueryKeys.recent()
```

`askLedger`: 한 번 묻는다 → `invalid` 면 그 `id` 를 `retryOf` 로 한 번만 더 묻는다 → 그래도 `invalid` 면 `failed`. `ask` 가 던지면 그대로 던진다(훅의 `error` 가 된다).

- [ ] **Step 1: 스펙(ask-flow)** — `ok` 면 한 번만 부르고 `item.id` 가 기록 id / `invalid` → `ok` 면 두 번 부르고 두 번째 인자가 첫 id / `invalid` → `invalid` 면 `failed` 이고 세 번째는 부르지 않는다(Review Focus 5) / `cannot` 이면 한 번만 부르고 `reason` / `ask` 가 던지면 던진다.
- [ ] **Step 2: 스펙(screen-state)** — `screenMessage` 가 422 에 `AI 가 이 질문을 처리하지 않았습니다`, 502 에 `질문을 읽지 못했습니다. 잠시 뒤 다시 물어 주세요` 를 준다(기존 400·429·503 은 그대로).
- [ ] **Step 3: 실패 확인 → Step 4: 구현 → Step 5: 통과** — `npx jest --runInBand apps/admin-web/src/features/customer-ledger/ apps/admin-web/src/lib/services/analytics/`.
- [ ] **Step 6: Commit** — `[admin-web] 고객 장부 — 글로 묻는 흐름과 최근 질문 훅`

### Task C2: 화면 — 질문 칸과 최근 질문

**Files:**
- Modify: `apps/admin-web/src/features/customer-ledger/template.tsx`, `components/question-bar.tsx`, `components/reading.tsx`(prop 이름만 필요하면)
- Create: `apps/admin-web/src/features/customer-ledger/components/ask-box.tsx`

**Interfaces:**
- Consumes: `useLedgerAsk`, `useLedgerRecent`, `AskOutcome`.

화면(위에서 아래, 3단계의 첫 카드 안):

```
[ 질문을 입력하세요…                                   ] [묻기] [최근 ▾]
(예시 단추들 — 지금 그대로)
이렇게 읽었습니다 → …
```

- 템플릿의 «지금 질문» 은 예시뿐 아니라 물은 것·최근 것도 된다 — 셋 다 `{ id, question, spec }` 이다. 상태를 `exampleId` 에서 «고른 항목» 으로 바꾼다. `useLedgerRun`·`Reading`·`Answer`·`EvidenceGrid` 는 `id` 로 갈리므로 그대로 돈다.
- 묻는 동안: [묻기] 가 멈추고 도는 표시. 입력 칸은 잠근다. 아래 답은 앞 것을 흐리게 둔다(지금 `isFetching` 때와 같은 모양).
- `ok`: 그 항목을 고른다. 예시 단추의 선택 표시는 풀린다. 물은 질문 글은 입력 칸에 남는다.
- `cannot`: 입력 칸 아래에 이유를 회색 한 줄로(빨간 오류 줄이 아니다). 아래 답은 앞 것 그대로.
- `failed`·던진 오류: 기존 `ErrorLine`. `failed` 의 문구는 `질문을 명세로 옮기지 못했습니다. 다르게 물어 주세요`. [다시] 는 같은 질문을 다시 묻는다.
- [최근]: 누르면 내 최근 질문 목록(질문 글, 20개까지)이 펼쳐지고 고르면 AI 를 부르지 않고 그 명세로 돈다. 기록이 없으면 단추를 숨긴다. 부품은 `src/components/ui` 의 기존 것(Popover 나 DropdownMenu)을 쓴다.
- Enter 로 묻는다(한글 조합 중 Enter 는 무시 — `isComposing`). 빈 질문이면 [묻기] 가 꺼져 있다. 입력은 500자까지.
- [묻기] 는 `run={useLedgerAsk}` 로 판정한다(게이트 스펙이 요구하는 꼴 — `features/customer-purchases/components/customer-purchase-table.tsx:109` 가 본).
- 안내문·도움말 글을 더하지 않는다.

- [ ] **Step 1:** `ask-box.tsx` 와 템플릿 변경. `(cd apps/admin-web && npx tsc --noEmit)` 0, `npx jest --runInBand apps/admin-web/src/lib/auth apps/admin-web/src/lib/pii`(게이트 스펙들) 통과.
- [ ] **Step 2: 눈으로 본다**(로컬 스택: HANDOFF 의 «로컬에서 띄우는 법» + ai) — 예시 단추가 3단계처럼 돈다 / 질문 하나가 답까지 간다 / 연·분기·월을 바꿔도 AI 를 다시 부르지 않는다(네트워크 탭에 `ask` 가 한 번) / 담을 수 없는 질문의 회색 줄 / 최근에서 고르면 `ask` 없이 돈다 / ai 를 내린 채 물으면 오류 한 줄과 [다시] / 1280 너비에서 입력 줄이 깨지지 않는다. 로그인은 사용자가 직접 한다.
- [ ] **Step 3: Commit** — `[admin-web] 고객 장부 — 질문을 글로 묻는다`

---

## 마무리

- [ ] 전체 게이트: `npm run type-check`, `(cd apps/admin-web && npx tsc --noEmit)`, `npx jest --maxWorkers=2`(E2E 스택을 내린 뒤).
- [ ] `scripts/ops/customer-ledger/README.md` 의 배포 순서에 4단계를 더한다: analytics `db:migrate` → Analytics → AI → AdminWeb. ai 에 `ANALYTICS_SERVICE_URL` 이 새로 든다. `LEDGER_AI_MODEL` 은 안 넣어도 된다.
- [ ] 새 검토자가 브랜치 전체를 본다(Fable). 볼 곳: 지시문에 실데이터가 없는가 / 모델 출력이 analytics 의 검증을 건너뛰는 길이 없는가(화면이 `ok` 명세를 `/ledger/run` 에 보내면 거기서 다시 `parseLedgerSpec` 을 탄다) / 남의 질문 기록이 보이는 길.

## 이 단계에서 하지 않는 것

질문 22개로 정답률을 재는 평가 묶음(시험판에서 한 번 쟀다 — 켠 뒤 기록이 쌓이면 `ledger_queries` 의 `invalid`·`cannot` 을 보고 지시문을 고친다), 명세 조각을 화면에서 고치기, 어시스턴트 채팅 안에서 묻기, 질문 공유·즐겨찾기, 사용자별 호출 한도, 회원 짝짓기와 지우기(5단계).

## 실행 뒤 달라진 것

브랜치 전체 검토(`.superpowers/sdd/2026-12-21-customer-ledger-stage4-ai/final-review.md`) 뒤 고친 것 가운데 이 계획과 다른 것. 위 본문은 고치지 않았다.

- **결정 3 — 문법을 기억하지 않는다.** ai 는 질문마다 `GET /ledger/grammar` 를 읽는다. 기억하면 모델 호출(돈)이 analytics 의 권한 검사·테넌트 문·살아 있음 확인보다 먼저 일어날 수 있다. 재료는 늘 같아 지시문 캐시는 그대로 맞는다.
- **`POST /ledger/queries` 는 `READ_VIA_WRITE_VERB` 에 들었다.** «전체 제약» 은 아니라고 했지만, 명단에 없으면 가드 스펙이 이 경로를 거절하고 설계가 권한을 하나로 정했다. 사유는 «내 질문 기록만 남기고 장부·주문은 바뀌지 않는다» 이다.
- **전화번호 모양의 질문을 거절한다.** ai `LedgerAskDto` 와 analytics `LedgerRecordBodyDto` 둘 다 400 — 모델에 가기 전, 기록에 쌓이기 전이다(모양은 앱마다 `phone-shape.ts` 쌍둥이).
- **`failed`(두 번 묻고도 틀림)의 오류 줄에는 [다시] 가 없다.** 같은 글을 다시 보내면 모델을 두 번 더 부를 뿐이다. 던진 오류(네트워크·429·502…)에는 [다시] 가 그대로 있다.
