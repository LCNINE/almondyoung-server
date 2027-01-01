# Channel Adapter — CLAUDE.md

> 이 문서는 `channel-adapter` 앱에만 해당하는 규칙과 맥락을 담습니다.
> 프로젝트 공통 규칙(레이어 아키텍처, DB 패턴 등)은 루트 `CLAUDE.md`를 참조하세요.

## 1. 앱의 역할과 경계

### 책임지는 것
- **외부 판매채널(네이버 스마트스토어, 쿠팡) API 통합** — 주문 수집, 발송처리, 취소/반품/교환 명령 실행
- **내부 도메인 이벤트 → 외부 채널 반영** — WMS 출고 완료 시 채널에 송장 전달, PIM 상품 변경 시 Medusa 동기화
- **Medusa 커머스 동기화** — PIM 상품 → Medusa 상품 upsert, 멤버십 상태 → Medusa 고객 그룹 동기화
- **Medusa 주문 수집 → WMS 전달** — Medusa 주문을 폴링하여 `orders.events.v1`으로 발행 (WMS가 구독)
- **채널 간 데이터 형식 변환** — 채널별 API 응답을 `InternalOrderEvent` 등 내부 표준 모델로 정규화
- **주문 수집 실패 격리** — 라인을 판매상품 variant 로 식별하지 못한 주문을 `order_collection_failures` 에 격리하고, 매핑을 고친 뒤 replay 한다 (구 `pending_orders` 계류는 제거됨)
  - 주문 하나의 처리 실패(조회·번역·`enqueue_order`·`enqueue_lifecycle`)도 그 주문만 `order_collection_processing_failed` 로 격리하고 채널 폴링은 계속한다 (#1016 1번 행). 채널 주기 끝에 한 번씩 자동 재시도하며 상한은 4회(최초 1 + 재시도 3), 수동 replay 는 상한을 보지 않는다
  - 정체 보드 0단계와 사이드바 배지는 **사람 몫**만 센다 — 식별 실패 등 다른 사유 전부 + 재시도를 다 쓴 처리 실패. 재시도 중인 행은 안 보인다

### 책임지지 않는 것
- 주문 이행/재고 관리 → **WMS**
- 상품 마스터 데이터 관리 → **PIM**
- 결제/정산 → **Wallet**
- 사용자 인증/계정 → **user-service**
- Medusa 자체 비즈니스 로직 (할인, 장바구니 등) → **Medusa**

## 2. Source of Truth (SoT)

| 데이터 | SoT | 설명 |
|--------|-----|------|
| 채널-WMS 주문 매핑 | `wms_order_mappings` | 채널 주문 ID ↔ WMS 주문 UUID 매핑 |
| PIM-Medusa 상품 매핑 | `pim_medusa_mappings` | PIM masterId ↔ Medusa productId 매핑 |
| Cafe24 회원 매핑 | `cafe24_member_mappings` | cafe24MemberId ↔ userId/email 매핑 |
| 이벤트 처리 상태 | `inbox_events`, `processed_events` | 멱등성 보장 + 비동기 처리 상태 |
| 동기화 상태 | `sync_statuses` | 채널별 수집 워터마크와 폴링 통계. **`last_sync_at` 은 하트비트가 아니다** — 폴링에서 항목을 처리했을 때만 갱신된다. 살아있는지는 `updated_at` 으로 본다 |
| 수집 실패 격리 | `order_collection_failures` | 식별 실패/사후 변경/처리 실패(`order_collection_processing_failed`, `attempt_count` 누적)를 `(channel, externalOrderId, reason)` 당 1행으로 보관 |

> 채널 어댑터는 **매핑 테이블의 주인**이다. 원본 데이터(상품, 주문, 회원)의 SoT는 각 도메인 서비스에 있다.

## 3. 핵심 설계 패턴

### 3-1. Adapter + Factory 패턴
```
ChannelAdapterFactory.getAdapter(channelType) → ChannelAdapter 인터페이스
  ├─ NaverSmartstoreAdapter   (네이버 API)
  ├─ CoupangAdapter           (쿠팡 API)
  └─ (Medusa는 별도 경로)
```
- `ChannelAdapter` 인터페이스: `syncToChannel`, `executeCommand`, `reconcileCommand`, `executeQuery`, `findOrders`
- **주문 수집은 이 인터페이스가 하지 않는다.** 수집은 `ChannelOrderSource` 다 (§3-5).
- 새 채널 추가 시: 능력 표 `CHANNEL_CAPABILITIES` 한 줄 + `ChannelOrderSource` 구현 + (명령이 필요하면) `ChannelAdapter` 구현체와 Factory 등록

### 3-2. Inbox 패턴 (Outbox와 혼동 주의)
```
Kafka Consumer → inbox_events 테이블 저장 (빠른 ACK) → InboxWorkerService 폴링 → 외부 API 호출
```
- **Inbox**: Kafka → DB 저장 → 비동기 처리 (외부 API 호출이 느리므로 Consumer timeout 방지)
- **Outbox (공용 `@app/events`)**: DB → Kafka 발행 (트랜잭션 보장)
- `InboxWorkerService`는 handler start interval 마다 eventType allowlist 대상 row 1개를 atomic claim 하고, task-local handler concurrency 로 외부 API 압력을 제한
- 발행은 공용 `@app/events` 아웃박스(`event.outbox_events`)가 담당한다 (ADR-0029 Task 6-C)

### 3-3. `inbox_events` 는 이제 수신 전용이다
과거에는 이 테이블 하나가 수신 큐와 발행 큐를 겸했고, `aggregateType = 'ChannelAdapter'` 인 행을
앱 자체 `OutboxDispatcherService` 가 Kafka 로 발행했다. **그 디스패처와 발행 경로는 ADR-0029
Task 6-C-4 에서 제거됐다** — 발행은 전부 공용 아웃박스(`event.outbox_events`)로 나간다.

| 서비스 | 처리 대상 | 역할 |
|--------|-----------|------|
| **InboxWorkerService** | 명시적 eventType allowlist 의 Medusa/Firebase projection 이벤트 | 외부 API(Medusa/Firebase) 호출 |
| **ShipmentDispatchInboxWorker** | `ShipmentShipped`/`Delivered`/`DispatchRecalled`, `Fulfillment*` | 채널 발송처리 — 능력 표의 `route` 로 projection/adapter/manual 분기 |

- InboxWorker는 batch-size 기반 throttle 이 아니라 `INBOX_MAX_CONCURRENT_HANDLERS`, `INBOX_HANDLER_START_INTERVAL_MS`, processing lease 로 처리 압력을 제어
- `InboxService.enqueue` 는 `aggregateType = 'ChannelAdapter'` 를 **거부한다** — 발행 큐가 되돌아오는 것을 막는 회귀 네트(`outbox-reclaim.spec.ts`)

### 3-4. CQRS 스타일 Command/Query 분리
- `ChannelCommand`: 상태 변경 명령 (발송, 취소, 반품 승인 등) — `executeCommand()`
- `ChannelQuery`: 조회 전용 (배송 이력, 교환 요청 목록 등) — `executeQuery()`
- `OrderQuery`: 주문 조회 전용 (shipmentId, productOrderId, orderId) — `findOrders()`

### 3-5. Order Collection (Provider 패턴)
```
OrderPollerOrchestrator (@Cron 5분)
  → 채널 활성 게이트 (core /internal/channels/active-sites, 비활성이면 건너뜀 — #654)
  → ChannelOrderSource   (채널 원어 스냅샷)
  → ChannelOrderTranslator (식별 해석 · 격리 판단 · Core 계약 조립)
  → 공용 아웃박스 (event.outbox_events)
```
- `CHANNEL_ORDER_PROVIDER` 토큰에 Provider 배열 주입
- 현재 source 는 `MedusaOrderSource`·`NaverOrderSource`·`CoupangOrderSource` 셋. 채널을 늘리면 source 를 하나 더 만들어 배열에 더한다 — 번역기는 공유한다.
- **legacy `/adapter/poll` 경로는 제거됐다.** 수집 경로는 이 orchestrator 뿐이다.
- 증분 수집은 `sync_statuses.lastSyncAt` 에서 2분을 되감아 조회한다. 중복은 `wms_order_mappings`와 change hash로 흡수하고, `updated_at` 경계 주문 누락을 피하는 것이 우선이다.
- 수집된 주문의 해시가 바뀌면 `OrderModified`(전체 스냅샷)를 보낸다. 반영·대기 판정은 core 가 한다(#1016 5번 행, `docs/superpowers/specs/2026-10-05-channel-order-change-sync-design.md`). 기존 `collected_order_modification_not_accepted` 행은 남고 replay 는 계속 거부된다. CS 주문 정정/추가출고는 별도 Core workflow 에서 다룬다.
- 한 주문의 실패가 채널을 멈추지 않는다 — 실패 주문만 처리 실패로 격리하고 워터마크는 그 주문 너머로 민다(성공 0건인 주기만 error 로그). 즉시 끌어오기와 처리 실패의 자동 재시도·수동 replay 는 `processSyncFetch` 한 처리부로 주문과 그 lifecycle 을 함께 되살린다. 식별 실패 replay 는 자기 갈래를 유지하되 syncable provider 면 lifecycle 도 낸다 — 워터마크가 이미 지나간 주문의 취소·환불을 잃지 않으려는 것이다. 설계는 `docs/superpowers/specs/2026-10-07-order-poll-per-order-isolation-design.md`.
- 주문 하나를 지금 다시 끌어오는 입구: `POST /adapter/orders/:channel/:externalOrderId/sync`(내부 키, 본문 `{ force?: boolean }`). 폴링과 같은 `processOrderItem` + lifecycle 을 타고 워터마크는 건드리지 않는다. `force` 는 해시가 같아도 `OrderModified` 를 낸다(백필 전용). 지원 `medusa`·`naver`·`coupang`(`syncable-channels.ts`), 비활성 채널은 409.
- 쿠팡은 취소·반품된 주문의 단건 조회에 400 을 주고, 호출 제한기는 이것도 오류로 센다(5초에 8건이면 쿠팡 호출 전체가 10분 멈춘다). 그래서 목록에 없는 즉시취소 주문은 수집했고 아직 취소를 내지 않은 것만 조회하고, 400 을 받으면 다음 단건 조회까지 간격을 둔다. 발주서를 받을 수 없으면 취소 접수의 내용으로 `OrderCancelled` 를 낸다(#2081). 단건 조회를 새로 더할 때는 `CoupangOrderSource` 의 `lookUp` 을 거친다.
- core 는 이 앱을 직접 부르지 않는다. 채널 쪽 일을 원하면 `channel-orders.commands.v1` 에 명령을 낸다 — `ResyncChannelOrder`(#1016 6번 행), `CancelChannelOrder`(35번 행·36번 재설계: 전체취소는 Medusa `channel-cancel`(기본 `/cancel` 은 환불 오류를 삼킨다), 부분취소는 `partial-cancel` 을 `refundMode` 와 함께 부르고, 정산이 끝나지 못하면 `ChannelOrderSettlementFailed`(`retryable`) 를 낸다 — 사실을 낸 뒤 명령을 ack 하고, 다시 부르는 건 core 리컨실러(#36)다, `services/order-cancel/`. 명령에 `answers` 가 있으면 Medusa 실행기 대신 마켓 고객 취소요청 «승인» 갈래다 — core 가 이미 멈춘 뒤라 `CustomerCancelApprover` 가 네이버 `approveCancel`·쿠팡 `stoppedShipment` 를 부른다. env `CHANNEL_CANCEL_APPROVAL_ACT_CHANNELS`(쉼표 목록, 채널별 스위치 — 옛 `CHANNEL_CANCEL_APPROVAL_MODE=act` 는 두 채널 모두)에 든 채널만 부르고 그 밖(기본)은 관찰 모드로 `approval_observe_mode`(재시도 불가) 실패 사실을 낸다. 승인 뒤 재수집은 덤이라 실패해도 던지지 않는다(재배달이 승인을 또 보낸다)). `SettleChannelReturn`(K8 PR6: Medusa 반품 정산 라우트 `returns/:id/settle` 를 부르고, 끝나지 못한 모든 결과는 `ChannelReturnSettlementFailed`(`retryable`·`received`) 로 낸 뒤 ack, 성공은 강제 재수집이 `ChannelReturnSettled` 를 낸다, `ChannelReturnSettleManager`). `PrepayChannelReturn`(K8 PR6b: Medusa 반품 선환불 라우트 `returns/:id/prepay`, 같은 분류를 거절 코드 `return_prepay_rejected` 로 쓴다. 영구 거절은 `return_prepay_rejected:<reason>` 이고 core 는 `return_already_settled` 를 선환불 superseded 로 닫는다. 실패는 `ChannelReturnPrepayFailed`, 성공은 강제 재수집이 `ChannelReturnPrepaid` 를 낸다, `ChannelReturnPrepayManager`). `SettleChannelReturn` 의 `holdDeduction`·`alreadyRefundedAmount`·`closesMissing` 은 Medusa 정산 라우트에 snake_case(`hold_deduction`·`already_refunded_amount`·`closes_missing`)로 싣는다 — camelCase 는 400 이다. 소비자는 `consumers/channel-orders-command.consumer.ts`.

### 3-5a. 채널 주문 대사 (#1016 45번)
`services/order-reconcile/` 가 30분마다 최근 3일 갱신된 Medusa 주문을 core 판매주문과 맞춰 «core 에 없음»(`missing_order`)·«취소 미반영»(`cancel_not_applied`)을 `order_reconcile_findings` 에 남긴다.
기대값은 폴러와 같은 스냅샷 해석(`paymentState`·lifecycle)이라 수집 조건을 다시 구현하지 않는다. 조치는 «다시 끌어오기»가 아니라 «다시 배달하기»다 —
`syncOrder` 는 매핑 있는 주문엔 `OrderModified` 만, 취소엔 `claimFirstSeen` 이라 force 로도 다시 안 낸다. 규칙 모드는 `rules/*.rule.ts`(관찰 → 실행 전환은 규칙마다 PR).
설계 `docs/superpowers/specs/2026-10-16-channel-order-reconcile-design.md`.

### 3-5b. 채널 능력 레지스트리 (ADR-0031)
`src/services/channel-capabilities.ts` 의 `CHANNEL_CAPABILITIES` 가 채널 차이의 **유일한 선언
자리**다. 채널을 등급(퍼스트/서드파티)으로 나누지 않고 능력 벡터로 적는다.

- `integration`: `'api'` | `'none'` — `'none'`(=`3pl`, 전화주문 등)은 나머지 축을 갖지 않는다
- `productOwnership` · `lineIdentity`(`embedded`/`mapped`) · 축별 `route`
- `route: 'none'`(비대상)과 `'manual'`(미구현, 운영 큐에 남김)을 **섞지 말 것**
- `Record<SalesChannel, …>` 가 exhaustive 라 채널 추가 시 컴파일러가 모든 결정을 요구한다

### 3-5c. 마켓에 보낼 재고 (#1246)
`services/market-stock/` 이 네이버·쿠팡에 보낼 재고를 매분 정해 `market_stock_items.planned_*` 에 남기고, `act` 인 채널에는 보낸다. 스위치 env 는 둘이다(쉼표 목록, 둘 다 비면 꺼짐). `MARKET_STOCK_OBSERVE_CHANNELS` 는 정해서 남기기만 하고, `MARKET_STOCK_ACT_CHANNELS` 는 마켓에 보낸다(둘 다 있으면 act). 판매채널이 꺼져 있으면 보내지 않는다.
- 회차는 DB 잠금(`services/cycle-lock.ts` 의 `MARKET_STOCK_LOCK`)으로 감싼다. 앞 회차가 아직 돌면 건너뛴다 — 겹치면 옛 수량이 나중에 나갈 수 있다.
- 마켓에 쓰기 **전에** «다시 보낼 표시»(`requestResend`)를 달고, 성공하면 `markSent` 가 지운다. 응답을 못 받거나 중간에 죽어도 다음 회차가 다시 보낸다.
- 순서와 기록은 `MarketStockSender` 하나가 맡는다. 채널마다 다른 것(묶는 단위, 조회, 쓰기, 오류 가르기, 거절 뒤 쉬는 시간)만 `MarketStockWriter`(`market-stock.writer.ts`)를 구현한다. DB 를 모른다. 채널은 한 회차 안에서 나란히 돈다.
- 마켓 장애(응답 없음, 5xx, 429, 401, 네이버는 토큰 발급 실패, 쿠팡은 403)가 상품 3개 연달아 나면 남은 상품은 다음 회차로 미룬다. 상품 하나만의 거절은 세지 않는다.
- 쿠팡은 거절 뒤 2초 쉰다 — 5초에 오류 8건이면 쿠팡 호출 전체(주문 수집 포함)가 10분 멈춘다. 이미 멈춰 있으면 재고 쓰기는 기다리지 않고 `CoupangPausedError` 를 던진다(회차 잠금을 쥐고 있다). 그 상품은 실패 기록 없이 미룬다.
- `GET /adapter/market-stock-issues` 가 보내는(`act`) 채널의 실패 상품과 이유를 돌려주고, admin-web 채널 노출 관리가 그대로 보인다. writer 의 `reason` 은 화면에 나가는 문장이다. 더 보낼 것이 없어진 상품의 실패 기록은 회차가 지운다(`settledFailures`).
수량은 core 가 정한다(`POST /internal/channel-listings/market-quantities`). 이 앱은 core 가 아직 모르는 마켓 주문의 수량(`market_unsettled_order_lines`)만 실어 보낸다.
- 마켓 주문을 읽는 길(수집 주기, 재시도, 격리 풀기, 즉시 끌어오기)은 모두 주문을 처리하기 **전에** `MarketOrderTracker.observe` 를 부른다. 매핑이 먼저 생기면 새 주문이 «이미 core 에 들어간 주문»으로 보여 팔린 수량을 빼지 못한다.
- 0 은 언제든 보낸다. 0 이 아닌 값은 `sync_statuses.caught_up_at` 이 차 있을 때(수집이 현재까지 다 읽고 끝난 뒤)만 보낸다.
- 새 마켓 source 는 스냅샷에 `marketStock` 을, 결과에 `caughtUp` 을 낸다. Medusa 는 내지 않는다.
- 매 주기 열린 주문을 통째로 훑는 source(`rescansOpenOrders`, 지금은 쿠팡)는 남긴 주문이 목록에 없으면 단건 조회해 다시 본다(`MarketOrderTracker.settleVanished`). 채널에서 바로 출고·취소된 주문의 수량을 계속 빼지 않기 위해서다. 스위치와 상관없이 수집 주기마다 돈다.
설계 `docs/superpowers/specs/2026-12-31-market-stock-sync-design.md`.

### 3-6. Core(legacy PIM) → Medusa 상품 동기화 흐름
```
Core(구 PIM) (Kafka) → PimProductEventConsumer → inbox_events
                                                    ↓
                                       InboxWorkerService → PimMedusaSyncService → MedusaClient
                                                                  ↓
                                                        pim_medusa_mappings 업데이트
```
- Core(구 PIM 도메인)에 직접 HTTP 호출하지 않음 (런타임에서 `PimClient` 제거됨 — MSA 경계 준수)
- 이벤트 페이로드에 포함된 `snapshot`으로 Medusa upsert
- **백필 스크립트만 예외**: `scripts/` 의 v2 백필은 Core DB 직결 (`CORE_DB_URL`). v1 잔재(`scripts/legacy/`)는 사용 중지.
- 백필 시 `MedusaClient.primeAll()` 로 카테고리/태그/타입/세일즈채널 캐시를 사전 적재해 상품당 list/verify HTTP 호출을 0 회에 가깝게 축소.
- **대량 백필**: 본격 backfill 은 Medusa 컨테이너 안에서 실행하는 in-process 스크립트 사용. `apps/medusa/scripts/extract-core-snapshots.ts` 로 데이터를 image 에 baking → `apps/medusa/src/scripts/backfill-from-core.ts` 가 `createProductsWorkflow` 직접 호출해 HTTP/ALB 우회. 끝나면 `apps/channel-adapter/scripts/sync-mappings-from-medusa.ts` 로 `pim_medusa_mappings` 일괄 갱신. 절차 상세는 `apps/medusa/scripts/README.md` 참조.

### 3-7. 멤버십 → Medusa 고객 그룹 동기화
두 경로가 존재:
1. **MembershipStatusChanged** → `MembershipMedusaSyncService` → Medusa 고객 그룹 추가/제거
2. **Cafe24Linked/Unlinked** → `FirebaseMembershipSyncService` → Firebase 멤버십 조회 후 Medusa 동기화

## 4. 다른 앱과의 연동

### 구독하는 Kafka 스트림 (Inbound)
| 스트림 | 이벤트 | 처리 |
|--------|--------|------|
| `products.events.v1` | `ProductMasterActiveVersionChanged` | Inbox → Medusa 상품 동기화 |
| `products.events.v1` | `CategoryChanged` | Inbox → Medusa 카테고리 동기화 |
| `membership.events.v1` | `MembershipStatusChanged` | Inbox → Medusa 고객 그룹 동기화 |
| `users.events.v1` | `Cafe24Linked`, `Cafe24Unlinked` | Inbox → Firebase → Medusa 멤버십 동기화 |

### 발행하는 Kafka 스트림 (Outbound)
| 스트림 | 이벤트 | 소비자 |
|--------|--------|--------|
| `orders.events.v1` | `OrderCreated`, `OrderModified`, `OrderCancelled`, `OrderRefundCreated`, `ChannelCancelRequested`(마켓 고객 취소요청 관측, 중복 판정은 `channelRequestKey`), `ChannelReturnRequested`, `ChannelReturnCancelled`, `ChannelReturnPrepaid`(재수집 관측 `return:<id>:prepaid`, requested 뒤·settled 앞), `ChannelReturnSettled`(재수집 관측 `return:<id>:settled`, 새 칸 `prepaidAmount`·`externalRefundApplied`·`deduction.hold` 는 기록에 있을 때만), `ChannelOrderSettlementFailed`, `ChannelReturnSettlementFailed`, `ChannelReturnPrepayFailed` | WMS(core) |
| `channel-adapter.events.v1` | `OrderSyncCompleted`, `InventorySyncCompleted` 등 | 모니터링/분석 |

### 외부 API 의존
| 대상 | 클라이언트 | 용도 |
|------|-----------|------|
| 네이버 커머스 API | `NaverAuthClient`, `NaverOrderClient`, `NaverClaimClient`, `NaverProductClient` | 주문/클레임/상품 관리 |
| 쿠팡 WING API | `CoupangOrderClient`, `CoupangReturnClient`, `CoupangExchangeClient`, `CoupangProductClient` | 주문/반품/교환/상품 관리 |
| Medusa Admin API | `MedusaClient` | 상품/고객/주문 동기화 |
| AlmondAuth (Firebase) | `AlmondAuthClient` | 멤버십 상태 조회 |
| user-service | `UserServiceClient` | 사용자 정보 조회 |
| Core (내부 라우트) | `ChannelListingClient` | 주문 라인의 채널 상품 ID → variant 해석 `GET /internal/channel-listings/resolve` (`CORE_INTERNAL_KEY` + 테넌트 헤더). 실패는 삼키지 않고 그 주문을 처리 실패로 격리한다 |
| Core (내부 라우트) | `SalesChannelClient` | 활성 판매채널 `site` 목록 조회 (수집 게이트, `CORE_INTERNAL_KEY` 필요) |
| Core (내부 라우트) | `MarketQuantityClient` | 마켓에 보낼 수량 `POST /internal/channel-listings/market-quantities`. 실패·틀린 응답은 그 채널의 회차를 건너뛴다 |
| Core (내부 라우트) | `CoreSalesOrderLookupClient` | 채널 대사·마켓 재고의 판매주문 묶음 조회 `POST /internal/sales-orders/lookup` (`CORE_INTERNAL_KEY`). 실패는 «SO 없음»이 아니라 그 주기 건너뛰기 |

## 5. 스키마 구조

```
channelAdapterSchema
├── event_logs              — (죽음) writer/reader 0. 삭제 대기 #642
├── sync_histories          — (죽음) writer/reader 0. 삭제 대기 #642
├── processed_events        — 멱등성 보장 (source + eventType + resourceId + version 유니크)
├── wms_order_mappings      — 채널 주문 ↔ WMS 주문 매핑 (salesChannel + channelOrderId 유니크)
├── sync_statuses           — 채널별 동기화 상태 영속화 (channelId + dataType 유니크)
├── pending_orders          — (죽음) writer/reader 0. 삭제 대기 #642
├── order_collection_failures — 수집 실패 격리 (channel + externalOrderId + reason 유니크)
├── order_reconcile_findings — 채널 대사 결과 (열린 행은 channel + externalOrderId + kind 당 1행, 부분 유니크)
├── market_unsettled_order_lines — 마켓은 팔았는데 core 에 아직 없는 주문 줄 (channel + externalOrderId + channelItemId PK)
├── market_stock_items      — 채널 상품별 보낼·보낸 재고 (channel + channelItemId PK)
├── inbox_events            — Inbox 패턴 이벤트 큐 (pending → processing → published/failed)
├── pim_medusa_mappings     — PIM ↔ Medusa 상품 매핑 (pimMasterId 유니크)
├── migration_progress      — 마이그레이션 진행 추적 (일회성 백필 스크립트용)
├── migration_failures      — 마이그레이션 실패 기록
└── cafe24_member_mappings  — Cafe24 회원 ↔ userId 매핑 (cafe24MemberId PK)
```

### 주의사항
- `inbox_events`는 **수신 전용**이다. 발행은 공용 `event.outbox_events` 로 나간다 (ADR-0029 Task 6-C).
- `channelId` 컬럼 타입이 테이블마다 다르다 (`uuid` vs `varchar(50)`). 통일 필요.
- `migration_progress`/`migration_failures`는 Phase 5 백필 스크립트(`scripts/backfill-v2.ts`) 전용. 런타임 서비스 코드에서는 사용하지 않는다. `migration_failures.snapshot` 컬럼에 PIM 스냅샷 원본을 저장해 `retry-failed.ts` 가 재시도에 활용한다.

## 6. 로컬 개발 주의사항

- `KAFKA_BROKERS` 환경변수가 없으면 `NullEventPublisher`로 대체되어 이벤트 발행이 no-op이 된다.
- `ACTIVE_CHANNELS` 환경변수는 제거됐다 (죽은 형제 `ADAPTER_REQUIRED_CHANNELS`·`REQUIRED_CHANNELS` 도 함께).
  채널 활성화는 Core 의 `sales_channels.is_active` 가 갖는다 (ADR-0031), 그리고 **#654 에서 집행 지점이 생겼다**:
  `OrderPollerOrchestrator.poll()` 이 주기마다 core `/internal/channels/active-sites` 를 조회해 비활성 채널을
  건너뛴다. 건너뛰기는 `recordSyncStart` **앞에서** 일어나므로 워터마크가 전진하지 않는다 — 다시 켜면 꺼둔
  기간의 주문을 그대로 따라잡는다.
  - `CORE_INTERNAL_KEY` 가 필요하다. 미설정이거나 core 가 응답하지 않으면 게이트는 **fail-closed** — 그 주기의
    모든 채널을 건너뛴다(무손실이지만 수집은 멈춘다). 증상은 error 로그와 `sync_statuses.updated_at` 정체다.
  - 리스팅 조회(`channel-listing.service.ts`)에는 활성 조건을 **넣지 않았다**. 넣으면 비활성 채널의 기존 주문이
    식별 실패로 격리된다 — #647 과 같은 함정이다. "끄기"는 *안 가져온다* 이지 *가져와서 격리한다* 가 아니다.
- Medusa 관련 동기화는 `MEDUSA_BACKEND_URL`, `MEDUSA_ADMIN_EMAIL`, `MEDUSA_ADMIN_PASSWORD` 환경변수 필요.
