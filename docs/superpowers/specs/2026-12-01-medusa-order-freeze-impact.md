# Medusa 주문 얼리기 — 후보 A·B 영향 조사

> 이 문서는 CS 허브 설계(`2026-12-01-cs-hub-order-edit-design.md`) 브레인스토밍 중 «Medusa 주문 얼리기» 제안의 파급을 조사한 기록이다(Fable 에이전트, 2026-12-01).
> 결정이 아니다 — 후속 ADR 의 출처다. 줄 번호는 조사 시점(develop `583f06559`) 기준이다.

조사일 2026-12-01. 저장소 읽기·grep 만 썼다(라이브·AWS·외부 서비스 접속 없음, 코드 수정 없음).
경로는 워크트리 루트 기준. «확인함» = 그 파일을 읽고 본 것, «추측» = 코드 주석·Medusa 일반 동작에 기댄 것.

- 후보 A(전부 얼리기): Medusa 주문은 최초 상태 그대로. 취소 포함 모든 변경은 core 만, 환불은 CS 가 wallet 에서 직접.
- 후보 B(부분만 얼리기): 전체 취소 + 전액 자동 환불은 지금처럼 Medusa. 부분 변경은 core 만, 부분 환불은 CS 가 wallet 에서 직접.

---

## 0. 한 화면 요약

| | 막는 것 | 고쳐야 할 것 | 받아들일 차이 |
|---|---|---|---|
| 후보 A | 4 (공통 1 + A 전용 3) | 13 (공통 8 + A 전용 5) | 7 (공통 3 + A 전용 4) |
| 후보 B | 1 (공통 1) | 11 (공통 8 + B 전용 3) | 5 (공통 3 + B 전용 2) |

분류는 내 판단이다. «막는 것»은 «이게 정해지지 않으면 채택할 수 없다»는 뜻이고, 전부 설계로 풀 수는 있다.

### 후보 A 에서 가장 무거운 셋
1. **Medusa `order.canceled` 에 매달린 후처리가 전부 멈춘다** — 쿠폰 장 복구, 멤버십 혜택 사용 기록 취소, 웰컴 멤버십 구매 표시 되돌리기 + «이미 웰컴 주문이 있다» 재구매 차단(§A1). 대체하려면 core → Medusa 방향의 새 신호가 필요한데 그게 곧 «전파하지 않는다»의 예외다.
2. **전체 취소의 자동 환불이 사라진다** — 고객 셀프 취소까지 CS 손을 기다리게 된다. core 에 이미 있는 «core 정산» 갈래(K7 PR4)로 자동화할 수는 있으나 그건 ADR-0042 원칙 1 을 정면으로 뒤집는다(§A2).
3. **Medusa 재고 예약이 취소돼도 안 풀린다** — 풀어 주는 것은 Medusa 취소 워크플로이고, core 기준 예약 투영(#1247)은 `cutoverAt` 이 서야만 돈다(§A3).

### 후보 B 에서 가장 무거운 셋
1. **부분 환불의 «의무»가 어디에도 기록되지 않는다**(A 와 공통, §P1) — 지금은 Medusa 장부의 음수 차액이 의무의 정본이다(ADR-0044 결정 2). 사람이 잊으면 아무것도 울리지 않고, 전자상거래법 18조 2항의 3영업일이 걸린다.
2. **core 만 줄인 주문에 wallet 환불을 내면 «채널이 수량을 늘렸다»는 대기 변경이 생긴다**(공통, §P2) — 환불 투영이 Medusa 총액을 바꿔 재수집을 일으키고, core 의 diff 가 줄인 수량을 Medusa 원래 수량과 비교한다.
3. **«전체 취소»의 경계가 생각보다 좁다**(§B1·§B2) — 일부 출고 뒤의 전체 취소, 고객의 «인쇄 빼고 취소», 줄을 하나씩 줄여 0 이 되는 경우는 지금 코드에서 «부분»이다. B 에서는 이것들이 전부 수동 환불로 떨어진다.

### 두 후보 모두에서 확인된 좋은 소식
- **wallet 수동 부분환불 → 나중에 Medusa 전체 취소** 순서는 이중 환불이 나지 않는다. Medusa 전체취소 정산이 «장부 맞추기 → 남은 몫(캡처 − 환불)만 환불 → 취소» 순서다(§M1).
- wallet 은 결제분의 남은 환불가능액을 넘는 환불을 거절한다. 총액 초과 환불은 어느 순서로도 나지 않는다 — 위험은 «엉뚱한 품목에 두 번»과 «누락»이다.
- 채널 주문 대사(#1016 45번)는 오탐을 내지 않는다 — 규칙이 «채널엔 있는데 core 엔 없다» 방향 둘뿐이다(§R1).
- 반품 가능 수량은 core 배송완료 수량이 상한이라 core 만 줄여도 맞는다(§K2).

---

## 1. 공통 항목 (후보 A·B 둘 다)

### P1. [둘 다 · 막는 것] 부분 환불 의무의 기록이 사라진다
- 지금: core 가 요청 행을 «정산 중»으로 남기고 `CancelChannelOrder` 를 내면 Medusa 가 주문 수정 + 차액 환불을 한다. 막히면 core 리컨실러가 다시 부른다. 의무의 정본은 Medusa 장부다.
- 바뀜: core 만 줄이면 Medusa 장부에 차액이 없고, 요청 행도 없다. CS 가 wallet 환불을 잊으면 어떤 목록에도 뜨지 않는다.
- 근거: ADR-0044 결정 2·3. `apps/core/src/modules/sales-order/channel-cancel-request/channel-cancel-request.manager.ts:205-256`(정산 중 행 + 명령), `apps/core/src/modules/fulfillment/order-reconcile/rules/retry-channel-settlement.rule.ts`. 설계 문서 §5.3 은 금액 차이를 «기록일 뿐»이라고 적는다. **확인함**
- 쓸 수 있는 부품: core 정산 갈래는 부분취소마다 `manual_pending` 환불 링크(추정 금액 포함)를 남기고 관리자 라우트 `retry-refund`·`manual-refund-complete`·`refund-waive` 가 있다 — `cancellation-refund/cancellation-refund.manager.ts:40-96`, `controllers/admin-sales-order-cancellation.controller.ts:89-113`. 다만 지금은 Medusa 주문이 그 갈래에 못 들어간다(§P9). **확인함**
- 법: `docs/superpowers/specs/2026-10-11-channel-cancel-settlement-design.md` §2.1 — 환급은 취소와 동시에 성립하는 기한 있는 채무(3영업일, 지연이자).

### P2. [둘 다 · 고쳐야 할 것] 재수집된 Medusa 스냅샷이 core 의 줄인 수량을 «늘어남»으로 읽는다
- 경로: wallet 외부 환불 → Medusa 투영(`refundPaymentWorkflow`, 크레딧 라인) → Medusa `order.total` 변동 → channel-adapter 폴링 해시 변동 → `OrderModified` → core `diffChannelSnapshot`.
- core 유효 수량 < Medusa 수량이면 `quantity_correction`(증가)이 나오고, 증가는 `OUT_OF_SCOPE` 대기 변경으로 기록된다. 자동으로 되돌리지는 않는다.
- 지금 이 «늘어남»을 흡수하는 장치는 정산 중인 부분 요청 행뿐이다(`settleModified` 의 `takeRequestedIncreases`). core 전용 편집에는 그 행이 없다.
- 근거: `apps/core/src/modules/sales-order/channel-order-change/channel-order-diff.ts:96-106`, `channel-order-change.manager.ts:120-124`, `channel-cancel-request/channel-cancel-settler.ts:60-90`. 해시 입력은 `apps/channel-adapter/src/services/order-collection/channel-order.translator.ts:115-126`(`totalAmount` 포함). Medusa 총액 = 소계 + 세금 − 할인 − 크레딧 라인 합(`apps/medusa/node_modules/@medusajs/utils/dist/totals/cart/index.js:112`). **diff·해시·총액 식은 확인함. «환불 투영이 크레딧 라인을 붙인다»는 ADR-0043 표와 `wallet-refund-ledger.ts` 주석에 기댄 추측.**
- 전체 취소된 core 주문은 diff 를 건너뛴다(`NOT_DIFFED_STATUSES`) — A 의 전체 취소에는 해당 없다. **확인함**
- 덧붙임(후보와 무관, 현 설계 공통): «보낼 것 더하기»의 0원 줄은 `channelOrderItemId` 가 없어 `unmatched_line` → `LINE_IDENTITY_MISSING` 대기로 잡힌다. 교환 줄만 `exchangeReturnLineId` 로 걸러진다(`channel-order-diff.ts:44-62, 89-94`). **확인함**

### P3. [둘 다 · 고쳐야 할 것] 고객 마이페이지가 부분 변경을 못 본다
- 스토어프론트 주문 목록·상세의 품목·수량·총액·결제 상태는 Medusa 에서 읽는다. core 는 `orderStatus`·`refundStatus`·배송 조회만 덧씌운다 — core 응답에 줄 정보가 없다.
- 지금은 Medusa 주문 수정이 줄어든 수량을 고객 화면에 보인다. 얼리면 고객은 원래 수량·원래 금액을 계속 본다. 상품 교체·더한 줄도 안 보인다.
- 근거: `web/almondyoung-storefront/src/lib/api/medusa/orders.ts:61`, `src/lib/api/orders/store-orders.ts:93-110`, `src/lib/orders/core-order-view.ts`. ADR-0040 §7 셋째 항(«주문내역은 Medusa 에서 읽는다»)의 전제가 깨진다. **확인함**

### P4. [둘 다 · 고쳐야 할 것] 고객에게 부분 환불 진행이 안 보인다
- Medusa 채널 주문의 환불 배지는 채널 취소 요청 행의 정산 사실에서 나온다. core 전용 부분 취소에는 그 행이 없어 `none` 이다.
- 근거: `apps/core/src/modules/sales-order/services/store-sales-orders.service.ts:441-443, 667-676`. **확인함**

### P5. [둘 다 · 고쳐야 할 것] 반품 정산(K8)이 매번 «이미 환불한 금액»을 묻는다
- wallet 에서 직접 낸 환불은 Medusa 장부에 `wallet:<id>` 메모의 «품목에 연결 안 된 외부 환불»로 남는다. 그런 주문의 반품 정산은 `alreadyRefundedAmount` 없이는 `external_refund_unresolved` 로 거절된다.
- 취소분 환불이었다면 운영자가 0 을 넣어야 하는데, 잘못 넣으면 반품 환불이 그만큼 깎인다(누락). 0 을 넣어도 미해결분은 남아 다음 정산에서 또 묻는다. 교환은 이 검사를 건너뛴다.
- 지금은 부분취소가 Medusa 를 지나므로 외부 환불이 예외였다. 얼리면 모든 부분 환불이 외부 환불이 되어 이 질문이 일상이 된다.
- 근거: `apps/medusa/src/workflows/orders/returns/settle-order-return.ts:231-236, 450-476`, `apps/medusa/src/workflows/orders/partial-cancel/external-refund.ts:27-66`. **확인함**
- 가장자리: CS 가 낸 금액이 Medusa 가 계산했을 품목 값과 다르면(배송비·호의 포함) 남은 품목 전량 반품 때 Medusa 가 내려는 금액과 wallet 남은 환불가능액이 어긋날 수 있다. **추측**(식만 읽었다)

### P6. [둘 다 · 고쳐야 할 것] wallet 관리자 환불은 결제분 하나 단위다
- `POST /v1/admin/payment-intents/:id/refund` 는 `chargeId` 하나에 금액을 낸다. 적립금 + 카드 복합 결제면 CS 가 결제분별로 나눠 두 번 내야 한다(여러 결제분으로 나누는 `createByIntent` 는 이 라우트가 쓰지 않는다).
- 환불 종류(`kind`)는 선택 입력이다 — 비우면 «모름»으로 남아 ADR-0043 축 1(종류가 데이터로 남아야 한다)이 약해진다.
- 멤버십 차단을 우회한다(`allowMembershipRefund: true`).
- 근거: `apps/wallet/src/admin/payment-intent-admin.controller.ts:36-48, 236-258`, `apps/wallet/src/refunds/refunds.service.ts:92-205, 506-640`. **확인함**

### P7. [둘 다 · 고쳐야 할 것] 죽는 코드 — Medusa 부분취소 한 줄기
- Medusa: `src/workflows/orders/partial-cancel/*`(할인 안분·배송비 재계산·부담 주체·외부 환불 상계), `src/api/admin/orders/[id]/partial-cancel/`.
- channel-adapter: `services/order-cancel/channel-order-cancel.manager.ts:130-176`(`settlePartial`), `medusa-order.source.ts:234-`(`partialCancels` 읽기).
- core: 요청 매니저의 부분 갈래와 «31번 전환», `settleModified` 의 부분 처리, 능력 `acceptsAlreadyRefundedOffset`, 관리자 취소 창의 «이미 환불한 금액» 입력.
- 계약: `OrderModifiedCancelRequest`(`packages/event-contracts/streams/orders.stream.ts:126-`), `CancelChannelOrderPayload.lines·alreadyRefundedAmount`.
- 마켓 고객 취소요청 승인(`CancelChannelOrder.answers`, 네이버·쿠팡)은 같은 명령을 쓰므로 명령 자체는 남는다 — `channel-cancellation-capability.ts` 의 `answersCustomerCancelRequest`. **확인함**
- Medusa 부분취소 라우트를 남겨 두면 37번 안전망(미해결 외부 환불이 있으면 멈춤)이 계속 필요하다 — `external-refund.ts:42-66`.

### P8. [둘 다 · 고쳐야 할 것] 줄인 수량의 Medusa 재고 예약
- core 기준 예약 투영(#1247)은 `목표 = 주문 수량 − 출고 전 취소 − 확보 수량`으로 Medusa 예약을 «설정»한다. 이게 돌면 core 만 줄여도 풀린다.
- 다만 `cutoverAt` 이 없거나 주문이 그 시각 이전이면 아무것도 하지 않는다. 그 전에는 Medusa 주문 수정이 풀어 주던 예약이 남는다.
- 근거: `apps/channel-adapter/src/services/reservation-projection/reservation-target.ts`, `reservation-projection.worker.ts:114-116`. **게이트는 확인함. «Medusa 주문 수정이 예약을 푼다»는 추측.**

### P9. [둘 다 · 고쳐야 할 것] 취소 커널의 갈래가 채널 단위다
- 커널은 능력 표의 `cancel` 값 하나로 갈래를 고른다. Medusa 는 `command` + `settlesMoney: 'channel'` 이다.
- core 정산 갈래(`requestCoreSettled`)는 `settlesMoney !== 'core'` 면 `Error` 를 던진다. A 는 표의 Medusa 행을 통째로 바꾸면 되지만, B 는 «같은 채널인데 전체는 명령, 부분은 core 정산»이라 표의 모양(범위별 능력)을 바꿔야 한다.
- 가드 `order-cancellation.guard.spec.ts` 는 취소 경로에 채널 이름 리터럴을 금지한다. `store-sales-orders.service.ts` 에는 `'medusa'` 리터럴 분기가 여럿 남아 있다(305·324·441·443줄).
- 근거: `apps/core/src/modules/sales-order/order-cancellation/order-cancellation.ts:124-161`, `channel-cancellation-capability.ts`, ADR-0049 결정 4. **확인함**

### P10. [둘 다 · 고쳐야 할 것 — 안전장치] 사람이 금액을 정할 때 틀리는 자리
- Medusa 가 대신 하던 계산: 할인의 구매 시점 안분(`prorate-adjustments.ts`), 배송비 재계산과 무료배송 기준 이탈(`plan-shipping.ts`), 사유별 부담 주체(`shipping-fee-bearer.ts`, K8 스펙 §4.5), 앞선 묶음 배송비(`prior-group-fees.ts`).
- core 의 대체 계산기는 «비례 배분 추정값»이고 스스로 한계를 적어 둔다: 쿠폰·포인트·멤버십가 배분 기준 미확정, 무료배송 조건 깨짐 반영 불가, 이전 환불 이력 차감 미구현 — `cancellation-refund/partial-cancellation-refund-calculator.ts:1-23`. **확인함**
- core 판매주문이 줄별 할인 배분을 싣는지는 ADR-0040 §5.5 «확인 항목»으로 남아 있었고 ADR-0042 가 «Medusa 가 계산하니 필요 없다»로 닫았다. 얼리면 다시 열린다. **확인함(문서), 데이터는 미확인**

### P11. [둘 다 · 받아들일 차이] 쿠폰·멤버십 혜택은 부분 취소에서 지금도 안 움직인다
- 쿠폰 장 복구·멤버십 혜택 취소·웰컴 되돌리기는 `order.canceled`(전체)에만 매달려 있다. 부분취소는 지금도 이들을 건드리지 않는다.
- 근거: `apps/medusa/src/subscribers/coupon-grant-restore.ts:60-63`, `membership-benefit-order.ts:269-296`, `welcome-membership-order.ts:115-137`. **확인함**

### P12. [둘 다 · 받아들일 차이] 통계의 환불 경로는 유지된다
- analytics 는 channel-adapter 가 Medusa 환불 행마다 내는 `OrderRefundCreated` 를 받는다. 외부 환불도 투영으로 Medusa 환불 행이 되므로 순매출 차감은 계속 들어온다.
- 근거: `apps/channel-adapter/src/services/order-collection/medusa-order.source.ts:296-318`, `apps/analytics/src/datasets/orders/ingest/order-events.consumer.ts:96`. **확인함**. 투영이 실패하면 빠진다(§M3).

### P13. [둘 다 · 받아들일 차이] 반품 가능 수량 — §K2 참조

---

## 2. 후보 A 전용

### A1. [A · 막는 것] `order.canceled` 후처리 셋이 멈춘다
- **쿠폰**: 취소된 주문에 쓴 쿠폰 장이 복구되지 않는다. 구독자 주석이 실측 사례를 적는다(전액 환불했는데 쿠폰이 영구히 사라짐, #488 A2). `apps/medusa/src/subscribers/coupon-grant-restore.ts`. **확인함**
- **멤버십 혜택**: 그 주문의 혜택이 «사용됨»으로 남는다. 같은 파일 주석이 혜택 사용 판정이 멤버십 환불 금액에 쓰인다고 적는다(«혜택 미사용 판정 → 전액 환불»). 취소가 반영 안 되면 고객에게 불리한 쪽으로 틀린다. `membership-benefit-order.ts:10-12, 269-288`. **구독자는 확인함, 멤버십 쪽 환불 계산은 주석에 기댄 추측**
- **웰컴 멤버십**: 구매 표시가 되돌려지지 않고, 체크아웃의 «취소되지 않은 웰컴 주문이 있으면 거절» 검사가 `canceled_at` 을 보므로 core 에서 취소한 고객은 웰컴 상품을 다시 못 산다. `welcome-membership-order.ts:115-131`, `apps/medusa/src/workflows/hooks/cart/complete-cart.ts:173-210`. **확인함**
- ADR-0042 Consequences 는 «Medusa 의 취소 후처리(쿠폰 복원 등)가 확실히 돈다»를 그 결정의 이득으로 적었다. A 는 그 이득을 반납한다.

### A2. [A · 막는 것] 전체 취소의 환불을 누가 내는가
- 문면대로면(«CS 가 wallet 에서 직접») 고객 셀프 취소(`customerSelfCancel: true`)도 CS 가 볼 때까지 환불이 없다. 지금은 취소 순간 Medusa 가 캡처 − 환불을 자동으로 낸다.
- 전액 환불은 계산이 필요 없는 금액인데 사람 손으로 옮기게 된다.
- 대안 부품: core 정산 갈래는 고객 전체 취소면 `immediate` 방침으로 커밋 뒤 wallet 을 바로 부른다(`order-cancellation.ts:149-240`, `cancellation-refund.manager.ts:52-55, 98-`). 능력 표의 Medusa 행을 `cancel: 'core', settlesMoney: 'core'` 로 바꾸면 이 갈래를 탄다. 이건 ADR-0042 원칙 1(«core 는 core 직접 주문에만 wallet 을 부른다»)과 그 기각안(«core 가 먼저 환불»)을 뒤집는다. **확인함**
- 무통장 결제는 환불 계좌가 필요해 수동 송금 대기로 떨어진다(`refunds.service.ts:479-483`). **확인함**

### A3. [A · 막는 것(조건부)] 취소된 주문의 Medusa 재고 예약
- §P8 과 같은 구조인데 범위가 주문 전체다. 예약 투영 컷오버가 서 있으면 해소되고, 아니면 취소 주문마다 유령 예약이 남아 판매가능 수량이 줄어든다.
- **게이트는 확인함. Medusa `cancelOrderWorkflow` 가 예약을 지운다는 것은 Medusa 일반 동작에 기댄 추측.**

### A4. [A · 고쳐야 할 것] 고객 화면의 취소·환불 표시
- 스토어프론트는 이미 core 의 `orderStatus === 'cancelled'` 를 먼저 읽는다(`core-order-view.ts:10-18`) — 취소 표시는 견딘다.
- «환불 완료» 판정은 Medusa 채널이면 채널 정산 사실에서만 읽는다(§P4). core 정산 갈래의 환불 링크를 읽도록 `buildActionsView` 를 고쳐야 한다. **확인함**
- Medusa 쪽 구매확정·만족도 라우트가 core 취소를 모르는지는 읽지 않았다. 스토어프론트 버튼은 `canConfirmPurchase` 가 가린다. **추측**

### A5. [A · 고쳐야 할 것] 무통장 환불 승인 → 취소
- wallet 환불 승인 뒤 admin-web 이 `POST /sales-orders/cancel-by-intent` 를 부르면 커널이 채널 요청 행을 만들고 Medusa 에 환불 없는 취소를 보낸다. A 에서는 이 문이 core 전용 취소로 바뀌어야 한다.
- 근거: `controllers/sales-orders.controller.ts:186-189`, `store-sales-orders.service.ts:241-281`, `order-cancellation.ts:244-262`. **확인함**

### A6. [A · 고쳐야 할 것] 통계에서 자사몰 취소가 사라진다
- channel-adapter 는 Medusa 주문이 `canceled` 일 때만 `OrderCancelled` 를 낸다. A 에서는 수집된 주문에 대해 영영 나오지 않는다.
- analytics 의 취소 사유 통계·고객 흐름(취소 건수)·품목별 취소 금액 집계가 자사몰분을 잃는다. 순매출은 환불 경로로만 줄어든다.
- 근거: `medusa-order.source.ts:276-294`, `apps/analytics/src/features/statistics/read-model/statistics.query.ts:708-723`, `features/growth/read-model/customer-flow.query.ts:96`. **확인함**
- ugc-service 는 core 의 `SalesOrderCancelled` 를 받으므로 영향 없다(`apps/ugc-service/src/reviews/rewards/order-cancellation.consumer.ts:27`). **확인함**

### A7. [A · 고쳐야 할 것] 죽는 코드 — Medusa 전체취소 줄기
- Medusa `workflows/orders/channel-cancel/channel-cancel-order.ts`, `api/admin/orders/[id]/channel-cancel/`.
- channel-adapter `settleFull`(`channel-order-cancel.manager.ts:108-128`), 대사 규칙 `cancel-not-applied`(자사몰분).
- core: Medusa 용 채널 요청 매니저 전체, 리컨실러 «정산 재시도»의 자사몰분, [다시 시도]·[계좌 송금으로 환불] 화면, 스토어프론트 환불 상태 `delayed`·`transfer_pending`.
- 마켓 고객 취소요청 승인 때문에 명령 스트림·요청 행·정산 재시도 규칙 자체는 남는다(§P7).

### A8. [A · 고쳐야 할 것] Medusa 대시보드의 기본 [Cancel] 이 다시 열린다
- 미들웨어는 «캡처 − 환불 > 0» 일 때만 기본 취소를 막는다. CS 가 전액 환불하면 0 이 되어 대시보드 취소가 통과한다. 그러면 `order.canceled` 가 나가고 `OrderCancelled` 가 수집된다 — 해롭진 않지만 «Medusa 는 얼어 있다»가 깨지는 뒷문이다.
- 근거: `apps/medusa/src/api/admin/orders/middlewares/reject-default-cancel-with-refundable.ts`. **확인함**. (이 뒷문은 끝의 변형 제안의 재료이기도 하다.)

### A9. [A · 받아들일 차이] Medusa 가 스스로 취소하는 경우는 남는다
- 무통장 미입금 취소·만료는 Medusa 가 주문을 직접 취소한다(`api/hooks/payment-events/route.ts:129-225`). 그 주문은 입금 전이라 core 에 수집되지 않았다. A 의 «Medusa 취소 없음»은 «수집된 주문에 한해»로 읽어야 한다. **확인함**

### A10. [A · 받아들일 차이] 채널 주문 대사 — §R1

### A11. [A · 받아들일 차이] 리뷰 자격·판매량
- 리뷰 자격 자동 발급은 `canceled_at is null` + core 출고 시도 표식을 본다. core 에서 취소된 주문은 출고 표식이 없어 발급되지 않는다(`apps/medusa/src/scripts/lib/auto-review-eligibility.ts:176-183`). **SQL 은 확인함, 판정 함수 본문은 읽지 않음**
- 판매량 정렬 색인에서 취소 차감 코드는 찾지 못했다(`order-placed-sort.ts` 는 `order.placed` 만). 지금과 같다. **확인함(grep)**

### A12. [A · 받아들일 차이] 취소된 주문의 반품
- core 에서 취소된(Medusa 에선 살아 있는) 주문은 배송완료 수량이 0 이라 반품 신청이 막힌다(§K2). 전체취소 정산이 하던 «진행 중 반품이 있으면 거절» 검사는 필요 없어진다.

### A 에서 뒤집히는 결정
| 문서 | 조항 | 어떻게 |
|---|---|---|
| ADR-0042 | 원칙 1(환불을 시작하는 쪽은 주문마다 하나 — Medusa 주문은 Medusa) | 뒤집힘. 시작하는 쪽이 CS(wallet) 또는 core |
| ADR-0042 | 원칙 3(Medusa 장부에 모든 환불이 남는다) | 유지 — 오히려 유일한 일치 장치가 된다 |
| ADR-0042 | 적용 결과 «Medusa 부분취소 = 주문 수정 + 차액 환불», Consequences «취소 후처리가 확실히 돈다»·«고객 화면의 취소됨» | 폐기 |
| ADR-0043 | 축 2(누가 낸다), 책임 배치 1~4(입구는 core 주문 화면 / core 는 금액 계산 안 함 / 주문 정본이 계산·장부·환불 시작 / wallet 관리자 환불은 비상용) | 뒤집힘 |
| ADR-0043 | Consequences «wallet 관리자 품목 환불 차단은 core 출고 개통 때» | 철회 |
| ADR-0043 | 기각안 «wallet 관리자 환불에 품목 입력», «CS 가 환불을 낸다» | 사실상 채택 |
| ADR-0044 | 결정 1(같은 트랜잭션 아웃박스에 `CancelChannelOrder`), 결정 2(정산은 Medusa, 의무의 정본은 Medusa 장부), 결정 3(다시 부르는 곳은 core 리컨실러 하나) | 자사몰분 전부 폐기. 결정 1 의 «물리 취소는 요청 순간 확정»만 남는다 |
| ADR-0044 | Why «core 범용 환불 의무 엔티티를 두지 않았다» | 그 엔티티가 필요해진다(§P1) — ADR 이 «반품·금액 조정 경로가 생길 때»로 예고한 모양 |
| ADR-0040 | §7 둘째·셋째 항(«결제 게이트웨이로 축소하는 것이 아니다», «주문내역은 Medusa 에서 읽는다»), §5.5 개정문 | 실질 축소. 주문내역은 낡은 사본이 된다 |
| ADR-0049 | 결정 4 의 표(Medusa 행) | 값 변경. 결정 1~3·5 는 유지 |
| K8 스펙 | D1(«Medusa 가 반품·교환 기록과 돈을 소유»), §4.5(부분취소 사유 규칙) | D1 은 유지되지만 취소는 core·반품은 Medusa 로 돈의 주인이 갈린다. §4.5 는 폐기 |

---

## 3. 후보 B 전용

### B1. [B · 고쳐야 할 것] «전체 취소»의 경계 — 지금 코드의 «부분»이 더 넓다
- 운영자의 전체 취소 요청이라도 이미 나간 수량이 있으면 부분으로 바뀐다(«31번 전환»). 즉 일부 출고 뒤 «남은 것 전부 취소»는 부분이다.
- 줄을 지정했더라도 남는 것이 없으면 전체다(`plan.leavesNothing`).
- 근거: `channel-cancel-request.manager.ts:69-72, 142`. Medusa 전체취소 사전검사 주석도 «부분취소의 전 줄 0 도 이 경로로 온다»고 적는다(`channel-cancel-order.ts:113-116`). **확인함**
- B 가 정해야 할 것: 일부 출고 뒤 잔여 전체 취소는 수동 환불인가. 줄을 하나씩 줄여 0 이 되면(편집은 한 번에 하나, 설계 §5.2) 마지막 편집을 전체 취소로 올려 Medusa 로 보내는가 — 안 보내면 그 주문만 A 의 문제(§A1·§A3)를 겪는다.

### B2. [B · 고쳐야 할 것] 고객의 «인쇄 빼고 취소»는 부분이다
- 고객 셀프 취소는 인쇄 상품이 제작 중이면 나머지 줄만 취소할 수 있다(`excludePrint`). 이건 줄 지정 요청이라 부분 갈래다.
- B 에서는 고객이 직접 누른 취소인데 환불은 CS 손을 기다리게 된다.
- 근거: `order-cancellation.ts:563-600`, `dto/store-order-actions.dto.ts`(StoreCancelOrderDto). **확인함**

### B3. [B · 고쳐야 할 것] 능력 표를 범위별로 — §P9
- 같은 채널에서 전체는 `command`, 부분은 core 정산이 되어야 한다. `requestCoreSettled` 의 `settlesMoney` 결함 검사와 «이미 환불한 금액은 Medusa 부분취소에만» 검사(160-162줄)를 함께 고친다. **확인함**

### B4. [B · 받아들일 차이 — 장점] 부분 수동 환불 뒤 전체 취소는 스스로 맞춰진다 — §M1
- CS 가 부분 환불을 잊었거나 금액을 틀렸어도 나중에 전체 취소가 오면 Medusa 가 «캡처 − 지금까지 환불»을 낸다. 총액은 맞는다.
- 전체 취소면 쿠폰 복구·멤버십·웰컴·예약 해제가 지금처럼 돈다.

### B5. [B · 받아들일 차이] 진행 중인 수동 환불이 전체취소 정산을 잠시 멈춘다
- 장부에 없는 자동 PENDING wallet 환불이 있으면 장부 맞추기가 일시 실패로 멈추고 리컨실러가 다시 부른다. 수동 송금 대기(MANUAL PENDING)는 «이미 나간 돈»으로 장부에 들어간다.
- 근거: `apps/medusa/src/workflows/orders/settlement/plan-wallet-refund-bookings.ts`, `wallet-refund-ledger.ts:81-91`. **확인함**

### B 에서 뒤집히는 결정
| 문서 | 조항 | 어떻게 |
|---|---|---|
| ADR-0042 | 원칙 1 | 부분에 한해 뒤집힘(전체는 유지) |
| ADR-0042 | 적용 결과 «Medusa 부분취소 = 주문 수정 + 차액 환불 하나의 커스텀 워크플로» | 폐기 |
| ADR-0043 | 축 2·책임 배치 3·4 중 «품목 취소(부분)» | 뒤집힘. 표의 «품목 취소 = 주문 수정 + 차액 환불»이 «금액 조정(크레딧 라인 + 환불)»으로 바뀐다 — 품목 취소가 장부에서 종류를 잃는다 |
| ADR-0043 | Consequences «차단은 core 출고 개통 때», 37번 안전망 | 과도기 상태가 영구가 된다 |
| ADR-0044 | 결정 2 의 «부분취소는 음수 차액» | 폐기. 결정 1·3 은 전체에 한해 유지 |
| ADR-0040 | §7 셋째 항 | 부분 변경에 한해 낡은 사본 |
| ADR-0049 | 결정 4 의 표 | 모양 변경(범위별 능력) |
| K8 스펙 | §4.5(부분취소 사유 → 배송비 부담 주체) | 폐기 — 그 규칙은 사람 머릿속으로 간다 |

---

## 4. 돈의 일치 — 순서별

### M1. wallet 수동 부분환불 → 전체 취소 [B, 그리고 지금] — 이중 환불 없음
- `channelCancelOrder` 는 ① wallet 환불 목록에서 장부에 없는 것을 먼저 투영하고 ② 결제마다 «캡처 − 환불»만 환불한 뒤 ③ 취소한다.
- 근거: `apps/medusa/src/workflows/orders/channel-cancel/channel-cancel-order.ts:69-76, 160-180`, `settlement/wallet-refund-ledger.ts:81-102`. **확인함**

### M2. 전체 취소(환불 완료) → wallet 수동 환불 [B] — wallet 이 거절
- 남은 환불가능액이 0 이라 `exceeds available refundable amount` 로 거절된다(`refunds.service.ts:149-157`). **확인함**
- 취소된 Medusa 주문에 환불이 투영되면 크레딧 라인 단계가 던진다는 것이 ADR-0044 Context 의 실측이다. 그 경우 투영 실패(§M3). 금액 한도 때문에 실제로 닿기는 어렵다. **추측**

### M3. 일치의 유일한 끈은 환불 투영이다 [둘 다]
- A·B 모두 «Medusa 장부 = wallet 환불 합»은 `api/hooks/payment-events` 의 투영과 장부 맞추기로만 유지된다. 투영이 실패하면 결제 metadata 에 실패 표식만 남고(`route.ts:414-433`), 다음 맞추기는 Medusa 정산 라우트가 불릴 때만 돈다 — A 에서는 그 라우트가 불릴 일이 반품뿐이다.
- 근거: `route.ts:248-436`, `classify-wallet-refund.ts`. **확인함**

### M4. 세 장부의 모양
| | core 판매주문 줄 | Medusa 주문 줄 | Medusa 장부(캡처 − 환불) | wallet 환불 합 |
|---|---|---|---|---|
| 지금 | 줄어듦 | 줄어듦(주문 수정) | 맞음 | 맞음 |
| A | 줄어듦·취소됨 | 원래대로 | 투영으로 맞음, 다만 «남은 금액 = 줄 값»이 아니다 | CS 입력값 |
| B 부분 | 줄어듦 | 원래대로 | 위와 같음 | CS 입력값 |
| B 전체 | 취소 | 취소 | 맞음 | 맞음 |
- A·B 부분에서 «core 줄 값 = 남은 결제액»을 검증할 기계가 없다. core 가 줄별 실결제액을 모르면(§P10) 사람이 틀린 금액을 넣어도 잡히지 않는다.

### M5. 환불 누락이 나는 순서
- core 에서 수량을 줄이고 wallet 환불을 잊는다 → 남은 것 출고 → 끝. 어떤 리컨실러도 보지 않는다(§P1). **확인함(보는 코드가 없다)**
- 반품 정산에서 «이미 환불한 금액»을 잘못 넣는다(§P5).

### M6. «엉뚱한 품목에 두 번»이 나는 순서
- core 전용으로 줄이고 수동 환불한 뒤, 누군가 Medusa 부분취소 라우트를 직접 부른다. 37번 안전망이 «미해결 외부 환불»에서 멈추게 하지만 운영자가 0 을 넣으면 또 나간다. 라우트를 지우면 닫힌다(§P7).
- 금액 조정으로 낸 수동 환불이 품목 값인지 호의 보상인지 장부가 모른다 — 반품 때 사람이 가려야 한다(§P5).

---

## 5. 대사·리컨실러

### R1. 채널 주문 대사(#1016 45번) — 오탐 없음
- 규칙은 `missing_order`(채널엔 결제된 주문, core 엔 없음)와 `cancel_not_applied`(채널은 취소, core 는 아님) 둘이다. «core 는 취소·감소, 채널은 그대로»는 판정하지 않는다. 줄·수량은 비교하지 않는다.
- 근거: `apps/channel-adapter/src/services/order-reconcile/channel-order-reconcile.classifier.ts:66-88`. **확인함**
- 주의: wallet 환불이 투영되면 Medusa 결제 상태가 `partially_refunded`·`refunded` 가 되고 수집기는 이를 `terminal` 로 읽는다(`medusa-order.source.ts:104-118`, `adapters/medusa/medusa-order-status.ts`). 이미 수집된 주문에는 영향이 없고, 수집 «전»에 환불된 주문은 판매주문이 만들어지지 않는다. **분류 코드는 확인함, 결제 상태 전이는 추측**

### R2. core 리컨실러 «정산 재시도»(36번)
- A: 자사몰분 할 일 0. B: 전체 취소에만. 마켓 고객 취소요청 승인분은 그대로. **확인함**

### R3. 예약 대사
- `reservation-reconcile` 은 core 목표와 Medusa 예약을 맞춘다. 컷오버 뒤라면 얼리기와 충돌하지 않는다 — 오히려 «core 가 Medusa 로 전파하는 유일한 것»이 된다. 「전파하지 않는다」의 예외로 명시해야 한다. **추측(서비스 본문은 읽지 않음)**

---

## 6. 반품·교환(K8)

### K1. 정산의 «이미 환불한 금액» — §P5 (가장 큰 마찰)

### K2. 반품 가능 수량은 맞는다
- `반품 가능 = min(core 배송완료 단위, Medusa 줄 수량) − 진행 중·수령·폐기`. Medusa 수량이 원래대로여도 core 배송완료가 상한이다.
- 근거: `apps/medusa/src/workflows/orders/returns/plan-return-request.ts:59-68`, `core-return-eligibility.ts`. **확인함**

### K3. 반품 품목 값은 Medusa 줄 기준이다
- `단가 × 수량 − 할인 몫`(`return-item-value.ts`). 구매 시점 값이므로 core 전용 수량 감소와는 무관하다. **확인함**
- «보내는 상품 바꾸기»로 다른 SKU 가 나간 줄의 반품은 Medusa 가 원래 상품 값으로 환불한다. 차액을 계좌이체로 주고받았다면 Medusa 는 모른다. 얼리기와 무관하게 현 설계에 이미 있는 틈이다. **추측**

### K4. core 에서만 더한 줄(0원 줄·추가 구매)은 반품 신청을 못 한다
- 고객·관리자 반품 접수는 Medusa 주문 줄로 한다. Medusa 에 없는 줄은 대상이 없다. 현 설계에 이미 있는 틈이다. **추측(접수 라우트 입력 모양만 봄)**

### K5. A 에서 돈의 주인이 갈린다
- 취소 환불은 CS·wallet, 반품 환불은 Medusa 가 계산·시작한다. 같은 주문에서 시작하는 쪽이 둘이다 — ADR-0042·0043 이 막으려던 모양. B 도 부분 취소에 한해 같다.

---

## 7. 법·운영

- **3영업일**(전자상거래법 18조 2항): 지금은 취소 순간 자동 환불 + 막히면 리컨실러·운영자 화면. A 는 전부, B 는 부분이 사람의 기억에 달린다(§P1).
- **금액 오류**(§P10): 쿠폰 안분, 멤버십가, 무료배송 기준 이탈, 수량 할인, 적립금 복합 결제(§P6).
- **운영 부담**: 설계 문서 §1.1 의 한 달 실측으로 «발송전취소 53 + 상품변경 중 수량 줄임 18»이 수동 환불 대상이 된다(판매처 전체 근사값이라 자사몰분은 더 적다). A 는 여기에 고객 셀프 취소가 더해진다.
- **계좌이체 환불**: 현장이 이미 계좌이체로 주고받는다면 그 돈은 wallet 에도 Medusa 에도 없다. wallet 수동(MANUAL) 환불 행으로 남기면 장부에 들어가고(`refunds.service.ts:89-91, 198-200`), 안 남기면 Medusa 는 전액이 결제된 것으로 알고 이후 전체 취소·반품에서 그만큼 더 내려 한다. **MANUAL 행의 장부 반영은 확인함**

---

## 8. 더 나은 변형 (보이는 것만)

1. **A′ — «환불 뒤 마감 취소»만 Medusa 로 보낸다.** core 가 취소·환불을 주도하되, 판매주문이 전부 취소되고 환불이 끝나면 Medusa 에 «환불 없는 취소»를 한 번 보낸다. 지금 무통장 환불 승인 경로가 이미 이 모양이다(장부 맞추기 뒤 남은 몫 0 → 취소, `order-cancellation.ts:244-262`). §A1·§A3·§A6·§A8 이 한꺼번에 풀린다. «전파 없음»의 유일한 예외로 둔다.
2. **B′ — 부분도 core 정산 갈래의 환불 링크를 남긴다.** 부분 취소를 `requestCoreSettled` 로 보내 `manual_pending` 링크(추정 금액)를 남기고, 편집기의 «금액 차이 칸» 대신 이 링크를 CS 의 할 일로 삼는다. §P1·§P4 가 풀린다. 새 엔티티 없이 K7 PR4 부품으로 된다.
3. **금액은 Medusa 에 «묻기만» 한다.** 부분취소 계획(안분·배송비)은 순수 함수에 가깝다(`plan-partial-cancel.ts`·`prorate-adjustments.ts`·`plan-shipping.ts`). 주문을 고치지 않는 미리보기 라우트로 «이 줄을 빼면 얼마»를 받아 CS 화면의 기본값으로 쓰면 §P10 이 줄어든다. Medusa 는 얼린 채다. **계획 함수가 주문 수정 없이 돌 수 있는지는 확인하지 않음.**
4. **`OrderModified` diff 에 «core 전용 편집» 흡수를 더한다.** 정산 중 요청 행이 «늘어남»을 먹는 것과 같은 자리(`settleModified`)에서 적용된 운영자 편집(`sales_order_amendments` 의 operator + applied)을 먹게 하면 §P2 가 닫힌다. 어느 후보를 골라도 필요하다.
