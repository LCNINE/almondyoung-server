# CS 허브 · 주문 편집 관문 — PR2b 실행 계획 (위임 편집: 발송 전 취소 · 수량 줄이기)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 관문에 «위임 편집» 규약을 세우고 그 첫 편집으로 발송 전 취소 · 수량 줄이기(K7)를 올린다. 미리보기가 환불 경로를 사람 말로 보이고, 편집에 필요한 권한(상자 상태에 따라 갈리는 커널 권한 포함)을 미리보기에서 한국어로 거절하며, 처리기의 미리보기 계산을 적용에 그대로 넘긴다.

**Architecture:** 처리기는 두 모양이 된다 — 지금의 «트랜잭션 처리기»(관문 트랜잭션 안에서 커널)와 새 «위임 처리기»(커널이 자기 트랜잭션·외부 호출을 쥐므로 관문 트랜잭션 밖에서 부르고, 커널이 그 키로 남긴 결과를 읽어 기록한다). 위임 적용은 관문 커맨드 트랜잭션을 연 채로 커널을 부르고, 커널이 이미 끝난 키면(재시도) 미리보기·토큰 확인을 건너뛰고 «커널 재생 → 기록 끝내기»로 간다. 취소 기록은 두 갈래 모두 커널의 `cancel_line` 모양이다 — 자사몰 갈래는 커널이 쓴 «정산 중» 행 그 자체, 수기 주문 갈래는 관문이 같은 모양으로 쓴 행.

**Tech Stack:** NestJS 11, Drizzle(postgres.js), Jest(ts-jest, 통합 스펙은 `describeIfDb`), class-validator/class-transformer.

**Spec:** `docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md` (이하 «설계») §5.2·§5.3·§5.4 «수량 줄이기 / 발송 전 취소»·§6·§8. 실행자는 PR2a 계획 `docs/superpowers/plans/2026-12-02-cs-hub-order-edit-pr2a.md` 의 §0 «PR2b 착수 때 쓸 조사 결과»와 Global Constraints 를 먼저 읽는다. 바탕 코드는 `apps/core/src/modules/order-edit/`(PR1·PR2a).

---

## 0. 이 PR 이 정하는 것 (조사 2026-12-02)

- **K7 문은 `OrderCancellation.request(intent)`(`sales-order/order-cancellation/order-cancellation.ts`) 하나다.** tx 인자가 없고, 채널 판정 → 키 → 재전송 → 판정 → 인쇄 gate(외부 HTTP) → 확정 순서를 커널이 정한다. 관문은 운영자 의도(`requester: { kind: 'operator' }`)를 만들어 부르기만 한다. `SalesOrderModule` 은 이 클래스와 `ChannelCancelRequestReader` 를 export 하지 않는다 — exports 두 줄만 더한다(커널 코드는 고치지 않는다).
- **재전송을 커널이 이미 안다.** 자사몰(`cancel: 'command'`)은 `ChannelCancelRequestReader.findBySourceKey` 가 같은 키의 요청 행을 돌려주고(전제 판정보다 먼저), 수기(`cancel: 'core'`)는 `validateCancellationReplay` 가 `sales_order_cancellations.metadata->>'fulfillmentCommandSourceKey'` 로 찾아 `{ kind: 'replayed' }` 를 돌려준다(본문이 다르면 409). 그래서 «기록 단계»는 커널을 같은 키로 다시 불러도 안전하다 — 인쇄 gate 전에 재생으로 끝난다.
- **자사몰 갈래의 기록은 커널 행이다**(설계 §5.3 «한 편집 = 한 기록»). 커널이 쓰는 행은 `reason_code = 'CHANNEL_CANCEL_REQUEST'`(취소 요청을 가리는 표지 — 바꾸면 안 된다), `status 'settling'`, `deltas: CancelRequestLine[]`, `note = reasonDetail`, `created_by null`(행위자는 `metadata.request.requestedBy = 'admin:<id>'` 에만). 관문은 `created_by` 만 채운다.
- **수기 갈래는 커널이 편집 기록을 안 쓴다.** 관문이 `recordOperatorEdit` 로 한 행을 쓰되 델타는 커널과 같은 `cancel_line` 모양으로 — 화면이 취소 기록을 한 모양으로 읽게(G3). 그래서 `OperatorEditDelta` 에 `CancelRequestLine` 을 더한다(type-only import).
- **미리보기 권한을 `order.order.edit` 로 올린다(설계 §8 확인 항목, PR6 전 결정을 이번에).** 지금 미리보기는 `order.order.read` 만이라, 배송지 미리보기의 «바뀌는 것 없음»이 공동현관 비밀번호가 같은지를 읽기 권한자에게 알려 준다(오라클). 미리보기도 사람을 받아 처리기의 권한(+상태별 추가 권한)을 먼저 확인하고 한국어로 거절한다 — 정적 권한은 처리기 미리보기 **앞**, 상태별 권한은 **뒤**(상태를 알아야 정해진다).
- **PR2a 장부의 «minor (deferred)» 중 이번에 저절로 닫히는 것:** 적용마다 미리보기 2~3회(recipient·consolidate·split), 토큰 대조 뒤 버전 다시 읽기(direct 계열), `otherOrdersOf`·상자 두 번 읽기, 미리보기와 적용 사이에 사라진 대상의 맨 `Error`(500). 나머지(RED 없음·빠진 스펙 등)는 남긴다.

| PR | 범위 | 마이그 | 배포 조건 |
|---|---|---|---|
| **PR2b (이 문서)** | 미리보기 계획 넘기기 · 미리보기의 사람·권한 · 위임 편집 규약 · 취소/수량 줄이기 | 없음 | PR2a 뒤(같은 배포 무방 — 화면 없음, 휴면) |

---

## Global Constraints

PR1·PR2a 계획의 Global Constraints 전부(계층 · 트랜잭션 전파 · 쿼리 규칙 · 멱등 · `describeIfDb` 롤백형 통합 스펙 · 스크래치 DB 실행법 · 게이트 · 한국어 문구 · 개인정보를 기록·응답에 넣지 않음 · 커밋 끝줄)를 그대로 따른다. 추가·구체화:

- **커널은 고치지 않는다.** 바꾸는 커널 쪽 파일은 `sales-order/sales-order.module.ts`(exports 에 `OrderCancellation`·`ChannelCancelRequestReader`), `channel-cancel-request.manager.ts`(파일 안 함수 `cancelScope` 에 `export` 만) 둘뿐이다.
- **위임 처리기의 미리보기·`kernelDone`·`settle` 은 행을 잠그지 않는다**(`FOR UPDATE`·`lockShipmentAggregates`·`lockOrderLines` 금지). 위임 적용은 관문 트랜잭션을 연 채로 커널을 부르는데, 커널은 다른 연결에서 판매주문·출고 행을 잠근다 — 관문 트랜잭션이 그 행을 잠가 두면 자기 교착이다. 관문 트랜잭션이 쥐는 것은 advisory 잠금 둘(`order_edit:<주문>`, 커맨드 키)과 커맨드 행뿐이다. `planCancellation` 은 잠그지 않는다(확인함).
- **위임 처리기의 커널 키는 `ctx.kernelKey`(= `${Idempotency-Key}:cancel`) 그대로.** 재생 판정이 이 값에 기대므로 파생하지 않는다.
- **커널 거절은 409 `ORDER_EDIT_BLOCKED` + 커널 문구.** 거절로 보는 것: `isBadRequestRefusal(error)`(`sales-order/channel-order-change/channel-change-blockers.ts`) 또는 `PrintInProductionError`·`PrintShippedError`(`print-order/services/print-order-cancellation.manager.ts`). 문구는 `errorDetail(error)`. 그 밖은 그대로 던진다.
- **돈 문구의 숫자는 `Intl` 을 쓰지 않는다** — `formatWon(n)` 이 천 단위 쉼표를 직접 넣는다(`3000` → `3,000원`). 로컬 ICU 차이로 스펙이 갈린 적이 있다.
- 효과·거절 문구는 이 계획에 적힌 그대로 쓴다(스펙이 문자열을 비교한다).
- 통합 스펙 실행(스크래치 DB `core_order_edit_scratch`, 이 PR 은 마이그 없음 — develop 이 마이그를 얻었을 수 있으니 처음 한 번 migrate):
  ```bash
  export SCRATCH=postgresql://postgres:postgres@localhost:5432/core_order_edit_scratch
  DATABASE_URL=$SCRATCH npx drizzle-kit migrate --config apps/core/drizzle.config.ts
  DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath <스펙 경로>
  ```
- 로컬 E2E 스택(:9092)이 떠 있으면 전체 `npx jest`·core 부팅을 하지 않는다(메모리 규칙) — 태스크마다는 바뀐 스펙 + `npm run type-check` 까지.

## Review Focus

1. **자사몰 주문을 전체 취소한 직후 관문 기록 전에 죽고, 같은 Idempotency-Key 로 다시 보낸다.** 기대: 미리보기가 `ORDER_EDIT_ORDER_CLOSED` 일 상태라도 «커널 재생 → 기록 끝내기»로 끝나 기록 1행(커널 행, `created_by` 채워짐), 취소 요청 행 1개, 명령 1개. → Task 5 «finishes the record when the kernel already ran (medusa full)», Task 3 «records from the kernel result on retry without previewing».
2. **인쇄물이 걸린 줄을 취소하는데 업체가 «제작 중»으로 거절한다.** 기대: 미리보기에 인쇄 경고(loss), 적용은 409 `ORDER_EDIT_BLOCKED`(커널 문구), 커맨드 행 0 · 기록 0 · 주문 그대로. → Task 5 «refuses when the print vendor is in production».
3. **자사몰 수량 줄이기에 «이미 돌려준 금액»을 적는다 / 수기 주문에 적는다.** 기대: 자사몰은 미리보기에 «자동 환불에서 뺍니다», 커널 명령 payload 에 `alreadyRefundedAmount`. 수기 주문은 미리보기 거절. → Task 5 «passes an already refunded amount to the medusa partial cancel», «refuses an already refunded amount on a manual order».
4. **`fulfillment.shipment.reopen` 없는 CS 가 미뤄 둠이 되는 합치기·작업 중 상자가 걸린 수기 주문 취소를 미리 본다.** 기대: 미리보기 `ORDER_EDIT_NOT_PERMITTED` «출고 재개방» 한국어, 적용은 403 같은 문구(영어 `Missing required scope` 아님). → Task 2 «refuses a deferred merge without reopen in preview», Task 5 «needs reopen to cancel a manual order with a box in work».
5. **배송지 바꾸기 권한(`override_recipient`)이 없는 사람이 공동현관 비밀번호만 넣어 미리 본다.** 기대: 처리기 미리보기 전에 `ORDER_EDIT_NOT_PERMITTED` — «바뀌는 것 없음»으로 비밀번호 일치 여부를 흘리지 않는다. → Task 2 «does not reveal a matching password without the edit permission».

---

## 파일 구조 (PR2b)

```
apps/core/src/modules/order-edit/
  order-edit.types.ts            # HandlerPreview<P>{plan, permissions} · Transaction/Delegated 처리기 · 거절 코드 ORDER_EDIT_NOT_PERMITTED · 입력 'cancel' · ApplyResult.status
  order-edit.manager.ts          # preview(…, actor) · 권한 판정 · apply(plan) · applyDelegated
  order-edit.service.ts · order-edit.controller.ts   # 미리보기에 사람 · 권한 order.order.edit
  order-edit-target.reader.ts    # cancelFacts · livePrintLineIds · liveShipmentsOfLines · orderAddressesOfShipments
  dto/order-edit.dto.ts          # CancelEditDto · 응답 status
  handlers/*.handler.ts          # (Task 1) apply(tx, ctx, edit, plan) — 미리보기를 다시 부르지 않는다
  handlers/consolidate.handler.ts   # (Task 2) 상태별 권한 reopen·override_recipient
  handlers/cancel-effects.ts     # (Task 4) 환불 경로 안내 — 순수
  handlers/cancel.handler.ts     # (Task 5) 위임 처리기
apps/core/src/modules/sales-order/amendments/operator-edit-delta.ts   # | CancelRequestLine
apps/core/src/modules/sales-order/sales-order.module.ts               # exports 둘
apps/core/src/modules/sales-order/channel-cancel-request/channel-cancel-request.manager.ts   # export cancelScope
docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md          # §5.2·§5.3·§6 정정(Task 6)
```

---

### Task 1: 미리보기의 계획을 적용에 넘긴다

**Files:**
- Modify: `order-edit.types.ts`, `order-edit.manager.ts`, `handlers/` 의 처리기 아홉(`allocation-tier`·`line-composition`·`split-unreserved`·`split`·`direct-delivery`·`direct-delivery-followup`(둘)·`recipient`·`consolidate`)
- Test: `order-edit.manager.integration.spec.ts`(케이스 추가), 처리기 통합 스펙 전부(회귀), eslint 오류 넷(`direct-delivery-followup.handler.integration.spec.ts:219-220`, `direct-delivery.handler.integration.spec.ts:329` 의 `any` 대입, `split.handler.integration.spec.ts:17` 안 쓰는 `addStock`)

**Interfaces:**
- Produces:
  ```ts
  export type HandlerPreview<P = unknown> =
    | { refusal: OrderEditRefusal }
    | { refusal: null; fingerprint: unknown; effects: OrderEditEffect[]; plan: P };

  /** 관문 트랜잭션 안에서 커널을 부르는 처리기 */
  export interface TransactionOrderEditHandler<K extends OrderEditKind = OrderEditKind, P = unknown> {
    readonly mode: 'transaction';
    readonly kind: K;
    readonly permission: Permission;
    preview(tx: DbTx, salesOrderId: string, edit: OrderEditInputOf<K>): Promise<HandlerPreview<P>>;
    /** `plan` = 같은 트랜잭션에서 관문이 토큰을 대조한 미리보기의 계획. 미리보기를 다시 부르거나 버전을 다시 읽지 않는다 */
    apply(tx: DbTx, ctx: ApplyContext, edit: OrderEditInputOf<K>, plan: P): Promise<HandlerApplied>;
  }
  export type OrderEditHandler = TransactionOrderEditHandler;   // Task 3 이 위임 처리기를 더해 합집합으로 넓힌다
  ```
- 처리기마다 `plan` 의 모양은 처리기 파일 안의 비공개 타입이다 — 적용이 쓰는 것(대상 상자 id, 커널에 넘길 `expectedManifestVersion`·`expectedLineVersion`, 합칠 상자 버전, 배송지의 상자별 병합 스냅샷, 다른 주문 id 등)을 미리보기가 이미 읽은 값으로 담는다. 메서드 문법이라 `OrderEditHandler[]` 에 계획 타입이 다른 처리기가 함께 들어간다(PR1 의 `edit` 과 같은 이유).
- 매니저: 적용의 ③ 에서 받은 `seen` 을 ⑤ `handler.apply(trx, ctx, edit, seen.plan)` 에 넘긴다.

- [ ] **Step 1: 실패하는 스펙** — `order-edit.manager.integration.spec.ts` 의 `FakeHandler` 에 `mode: 'transaction'`, 미리보기 호출 수 셈, 미리보기 계획 `{ marker: <매 호출 새 uuid> }`, 적용이 받은 계획 저장:
  - `it('previews once per apply and hands that plan to the handler')`: 적용 한 번 → 미리보기 호출 2(미리보기 1 + 적용 1), 적용이 받은 `plan.marker` 가 적용 중 미리보기가 만든 값(미리보기 단독 호출의 값이 아님).
- [ ] **Step 2:** 실행 → FAIL(`apply` 가 계획을 못 받는다).
- [ ] **Step 3:** 타입·매니저·처리기 아홉을 바꾼다. 처리기 `apply` 에서 `this.preview(`·버전 다시 읽기를 없앤다. 처리기마다 `readonly mode = 'transaction' as const`. eslint 넷을 고친다(`any` 는 읽은 행의 칸 타입으로 좁히거나 `expect.any` 를 쓰지 않는 단언으로).
- [ ] **Step 4:** 확인:
  - `grep -n "this.preview(" apps/core/src/modules/order-edit/handlers/*.handler.ts` → 0줄
  - 매니저 스펙 + `apps/core/src/modules/order-edit/handlers/*.integration.spec.ts` 전부 → PASS
  - `npx eslint 'apps/core/src/modules/order-edit/**/*.ts'` → 0 problems, `npm run type-check` → 0
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 미리보기의 계획을 적용에 넘긴다(다시 미리보기·다시 읽기 없음)`.

---

### Task 2: 미리보기에 사람 — 편집 권한과 상태별 추가 권한을 한국어로

**Files:**
- Modify: `order-edit.types.ts`, `order-edit.manager.ts`, `order-edit.service.ts`, `order-edit.controller.ts`, `order-edit-target.reader.ts`, `handlers/consolidate.handler.ts`, 처리기 여덟(빈 `permissions: []`)
- Test: `order-edit.manager.integration.spec.ts`, `handlers/consolidate.handler.integration.spec.ts`, `handlers/recipient.handler.integration.spec.ts`, 나머지 처리기 스펙(미리보기 호출 인자만)

**Interfaces:**
- Consumes: Task 1 `HandlerPreview<P>`; `findPermission(key)?.label`(`@app/authorization`); `canonicalConsolidationRecipient`(`fulfillment/services/consolidation-options.ts`).
- Produces:
  ```ts
  // HandlerPreview 의 허용 갈래에 추가
  /** 이 상태에서 커널이 더 요구하는 권한(처리기의 `permission` 말고). 없으면 [] */
  permissions: Permission[];
  ORDER_EDIT_REFUSALS 에 'ORDER_EDIT_NOT_PERMITTED' 추가

  // OrderEditManager
  preview(salesOrderId: string, edit: OrderEditInput, actor: ShipmentPlanningActor, tx?: DbTx): Promise<OrderEditPreviewResult>
  // OrderEditService
  preview(dto: { salesOrderId: string; edit: OrderEditInput }, actor: ShipmentPlanningActor): Promise<OrderEditPreviewResult>

  // OrderEditTargetReader
  /** 상자들의 줄이 닿는 판매주문의 주문서 주소(`sales_orders.shipping_address`) — 합치기 커널의 «줄의 주문 받는 분»과 같은 값 */
  orderAddressesOfShipments(tx: DbTx, shipmentIds: string[]): Promise<unknown[]>
  ```
- 판정 순서(미리보기): 주문 확인 → **처리기 `permission`** → 처리기 미리보기 → **`permissions`**. 적용: 잠금 → 처리기 `permission` → 주문 확인 → 미리보기 → `permissions` → 토큰. 하나라도 없으면 문구 `이 편집에 필요한 권한이 없습니다: {라벨들을 ', ' 로}`(라벨 = `findPermission(key)?.label ?? key`, 없는 것만) — 미리보기는 `{ code: 'ORDER_EDIT_NOT_PERMITTED', message }` 거절, 적용은 같은 문구의 `ForbiddenError`(403). 판정 이름은 지금처럼 `'order_edit.kind'`.
- 컨트롤러: 미리보기 라우트 `@RequirePermission('order.order.edit')`(읽기 → 편집), `@User()` 로 사람을 받아 넘긴다(적용 라우트의 `actor()` 를 같이 쓴다). `@PiiWrite` 는 그대로.
- 합치기 `permissions`(커널 `consolidation.service.ts:306-340` 과 같은 기준):
  - 원본(입구 + 고른 상자) 중 `status !== 'draft'` 인 것이 있거나 미뤄 둠 효과가 붙는 조건(지금 `deferred` 판정)이면 `'fulfillment.shipment.reopen'`
  - 입구 상자의 받는 분(`recipientSnapshot`)과 원본 상자들의 받는 분, 그리고 `orderAddressesOfShipments(원본)` 각각을 `canonicalConsolidationRecipient` 후 `JSON.stringify` 로 비교해 하나라도 다르면 `'fulfillment.shipment.override_recipient'` — PR2a 배송지 편집은 상자만 바꾸므로 그 상자를 합치면 여기에 걸린다.
- 다른 처리기는 `permissions: []`.

- [ ] **Step 1: 실패하는 스펙**
  - 매니저 스펙(`FakeHandler` 가 `permissions` 를 돌려주게, `PermissionCheckpoints` 는 `createCheckpointsForTesting({ master: [...] })`):
    - `it('refuses in preview without the handler permission before the handler runs')` → `{ allowed: false, refusal.code 'ORDER_EDIT_NOT_PERMITTED' }`, 처리기 미리보기 호출 0, 메시지에 그 권한의 라벨.
    - `it('refuses a state-dependent permission in preview and forbids it at apply')`: 처리기가 `permissions: ['fulfillment.shipment.reopen']`, 사람에게 없음 → 미리보기 거절 메시지 `이 편집에 필요한 권한이 없습니다: 출고 재개방`; 같은 토큰으로 적용 → `ForbiddenError`, 같은 문구, 기록 0.
  - `consolidate.handler.integration.spec.ts`:
    - `it('refuses a deferred merge without reopen in preview')`: 기존 «미뤄 둠» 상태, 사람에게 `fulfillment.shipment.consolidate` 만 → `ORDER_EDIT_NOT_PERMITTED`, 메시지에 «출고 재개방».
    - `it('needs override_recipient to merge a box whose address was changed')`: 두 상자 받는 분을 같은 새 주소로 바꿔(주문서 주소는 그대로) → 권한 없는 사람 미리보기 `ORDER_EDIT_NOT_PERMITTED` «수취 정보 변경 확정», 권한 있는 사람은 allowed → 적용 성공.
  - `recipient.handler.integration.spec.ts`: `it('does not reveal a matching password without the edit permission')`: `fulfillment.shipment.override_recipient` 없는 사람이 지금과 같은 비밀번호로 미리보기 → `ORDER_EDIT_NOT_PERMITTED`(`ORDER_EDIT_NOTHING_TO_CHANGE` 아님).
- [ ] **Step 2:** 실행 → FAIL.
- [ ] **Step 3:** 구현. 모든 스펙의 `manager.preview(…)` 호출에 사람 인자를 더한다(그 스펙의 적용 사람과 같은 값).
- [ ] **Step 4:** order-edit 스펙 전부 PASS, `npx jest scripts/security libs/authorization --maxWorkers=2` PASS(`route-classification.spec.ts`), `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 미리보기도 편집 권한 — 상태별 커널 권한을 한국어로 먼저 거절`.

---

### Task 3: 위임 편집 규약 — 관문이 트랜잭션 밖 커널의 결과를 기록한다

**Files:**
- Modify: `order-edit.types.ts`, `order-edit.manager.ts`, `dto/order-edit.dto.ts`(응답 `status`)
- Test: `order-edit.manager.integration.spec.ts`(`FakeDelegatedHandler`)

**Interfaces:**
- Consumes: Task 1·2 의 `HandlerPreview<P>`(+`permissions`), 매니저의 판정 순서.
- Produces:
  ```ts
  /** 위임 처리기의 결과 — 기록 상태는 커널 결과를 그대로 옮긴다(설계 §5.2) */
  export interface DelegatedSettled extends HandlerApplied {
    /** 기록 행의 상태. 관문이 쓴 행이면 'applied', 커널 행이면 그 행의 status(예: 'settling') */
    status: string;
  }

  /** 커널이 자기 트랜잭션·외부 호출을 쥐는 편집(취소) — 관문 트랜잭션 밖에서 부르고 결과를 기록한다 */
  export interface DelegatedOrderEditHandler<K extends OrderEditKind = OrderEditKind> {
    readonly mode: 'delegated';
    readonly kind: K;
    readonly permission: Permission;
    /** 행을 잠그지 않는다(Global Constraints) */
    preview(tx: DbTx, salesOrderId: string, edit: OrderEditInputOf<K>): Promise<HandlerPreview<null>>;
    /** 이 커널 키로 커널이 이미 무언가를 남겼나 — 재시도(커널은 끝났고 관문 기록은 못 했다)를 알아본다 */
    kernelDone(tx: DbTx, salesOrderId: string, kernelKey: string): Promise<boolean>;
    /** 커널을 부른다 — 커널이 자기 트랜잭션을 연다. 같은 키면 커널이 재생한다. 커널 거절은 OrderEditRefusedError */
    delegate(ctx: ApplyContext, edit: OrderEditInputOf<K>): Promise<void>;
    /** 커널이 그 키로 남긴 결과를 기록할 것으로 옮긴다. 결과가 없으면 던진다(커널 버그) */
    settle(tx: DbTx, ctx: ApplyContext, edit: OrderEditInputOf<K>): Promise<DelegatedSettled>;
  }
  export type OrderEditHandler = TransactionOrderEditHandler | DelegatedOrderEditHandler;

  // OrderEditApplyResult 에 추가 — 트랜잭션 편집은 'applied'
  status: string;
  ```
- 위임 적용(`apply` 안에서 `handler.mode === 'delegated'` 로 갈린다, 커맨드 트랜잭션 `commands.execute` 그대로):
  1. `lockOrderForEdit` → 처리기 `permission`(403)
  2. `done = await handler.kernelDone(trx, salesOrderId, ctx.kernelKey)`
  3. `done` 이 아니면: 주문 확인 → 미리보기 → 거절이면 409 → `permissions`(403) → 토큰 대조(409 STALE). **`done` 이면 셋 다 건너뛴다** — 전체 취소 뒤엔 주문이 닫혀 미리보기가 거절하므로(PR2a §0). 이때 응답 `effects` 는 `[]`.
  4. `await handler.delegate(ctx, edit)` — 관문 트랜잭션은 열린 채다(커널은 다른 연결). `done` 이어도 부른다: 커널이 재생하면서 본문이 첫 요청과 다른지 판정한다(수기 갈래는 409).
  5. `settled = await handler.settle(trx, ctx, edit)` → `settled.amendmentId ?? recordOperatorEdit(…)`(트랜잭션 편집과 같은 사유·메모·작업자), `relatedOrders` 도 같게 → 응답 `{ kind, amendmentId, relatedAmendmentIds, status: settled.status, effects }`.
  - 4 가 던지면 커맨드 트랜잭션이 되돌아가 커맨드 행이 남지 않는다 — 같은 키 재시도는 다시 시도된다. 커널이 커밋한 뒤 5 에서 죽으면 같은 키 재시도가 2 에서 `done` 으로 간다.
- 응답 DTO: `OrderEditApplyResponseDto` 에 `@ApiProperty({ example: 'applied', description: '기록 상태 — 자사몰 취소는 settling(정산 중)' }) status: string`. 트랜잭션 편집의 결과에도 `status: 'applied'`.

- [ ] **Step 1: 실패하는 스펙** — `FakeDelegatedHandler`(위임, `permission 'order.order.edit'`): `kernelDone` 은 내부 `ran: Set<string>` 에 키가 있나, `delegate` 는 호출을 세고 키를 `ran` 에 넣는다(옵션으로 `refuse: OrderEditRefusal` 이면 `OrderEditRefusedError` 를 던진다), `settle` 은 `{ deltas: [가짜 델타], links: [], relatedOrders: [], effects: [], amendmentId: null, status: 'applied' }`, 미리보기 거절 옵션.
  - `it('delegates once and records the kernel result')` → `delegate` 1회, 기록 1행, 응답 `status 'applied'`.
  - `it('refuses with the kernel refusal and leaves no command or record')`: `refuse` 설정 → 409 그 코드, `fulfillment_command_requests` 에 그 키 0행, 기록 0.
  - `it('records from the kernel result on retry without previewing')`: `ran` 에 `${KEY}:${kind}` 를 미리 넣고 미리보기를 `ORDER_EDIT_ORDER_CLOSED` 로 거절하게 → 적용 성공, 미리보기 호출 0, `delegate` 1회(재생), 기록 1행, 응답 `effects: []`.
  - `it('replays the stored response for the same key')`: 같은 키로 두 번 → 같은 `amendmentId`, `delegate` 1회.
  - `it('keeps the kernel row as the record')`: `settle` 이 `amendmentId: <미리 넣은 amendment 행 id>`, `status: 'settling'` → 관문 행 0, 응답 `status 'settling'`, `amendmentId` 가 그 id.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** 매니저 스펙·처리기 스펙 PASS, `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 위임 편집 규약(커널 재생 → 기록 끝내기)`.

---

### Task 4: 취소 미리보기의 안내 — 환불 경로를 사람 말로 (순수)

**Files:**
- Create: `handlers/cancel-effects.ts`
- Test: `handlers/cancel-effects.spec.ts`(유닛)

**Interfaces:**
- Produces:
  ```ts
  export interface CancelPreviewFacts {
    /** cancellationCapabilityOf(채널).cancel — 'seller_center' 는 여기 오기 전에 거절된다 */
    route: 'command' | 'core';
    scope: 'full' | 'partial';
    /** 운영자 전체 취소인데 이미 나간 몫이 있어 남은 것만 취소된다(자사몰) */
    convertedFromFull: boolean;
    lines: { productName: string; quantity: number }[];
    alreadyRefundedAmount: number | null;
    /** 수기 주문 일부 취소의 환불 추정액(calculatePartialCancellationRefund) — 전체 취소면 null */
    coreEstimate: number | null;
    livePrints: number;
    boxesInWork: number;
  }
  export function cancelEffects(facts: CancelPreviewFacts): OrderEditEffect[]
  export function formatWon(amount: number): string   // 3000 → '3,000원', 0 → '0원'
  ```
- 효과(이 순서, 해당하는 것만):
  1. `scope === 'full'` → `주문 전체를 취소합니다` (neutral)
  2. `convertedFromFull` → `이미 나간 상품이 있어 남은 것만 취소합니다` (loss)
  3. 줄마다 `{productName} {quantity}개를 취소합니다` (neutral)
  4. `route 'command'` → `결제한 수단으로 자동 환불됩니다. 따로 계좌이체하지 마세요` (loss); `alreadyRefundedAmount` 가 있으면 이어서 `이미 돌려준 {formatWon}은 자동 환불에서 뺍니다` (neutral)
  5. `route 'core'` → `coreEstimate` 가 있으면 `송금 대기 {formatWon}(추정)이 남습니다. 이체한 뒤 [수동 환불 완료]를 누르세요`, 없으면 `환불 결정 대기로 남습니다. 이체한 뒤 [수동 환불 완료]를 누르세요` (둘 다 loss)
  6. `livePrints > 0` → `인쇄물 {k}건을 업체에서 먼저 취소합니다 — 제작에 들어갔으면 취소가 거절됩니다` (loss)
  7. `boxesInWork > 0` → `송장·작업이 걸린 상자 {n}개는 정리된 뒤 취소가 끝납니다(미뤄 둠)` (loss)

- [ ] **Step 1: 실패하는 스펙** — `it('tells a medusa customer refund goes back automatically')`(효과 4 의 문자열과 tone), `it('subtracts an already refunded amount')`(`alreadyRefundedAmount: 3000` → `이미 돌려준 3,000원은 자동 환불에서 뺍니다`), `it('shows the manual transfer estimate for a partial manual cancel')`(`coreEstimate: 12500` → `송금 대기 12,500원(추정)이 남습니다. 이체한 뒤 [수동 환불 완료]를 누르세요`), `it('asks for a refund decision on a full manual cancel')`, `it('warns about prints and boxes in work')`, `it('orders effects as listed')`(전부 켠 사실 → 텍스트 배열 전체 비교), `it('formats won with thousands separators')`(`0`·`999`·`1000`·`1234567`).
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 취소 미리보기의 환불 경로 안내`.

---

### Task 5: 편집 «취소»(발송 전 취소 · 수량 줄이기)

**Files:**
- Create: `handlers/cancel.handler.ts`
- Modify: `order-edit.types.ts`, `dto/order-edit.dto.ts`, `order-edit.module.ts`, `order-edit-target.reader.ts`, `sales-order/amendments/operator-edit-delta.ts`, `sales-order/sales-order.module.ts`(exports), `sales-order/channel-cancel-request/channel-cancel-request.manager.ts`(`export function cancelScope`)
- Test: `handlers/cancel.handler.integration.spec.ts`, `order-edit.dto.spec.ts`

**Interfaces:**
- Consumes: `OrderCancellation.request(intent: CancellationRequest): Promise<CancellationOutcome>`; `SalesOrdersService.planCancellation(salesOrderId, lines, tx): Promise<CancellationPlan>`; `cancelScope(lines, plan, 'operator')`; `cancellationCapabilityOf`·`sellerCenterMessage`; `ChannelCancelRequestReader.findBySourceKey(salesOrderId, sourceKey, tx)`; `calculatePartialCancellationRefund`(`sales-order/cancellation-refund/partial-cancellation-refund-calculator.ts`); `isLivePrint`(`print-order/services/print-order-board.rules.ts`); `REQUEST_CHANNEL_CODES`; PR2a 리더의 `boxWorkRefusal`·`shipmentVersions`; 매니저의 `orderEditNote`; Task 3 `DelegatedOrderEditHandler`; Task 4 `cancelEffects`.
- Produces:
  ```ts
  export const CANCEL_EDIT_REASONS = ['CUSTOMER_REQUEST', 'OUT_OF_STOCK', 'ADMIN_REQUEST', 'OTHER'] as const;
  export type CancelEditReason = (typeof CANCEL_EDIT_REASONS)[number];
  // OrderEditInput 에 추가 — lines 가 없으면 주문 전체(발송 전 취소), 있으면 수량 줄이기
  | { kind: 'cancel'; cancelReason: CancelEditReason; lines?: CancelLine[]; alreadyRefundedAmount?: number }

  // OperatorEditDelta 에 추가 — 취소 기록은 두 갈래 모두 커널의 줄 모양
  | CancelRequestLine        // import type from sales-order/channel-cancel-request/channel-cancel-request.types

  class CancelEditHandler implements DelegatedOrderEditHandler<'cancel'>   // permission 'order.order.cancel'

  // OrderEditTargetReader
  cancelFacts(tx: DbTx, salesOrderId: string): Promise<{
    salesChannel: string; walletIntentId: string | null; totalAmount: number; shippingFee: number;
    lines: { id: string; quantity: number; unitPrice: number; productName: string; channelOrderItemId: string | null }[];
  }>
  /** 살아 있는 인쇄 행(isLivePrint)의 판매 줄 id — 행마다 하나, 정렬 */
  livePrintLineIds(tx: DbTx, salesOrderId: string): Promise<string[]>
  /** 그 판매 줄들이 담긴, 아직 나가지 않은 상자(draft·planned·recovery_required) — id 순 */
  liveShipmentsOfLines(tx: DbTx, salesOrderLineIds: string[]): Promise<{ id: string; status: string }[]>
  ```
  `SalesOrderModule.exports` 에 `OrderCancellation`·`ChannelCancelRequestReader` 를 더한다(주석: «주문 편집 관문(위임 편집)»).
- **미리보기**(거절 순서, 잠그지 않는다):
  1. 채널 경로 `seller_center` → `ORDER_EDIT_BLOCKED`, `sellerCenterMessage(채널)`
  2. `lines` 에 같은 줄 둘 → `ORDER_EDIT_BLOCKED` `같은 줄을 두 번 골랐습니다`; 그 주문의 줄이 아님 → `ORDER_EDIT_TARGET_NOT_IN_ORDER` `이 주문의 상품 줄이 아닙니다`(`planCancellation` 은 남의 줄에 500 을 던지므로 먼저 거른다)
  3. `alreadyRefundedAmount` 가 있는데 `acceptsAlreadyRefundedOffset` 가 아님 → `ORDER_EDIT_BLOCKED` `이미 돌려준 금액은 자사몰 주문의 수량 줄이기에만 적을 수 있습니다`
  4. `planCancellation(salesOrderId, lines, tx)` 가 400 거절(`isBadRequestRefusal`) → `ORDER_EDIT_BLOCKED`, `errorDetail(error)`
  5. `{ scope, convertedFromFull } = cancelScope(lines, plan, 'operator')`; `alreadyRefundedAmount` 와 `scope 'full'` → `ORDER_EDIT_BLOCKED` `이미 돌려준 금액은 일부 취소에만 적을 수 있습니다 — 전체 취소는 남은 결제 금액이 환불됩니다`
  6. 경로 `core` 이고 `lines` 가 없고 `plan.hasShippedQuantity` → `ORDER_EDIT_BLOCKED` `이미 나간 상품이 있어 주문 전체를 취소할 수 없습니다. 수량 줄이기로 남은 것만 취소하세요`
  7. 경로 `command` 이고 `scope 'partial'` 이고 `plan.lines` 중 `channelOrderItemId` 가 없는 줄 → `ORDER_EDIT_BLOCKED` `채널 줄 번호가 없는 상품은 자사몰에 취소를 요청할 수 없습니다`
  - 사실: `livePrints` = `livePrintLineIds` 중 `plan.lines` 의 줄(전체 취소면 전부), `boxesInWork` = `liveShipmentsOfLines(plan 의 줄)` 중 `status 'recovery_required'` 이거나 `boxWorkRefusal` 이 거절인 상자 수, `coreEstimate` = 경로 `core`·`scope 'partial'` 일 때 `calculatePartialCancellationRefund({ salesChannel, walletIntentId, totalAmount, shippingFee, allOrderLines, cancelledLines: plan.lines }).refundEstimateAmount`.
  - `permissions`: 경로 `core` 이고 `boxesInWork > 0` → `['fulfillment.shipment.reopen']`(수기 갈래는 상자 취소를 사람 권한으로 한다 — `shipment-planning.service.ts` `cancelOutstanding` 의 reopen 판정. 자사몰 갈래는 시스템 행위자라 없음).
  - 지문 `{ status, scope, lines: plan.lines(줄 id 정렬), prints: livePrintLineIds, boxes: shipmentVersions(liveShipmentsOfLines) 의 [id, status, manifestVersion, reservationVersion] }`. 계획 `null`.
- **delegate**: `requestChannel` 은 `REQUEST_CHANNEL_CODES` 에 있으면 넘기고 없으면 뺀다. 
  ```ts
  await this.cancellation.request({
    requester: { kind: 'operator', actorId: ctx.actor.id }, actorRoles: ctx.actor.roles,
    salesOrderId: ctx.salesOrderId, sourceKey: ctx.kernelKey,
    reasonCode: edit.cancelReason, reasonDetail: orderEditNote(ctx.reason, ctx.note) ?? undefined,
    requestChannel?, lines?: edit.lines, alreadyRefundedAmount?: edit.alreadyRefundedAmount,
  });
  ```
  거절 매핑은 Global Constraints. 결과(`CancellationOutcome`)는 쓰지 않는다 — 기록은 `settle` 이 DB 에서 읽는다(재생 갈래와 한 길).
- **kernelDone / settle** (채널 경로로 갈린다):
  - `command`(자사몰): `findBySourceKey(salesOrderId, kernelKey, tx)`. settle 은 그 행에 `UPDATE sales_order_amendments SET created_by = actor WHERE id = 행 AND created_by IS NULL` 뒤 `{ amendmentId: 행 id, status: 행 status, deltas: [], links: [], relatedOrders: [], effects }`.
  - `core`(수기): `sales_order_cancellations` 중 `metadata->>'fulfillmentCommandSourceKey' = kernelKey` 인 행. settle 은 그 취소의 `sales_order_cancellation_lines` 를 판매 줄마다 합쳐 `cancel_line` 델타(`channelOrderItemId` 는 판매 줄 값), 링크 `{ targetType: 'order_cancellation', targetId: 취소 id, relationName: 'applied_by' }`, `amendmentId: null`, `status: 'applied'`.
  - 결과 행이 없으면 `settle` 은 `Error('cancel kernel left no result for key')`.
  - `effects` 는 settle 이 만들지 않고 `[]` — 응답 효과는 매니저가 미리보기의 것을 쓴다(Task 3: 재생 갈래만 `[]`).
- **`created_by` 를 채우기 전 확인**: `grep -rn "createdBy\|created_by" apps/core/src/modules/sales-order/channel-cancel-request apps/core/src/modules/sales-order/services/sales-order-amendments.service.ts` 로 취소 요청 행을 `created_by` 로 가르는 읽기가 있는지 본다. 있으면 멈추고 보고한다(행을 고치지 말고 `metadata.request.requestedBy` 로 대신할지 정해야 한다).
- DTO: `CancelLineDto { @IsUUID salesOrderLineId; @IsInt @Min(1) quantity }`, `CancelEditDto { kind: 'cancel'; @IsIn(CANCEL_EDIT_REASONS) cancelReason; @IsOptional @IsArray @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => CancelLineDto) lines; @IsOptional @IsInt @Min(1) alreadyRefundedAmount }`, 판별자·`oneOf` 목록에 더한다(PR2a 처리기들과 같은 방식).

- [ ] **Step 1: 실패하는 스펙** — `wireCancelRequest(tx)`·`seedChannelOrder(tx, w, { withFo, salesChannel })`(`sales-order/channel-cancel-request/__support__/cancel-request.fixtures.ts`)로 주문을, `wireOrderEdit(savepointDbService(tx), [handler], checkpoints)` 로 관문을 조립한다(처리기는 `w.cancellation`·`w.reader`·`w.salesOrders` 로). 인쇄 업체 호출은 `jest.spyOn(PrintOrderCancellationManager.prototype, 'cancelForOrder')` 로 대신한다. 사람: `order.order.edit`·`order.order.cancel`(케이스에 따라 `fulfillment.shipment.reopen`).
  - `it('cancels a medusa order and keeps the kernel request row as the record')`: 전체 → 미리보기 효과에 `결제한 수단으로 자동 환불됩니다. 따로 계좌이체하지 마세요` → 적용 응답 `status 'settling'`, `amendmentId` = 취소 요청 행 id, 그 행 `created_by` = 사람, `sales_order_amendments` 중 `origin 'operator' AND reason_code <> 'CHANNEL_CANCEL_REQUEST'` 0행.
  - `it('reduces a medusa line quantity')`: 줄 하나 수량 1 → 요청 행 `deltas` 가 `[{ type: 'cancel_line', salesOrderLineId, quantity: 1, … }]`, 판매주문 `status` 그대로.
  - `it('passes an already refunded amount to the medusa partial cancel')`: `alreadyRefundedAmount: 1000` → 효과 `이미 돌려준 1,000원은 자동 환불에서 뺍니다`, 요청 행 `metadata.request.command.alreadyRefundedAmount === 1000`.
  - `it('refuses an already refunded amount on a manual order')`(3pl) → `ORDER_EDIT_BLOCKED`.
  - `it('cancels part of a manual order and records it in the same line shape')`(3pl, `totalAmount` 있음): 미리보기 효과에 `송금 대기 …원(추정)이 남습니다` → 적용 → 관문 행 1(`status 'applied'`, `deltas[0].type 'cancel_line'`), 링크 `order_cancellation` → 그 취소 id, 환불 링크 `manual_pending`.
  - `it('refuses a full manual cancel after something shipped')`: `markLineShipped` 로 한 줄 일부 출고 → `ORDER_EDIT_BLOCKED`, 메시지에 «수량 줄이기».
  - `it('refuses a marketplace order with the seller center message')`(naver) → `ORDER_EDIT_BLOCKED`, 메시지에 «판매자센터», 쓰기 0.
  - `it('refuses a line of another order')` → `ORDER_EDIT_TARGET_NOT_IN_ORDER`.
  - `it('refuses when the print vendor is in production')`: 그 줄에 살아 있는 인쇄 행(`status 'pending'`, `almondDesignId` 있음) + `cancelForOrder` 가 `new PrintInProductionError()` 로 거절 → 미리보기 효과 `인쇄물 1건을 업체에서 먼저 취소합니다 — …`, 적용 409 `ORDER_EDIT_BLOCKED`, 그 키의 커맨드 행 0, 취소 요청·취소 행 0.
  - `it('needs reopen to cancel a manual order with a box in work')`(3pl, `withFo`, 상자에 활성 송장 — PR2a 스펙의 `seedWaybill` 과 같은 insert): reopen 없는 사람 → 미리보기 `ORDER_EDIT_NOT_PERMITTED`; reopen 있는 사람 → 효과 `송장·작업이 걸린 상자 1개는 정리된 뒤 취소가 끝납니다(미뤄 둠)` → 적용 성공.
  - `it('finishes the record when the kernel already ran (medusa full)')`: 미리보기 → `handler.delegate({ …ctx, kernelKey: `${KEY}:cancel` }, edit)` 를 직접 불러 커널만 끝낸다 → 관문 적용(키 `KEY`, 그 토큰) → 성공, 취소 요청 행 1, `created_by` 채워짐.
  - `it('finishes the record when the kernel already ran (manual partial)')`: 3pl 로 같게 → 관문 행 1, 취소 행 1.
  - `it('replays the same response for the same idempotency key')`: 3pl 일부 취소를 같은 키로 두 번 → 같은 `amendmentId`, 취소 행 1.
  - `order-edit.dto.spec.ts`: `it('accepts a cancel with lines')`, `it('rejects an unknown cancel reason')`, `it('rejects a zero quantity cancel line')`.
- [ ] **Step 2:** 실행 → FAIL.
- [ ] **Step 3:** 구현(입력·델타·DTO·리더·처리기·모듈 등록·exports·`export cancelScope`).
- [ ] **Step 4:** 처리기·DTO 스펙 PASS. 커널 회귀: `sales-order/order-cancellation/*.integration.spec.ts`, `sales-order/channel-cancel-request/channel-cancel-request.integration.spec.ts` → PASS. `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 발송 전 취소·수량 줄이기(K7 위임, 환불 경로 안내)`.

---

### Task 6: 마무리 — 설계 정정 · 게이트 · 부팅 · PR 본문

- [ ] **Step 1: 설계 정정** (`docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md`):
  - §5.2 «위임 편집»: 규약 한 문단 — 관문 커맨드 트랜잭션을 연 채 커널을 부르고(관문은 행을 잠그지 않는다), 커널이 이미 끝낸 키면 미리보기·토큰을 건너뛰고 커널 재생 → 기록. 기록 상태는 커널 결과(자사몰 «정산 중»).
  - §5.3: 취소 기록은 두 갈래 모두 `cancel_line` 모양 — 자사몰은 커널의 요청 행(관문은 `created_by` 만 채움), 수기는 관문 행. 화면은 `cancel_line` 을 취소 기록으로 읽는다.
  - §6 권한: 미리보기도 `order.order.edit` 와 편집 종류의 권한(+상태별 커널 권한)을 본다 — 공동현관 비밀번호 «같음» 오라클 때문(2026-12-02). §8 끝에 이 결정 한 줄.
- [ ] **Step 2:** 이 PR 의 통합 스펙 전부: `DATABASE_URL=$SCRATCH npx jest --runInBand --testPathPattern='apps/core/src/modules/order-edit'` → PASS. 커널 회귀(Task 5 Step 4 목록) → PASS.
- [ ] **Step 3:** 게이트 — E2E 스택이 내려가 있을 때만: `npm run type-check` → 0, `npx jest --maxWorkers=2` → 실패 0(ICU 근태 스펙·`consolidation-progress.reader.integration.spec` 은 develop 기준선과 같은지 비교). 스택이 떠 있으면 건너뛰고 PR 본문에 적는다.
- [ ] **Step 4:** 부팅 확인(같은 조건) — 워크트리에서 메인의 `apps/core/.env` 로 core 를 띄워 «Nest application successfully started», DI 오류 없음, `Mapped {/order-edits/preview, POST}`·`Mapped {/order-edits, POST}` 를 본 뒤 끈다. PR1·PR2a 의 미실행 부팅 확인도 이것으로 갈음한다.
- [ ] **Step 5:** PR 본문(`mattpocock-skills:pr` 스킬): 배포 = core 한 번, 마이그 없음, 화면 없음(휴면). 동작 변경: 미리보기 라우트 권한 `order.order.read` → `order.order.edit`(admin-web 은 아직 부르지 않는다). 알려진 한계: 위임 적용은 커널의 인쇄 업체 호출 동안 관문 트랜잭션(연결 하나)을 쥔다 · 재시도로 끝난 적용의 응답 효과는 비어 있다 · 자사몰 취소 기록의 이후 상태(정산 완료·거절)는 커널 행의 상태로 따라간다 · CS팀 공지(«카드 주문은 이체로 돌려주지 않는다», 설계 §5.4)는 배포 전 사람 일.
- [ ] **Step 6:** 커밋 `[docs] CS 허브 설계: 위임 편집 규약과 취소 기록 모양, 미리보기 권한`.
