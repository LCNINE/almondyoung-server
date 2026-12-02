# CS 허브 · 주문 편집 관문 — 전체 PR 지도와 PR1 실행 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** core 에 «주문 편집 관문»(편집 하나 → 미리보기 → 적용 → 기록 한 행)을 세우고, 첫 편집 셋(배정 순위·상품 바꾸기·있는 것만 먼저)을 그 위에 올린다.

**Architecture:** 새 모듈 `apps/core/src/modules/order-edit/` 가 편집 종류별 «처리기(handler)»를 등록부로 들고, 미리보기는 읽기 전용 계산 + 지문(fingerprint) 토큰, 적용은 `FulfillmentCommandService.execute` 의 한 트랜잭션 안에서 «토큰 재확인 → 기존 커널 호출 → `sales_order_amendments` 기록» 순서로 한다. 커널은 고치지 않는다.

**Tech Stack:** NestJS 11, Drizzle(postgres.js), Jest(ts-jest, 통합 스펙은 `describeIfDb`), class-validator/class-transformer.

**Spec:** `docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md` (이하 «설계»). 실행자는 설계 §2·§5.1~§5.4·§5.8·§6 을 먼저 읽는다.

---

## 0. 전체 PR 지도 (이 문서는 PR1 만 세부 계획한다)

각 PR 의 세부 계획은 **그 PR 착수 직전에** 쓴다 — 앞 PR 이 라이브에서 드러낸 것을 반영하기 위해서다(K3·1.5단계와 같은 방식).

| PR | 범위 | 앱 | 마이그 | 배포 조건 |
|---|---|---|---|---|
| **PR1** | 관문 골격 · 기록 쓰기 · 편집 셋(순위·상품 바꾸기·있는 것만 먼저) · 권한 키 `order.order.edit` | core | 없음 | 언제든(화면이 없어 휴면) |
| PR2 | 배송지(개인정보 선언) · 일반 나누기 · 위임 편집(취소·수량 줄이기 + 환불 경로 미리보기, 합치기) · 보낼 것 더하기(0원 줄) · 직배로 돌리기(나누기 + #1578 넘기기) | core | 없음 예상 | PR1 라이브 뒤. 계획 때 2a/2b 로 쪼갤 수 있다 |
| PR3 | CS 메모(`sales_order_contacts` 넓히기) · 주문 기록 읽기(편집 기록 + 메모) · CS 기록 목록 · 주문 찾기 확장(송장번호·기간·채널·상태) | core | expand | `migrate → deploy` |
| PR4 | 판매채널 `manual` 을 이벤트 계약(`packages/event-contracts`)·소비 앱에 넓힌다 — core 는 아직 내지 않는다 | contracts + 소비 앱 | 없음 | PR5 보다 먼저 라이브 |
| PR5 | `manual` enum 마이그 · 수기 주문 저장을 `manual` 로 · `taken_by` · 줄 단가 · #1395 · 추가 구매 편집(이어진 수기 주문 + 합치기) | core + admin-web | expand | PR4 라이브 뒤, `migrate → deploy` |
| PR6 | `/cs/management` 화면 | admin-web | 없음 | PR1~3 라이브 뒤 |
| PR7 | 정체 보드·출고 준비·취소 창·출고주문 상세·한 주문 직배 버튼을 관문으로 + admin-web 게이트 스펙 | admin-web | 없음 | PR2 라이브 뒤 |

사람 일: PR6 이 취소·수량 줄이기 버튼을 내놓기 전에 CS팀에 «카드로 결제한 자사몰 주문은 계좌이체로 돌려주지 않는다» 공지(설계 §5.4).

---

## Global Constraints

- 계층: Controller → Service(2~3줄) → Manager/Reader/Handler. 서비스는 `@app/shared` 도메인 예외만 던진다(`HttpException` 금지). 컨트롤러에 try/catch 없음.
- 트랜잭션: 공개 메서드는 마지막 인자 `tx?: DbTx`, 비공개 헬퍼는 `tx: DbTx` 필수. `this.dbService.run(fn, tx)` 만 쓴다. 로컬 `type Tx` 재선언·`inTx` 헬퍼 금지. `DbTx`·`wmsSchema`·`wmsTables` 는 `apps/core/src/modules/inventory/schema/inventory.schema`.
- 쿼리: `db.query.*`·`with` 관계 금지. `select().from().innerJoin().where()` 와 drizzle 연산자. `any`/`as` 는 근거 주석 없이는 금지.
- **편집 기록(`deltas`)에 개인정보(이름·연락처·주소·계좌)를 넣지 않는다.** 배송지 같은 편집은 PR2 에서 «바뀐 칸 이름 + 원본 기록 id»만 담는다.
- **기존 커널의 동작·시그니처를 바꾸지 않는다.** PR1 이 커널 쪽에서 바꾸는 것은 모듈 `exports` 와 `SalesOrderAmendmentsService` 에 메서드 하나 더하기(기존 메서드는 그 메서드를 부르도록 리팩터, 행 모양 동일)뿐이다.
- 새 라우트는 `@RequirePermission` 을 단다(`route-classification.spec.ts`). 새 권한 키는 `libs/authorization/src/permissions/permission-catalog.ts` 에만 더한다.
- 멱등: 적용은 `Idempotency-Key` 헤더 필수. 같은 키·같은 본문 재전송은 같은 응답, 같은 키·다른 본문은 409 `FULFILLMENT_IDEMPOTENCY_MISMATCH`(커맨드 서비스가 이미 그렇게 한다).
- 통합 스펙은 `describeIfDb`(= `process.env.DATABASE_URL ? describe : describe.skip`)로 감싸고, 스펙 안에서 `dotenv.config()` 를 부르지 않는다. 롤백형(`inRollbackTx`)으로 쓴다.
- 통합 스펙 실행(워크트리에서 compose 러너를 쓰지 않는다 — 컨테이너를 재생성한다):
  ```bash
  export SCRATCH=postgresql://postgres:postgres@localhost:5432/core_order_edit_scratch
  psql postgresql://postgres:postgres@localhost:5432/postgres -c 'CREATE DATABASE core_order_edit_scratch' || true
  DATABASE_URL=$SCRATCH npx drizzle-kit migrate --config apps/core/drizzle.config.ts
  DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath <스펙 경로>
  ```
- 게이트: `npm run type-check` 0, `npx jest --maxWorkers=2` 실패 0(로컬 ICU 로 빨간 admin-web 근태 스펙 넷은 환경 탓 — 기준선과 비교). E2E 스택이 떠 있으면 전체 jest·type-check 를 돌리지 않는다.
- 문구는 한국어, 현장 용어(«송장», «상자»).
- 커밋 메시지 끝에 `Claude-Session: https://claude.ai/code/session_01LKjrK2LKCitmdr6AQpvfzC`.

## Review Focus

1. **같은 `Idempotency-Key` 로 적용을 두 번 보낸다(더블 클릭).** 기대: 두 번째는 첫 응답 그대로, 커널은 한 번만 돌고 기록 행은 하나. → Task 2 스펙 «replays the same response…».
2. **미리보기와 적용 사이에 상태가 바뀐다(다른 주문이 재고를 가져감, 상자가 작성 중을 벗어남).** 기대: 409 `ORDER_EDIT_PREVIEW_STALE`, 아무것도 안 바뀜. → Task 3·4·5 각 «stale» 스펙.
3. **다른 주문의 상자·라인·항목 id 를 넣는다.** 기대: 미리보기는 거절(`ORDER_EDIT_TARGET_NOT_IN_ORDER`), 적용은 409, 쓰기 없음. → Task 3·4·5 각 «not in order» 스펙.
4. **커널이 적용 중에 던진다(예: `STOCK_ALLOCATION_BUSY`, 작성 중 아님).** 기대: 트랜잭션째 롤백 — 기록 행·커맨드 완료 행 없음, 같은 키로 다시 보내면 다시 시도된다. → Task 2 스펙 «rolls back…».
5. **관문 권한은 있지만 그 편집의 커널 권한이 없는 사람.** 기대: 403, 쓰기 없음(관문이 권한 우회로가 되지 않는다). → Task 2 스펙 «refuses an actor without the kind permission».

---

## 파일 구조 (PR1)

```
apps/core/src/modules/order-edit/
  order-edit.module.ts                 # FulfillmentModule·FulfillmentCommandModule·SalesOrderModule import, 처리기 등록
  order-edit.controller.ts             # POST /order-edits/preview, POST /order-edits
  order-edit.service.ts                # 2~3줄: manager 로 위임
  order-edit.manager.ts                # 등록부 dispatch · 권한 checkpoint · 토큰 비교 · 커맨드 멱등 · 기록
  order-edit.types.ts                  # 입력 합집합·미리보기·처리기 인터페이스·거절 코드
  order-edit.errors.ts                 # OrderEditRefusedError, OrderEditPreviewStaleError
  order-edit-token.ts                  # 지문 → 토큰(순수)
  order-edit-target.reader.ts          # 주문 소속 확인 + 지문 재료 읽기(종류 공통)
  dto/order-edit.dto.ts                # 요청·응답 DTO(판별 합집합)
  handlers/allocation-tier.handler.ts
  handlers/line-composition.handler.ts
  handlers/split-unreserved.handler.ts
  __support__/order-edit-wiring.ts     # 스펙용 손 조립
  *.spec.ts / *.integration.spec.ts
apps/core/src/modules/sales-order/amendments/operator-edit-delta.ts   # 편집 기록 델타 합집합(읽는 쪽 PR3·admin-web 도 쓴다)
apps/core/src/modules/sales-order/services/sales-order-amendments.service.ts  # recordOperatorEdit 추가
apps/core/src/modules/fulfillment/fulfillment.module.ts               # exports 에 AllocationTierReader·AllocationTierManager·LineCompositionEditService 추가
apps/core/src/app.module.ts                                           # OrderEditModule import
libs/authorization/src/permissions/permission-catalog.ts              # order.order.edit
```

---

### Task 1: 편집 기록 쓰기 — `recordOperatorEdit`

**Files:**
- Create: `apps/core/src/modules/sales-order/amendments/operator-edit-delta.ts`
- Modify: `apps/core/src/modules/sales-order/services/sales-order-amendments.service.ts` (`recordLineCompositionChange` 를 새 메서드 위로 리팩터)
- Test: `apps/core/src/modules/sales-order/services/sales-order-amendments.operator-edit.integration.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  // operator-edit-delta.ts
  export type OperatorEditDelta =
    | { type: 'allocation_tier'; fulfillmentOrderItemIds: string[]; tier: AllocationTier; changeId: string | null }
    | { type: 'line_composition'; salesOrderLineId: string; before: CompositionItem[]; after: CompositionItem[]; shipmentIds: string[] }
    | { type: 'shipment_split_unreserved'; sourceShipmentId: string; targetShipmentId: string; operationId: string;
        moved: { skuId: string; qty: number }[] };
  export type OperatorEditDeltaType = OperatorEditDelta['type'];
  export interface AmendmentLink { targetType: string; targetId: string; relationName: string }

  // SalesOrderAmendmentsService
  recordOperatorEdit(input: {
    salesOrderId: string; deltas: OperatorEditDelta[]; reasonCode: string; note: string | null;
    actorId: string; links?: AmendmentLink[];
  }, tx: DbTx): Promise<string>   // amendment id
  ```
  행: `amendmentKind 'fulfillment_only'`, `origin 'operator'`, `status 'applied'`, `metadata {}`. `business_links` 는 기존과 같은 `opened_amendment` 한 줄(메타 `deltaTypes` = 델타 type 목록) + `links` 마다 한 줄(source = amendment, `sourceType 'sales_order_amendment'`).

- [ ] **Step 1: 실패하는 스펙** — `describeIfDb('recordOperatorEdit')`:
  - `it('writes one applied operator row and its opened_amendment link')`: `seedSalesOrder` 로 주문 하나 → `recordOperatorEdit({ deltas: [{ type: 'shipment_split_unreserved', sourceShipmentId: s1, targetShipmentId: s2, operationId: op, moved: [{ skuId, qty: 2 }] }], reasonCode: 'cs_partial_first', note: null, actorId })` → 행 1개, `origin='operator'`, `status='applied'`, `amendmentKind='fulfillment_only'`, `deltas` 가 입력과 같음; `business_links` 에 `relationName='opened_amendment'`, `metadata.deltaTypes=['shipment_split_unreserved']` 한 줄.
  - `it('adds one business link per extra link')`: `links: [{ targetType: 'shipment_operation', targetId: op, relationName: 'applied_by' }]` → 그 주문 amendment 를 source 로 하는 링크 1줄 추가.
  - `it('keeps the line composition row shape')`: `recordLineCompositionChange(…)` 결과 행의 `deltas[0].type === 'line_composition'`, 링크 메타 `deltaTypes=['line_composition']` — 리팩터 전과 같은 모양.
- [ ] **Step 2:** `DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath <스펙>` → FAIL(`recordOperatorEdit is not a function`).
- [ ] **Step 3:** `operator-edit-delta.ts` 작성, `recordOperatorEdit` 구현, `recordLineCompositionChange` 는 델타 하나를 만들어 `recordOperatorEdit` 를 부르게 바꾼다(반환값·행 모양 그대로). `AllocationTier` 는 `fulfillment/stock-allocation/allocate`, `CompositionItem` 은 `product-matching/line-composition/line-composition` 에서 type-only import(모듈 순환 없음).
- [ ] **Step 4:** 같은 명령 → PASS. 기존 라인 구성 스펙도 돌린다: `DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath apps/core/src/modules/fulfillment/line-composition-edit/line-composition-edit.integration.spec.ts` → PASS.
- [ ] **Step 5:** 커밋 `[core] 운영자 편집 기록을 한 메서드로 쓴다(recordOperatorEdit)`.

---

### Task 2: 관문 골격 — 타입·토큰·등록부·멱등·권한

**Files:**
- Create: `order-edit.types.ts`, `order-edit.errors.ts`, `order-edit-token.ts`, `order-edit.manager.ts`, `order-edit.service.ts`, `__support__/order-edit-wiring.ts`
- Test: `order-edit-token.spec.ts`, `order-edit.manager.integration.spec.ts`

**Interfaces:**
- Consumes: Task 1 `recordOperatorEdit`, `OperatorEditDelta`, `AmendmentLink`; `FulfillmentCommandService.execute`; `PermissionCheckpoints.check(point, subject, anyOf)`; `authzSubjectOf(actor)` (`apps/core/src/platform/auth/system-actor.ts`); `ShipmentPlanningActor` (`fulfillment/dto/shipment-planning.dto.ts`).
- Produces:
  ```ts
  // order-edit.types.ts
  export type OrderEditInput =
    | { kind: 'allocation_tier'; tier: AllocationTier; fulfillmentOrderItemIds?: string[] }
    | { kind: 'line_composition'; salesOrderLineId: string; items: CompositionItem[] }
    | { kind: 'split_unreserved'; shipmentId: string };
  export type OrderEditKind = OrderEditInput['kind'];
  export type OrderEditInputOf<K extends OrderEditKind> = Extract<OrderEditInput, { kind: K }>;

  export const ORDER_EDIT_REFUSALS = [
    'ORDER_EDIT_ORDER_CLOSED',          // 취소·타임아웃된 주문
    'ORDER_EDIT_TARGET_NOT_IN_ORDER',   // 다른 주문의 상자·라인·항목
    'ORDER_EDIT_BOX_NOT_DRAFT',         // 작성 중이 아닌 상자 — «빼기로 되돌린 뒤 다시»
    'ORDER_EDIT_NOTHING_TO_CHANGE',     // 적용해도 바뀌는 것이 없다
    'ORDER_EDIT_BLOCKED',               // 셀메이트에 넘긴 주문·입점사 상자 등 커널이 막는 대상
  ] as const;
  export type OrderEditRefusalCode = (typeof ORDER_EDIT_REFUSALS)[number];
  export interface OrderEditRefusal { code: OrderEditRefusalCode; message: string }

  /** 사람이 읽는 결과 한 줄 — 화면이 그대로 보인다 */
  export interface OrderEditEffect { text: string; tone: 'neutral' | 'gain' | 'loss' }

  export type HandlerPreview =
    | { refusal: OrderEditRefusal }
    | { refusal: null; fingerprint: unknown; effects: OrderEditEffect[] };

  export interface ApplyContext {
    salesOrderId: string; actor: ShipmentPlanningActor; reason: string; reasonCode: string | null;
    note: string | null; kernelKey: string;   // 커널 멱등 키 = `${idempotencyKey}:${kind}`
  }
  export interface HandlerApplied {
    deltas: OperatorEditDelta[]; effects: OrderEditEffect[]; links: AmendmentLink[];
    /** 커널이 이미 amendment 행을 썼으면 그 id — 관문은 두 번째 행을 쓰지 않는다(설계 §5.3) */
    amendmentId: string | null;
  }
  export interface OrderEditHandler<K extends OrderEditKind = OrderEditKind> {
    readonly kind: K;
    /** 그 커널의 기존 라우트 권한 — 관문이 checkpoint 로 함께 확인한다 */
    readonly permission: Permission;
    preview(tx: DbTx, salesOrderId: string, edit: OrderEditInputOf<K>): Promise<HandlerPreview>;
    apply(tx: DbTx, ctx: ApplyContext, edit: OrderEditInputOf<K>): Promise<HandlerApplied>;
  }
  export const ORDER_EDIT_HANDLERS = Symbol('ORDER_EDIT_HANDLERS');

  export interface OrderEditPreviewResult {
    kind: OrderEditKind; allowed: boolean; refusal: OrderEditRefusal | null;
    token: string | null; effects: OrderEditEffect[];
  }
  export interface OrderEditApplyResult { kind: OrderEditKind; amendmentId: string; effects: OrderEditEffect[] }

  // order-edit-token.ts
  export function orderEditToken(input: { kind: OrderEditKind; salesOrderId: string; fingerprint: unknown }): string  // sha256 hex 64자

  // order-edit.errors.ts — ConflictError 하위, getErrorCode 덮어쓰기(allocation-tier.errors.ts 와 같은 방식)
  export class OrderEditRefusedError extends ConflictError { constructor(refusal: OrderEditRefusal) }   // code = refusal.code
  export class OrderEditPreviewStaleError extends ConflictError {}   // code 'ORDER_EDIT_PREVIEW_STALE'

  // order-edit.manager.ts
  export class OrderEditManager {
    constructor(dbService: DbService<typeof wmsSchema>, commands: FulfillmentCommandService,
                amendments: SalesOrderAmendmentsService, checkpoints: PermissionCheckpoints,
                @Inject(ORDER_EDIT_HANDLERS) handlers: OrderEditHandler[])
    preview(salesOrderId: string, edit: OrderEditInput, tx?: DbTx): Promise<OrderEditPreviewResult>
    apply(input: { salesOrderId: string; edit: OrderEditInput; previewToken: string; reason: string;
                   reasonCode?: string; note?: string }, idempotencyKey: string,
          actor: ShipmentPlanningActor, tx?: DbTx): Promise<OrderEditApplyResult>
  }
  ```
- `apply` 순서(한 트랜잭션): `commands.execute({ commandType: 'order_edit.apply', idempotencyKey, canonicalRequest: { ...input, actorId: actor.id } }, async (trx) => …)` 안에서 ① checkpoint `'order_edit.kind'` 로 `handler.permission` 확인 — 실패면 `ForbiddenError` ② 주문이 없으면 `NotFoundError`, 취소·타임아웃이면 거절 ③ `handler.preview(trx, …)` — 거절이면 `OrderEditRefusedError` ④ `orderEditToken(...) !== previewToken` 이면 `OrderEditPreviewStaleError` ⑤ `handler.apply(trx, ctx, edit)` ⑥ `applied.amendmentId ?? recordOperatorEdit(...)` ⑦ `{ response, resourceType: 'sales_order_amendment', resourceId: amendmentId }`. `reasonCode` 가 없으면 기록에는 `'cs_edit'` 를 쓴다.
- `preview` 는 checkpoint 없이(읽기 — 라우트 권한 `order.order.read` 로 충분) 주문 확인 → `handler.preview` → 토큰 계산.
- 등록부에 같은 `kind` 가 둘이면 생성자에서 던진다.

- [ ] **Step 1: 토큰 스펙** `order-edit-token.spec.ts`:
  - `it('is stable regardless of key order')`: `{a:1,b:2}` 와 `{b:2,a:1}` 지문 → 같은 토큰, 길이 64.
  - `it('changes when kind, order or fingerprint changes')`: 셋 중 하나만 바꾸면 토큰이 다르다.
- [ ] **Step 2:** `npx jest apps/core/src/modules/order-edit/order-edit-token.spec.ts` → FAIL → 구현(`canonicalFulfillmentRequestHash` 를 그대로 쓴다 — 키 정렬 canonicalize 가 이미 있다) → PASS.
- [ ] **Step 3: 관문 스펙** `order-edit.manager.integration.spec.ts` — 스펙 파일 안에 가짜 처리기 `FakeHandler`(kind `'split_unreserved'`, permission `'fulfillment.warehouse.operate'`, preview 는 생성자로 받은 지문·거절을 돌려주고, apply 는 호출 횟수를 세며 델타 하나를 돌려준다; 옵션으로 apply 에서 `ConflictError` 를 던진다). 실제 DB(`seedSalesOrder`) + 실제 `FulfillmentCommandService` + 실제 `SalesOrderAmendmentsService`. `PermissionCheckpoints` 는 `check` 를 역할 `['master']` 면 true, 아니면 false 인 스텁.
  - `it('previews a token and applies once with it')`: preview → `allowed true`, token 64자 → apply(같은 토큰, key `k1`) → amendment 행 1, `FakeHandler.applyCalls === 1`.
  - `it('replays the same response for the same idempotency key')`: 같은 key 로 두 번 apply → 두 응답의 `amendmentId` 같음, `applyCalls === 1`, amendment 행 1.
  - `it('rejects a stale token')`: preview 뒤 처리기 지문을 바꾸고 apply → `OrderEditPreviewStaleError`(`getErrorCode()==='ORDER_EDIT_PREVIEW_STALE'`), 행 0.
  - `it('rolls back when the kernel throws')`: apply 에서 던지게 → 에러 전파, amendment 행 0, `fulfillment_command_requests` 에 그 key 의 completed 행 없음.
  - `it('refuses an actor without the kind permission')`: actor roles `['cs']` → `ForbiddenError`, 행 0, `applyCalls === 0`.
  - `it('refuses edits on a cancelled order')`: 주문 status 를 `cancelled` 로 바꾼 뒤 preview → `refusal.code === 'ORDER_EDIT_ORDER_CLOSED'`.
- [ ] **Step 4:** `DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath …/order-edit.manager.integration.spec.ts` → FAIL → 타입·에러·매니저·서비스·`__support__/order-edit-wiring.ts`(`wireOrderEdit(dbService, logistics, handlers, checkpoints)` 가 매니저를 손으로 조립) 구현 → PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집 관문 골격 — 미리보기 토큰·한 트랜잭션 적용·기록`.

---

### Task 3: 편집 «배정 순위» 처리기

**Files:**
- Create: `apps/core/src/modules/order-edit/handlers/allocation-tier.handler.ts`, `order-edit-target.reader.ts`
- Modify: `apps/core/src/modules/fulfillment/fulfillment.module.ts` (exports 에 `AllocationTierReader`, `AllocationTierManager`)
- Test: `handlers/allocation-tier.handler.integration.spec.ts`

**Interfaces:**
- Consumes: `AllocationTierReader.preview(target, tx)` → `AllocationTierPreviewDto`(`token`, `nothingToChange`, `gains`, `losses`, `blocked`), `AllocationTierManager.change(dto, idempotencyKey, actor, tx)` → `AllocationTierResultDto`(`changeId`, `changedItems`), Task 2 타입.
- Produces:
  ```ts
  // order-edit-target.reader.ts — 종류 공통 소속 확인
  export class OrderEditTargetReader {
    orderState(tx: DbTx, salesOrderId: string): Promise<{ status: string; fulfillmentOrderId: string | null } | null>
    itemsInOrder(tx: DbTx, salesOrderId: string, itemIds: string[]): Promise<boolean>
    lineInOrder(tx: DbTx, salesOrderId: string, salesOrderLineId: string): Promise<boolean>
    shipmentInOrder(tx: DbTx, salesOrderId: string, shipmentId: string): Promise<boolean>
    shipmentVersions(tx: DbTx, shipmentIds: string[]): Promise<{ id: string; status: string; manifestVersion: number; reservationVersion: number }[]>
  }
  export class AllocationTierEditHandler implements OrderEditHandler<'allocation_tier'> {
    readonly kind = 'allocation_tier'; readonly permission = 'fulfillment.reservation.transfer';
  }
  ```
- `ALLOCATION_TIERS` 는 `fulfillment/dto/allocation-tier.dto.ts`, `AllocationTier` 타입은 `fulfillment/stock-allocation/allocate.ts`(`'priority' | 'normal' | 'low' | 'hold'`).
- 대상: `fulfillmentOrderItemIds` 가 없으면 그 주문의 출고주문 전체(`{ fulfillmentOrderId }`), 있으면 그 항목들 — 다른 주문 항목이 섞이면 `ORDER_EDIT_TARGET_NOT_IN_ORDER`. 출고주문이 없으면 `ORDER_EDIT_BLOCKED`(«출고주문이 아직 없습니다»).
- 미리보기: 커널 미리보기의 `blocked` 가 있으면 `ORDER_EDIT_BLOCKED`, `nothingToChange` 면 `ORDER_EDIT_NOTHING_TO_CHANGE`. 지문 = `{ tierToken: preview.token }`. 효과: `gains` 마다 `«{orderNo} {skuName} {fromQty}→{toQty}개»`(tone gain), `losses` 마다 같은 모양(tone loss).
- 적용: 같은 트랜잭션에서 커널 미리보기를 다시 불러 그 `token` 으로 `manager.change({ ...target, tier, reason, reasonCode, previewToken }, ctx.kernelKey, ctx.actor, tx)`. 델타 `{ type: 'allocation_tier', fulfillmentOrderItemIds: <바뀐 대상 항목 id>, tier, changeId }`, 링크 `changeId` 가 있으면 `{ targetType: 'allocation_tier_change', targetId: changeId, relationName: 'applied_by' }`. 커널의 사유 코드 검증(`resolveOperationReason('allocation_tier', …)`)을 그대로 받는다 — 관문은 `reasonCode` 를 그대로 넘긴다.

- [ ] **Step 1: 실패하는 스펙** — `allocation-world` 의 `seedWorld`·`addOrder`·`setDiscoveredAt` + `wireLogistics`·`wireAllocationTier` 로 재고 1개에 주문 둘(먼저 발견된 A 가 재고를 쥠, B 는 0):
  - `it('previews B gaining and A losing when B goes priority')`: B 주문에 `{ kind: 'allocation_tier', tier: 'priority' }` preview → `allowed`, 효과에 tone `gain` 1(B), `loss` 1(A).
  - `it('applies with the preview token and records one amendment')`: 그 토큰으로 apply → B 상자 줄 확정 예약 1, A 0; B 주문 amendment 1행, `deltas[0].type === 'allocation_tier'`, `deltas[0].tier === 'priority'`.
  - `it('is stale when stock arrives after preview')`: preview 뒤 `addStock(tx, world, 1)` — B 가 이제 순위와 상관없이 받으므로 커널 미리보기(토큰)가 바뀐다 → apply 가 `ORDER_EDIT_PREVIEW_STALE`, A 의 예약 그대로.
  - `it('refuses items of another order')`: B 주문 id 에 A 의 항목 id → preview `ORDER_EDIT_TARGET_NOT_IN_ORDER`.
  - `it('refuses when nothing changes')`: 이미 `normal` 인 주문에 `normal` → `ORDER_EDIT_NOTHING_TO_CHANGE`.
- [ ] **Step 2:** `DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath …/allocation-tier.handler.integration.spec.ts` → FAIL.
- [ ] **Step 3:** 리더·처리기 구현, `fulfillment.module.ts` exports 추가.
- [ ] **Step 4:** 같은 명령 → PASS. 순위 기존 스펙도: `…/fulfillment/allocation-tier/allocation-tier.integration.spec.ts` → PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 배정 순위`.

---

### Task 4: 편집 «상품 바꾸기»(라인 구성) 처리기

**Files:**
- Create: `handlers/line-composition.handler.ts`
- Modify: `fulfillment.module.ts` (exports 에 `LineCompositionEditService`)
- Test: `handlers/line-composition.handler.integration.spec.ts`

**Interfaces:**
- Consumes: `LineCompositionEditService.assignToLine(salesOrderId, salesOrderLineId, { items, note }, actor, tx)` → `LineCompositionChangeResult`(`changedShipmentIds`, `amendmentId`, `items`); `OrderEditTargetReader.lineInOrder`·`shipmentVersions`.
- Produces: `class LineCompositionEditHandler implements OrderEditHandler<'line_composition'>`, `permission = 'order.matching.write'`.
- 미리보기: 라인이 그 주문 것이 아니면 `ORDER_EDIT_TARGET_NOT_IN_ORDER`. 그 라인이 담긴 상자 중 `status !== 'draft'` 가 하나라도 있으면 `ORDER_EDIT_BOX_NOT_DRAFT`(메시지: «작성 중이 아닌 상자에 담겨 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요»). 지금 구성과 같으면 `ORDER_EDIT_NOTHING_TO_CHANGE`. 입점사 상자에 담긴 라인이면 `ORDER_EDIT_BLOCKED`(커널 `lineInSupplierShipment` 와 같은 판정). 지문 = `{ current: <정렬된 현재 구성>, boxes: <상자 id·manifestVersion 정렬 목록> }`. 효과: `«{SKU 코드} ×{qtyPerUnit} → {SKU 코드} ×{qtyPerUnit}»` 한 줄(tone neutral).
  읽기는 커널이 쓰는 것을 그대로 쓴다 — 현재 구성 `selectFrozenCompositions(trx, [lineId])`(`product-matching/line-composition/frozen-compositions.ts`, 굳지 않았으면 빈 배열 = FO 전), 상자 `LineCompositionEditReader.boxesOfLines(trx, [lineId])`(`BoxOfLine.status`), 입점사 판정 `LineCompositionEditReader.lineInSupplierShipment`. `LineCompositionEditReader` 도 `fulfillment.module.ts` exports 에 더한다. 새 판정 규칙을 만들지 않는다.
- 적용: `assignToLine(..., { items, note: <reason>[ — <note>] }, { id: actor.id }, tx)`. 커널이 amendment 를 쓰므로 `HandlerApplied.amendmentId = result.amendmentId`, `deltas: []`. 커널이 FO 전(매칭 대기) 라인이라 amendment 를 안 쓰면(`amendmentId === null`) 델타 `{ type: 'line_composition', salesOrderLineId, before, after, shipmentIds: [] }` 를 관문이 쓴다.

- [ ] **Step 1: 실패하는 스펙** — `wireLineCompositionEdit` + `addOrder`(SKU X) + `addSku`(SKU Y, 재고 있음):
  - `it('swaps the line to another SKU in a draft box and keeps one amendment')`: preview(→ `allowed`) → apply → 상자 줄 SKU 가 Y, 그 주문 amendment 정확히 1행(`deltas[0].type === 'line_composition'`).
  - `it('refuses a box that is no longer draft')`: `putInBatch` 로 상자를 배치에 넣은 뒤 preview → `ORDER_EDIT_BOX_NOT_DRAFT`.
  - `it('is stale when the box changed after preview')`: preview 뒤 상자 manifest 를 바꾸는 다른 편집(같은 라인에 다른 SKU Z 로 직접 `assignToLine`) → apply 가 `ORDER_EDIT_PREVIEW_STALE`.
  - `it('refuses a line of another order')` → `ORDER_EDIT_TARGET_NOT_IN_ORDER`.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** 실행 → PASS, 기존 `line-composition-edit.integration.spec.ts` PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 상품 바꾸기(라인 구성)`.

---

### Task 5: 편집 «있는 것만 먼저»(미예약 몫 나누기) 처리기

**Files:**
- Create: `handlers/split-unreserved.handler.ts`
- Test: `handlers/split-unreserved.handler.integration.spec.ts`

**Interfaces:**
- Consumes: `ShipmentPlanningService.splitUnreserved(shipmentId, { reason, reasonCode, note, expectedManifestVersion }, idempotencyKey, actor, tx)` → `{ operationId, source, target }`(스냅샷의 `id`); `OrderEditTargetReader.shipmentInOrder`·`shipmentVersions`.
- Produces: `class SplitUnreservedEditHandler implements OrderEditHandler<'split_unreserved'>`, `permission = 'fulfillment.warehouse.operate'`.
- 미리보기: 상자가 그 주문 것이 아니면 `ORDER_EDIT_TARGET_NOT_IN_ORDER`, 창고 상자가 아니거나(`supplier_id` 있음) `draft` 가 아니면 `ORDER_EDIT_BOX_NOT_DRAFT`, 줄마다 `qty - reserved_qty` 합이 0 이면 `ORDER_EDIT_NOTHING_TO_CHANGE`(«모자란 상품이 없습니다»), 모든 줄이 0 예약이면 역시 `ORDER_EDIT_NOTHING_TO_CHANGE`(«있는 것이 없어 먼저 보낼 수 없습니다»). 지문 = `{ shipmentId, manifestVersion, reservationVersion }`. 효과: `«먼저 보냄: {SKU 코드} {reserved}개»`(gain)·`«나중에 따로: {SKU 코드} {qty-reserved}개»`(neutral) 줄마다.
- 적용: `splitUnreserved(shipmentId, { reason, reasonCode, note, expectedManifestVersion: <트랜잭션에서 다시 읽은 manifestVersion> }, ctx.kernelKey, ctx.actor, tx)`. 델타 `{ type: 'shipment_split_unreserved', sourceShipmentId: source.id, targetShipmentId: target.id, operationId, moved: <미리보기 계산의 나중에 따로 몫> }`, 링크 `{ targetType: 'shipment_operation', targetId: operationId, relationName: 'applied_by' }`.

- [ ] **Step 1: 실패하는 스펙** — 재고 1, 주문 수량 3(상자 줄 qty 3, 예약 1). `ShipmentPlanningService` 조립은 `shipment-planning.shipment-totals.integration.spec.ts:57-67` 과 같게:
  - `it('splits the missing two into a new box')`: apply → 원래 상자 줄 qty 1(예약 1), 새 상자 줄 qty 2, amendment 델타 `moved: [{ skuId, qty: 2 }]`.
  - `it('refuses when everything is reserved')`: 재고 3 → `ORDER_EDIT_NOTHING_TO_CHANGE`.
  - `it('is stale when stock arrives after preview')`: preview 뒤 `addStock(…, 2)`(맞추기로 reservationVersion 이 오른다) → apply `ORDER_EDIT_PREVIEW_STALE`.
  - `it('refuses a box of another order')` → `ORDER_EDIT_TARGET_NOT_IN_ORDER`.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** 실행 → PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 있는 것만 먼저(미예약 몫 나누기)`.

---

### Task 6: 모듈·컨트롤러·권한 키

**Files:**
- Create: `order-edit.module.ts`, `order-edit.controller.ts`, `dto/order-edit.dto.ts`
- Modify: `apps/core/src/app.module.ts`, `libs/authorization/src/permissions/permission-catalog.ts`
- Test: `order-edit.dto.spec.ts`, 기존 가드 스펙들

**Interfaces:**
- Consumes: Task 2 `OrderEditService`(`preview(dto)`, `apply(dto, key, actor)`), Task 3~5 처리기.
- Produces:
  - 라우트: `@Controller('order-edits')` — `@RequirePermission('order.order.read') @Post('preview') @HttpCode(200)` / `@RequirePermission('order.order.edit') @Post()` (헤더 `idempotency-key`, 없으면 빈 문자열을 넘겨 커맨드 서비스가 400 을 낸다). actor 는 `AllocationTierController.actor()` 와 같은 방식으로 `{ id, roles }`.
  - DTO: `OrderEditPreviewRequestDto { salesOrderId: UUID; edit: OrderEditInputDto }`, `OrderEditApplyRequestDto extends ShipmentCommandReasonDto(reason 필수·reasonCode·note) { salesOrderId; edit; previewToken (MaxLength 64) }`. `edit` 은 `@ValidateNested() @Type(() => OrderEditInputBaseDto, { discriminator: { property: 'kind', subTypes: [{ value: AllocationTierEditDto, name: 'allocation_tier' }, { value: LineCompositionEditDto, name: 'line_composition' }, { value: SplitUnreservedEditDto, name: 'split_unreserved' }] }, keepDiscriminatorProperty: true })`. 하위 DTO 의 검증은 기존 DTO 와 같은 범위(`tier` `@IsIn(ALLOCATION_TIERS)`, 항목 id `@ArrayMaxSize(200)`, 구성 `items` 는 `LineCompositionItemDto` 재사용, `@ArrayMaxSize(50)`).
  - 응답 DTO: `OrderEditPreviewResponseDto`, `OrderEditApplyResponseDto` — Task 2 결과 타입과 같은 모양, `@ApiProperty` 달기.
  - 권한 키(카탈로그 «주문» 묶음, `order.order.cancel` 다음):
    ```ts
    permission('order.order.edit', '주문 편집', 'CS 가 주문 하나를 고친다(순위·상품 바꾸기·나누기 등). 편집마다 그 기능의 권한도 함께 필요하다', {
      owners: ['core', 'admin-web'],
      grant: ADMIN,
      requires: ['order.order.read'],
    }),
    ```
  - `OrderEditModule`: imports `FulfillmentModule`, `FulfillmentCommandModule`, `SalesOrderModule`; providers 처리기 셋 + `{ provide: ORDER_EDIT_HANDLERS, useFactory: (...hs) => hs, inject: [AllocationTierEditHandler, LineCompositionEditHandler, SplitUnreservedEditHandler] }` + 리더·매니저·서비스.

- [ ] **Step 1: DTO 스펙** `order-edit.dto.spec.ts`(`plainToInstance` + `validate`):
  - `it('accepts each kind')`: 세 종류 각각 오류 0.
  - `it('rejects an unknown kind')`: `{ kind: 'delete_order' }` → 오류 1개 이상.
  - `it('rejects a tier outside the four')`: `tier: 'vip'` → 오류.
- [ ] **Step 2:** `npx jest apps/core/src/modules/order-edit/order-edit.dto.spec.ts` → FAIL → DTO 구현 → PASS.
- [ ] **Step 3:** 모듈·컨트롤러·`app.module.ts` import·권한 키 추가.
- [ ] **Step 4: 가드 스펙** → 전부 PASS:
  ```bash
  npx jest libs/authorization apps/core/src/platform --maxWorkers=2
  npx jest -t "route" apps/core --maxWorkers=2
  npm run type-check
  ```
  (`route-classification.spec.ts`·`permission-dependencies.spec.ts`·권한 카탈로그 스펙이 여기 들어간다. 파일 위치는 `grep -rl "route-classification\|permission-dependencies" --include=*.spec.ts .` 로 찾는다.)
- [ ] **Step 5:** 부팅 확인 — `npm run start:main:dev` 로 core 를 띄워 로그에 `Mapped {/order-edits/preview, POST}`·`Mapped {/order-edits, POST}` 가 보이고 DI 오류가 없는지 본다(로컬 core DB 필요, 확인 뒤 종료).
- [ ] **Step 6:** 커밋 `[core] 주문 편집 관문 라우트와 권한 키 order.order.edit`.

---

### Task 7: 마무리 검증

- [ ] **Step 1:** 이 PR 의 통합 스펙 전부: `DATABASE_URL=$SCRATCH npx jest --runInBand --testPathPattern='apps/core/src/modules/(order-edit|sales-order/services/sales-order-amendments)'` → PASS.
- [ ] **Step 2:** 게이트: `npm run type-check` → 0, `npx jest --maxWorkers=2` → 실패 0(ICU 근태 스펙 넷 제외 — 기준선 develop 과 같은지 확인).
- [ ] **Step 3:** 설계 §5.1 의 «`DbService<MergedSchema>` 이음매» 문장을 실제에 맞게 고친다 — 판매주문·출고 표가 모두 `wmsSchema` 라 관문은 `DbService<typeof wmsSchema>` 하나로 충분했다. 설계 문서에 한 줄 정정 커밋.
- [ ] **Step 4:** PR 본문(mattpocock-skills:pr 스킬): 배포 = core 한 번, 마이그 없음, 순서 무관, 화면 없음(휴면), `order.order.edit` 은 첫 부팅에 `admin` 에 부여.
