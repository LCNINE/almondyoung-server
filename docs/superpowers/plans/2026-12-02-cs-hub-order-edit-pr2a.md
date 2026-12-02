# CS 허브 · 주문 편집 관문 — PR2a 실행 계획 (트랜잭션 편집: 배송지 · 나누기 · 합치기 · 직배)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PR1 의 관문 위에 «관문의 한 트랜잭션 안에서 끝나는» 편집 여섯 — 배송지 바꾸기 · 일반 나누기 · 합치기 · 직배로 넘기기(상자째 또는 줄만) · 직배 송장 넣기 · 창고로 되돌리기 — 를 올린다.

**Architecture:** 편집 종류마다 처리기 하나(`apps/core/src/modules/order-edit/handlers/`). 미리보기는 커널이 쓰는 판정 함수를 그대로 불러 «적용 때 409 로 처음 알게 되는 거절»을 줄이고, 적용은 관문 트랜잭션 안에서 커널을 부른다. 여러 주문에 걸치는 편집(합치기·합쳐진 상자의 배송지)은 관문이 주문마다 기록 한 행을 쓴다. 커널은 고치지 않는다.

**Tech Stack:** NestJS 11, Drizzle(postgres.js), Jest(ts-jest, 통합 스펙은 `describeIfDb`), class-validator/class-transformer.

**Spec:** `docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md` (이하 «설계»). 실행자는 설계 §5.2~§5.4·§5.8·§6 과 PR1 계획 `docs/superpowers/plans/2026-12-01-cs-hub-order-edit-pr1.md` 의 Global Constraints 를 먼저 읽는다. PR1 코드(`apps/core/src/modules/order-edit/`)가 이 계획의 바탕이다 — 특히 `order-edit.types.ts`·`order-edit.manager.ts`·`handlers/split-unreserved.handler.ts`.

---

## 0. PR 지도 갱신 (PR2 를 셋으로)

2026-12-02 커널 조사로 설계의 전제 둘이 코드와 달랐다(Task 7 이 설계 문서를 고친다):

- **합치기는 위임 편집이 아니다.** `ConsolidationService.consolidate(dto, key, actor, tx?)` 는 tx 를 받고 외부 호출이 없으며 «미뤄 둠»(`operationStatus: 'pending'`)도 같은 트랜잭션의 DB 쓰기다. 진짜 위임 편집은 K7 취소 하나다(tx 를 받지 않고, 커밋 전에 인쇄 업체 HTTP 를 부른다).
- **«보낼 것 더하기»는 마이그 없이 안 된다.** 교환 줄 표시는 `sales_order_lines.exchange_return_line_id`(반품 줄 FK) 하나뿐이고, 표시 없는 0원 줄은 자사몰·마켓 주문에서 «채널 항목 id 없는 채널 줄»로 읽혀 상자 계획(`SHIPMENT_CHANNEL_LINE_IDENTITY_UNTRUSTED`)·발송(`SHIPMENT_EVENT_IDENTITY_MISSING`)이 막히고 Medusa 변경 대조가 `LINE_IDENTITY_MISSING` 을 낸다.

| PR | 범위 | 마이그 | 배포 조건 |
|---|---|---|---|
| **PR2a (이 문서)** | 배송지(`@PiiWrite`) · 일반 나누기 · 합치기 · 직배 넘기기/송장/되돌리기 · 미리보기의 상자 작업 판정 공통화(PR1 처리기 포함) | 없음 | PR1 라이브 뒤(같은 배포에 실려도 무방 — 화면 없음, 휴면) |
| PR2b | 위임 편집 규약 + 발송 전 취소·수량 줄이기(K7) + 환불 경로 미리보기 | 없음 | PR2a 뒤 |
| PR2c | 보낼 것 더하기: `sales_order_lines` 에 nullable 칸 둘(사유 `missing·damaged·sample·service`, 원래 줄 id) + «교환 줄이면»으로 거르는 곳을 «core 가 더한 줄»로 넓힘 + 0원 줄 편집 | expand | `migrate → deploy` |

PR3 이후는 PR1 계획 §0 그대로. PR6(화면) 은 2a·2b·2c 라이브 뒤.

**PR2b 착수 때 쓸 조사 결과(잃지 않게 여기 적는다):** `OrderCancellation.request(intent)`(`sales-order/order-cancellation/order-cancellation.ts`)는 tx 인자가 없고 `SalesOrderModule` 이 export 하지 않는다. 읽기 전용 판정은 `SalesOrdersService.planCancellation(salesOrderId, lines, tx)`, 환불 경로는 `cancellationCapabilityOf(salesChannel)`(`channel-cancellation-capability.ts`), core 정산 추정은 `CancellationRefundManager.effectFor`. 채널 갈래(Medusa)는 커널이 `sales_order_amendments` 행(`status 'settling'`, id = 요청 id, `createdBy` null)을 쓰고, core 갈래(`3pl`)는 행을 안 쓰며 결과에 id 가 없다(`sales_order_cancellations` 를 `metadata->>'fulfillmentCommandSourceKey'` 로 찾는다). 관문의 «기록 단계»는 커널을 같은 키로 다시 불러 재생시키고 미리보기·토큰 확인을 건너뛰어야 재시도가 끝난다(전체 취소 뒤엔 `ORDER_EDIT_ORDER_CLOSED` 가 된다). `FulfillmentCommandService` 에는 begin/complete 분리 API 가 없다.

**PR2c 착수 때 고칠 «교환 줄» 판정 자리:** `fulfillment/services/external-line-identity.ts`(`isUntrustedExternalLine`) · `fulfillment/services/dispatch-effects.ts`(`loadEventLineIdentities`) · `fulfillment/services/sellmate-handed-over-shipments.ts`(`sellmateLineSql`·`loadSellmateLinesOf`) · `sales-order/channel-order-change/channel-order-diff.ts`(`channelLinesOnly`·`removesAllLines`) · `sales-order/services/sales-orders.service.ts`(`isExchangeLine` — 더한 줄을 취소할 수 있게 둘지 정한다). 새 줄은 `ExchangeShipmentOpener.open`(FO 없는 주문은 `Error`, 직배 SKU 는 400)으로 연다 — 직배 SKU 를 기존 FO 에 더하는 길은 코드에 없으니 v1 은 거절. **새 상자의 받는 분은 주문서 주소가 아니라 그 주문의 가장 최근 상자 주소를 쓴다** — 2a 의 배송지 편집이 상자만 바꾸기 때문이다(아래 Task 2 «왜 상자만»).

---

## Global Constraints

PR1 계획의 Global Constraints 전부(계층 · 트랜잭션 전파 · 쿼리 · 멱등 · `describeIfDb` 롤백형 통합 스펙 · 스크래치 DB 실행법 · 게이트 · 한국어 문구 · 커밋 끝줄)를 그대로 따른다. 추가·구체화:

- **편집 기록·미리보기 응답·적용 응답에 개인정보를 넣지 않는다.** 배송지 델타는 «바뀐 칸 이름»(`recipientName`·`phone`·`postalCode`·`roadAddress`·`detailAddress`·`deliveryNote`·`entrancePassword`)과 상자·작업 id 만 담는다. 효과 문구도 값 없이(«받는 분·연락처가 바뀝니다»). 그래서 관문 라우트에 `@PiiResponse` 는 달지 않는다.
- 배송지 값을 본문으로 받는 두 관문 라우트(`POST /order-edits/preview`, `POST /order-edits`)에 `@PiiWrite({ fields: ['edit.recipientSnapshot', 'edit.entrancePassword'], rawWith: OPEN_WITH_RECIPIENT })` 를 달고 `scripts/security/pii-routes.ts` 의 `PII_WRITE_ROUTES` 에 두 줄을 더한다(`pii-write-routes.spec.ts`). 관문 커맨드 행은 요청의 해시만 저장한다(`fulfillment-command.service.ts` `requestHash`) — 원문이 새로 쌓이는 곳은 없다.
- **미리보기는 커널의 판정을 그대로 부른다 — 새 규칙을 만들지 않는다.** 상자 작업 판정은 `assertShipmentHasNoActiveWaybill`·`assertShipmentHasNoCustodyOrActiveWork`(`fulfillment/services/shipment-aggregate.ts`), 셀메이트 판정은 `loadSellmateShipmentIds`(`fulfillment/services/sellmate-handed-over-shipments.ts`), 배송지 변경 판정은 `resolveRecipientRevision`(`fulfillment/services/shipment-planning.service.ts`), 직배 판정은 `loadDirectDeliveryFacts`·`takeoverBlockers`·`dispatchBlockers`·`returnBlockers`(`fulfillment/supplier-shipment/one-order-direct/one-order-direct.reader.ts`), 합치기 후보는 `ConsolidationOptionsReader.findOptions`.
- **한 처리기가 커널을 둘 이상 부르면 커널 키를 `${ctx.kernelKey}:<단계>` 로 파생한다**(예: `:split`, `:takeover`, 상자마다면 `:${shipmentId}`). 두 커널은 같은 관문 트랜잭션 안이라 뒤 단계가 던지면 앞 단계도 되돌아간다.
- 커널이 DTO 에서만 지키는 조건(나누기 수량 ≥ 1, 옮길 줄 1개 이상)은 관문 DTO 가 같은 검증을 한다 — 처리기는 커널을 HTTP 없이 부르기 때문이다.
- 여러 주문에 걸치는 편집의 기록은 **주문마다 한 행**(설계 §5.4 합치기). 관문의 주문별 advisory 잠금은 보고 있는 주문만 잡는다 — 다른 주문 상자는 커널의 상자 잠금(`lockShipmentAggregates`)이 지킨다.
- `FulfillmentModule` 이 바꾸는 것은 `exports` 에 `OneOrderDirectManager`·`ConsolidationOptionsReader` 를 더하는 것뿐이다.
- 통합 스펙 실행(스크래치 DB `core_order_edit_scratch` 가 남아 있다. 이 PR 은 마이그가 없지만 develop 이 PR1 이후 마이그를 얻었을 수 있으니 실행 전 한 번 migrate):
  ```bash
  export SCRATCH=postgresql://postgres:postgres@localhost:5432/core_order_edit_scratch
  DATABASE_URL=$SCRATCH npx drizzle-kit migrate --config apps/core/drizzle.config.ts
  DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath <스펙 경로>
  ```

## Review Focus

1. **합쳐진 상자(여러 주문)의 배송지를 바꾼다.** 기대: 그 상자에 줄이 있는 주문마다 기록 한 행, 미리보기 효과에 «함께 담긴 다른 주문 N건의 배송지도 바뀝니다»(loss). → Task 2 «records every order of a consolidated box».
2. **송장이 살아 있거나 배치 작업 중인 상자를 고친다.** 기대: 미리보기에서 `ORDER_EDIT_BOX_IN_WORK` 거절(적용 때 커널 409 로 처음 알지 않는다). → Task 1 «refuses a box with an active waybill in preview», Task 3 같은 이름.
3. **합쳐진 상자에서 다른 주문의 줄을 옮기려 한다(나누기·줄 직배).** 기대: `ORDER_EDIT_TARGET_NOT_IN_ORDER`, 쓰기 없음. → Task 3 «refuses moving a line of another order», Task 5 같은 이름.
4. **줄 직배에서 고른 줄이 상자 전체다.** 기대: 나누기 없이 상자째 넘기기(커널은 «원래 상자에 0 남기기»를 400 으로 거절한다). → Task 5 «takes the whole box when moves cover it».
5. **줄 직배의 둘째 단계(넘기기)가 적용 중에 던진다.** 기대: 첫 단계 나누기까지 되돌아가 상자가 하나 그대로, 기록 0. → Task 5 «rolls back the split when takeover throws».

---

## 파일 구조 (PR2a)

```
apps/core/src/modules/order-edit/
  order-edit.types.ts                    # 입력 합집합 6종 추가 · HandlerApplied.relatedOrders · 거절 코드 ORDER_EDIT_BOX_IN_WORK
  order-edit.manager.ts                  # relatedOrders 마다 기록 한 행 · 응답 relatedAmendmentIds
  order-edit-target.reader.ts            # boxWorkRefusal · ordersOfShipments · linesOfShipment
  order-edit.controller.ts               # 두 라우트에 @PiiWrite
  order-edit.module.ts                   # 처리기 등록
  dto/order-edit.dto.ts                  # 하위 DTO 6종
  handlers/recipient.handler.ts
  handlers/split.handler.ts
  handlers/consolidate.handler.ts
  handlers/direct-delivery.handler.ts           # 넘기기(상자째·줄만)
  handlers/direct-delivery-followup.handler.ts  # 송장 넣기 · 창고로 되돌리기(처리기 클래스 둘)
  handlers/split-unreserved.handler.ts · line-composition.handler.ts   # boxWorkRefusal 을 미리보기에
  __support__/supplier-fixture.ts         # 공급처 + sku_suppliers 시드(스펙용)
apps/core/src/modules/sales-order/amendments/operator-edit-delta.ts   # 델타 6종 추가
apps/core/src/modules/fulfillment/fulfillment.module.ts               # exports 둘
scripts/security/pii-routes.ts                                        # PII_WRITE_ROUTES 두 줄
docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md          # 전제 정정(Task 7)
```

각 처리기 태스크는 자기 델타·하위 DTO·`ORDER_EDIT_KINDS` 값·모듈 등록·DTO 스펙 케이스까지 끝낸다 — 태스크마다 부팅 가능한 상태로 끝난다.

---

### Task 1: 공통 바탕 — 상자 작업 판정 · 여러 주문 기록

**Files:**
- Modify: `order-edit.types.ts`, `order-edit.manager.ts`, `order-edit-target.reader.ts`, `dto/order-edit.dto.ts`(응답 DTO), `handlers/split-unreserved.handler.ts`, `handlers/line-composition.handler.ts`
- Test: `order-edit-target.reader.integration.spec.ts`(새), `order-edit.manager.integration.spec.ts`(케이스 추가), `handlers/split-unreserved.handler.integration.spec.ts`(케이스 추가)

**Interfaces:**
- Produces:
  ```ts
  // order-edit.types.ts
  ORDER_EDIT_REFUSALS 에 'ORDER_EDIT_BOX_IN_WORK' 추가   // 송장 살아 있음·배치 작업 중·집품 수량 있음
  export interface RelatedOrderRecord { salesOrderId: string; deltas: OperatorEditDelta[]; links: AmendmentLink[] }
  HandlerApplied 에 relatedOrders: RelatedOrderRecord[] 추가   // 기존 처리기 셋은 []
  OrderEditApplyResult 에 relatedAmendmentIds: string[] 추가

  // order-edit-target.reader.ts
  boxWorkRefusal(tx: DbTx, shipmentId: string): Promise<OrderEditRefusal | null>
  ordersOfShipments(tx: DbTx, shipmentIds: string[]): Promise<string[]>   // 줄이 닿는 판매주문 id, 정렬·중복 제거
  export interface ShipmentLineView { id: string; fulfillmentOrderItemId: string; salesOrderId: string;
                                      skuId: string; qty: number; reservedQty: number; lineVersion: number }
  linesOfShipment(tx: DbTx, shipmentId: string): Promise<ShipmentLineView[]>   // id 순
  /** 그 주문의 줄이 든 상자 중 아직 나가지 않은 것 — status 가 draft·planned·recovery_required. id 순 */
  liveShipmentsOfOrder(tx: DbTx, salesOrderId: string): Promise<{ id: string; status: string; supplierHandoffId: string | null }[]>
  ```
- `boxWorkRefusal`: `loadShipmentAggregate` 뒤 `assertShipmentHasNoActiveWaybill` → `assertShipmentHasNoCustodyOrActiveWork` 를 부르고 던진 `ConflictException` 의 `getResponse().code`(커널의 `conflict()` 가 `{ code, message }` 로 만든다)로 거절을 만든다. 다른 예외는 다시 던진다. 문구:
  - `SHIPMENT_ACTIVE_INVOICE` → «송장이 살아 있습니다. 송장을 무효로 한 뒤 다시 하세요»
  - `SHIPMENT_ACTIVE_WORK_ITEM` → «배치 작업 중인 상자입니다. 출고 준비에서 작업에서 뺀 뒤 다시 하세요»
  - `SHIPMENT_CUSTODY_EXISTS` → «집품된 수량이 있습니다. 집품을 되돌린 뒤 다시 하세요»
  이 판정은 앱 예외라 트랜잭션을 망가뜨리지 않는다(DB 오류가 아니다).
- 매니저: `applied.relatedOrders` 마다 같은 `reasonCode`·`note`·`actorId` 로 `recordOperatorEdit` 한 행. 보고 있는 주문과 같은 id 가 들어오면 던진다(처리기 버그). 응답 `relatedAmendmentIds` 는 그 순서. `OrderEditApplyResponseDto` 에 `@ApiProperty({ type: [String] }) relatedAmendmentIds`.
- PR1 처리기: `split_unreserved` 미리보기는 «작성 중 창고 상자» 판정 뒤 `boxWorkRefusal`, `line_composition` 미리보기는 그 라인이 담긴 상자마다 `boxWorkRefusal`(첫 거절을 돌려준다).

- [ ] **Step 1: 실패하는 스펙**
  - `order-edit-target.reader.integration.spec.ts` — `seedWorld`·`addOrder`(`fulfillment/stock-allocation/__support__/allocation-world`) 로 상자 하나:
    - `it('passes a plain draft box')` → `null`.
    - `it('refuses a box with an active waybill')`: 활성 송장 시드(`fulfillment/services/shipment-planning.integration.spec.ts` 의 `seedWaybill` 과 같은 insert) → `{ code: 'ORDER_EDIT_BOX_IN_WORK' }`, 메시지에 «송장».
    - `it('refuses a box in an active batch work item')`(같은 스펙의 `seedActiveWorkItem` 과 같은 insert) → `ORDER_EDIT_BOX_IN_WORK`, 메시지에 «배치».
    - `it('lists the orders of a box')`: 주문 둘의 줄이 든 상자(줄 하나를 다른 주문의 상자로 `shipment_lines.shipment_id` 갱신) → `ordersOfShipments` 가 두 id 를 정렬해 돌려준다.
    - `it('lists only live boxes of an order')`: 상자 하나를 `superseded` 로 → `liveShipmentsOfOrder` 에서 빠진다.
  - `order-edit.manager.integration.spec.ts` — `FakeHandler` 가 `relatedOrders: [{ salesOrderId: other, deltas: [같은 델타], links: [] }]` 를 돌려주게:
    - `it('writes one row per related order')`: 적용 → 보고 있는 주문 행 1 + `other` 행 1, 응답 `relatedAmendmentIds.length === 1`, 두 행의 `reasonCode`·`note` 같음.
    - `it('rejects a related record for the edited order itself')` → 에러, 행 0.
  - `split-unreserved.handler.integration.spec.ts`: `it('refuses a box with an active waybill in preview')` → 미리보기 `ORDER_EDIT_BOX_IN_WORK`.
- [ ] **Step 2:** 세 스펙 실행 → FAIL.
- [ ] **Step 3:** 구현. 기존 처리기 셋의 `apply` 반환에 `relatedOrders: []`.
- [ ] **Step 4:** 세 스펙 + `handlers/*.integration.spec.ts` 전부 → PASS. `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 미리보기의 상자 작업 판정과 여러 주문 기록`.

---

### Task 2: 편집 «배송지 바꾸기»

**Files:**
- Create: `handlers/recipient.handler.ts`
- Modify: `operator-edit-delta.ts`, `order-edit.types.ts`, `dto/order-edit.dto.ts`, `order-edit.controller.ts`, `order-edit.module.ts`, `scripts/security/pii-routes.ts`
- Test: `handlers/recipient.handler.integration.spec.ts`, `order-edit.dto.spec.ts`(케이스 추가)

**Interfaces:**
- Consumes: `ShipmentPlanningService.reviseRecipient(shipmentId, dto: ReviseShipmentRecipientDto, idempotencyKey, actor, tx)` → `{ operationId, shipment }`; `resolveRecipientRevision(current, requested)` → `{ update, snapshotChanged, passwordChanged }`; Task 1 `boxWorkRefusal`·`ordersOfShipments`.
- Produces:
  ```ts
  // OrderEditInput 에 추가
  | { kind: 'recipient'; recipientSnapshot?: AddressInput; entrancePassword?: string }
  // AddressInput = fulfillment/dto/address.dto.ts 의 AddressDto 와 같은 칸(type-only)

  // OperatorEditDelta 에 추가
  | { type: 'recipient'; shipmentIds: string[]; fields: RecipientField[]; operationIds: string[] }
  export const RECIPIENT_FIELDS = ['recipientName', 'phone', 'postalCode', 'roadAddress', 'detailAddress',
                                   'deliveryNote', 'entrancePassword'] as const;
  export type RecipientField = (typeof RECIPIENT_FIELDS)[number];

  class RecipientEditHandler implements OrderEditHandler<'recipient'>   // permission 'fulfillment.shipment.override_recipient'

  // OrderEditTargetReader 에 추가 — 읽기만(행을 잠그지 않는다)
  livePrintCount(tx: DbTx, salesOrderId: string): Promise<number>   // print_orders 중 status ≠ 'cancelled'
  ```
- **왜 상자만 바꾸나(주문서 주소는 그대로).** 채널 변경 대조(`sales-order/channel-order-change/channel-order-diff.ts` `diffChannelSnapshot`)가 Medusa 스냅샷 주소를 core 의 `sales_orders.shipping_address` 와 비교한다. 관문이 주문서 주소를 쓰면 그 주문의 다음 스냅샷(채널 취소·반품 정산의 재수집, «다시 확인») 때 대조가 «채널이 주소를 바꿨다»로 읽고 주문서와 남은 상자를 Medusa 의 옛 주소로 되돌린다. 상자만 바꾸면 주문서 = Medusa 라 되돌림이 없다(커널 권한 이름 `override_recipient` 의 모델). 사용자 결정 2026-12-02.
- 대상 상자 = Task 1 `liveShipmentsOfOrder`. 하나도 없으면 `ORDER_EDIT_BLOCKED`(«배송지를 바꿀 상자가 없습니다 — 출고주문이 아직 없거나 모두 나갔습니다»).
- 미리보기 거절 순서: 대상 상자 중 하나라도 `draft` 가 아니면 `ORDER_EDIT_BOX_NOT_DRAFT` → 셀메이트가 내보내는 상자(`loadSellmateShipmentIds`)면 `ORDER_EDIT_BLOCKED` → 입점사에 넘긴 상자(`supplier_handoff_id` 있음)면 `ORDER_EDIT_BLOCKED`(«입점사에 이미 넘긴 상자입니다. 입점사에 직접 알리세요») → 상자마다 `boxWorkRefusal` → 모든 상자에서 `resolveRecipientRevision` 이 바뀐 것 없음이면 `ORDER_EDIT_NOTHING_TO_CHANGE`.
- 바뀐 칸 = 상자들의 현재 스냅샷과 요청을 칸마다 비교한 합집합(`RECIPIENT_FIELDS` 순서), `passwordChanged` 면 `entrancePassword`.
- 지문 = `{ boxes: shipmentVersions(대상), current: 상자마다 recipientSnapshot·entrancePassword 의 canonical 해시 }` — 해시는 `canonicalFulfillmentRequestHash`, 원문을 지문에 넣지 않는다(토큰은 해시라 원문이 나가지 않지만 지문 객체가 로그에 찍힐 일을 막는다).
- 효과(값 없이): `«바뀌는 것: 받는 분 · 연락처 · 주소»`(neutral, 칸 이름을 한국어로 — `recipientName` 받는 분, `phone` 연락처, `postalCode`/`roadAddress`/`detailAddress` 주소(한 번만), `deliveryNote` 배송 메모, `entrancePassword` 공동현관 비밀번호), 상자가 둘 이상이면 `«상자 {n}개에 함께 적용»`(neutral), 다른 주문이 함께 든 상자가 있으면 `«함께 담긴 다른 주문 {m}건의 배송지도 바뀝니다»`(loss), `livePrintCount > 0` 이면 `«인쇄물 {k}건은 바꾸기 전 주소로 업체에 갑니다. 업체에 직접 알리세요»`(loss) — 인쇄 발주 워커는 주문서 주소를 읽는다(`print-order/services/print-order.repository.ts`). 인쇄물이 있어도 거절하지 않는다(나머지 상품의 주소는 고칠 수 있어야 한다).
- 적용: 바뀌는 상자마다 `reviseRecipient(id, { reason, reasonCode, requestChannel, csCaseId, note, expectedManifestVersion: <tx 에서 다시 읽은 값>, recipientSnapshot, entrancePassword }, `${ctx.kernelKey}:${id}`, ctx.actor, tx)`. 델타 하나(바뀐 상자 id·칸·operationId 들), 링크 operationId 마다 `{ targetType: 'shipment_operation', targetId, relationName: 'applied_by' }`, `relatedOrders` = `ordersOfShipments(바뀐 상자) − 보고 있는 주문` 각각에 같은 델타·링크.
- DTO: `RecipientEditDto { kind: 'recipient'; @IsOptional @ValidateNested @Type(() => AddressDto) recipientSnapshot?; @IsOptional @IsString @MaxLength(100) entrancePassword? }` + 클래스 검증 «둘 중 하나는 있어야 한다»(커스텀 `@ValidateIf` 대신 `recipientSnapshot === undefined && !entrancePassword?.trim()` 이면 실패하는 작은 데코레이터 또는 `@IsDefined` 를 `ValidateIf` 와 짝지어 — 구현자가 고르되 스펙이 판정한다).
- 컨트롤러: 두 라우트에 `@PiiWrite({ fields: ['edit.recipientSnapshot', 'edit.entrancePassword'], rawWith: OPEN_WITH_RECIPIENT })`. `PII_WRITE_ROUTES` 에 `'core POST /order-edits'`, `'core POST /order-edits/preview'`.

- [ ] **Step 1: 실패하는 스펙** — `seedWorld`·`addOrder` 상자(주문서 주소는 `{ name: 'IT', address1: 'x' }` 라 완전한 주소는 «주문서와 다름» → 커널이 `fulfillment.shipment.override_recipient` 를 checkpoint 로 본다. 플래닝 서비스는 `createCheckpointsForTesting()` 기본값, 관문은 `createCheckpointsForTesting({ master: ['fulfillment.shipment.override_recipient'] })`). 상자 스냅샷을 완전한 주소 A 로 먼저 맞춘다. `ShipmentPlanningService` 조립은 `handlers/split-unreserved.handler.integration.spec.ts` 와 같게.
  - `it('changes the address of the draft box and records field names only')`: 주소 B(연락처만 다름) → 미리보기 allowed, 효과 첫 줄에 «연락처» → 적용 → 상자 `recipient_snapshot.phone` 이 B 의 값, 기록 1행 `deltas[0]` 이 `{ type: 'recipient', fields: ['phone'], … }`. **`JSON.stringify(미리보기 응답)`·`JSON.stringify(기록 행)` 어디에도 B 의 연락처 문자열이 없다.**
  - `it('changes only the entrance password')`: `{ entrancePassword: '1234#' }` → `fields: ['entrancePassword']`, 상자 `manifest_version` 그대로.
  - `it('refuses when nothing changes')`: 주소 A 그대로 → `ORDER_EDIT_NOTHING_TO_CHANGE`.
  - `it('refuses a box that is no longer draft')`: 상자 `status='planned'` → `ORDER_EDIT_BOX_NOT_DRAFT`.
  - `it('refuses a box with an active waybill in preview')` → `ORDER_EDIT_BOX_IN_WORK`.
  - `it('records every order of a consolidated box')`: 다른 주문의 줄을 같은 상자로 옮겨 둔다 → 효과에 tone `loss` «다른 주문 1건», 적용 → 두 주문에 기록 각 1행, 응답 `relatedAmendmentIds.length === 1`.
  - `it('is stale when the box changed after preview')`: 미리보기 뒤 커널 `reviseRecipient` 를 직접 불러 주소 C 로 → 적용 `ORDER_EDIT_PREVIEW_STALE`.
  - `it('warns that print goes to the old address')`: 그 주문에 `print_orders` 한 행(`status` 가 취소 아님) → 미리보기 allowed, 효과에 tone `loss` «인쇄물 1건», 적용 성공. 취소된 인쇄 행만 있으면 그 효과가 없다.
  - `it('leaves the order address untouched')`: 적용 뒤 `sales_orders.shipping_address` 가 적용 전과 같다.
  - `order-edit.dto.spec.ts`: `it('accepts a recipient edit with only a password')`, `it('rejects an empty recipient edit')`(둘 다 없음 → 오류), `it('rejects an incomplete address')`(`phone` 없음 → 오류).
- [ ] **Step 2:** 실행 → FAIL.
- [ ] **Step 3:** 델타·입력·DTO·처리기·모듈 등록·컨트롤러 데코레이터·`pii-routes.ts` 구현.
- [ ] **Step 4:** 처리기 스펙·DTO 스펙 PASS, 그리고 `npx jest scripts/security libs/authorization --maxWorkers=2` PASS(`pii-write-routes.spec.ts`·`route-classification.spec.ts`).
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 배송지 바꾸기(개인정보 쓰기 선언, 기록엔 칸 이름만)`.

---

### Task 3: 편집 «나누기»(고른 줄·수량을 새 상자로)

**Files:**
- Create: `handlers/split.handler.ts`
- Modify: `operator-edit-delta.ts`, `order-edit.types.ts`, `dto/order-edit.dto.ts`, `order-edit.module.ts`
- Test: `handlers/split.handler.integration.spec.ts`, `order-edit.dto.spec.ts`

**Interfaces:**
- Consumes: `ShipmentPlanningService.split(shipmentId, dto: SplitShipmentDto, idempotencyKey, actor, tx)` → `{ operationId, source, target }`(스냅샷 `shipmentId`·`lines[].skuId/qty`); Task 1 `linesOfShipment`·`boxWorkRefusal`.
- Produces:
  ```ts
  export interface ShipmentMoveInput { shipmentLineId: string; qty: number }
  | { kind: 'split'; shipmentId: string; moves: ShipmentMoveInput[]; newBoxFillsFirst?: boolean }
  | { type: 'shipment_split'; sourceShipmentId: string; targetShipmentId: string; operationId: string;
      moved: { skuId: string; qty: number }[] }
  class SplitEditHandler implements OrderEditHandler<'split'>   // permission 'fulfillment.warehouse.operate'
  /** 줄 고르기 공통 판정 — Task 5 도 쓴다 */
  export function moveRefusal(lines: ShipmentLineView[], salesOrderId: string, moves: ShipmentMoveInput[],
                              opts: { supplierBox: boolean }): OrderEditRefusal | null
  ```
  `moveRefusal` 은 `handlers/shipment-moves.ts` 에 둔다(순수 함수, 유닛 스펙 `handlers/shipment-moves.spec.ts`).
- 미리보기 거절 순서: 상자가 그 주문 것 아님 `ORDER_EDIT_TARGET_NOT_IN_ORDER` → `draft` 아님 `ORDER_EDIT_BOX_NOT_DRAFT` → 셀메이트 `ORDER_EDIT_BLOCKED` → `boxWorkRefusal` → `moveRefusal`:
  - 같은 줄이 두 번 → `ORDER_EDIT_BLOCKED`(«같은 줄을 두 번 골랐습니다»)
  - 상자에 없는 줄, 또는 그 줄의 `salesOrderId` 가 보고 있는 주문이 아님 → `ORDER_EDIT_TARGET_NOT_IN_ORDER`
  - `qty > line.qty` → `ORDER_EDIT_BLOCKED`(«{n}개보다 많이 옮길 수 없습니다»)
  - 입점사 상자인데 줄 일부만 → `ORDER_EDIT_BLOCKED`(«입점사 상자는 줄째로만 나눌 수 있습니다»)
  - 옮기는 합 ≥ 상자 합 → `ORDER_EDIT_NOTHING_TO_CHANGE`(«상자에 남는 것이 없습니다 — 나누지 않아도 됩니다»)
- 지문 = `{ shipmentId, manifestVersion, reservationVersion, lineVersions: 옮기는 줄의 [id, lineVersion] 정렬 }`.
- 효과: 옮기는 SKU 마다 `«새 상자로: {SKU 코드} {n}개»`(neutral), 남는 SKU 마다 `«남는 상자: {SKU 코드} {n}개»`(neutral). 예약이 옮겨질 수 있으므로 `newBoxFillsFirst` 가 true 면 `«새 상자에 재고를 먼저 채웁니다»`(neutral).
- 적용: tx 에서 다시 읽은 `manifestVersion`·줄 `lineVersion` 으로 `split(shipmentId, { reason, reasonCode, requestChannel, csCaseId, note, expectedManifestVersion, moves: [{ shipmentLineId, qty, expectedLineVersion }], newBoxFillsFirst }, ctx.kernelKey, ctx.actor, tx)`. 델타 `moved` 는 옮긴 줄의 SKU 별 합(PR1 `sumBySku` 를 `handlers/shipment-moves.ts` 로 옮겨 함께 쓴다). 링크 `shipment_operation`.
- DTO: `ShipmentMoveDto { @IsUUID shipmentLineId; @IsInt @Min(1) qty }`, `SplitEditDto { kind; @IsUUID shipmentId; @IsArray @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each}) moves; @IsOptional @IsBoolean newBoxFillsFirst }`.

- [ ] **Step 1: 실패하는 스펙**
  - `handlers/shipment-moves.spec.ts`(유닛): 위 다섯 거절 각각 한 케이스 + `it('accepts a partial move that leaves stock in the box')`.
  - `split.handler.integration.spec.ts` — `addOrder(qty: 3)` 상자에 줄 하나(재고 3):
    - `it('moves two of three into a new box')` → 원래 줄 qty 1, 새 상자 줄 qty 2, 기록 `deltas[0]` 이 `{ type: 'shipment_split', moved: [{ skuId, qty: 2 }] }`, 링크 operationId.
    - `it('refuses moving a line of another order')`: 다른 주문 줄을 같은 상자에 넣고 그 줄 id 로 → `ORDER_EDIT_TARGET_NOT_IN_ORDER`.
    - `it('refuses a box with an active waybill in preview')` → `ORDER_EDIT_BOX_IN_WORK`.
    - `it('is stale when the line changed after preview')`: 미리보기 뒤 커널 `split` 을 직접 불러 1개를 옮김 → 적용 `ORDER_EDIT_PREVIEW_STALE`.
    - `it('passes a customer reason through to the kernel')`: `reasonCode: 'customer_ship_first'`, `requestChannel: 'phone'` → 성공, `shipment_operations.reason_code === 'customer_ship_first'`.
  - `order-edit.dto.spec.ts`: `it('rejects a zero quantity move')`, `it('rejects an empty move list')`.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현(`split-unreserved.handler.ts` 의 `sumBySku` 를 `shipment-moves.ts` 로 옮겨 import). **Step 4:** 실행 → PASS, `split-unreserved.handler.integration.spec.ts` 도 PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 나누기(고른 줄·수량)`.

---

### Task 4: 편집 «합치기»

**Files:**
- Create: `handlers/consolidate.handler.ts`
- Modify: `operator-edit-delta.ts`, `order-edit.types.ts`, `dto/order-edit.dto.ts`, `order-edit.module.ts`, `fulfillment/fulfillment.module.ts`(exports `ConsolidationOptionsReader`)
- Test: `handlers/consolidate.handler.integration.spec.ts`, `order-edit.dto.spec.ts`

**Interfaces:**
- Consumes: `ConsolidationService.consolidate(dto: CreateConsolidationDto, idempotencyKey, actor: { id; roles }, tx)` → `ConsolidationResponse { operationId, operationStatus: 'pending' | 'completed', sourceShipmentIds, targetShipmentId }`; `ConsolidationOptionsReader.findOptions(shipmentId, tx)` → `{ source, options[{ shipmentId, status, batchId, waybillTrackingNo, manifestVersion, reservationVersion, reason, selectable }] }`; Task 1 `ordersOfShipments`.
- Produces:
  ```ts
  | { kind: 'consolidate'; shipmentId: string; withShipmentIds: string[] }
  | { type: 'shipment_consolidation'; operationId: string; operationStatus: 'pending' | 'completed';
      sourceShipmentIds: string[]; targetShipmentId: string | null }
  class ConsolidateEditHandler implements OrderEditHandler<'consolidate'>   // permission 'fulfillment.shipment.consolidate'
  ```
- 입구는 보고 있는 주문의 상자(`shipmentId`), 고를 상자는 `withShipmentIds` — 후보는 화면이 기존 `GET /shipments/consolidation-options?shipmentId=` 로 본다(새 읽기 라우트를 만들지 않는다). 받는 분은 보고 있는 주문의 상자 것을 쓴다(`recipientSourceShipmentId = shipmentId`) — 본문에 개인정보가 오지 않는다.
- 미리보기 거절: 상자가 그 주문 것 아님 `ORDER_EDIT_TARGET_NOT_IN_ORDER` → `withShipmentIds` 에 `shipmentId` 가 있거나 중복 `ORDER_EDIT_BLOCKED` → 고른 상자마다 `findOptions(shipmentId).options` 에서 찾아 없거나 `selectable === false` 면 `ORDER_EDIT_BLOCKED`(메시지는 `reason` 별: `address_differs` «받는 분 주소가 다릅니다», `incomplete_recipient` «받는 분 정보가 모자랍니다», `unknown_customer` «같은 고객인지 알 수 없습니다», 목록에 없음 «함께 합칠 수 없는 상자입니다») → 셀메이트 상자가 하나라도 있으면 `ORDER_EDIT_BLOCKED`.
- 지문 = 모든 원본 상자(입구 + 고른 것)의 `shipmentVersions`.
- 효과: `«상자 {n}개를 하나로 합칩니다 — 주문 {주문번호들}»`(neutral). 원본 중 `status !== 'draft'` 이거나 `batchId`·`waybillTrackingNo` 가 있는 상자가 있으면 `«송장 무효·작업 제외가 끝난 뒤 합쳐집니다(미뤄 둠)»`(loss) — 커널의 미뤄 두기 갈래이고 그때 커널은 `fulfillment.shipment.reopen` 도 checkpoint 로 본다.
- 적용: tx 에서 다시 읽은 버전으로 `consolidate({ sources: [{ shipmentId, expectedManifestVersion, expectedReservationVersion }…], recipientSourceShipmentId: shipmentId, reason, reasonCode, requestChannel, csCaseId, note }, ctx.kernelKey, { id: actor.id, roles: actor.roles }, tx)`. 델타 하나(커널 응답 그대로), 링크 `shipment_operation`, `relatedOrders` = `ordersOfShipments(원본 전부) − 보고 있는 주문` 각각에 같은 델타·링크. `pending` 이었다가 나중에 커널 재개(`resume`)로 끝나도 기록은 고치지 않는다 — 기록의 링크로 작업 상태를 따라간다(PR3 읽기가 보인다).
- DTO: `ConsolidateEditDto { kind; @IsUUID shipmentId; @IsArray @ArrayMinSize(1) @ArrayMaxSize(20) @IsUUID('all', { each: true }) withShipmentIds }`.

- [ ] **Step 1: 실패하는 스펙** — `fulfillment/services/__support__/consolidation-fixtures.ts` 의 `makeConsolidationService`·`consolidationBase`·`createConsolidationSource` 로 같은 받는 분의 주문 둘(A·B) 상자 하나씩:
  - `it('merges B into A and records both orders')` → `operationStatus 'completed'`, 커널의 `targetShipmentId` 가 생김, A·B 각각 기록 1행(`deltas[0].type === 'shipment_consolidation'`), 응답 `relatedAmendmentIds.length === 1`.
  - `it('refuses a box with a different address')`: B 의 받는 분 주소를 다르게 → `ORDER_EDIT_BLOCKED`, 메시지 «주소».
  - `it('previews a deferred merge when a box has a waybill')`: `pendingConsolidationBlockedByWaybill` 와 같은 상태(B 에 활성 송장) → 효과에 tone `loss` «미뤄 둠», 적용(`reopen` 권한 있는 actor) → `operationStatus 'pending'`, 두 주문 기록의 델타 `targetShipmentId: null`.
  - `it('is stale when a box changed after preview')`: 미리보기 뒤 B 의 `shipments.manifest_version` 을 SQL 로 +1 → `ORDER_EDIT_PREVIEW_STALE`.
  - `it('refuses its own box in the chosen list')` → `ORDER_EDIT_BLOCKED`.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** 실행 → PASS, `fulfillment/services/consolidation.integration.spec.ts` PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 합치기(합쳐진 주문마다 기록)`.

---

### Task 5: 편집 «직배로 넘기기»(상자째 또는 고른 줄만)

**Files:**
- Create: `handlers/direct-delivery.handler.ts`, `__support__/supplier-fixture.ts`
- Modify: `operator-edit-delta.ts`, `order-edit.types.ts`, `dto/order-edit.dto.ts`, `order-edit.module.ts`, `fulfillment/fulfillment.module.ts`(exports `OneOrderDirectManager`)
- Test: `handlers/direct-delivery.handler.integration.spec.ts`, `order-edit.dto.spec.ts`

**Interfaces:**
- Consumes: `OneOrderDirectManager.takeover(shipmentId, dto: DirectDeliveryTakeoverDto, idempotencyKey, actor, tx)` → `{ shipmentId, previousShipmentId, releasedQty, dispatched, operationId }`; `ShipmentPlanningService.split`(Task 3 과 같은 호출); `loadDirectDeliveryFacts`·`takeoverBlockers`; Task 3 `moveRefusal`·`sumBySku`.
- Produces:
  ```ts
  | { kind: 'direct_delivery'; shipmentId: string; supplierId: string; moves?: ShipmentMoveInput[];
      carrier?: Carrier; trackingNo?: string }          // Carrier = carrierEnum 값(type-only)
  | { type: 'direct_delivery'; sourceShipmentId: string; supplierShipmentId: string; supplierId: string;
      splitOperationId: string | null; takeoverOperationId: string; moved: { skuId: string; qty: number }[];
      dispatched: boolean }
  class DirectDeliveryEditHandler implements OrderEditHandler<'direct_delivery'>   // permission 'fulfillment.order.write'
  /** 직배 판정 코드 → 관문 거절 — Task 6 도 쓴다 */
  export function directBlockerRefusal(blockers: DirectDeliveryBlockerDto[]): OrderEditRefusal | null
  ```
  `directBlockerRefusal` 은 `handlers/direct-delivery-refusal.ts`(순수, 유닛 스펙): `sellmate_handed_over`·`drop_shipped` → `ORDER_EDIT_BLOCKED`(«셀메이트가 내보내는 주문입니다» / «입점사 직배 상품이 섞여 있습니다»), `recipient_incomplete` → `ORDER_EDIT_BLOCKED`(«받는 분 정보가 모자랍니다. 배송지를 먼저 고치세요»), `no_warehouse` → `ORDER_EDIT_BLOCKED`, `not_draft` → `ORDER_EDIT_BOX_NOT_DRAFT`, `active_work`·`active_waybill`·`recovery` → `ORDER_EDIT_BOX_IN_WORK`. 여럿이면 이 순서의 첫 것.
- 미리보기: 상자가 그 주문 것 아님 → `ORDER_EDIT_TARGET_NOT_IN_ORDER` → 공급처가 없음 → `ORDER_EDIT_BLOCKED`(«없는 공급처입니다») → `directBlockerRefusal(takeoverBlockers(facts))` → `moves` 가 있으면 `moveRefusal(…, { supplierBox: false })`. **`moves` 가 상자의 모든 줄을 전량 덮으면 `moves` 가 없는 것과 같다(상자째).** `carrier`·`trackingNo` 는 둘 다 있거나 둘 다 없어야 한다(DTO).
- 지문 = `{ shipmentId, manifestVersion, reservationVersion, lineVersions(moves 의 줄), supplierId }`.
- 효과: `«{공급처 이름} 이 보냅니다: {SKU 코드} {n}개»`(neutral, SKU 마다), 상자째가 아니면 `«창고에 남는 것: {SKU 코드} {n}개»`(neutral), 넘기는 몫에 예약이 있으면 `«창고 예약 {n}개를 다른 주문에 돌립니다»`(loss), 송장이 있으면 `«송장 {carrier} {trackingNo} 로 바로 발송합니다»`(neutral).
- 적용: 줄만이면 먼저 `split(shipmentId, { reason: `직배로 돌리기 — ${ctx.reason}`, note, expectedManifestVersion, moves(expectedLineVersion 포함) }, `${ctx.kernelKey}:split`, actor, tx)` — `reasonCode` 는 넘기지 않는다(직배 사유 코드는 `split` 사유 목록에 없어 400 이 된다). 넘길 상자 = `split` 응답 `target.shipmentId`, 그 `manifestVersion`. 상자째면 넘길 상자 = `shipmentId`, tx 에서 다시 읽은 버전. 그다음 `takeover(넘길 상자, { supplierId, expectedManifestVersion, carrier, trackingNo, reason, reasonCode, requestChannel, csCaseId, note }, `${ctx.kernelKey}:takeover`, actor, tx)`. 델타 하나, 링크 `shipment_operation` 둘(split 이 있으면)·하나.

- [ ] **Step 1: 실패하는 스펙**
  - `handlers/direct-delivery-refusal.spec.ts`(유닛): 코드마다 매핑, 여럿일 때 첫 것.
  - `direct-delivery.handler.integration.spec.ts` — `__support__/supplier-fixture.ts` 의 `seedSupplier(tx, skuId): Promise<string>`(공급처 한 행 + `sku_suppliers` 연결, `fulfillment/supplier-shipment/one-order-direct/one-order-direct.integration.spec.ts` 의 `seedWorld` 공급처 부분과 같은 insert)와 `seedWorld`·`addOrder`(받는 분 스냅샷을 완전한 주소로 맞춤). `OneOrderDirectManager` 조립은 그 스펙 :62-81 과 같게:
    - `it('hands the whole box to the supplier')`: 상자째 → 원래 상자 `superseded`, 새 상자 `supplier_id` = 공급처, 기록 델타 `splitOperationId: null`.
    - `it('hands only the chosen line and keeps the rest in the warehouse')`: SKU 둘(줄 둘) 상자에서 한 줄만 → 창고 상자 하나(남은 줄) + 공급처 상자 하나, 델타 `splitOperationId` 있음, 링크 둘.
    - `it('takes the whole box when moves cover it')`: 모든 줄 전량을 `moves` 로 → 나누기 없음(`shipment_operations` 에 `split` 행 0), 델타 `splitOperationId: null`.
    - `it('refuses moving a line of another order')` → `ORDER_EDIT_TARGET_NOT_IN_ORDER`.
    - `it('refuses an incomplete recipient')`: 상자 스냅샷에서 `phone` 을 지움 → `ORDER_EDIT_BLOCKED`, 메시지 «받는 분».
    - `it('rolls back the split when takeover throws')`: 다른 상자가 이미 쓰는 송장번호로 `trackingNo` → 적용이 `TRACKING_IN_USE` 로 던짐, 그 주문 상자 수 그대로(나누기 되돌아감), 기록 0.
    - `it('replays the same response for the same idempotency key')`: 줄만 넘기기를 같은 키로 두 번 → 같은 `amendmentId`, 공급처 상자 하나.
  - `order-edit.dto.spec.ts`: `it('rejects a tracking number without a carrier')`.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** 실행 → PASS, `one-order-direct.integration.spec.ts` PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 직배로 넘기기(상자째 또는 고른 줄)`.

---

### Task 6: 편집 «직배 송장 넣기» · «창고로 되돌리기»

**Files:**
- Create: `handlers/direct-delivery-followup.handler.ts`(클래스 둘)
- Modify: `operator-edit-delta.ts`, `order-edit.types.ts`, `dto/order-edit.dto.ts`, `order-edit.module.ts`
- Test: `handlers/direct-delivery-followup.handler.integration.spec.ts`, `order-edit.dto.spec.ts`

**Interfaces:**
- Consumes: `OneOrderDirectManager.dispatch(shipmentId, { carrier, trackingNo, expectedManifestVersion }, key, actor, tx)` → `{ shipmentId, waybillId, handedOffNow }`; `.returnToWarehouse(shipmentId, { expectedManifestVersion, reason, reasonCode, requestChannel, csCaseId, note }, key, actor, tx)` → `{ shipmentId, previousShipmentId, wasHandedOff, operationId }`; `dispatchBlockers`·`returnBlockers`; Task 5 `directBlockerRefusal`.
- Produces:
  ```ts
  | { kind: 'direct_delivery_dispatch'; shipmentId: string; carrier: Carrier; trackingNo: string }
  | { kind: 'direct_delivery_return'; shipmentId: string }
  | { type: 'direct_delivery_dispatch'; shipmentId: string; waybillId: string; carrier: Carrier; trackingNo: string }
  | { type: 'direct_delivery_return'; previousShipmentId: string; shipmentId: string; operationId: string; wasHandedOff: boolean }
  class DirectDeliveryDispatchEditHandler implements OrderEditHandler<'direct_delivery_dispatch'>  // 'fulfillment.order.write'
  class DirectDeliveryReturnEditHandler implements OrderEditHandler<'direct_delivery_return'>      // 'fulfillment.order.write'
  ```
- 송장 넣기: 미리보기 = 소속 → `directBlockerRefusal(dispatchBlockers(facts))`. 지문 `{ shipmentId, manifestVersion }`. 효과 `«송장 {carrier} {trackingNo} 로 발송합니다»`(neutral). 커널 dispatch DTO 에 사유 칸이 없다 — 사유·메모는 관문 기록에만 남는다. 링크 `{ targetType: 'waybill', targetId: waybillId, relationName: 'applied_by' }`.
- 되돌리기: 미리보기 = 소속 → `directBlockerRefusal(returnBlockers(facts))`. 지문 `{ shipmentId, manifestVersion, reservationVersion }`. 효과 `«창고 출고로 되돌립니다 — 재고를 다시 배정합니다»`(neutral), 이미 입점사에 넘긴 상자(`supplierHandoffId` 있음)면 `«입점사에 이미 넘긴 상자입니다. 입점사에 취소를 알리세요»`(loss). 사유 코드는 `direct_delivery_return` 목록(`supplier_cannot_ship`·`stock_arrived`·`tracking_mistake`·`other`) — 커널이 검증한다. 링크 `shipment_operation`.

- [ ] **Step 1: 실패하는 스펙** — Task 5 의 시드로 상자째 넘긴 공급처 상자에서:
  - `it('dispatches the supplier box with a tracking number')` → 활성 송장 1, 기록 델타 `type 'direct_delivery_dispatch'`, 링크 `waybill`.
  - `it('refuses dispatch on a warehouse box')`(넘기기 전 상자) → `ORDER_EDIT_BOX_NOT_DRAFT`.
  - `it('returns the supplier box to the warehouse')` → 공급처 상자 `superseded`, 새 창고 상자(`supplier_id` null), 델타 `type 'direct_delivery_return'`.
  - `it('refuses return after dispatch')`: 송장 넣은 뒤 되돌리기 미리보기 → `ORDER_EDIT_BOX_IN_WORK`(`active_waybill`).
  - `it('is stale when the box changed after preview')`(되돌리기): 미리보기 뒤 공급처 상자의 `manifest_version` 을 SQL 로 +1 → `ORDER_EDIT_PREVIEW_STALE`, 기록 0.
  - `it('refuses return when a waybill arrived after preview')`: 되돌리기 미리보기 뒤 커널 `dispatch` 를 직접 불러 송장을 넣음 → 적용이 `ORDER_EDIT_BOX_IN_WORK`(거절이 토큰 비교보다 먼저), 기록 0.
  - `order-edit.dto.spec.ts`: `it('accepts each kind')` 를 아홉 종류로 늘린다.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** 실행 → PASS.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 직배 송장 넣기·창고로 되돌리기`.

---

### Task 7: 마무리 — 설계 정정 · 게이트 · 부팅 · PR 본문

- [ ] **Step 1: 설계 정정** (`docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md`):
  - §2 G2 와 §5.2 «두 종류의 편집»: 합치기를 트랜잭션 편집으로 옮기고 근거 한 줄(`consolidate` 가 tx 를 받고 미뤄 두기도 같은 트랜잭션의 쓰기, 2026-12-02 조사). 위임 편집은 취소(수량 줄이기 포함)만.
  - §5.4 «보낼 것 더하기»: «판매 라인 없는 FO 항목은 만들지 않는다 — 불변식·투영·라인 상태(K6)가 그대로 견딘다»에 정정 — 교환 표시 칸(`exchange_return_line_id`)이 없는 0원 줄은 채널 줄로 읽혀 계획·발송이 막히므로 `sales_order_lines` 에 사유·원래 줄 칸을 더하고 «교환 줄» 판정 자리를 «core 가 더한 줄»로 넓힌다(PR2c, 사용자 승인 2026-12-02). 직배 SKU 는 v1 에서 거절.
  - §5.4 «상자 나누기 / 배송지»: 배송지는 상자만 바꾸고 주문서 주소는 그대로 둔다 — 이유는 채널 대조의 되돌림(Task 2 «왜 상자만»), 사용자 결정 2026-12-02. 합쳐진 상자는 함께 담긴 주문 모두에 적용하고 주문마다 기록. 인쇄물은 주문서 주소로 발주되므로 미리보기가 경고한다. 새 상자를 여는 편집(보낼 것 더하기)은 최근 상자 주소를 쓴다.
  - §8 의 2번(«취소·합치기는 위임 편집») 고침.
- [ ] **Step 2:** 이 PR 의 통합 스펙 전부: `DATABASE_URL=$SCRATCH npx jest --runInBand --testPathPattern='apps/core/src/modules/order-edit'` → PASS. 그리고 커널 쪽 회귀: `…/fulfillment/services/consolidation.integration.spec.ts`, `…/one-order-direct/one-order-direct.integration.spec.ts`, `…/fulfillment/services/shipment-planning.integration.spec.ts` → PASS.
- [ ] **Step 3:** 게이트: `npm run type-check` → 0, `npx jest --maxWorkers=2` → 실패 0(ICU 근태 스펙은 develop 기준선과 같은지 비교).
- [ ] **Step 4:** 부팅 확인 — 워크트리에서 메인의 `apps/core/.env` 로 core 를 띄워 «Nest application successfully started», DI 오류 없음, `Mapped {/order-edits, POST}` 를 본 뒤 끈다.
- [ ] **Step 5:** PR 본문(`mattpocock-skills:pr` 스킬): 배포 = core 한 번, 마이그 없음, 순서 무관, 화면 없음(휴면). 알려진 한계: 배송지는 상자만(주문서 주소 그대로 — 채널 대조 되돌림 때문. 마이페이지엔 Medusa 주소, 인쇄물은 옛 주소로 발주, 교환 상자는 회수 주소가 없으면 주문서 주소) · 미뤄 둔 합치기가 나중에 끝나도 기록은 그대로(링크로 따라감) · 직배 송장 넣기 커널엔 사유 칸이 없어 관문 기록에만 남음 · 미리보기 권한은 여전히 `order.order.read`(PR6 전에 정함). PR2b·2c 범위 요약(§0).
- [ ] **Step 6:** 커밋 `[docs] CS 허브 설계: 합치기는 트랜잭션 편집, 보낼 것 더하기는 표시 칸이 필요`.
