# 마켓에 보낼 재고 수량 — PR 2 (channel-adapter) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 매분 «어느 상품에 몇 개를 보낼지» 정해 기록한다. 마켓에는 아무것도 보내지 않는다.

**Architecture:** 수집기가 본 마켓 주문 중 core 에 아직 없는 줄을 표에 남긴다. 1분 크론이 그 줄을 실어 core(PR 1 의 라우트)에 보낼 수량을 묻고, 순수 함수가 보낼 것과 순서를 정한다. 실제 전송은 PR 3(네이버)·PR 4(쿠팡)다.

**Tech Stack:** NestJS, Drizzle, `@CronOnce`, jest

**Spec:** `docs/superpowers/specs/2026-12-31-market-stock-sync-design.md` §5, §5.2~§5.4, §5.6

## Global Constraints

- 마켓 쓰기 호출 0. 네이버·쿠팡 상품 클라이언트를 부르지 않는다.
- Medusa 수집은 바뀌지 않는다. 변경 해시 입력(`changes`)과 이벤트 payload 도 그대로다.
- 마이그레이션은 추가만 한다(표 2개, nullable 칸 1개). 배포는 마이그 → channel-adapter.
- 스위치 `MARKET_STOCK_OBSERVE_CHANNELS`(쉼표 목록). 비면 아무 일도 하지 않는다.
- core 를 못 읽으면 그 회차를 건너뛴다. 빈 목록이나 0 으로 읽지 않는다.
- channel-adapter 의 DB 스펙은 CI 가 돌리지 않는다(`scripts/test/db-tests.sh` 에 없음). 판단은 순수 함수와 가짜 저장소 단위 테스트로 지키고, 저장소 DB 스펙은 로컬에서 돌린다.

## Review Focus

- 한 줄만 매핑이 없어 격리된 주문 → 멀쩡한 줄의 수량도 남긴다 (Task 3)
- 수집된 주문을 매 주기 다시 읽는 쿠팡 → 이미 core 에 있는 주문을 다시 남기지 않는다 (Task 3)
- 셀메이트가 이미 가져간 쿠팡 주문(상품준비중, 우리 매핑 없음) → 남기지 않는다 (Task 2)
- 하루 넘게 멈췄다가 다시 돈 네이버 → 따라잡기 전에는 0 만 보낸다 (Task 2, 4)
- 수집이 도는 중이거나 실패함 → 0 만 보낸다 (Task 3, 4)

---

### Task 1: 표와 저장소

**Files:**
- Modify: `apps/channel-adapter/src/schema.ts`; Create: 마이그 `npm run db:generate:channel-adapter -- --name add-market-stock-tables`
- Create: `apps/channel-adapter/src/services/market-stock/market-stock.repository.ts`
- Test: `market-stock.repository.integration.spec.ts` (같은 폴더, `describeIfDb`)

**표:**

| 표 | 칸 |
|---|---|
| `market_unsettled_order_lines` — PK `(channel, external_order_id, channel_item_id)` | `quantity int > 0`, `first_seen_at`, `updated_at` |
| `market_stock_items` — PK `(channel, channel_item_id)` | `parent_product_id?`, `last_sent_quantity?`, `last_sent_at?`, `resend_requested_at?`, `planned_quantity?`, `planned_cause?`, `planned_at?`, `failure_count = 0`, `last_error?`, `next_attempt_at?`, `updated_at` |
| `sync_statuses` | `caught_up_at timestamptz` nullable 추가 |

**Produces:**

```ts
type UnsettledLine = { channelItemId: string; quantity: number };
type MarketStockItem = typeof marketStockItems.$inferSelect;
class MarketStockRepository {
  unsettledOrderIds(channel: SalesChannel, externalOrderIds?: readonly string[]): Promise<Set<string>>;
  replaceUnsettled(channel: SalesChannel, externalOrderId: string, lines: readonly UnsettledLine[]): Promise<void>; // 빈 배열이면 지운다
  deleteUnsettled(channel: SalesChannel, externalOrderIds: readonly string[]): Promise<void>;
  allUnsettled(): Promise<{ channelCode: SalesChannel; channelItemId: string; quantity: number }[]>; // (채널, 상품)으로 합친 것
  rememberParents(channel: SalesChannel, parents: ReadonlyMap<string, string>): Promise<void>;
  requestResend(channel: SalesChannel, channelItemIds: readonly string[], at: Date): Promise<void>;
  items(channel: SalesChannel): Promise<Map<string, MarketStockItem>>;
  savePlan(channel: SalesChannel, plan: readonly PlannedSend[], at: Date): Promise<void>; // 값이 바뀐 행만 쓴다
}
```

- [ ] **Step 1: 실패하는 DB 테스트** — `replaceUnsettled` 를 두 번 부르면 줄이 바뀌고 `first_seen_at` 은 처음 값이다 / 빈 배열이면 지워진다 / `allUnsettled` 가 두 주문의 같은 상품을 합친다 / `requestResend` 와 `rememberParents` 가 서로의 칸을 지우지 않는다 / `savePlan` 을 같은 값으로 다시 부르면 `updated_at` 이 그대로다
- [ ] **Step 2: 스키마 → 마이그 생성 → SQL 검토**(추가만 있는지) → 저장소 구현 → 임시 DB 에 전체 마이그 적용 후 통과
- [ ] **Step 3: 커밋** — `[channel-adapter] 마켓 재고 기록 표를 더한다 (#1246)`

### Task 2: 수집기가 «core 에 없으면 빼야 할 수량»과 «따라잡음»을 낸다

**Files:** Modify `services/order-collection/` 의 `channel-order-source.interface.ts`, `channel-order-provider.interface.ts`, `translating-order.provider.ts`, `naver-order.source.ts`, `naver-order-fields.ts`, `coupang-order.source.ts` 와 각 스펙

**Produces:**

```ts
// channel-order-source.interface.ts
export interface MarketStockLine {
  channelItemId: string;
  /** core 에 이 주문이 없으면 마켓 재고에서 빠진 채 우리가 모르는 수량. 끝난 줄·우리 몫이 아닌 주문은 0. */
  unsettledQuantity: number;
  parentProductId?: string; // 네이버 원상품번호
}
interface ChannelOrderSnapshot { marketStock?: MarketStockLine[] }   // 네이버·쿠팡만 낸다
interface WindowedFetchResult { caughtUp: boolean }                  // 현재 시각까지 다 읽었는가
// channel-order-provider.interface.ts
interface FetchOrdersResult {
  marketOrders?: { externalOrderId: string; lines: MarketStockLine[] }[];
  caughtUp?: boolean;
}
```

| 채널 | `unsettledQuantity` | `caughtUp` |
|---|---|---|
| 네이버 | 계약에서 빠진 줄(`OUT_OF_CONTRACT_STATUSES`) 0, 그 밖 `remainQuantity ?? quantity`. 입금 대기·선물 수락 전·취소요청 중도 센다 | 창이 현재에서 끝났고 `MAX_PAGES` 에 안 잘렸을 때만 `true` |
| 쿠팡 | 결제완료(`ACCEPT`) 상자가 하나라도 있으면 `shippingCount − cancelCount`, 아니면 0(셀메이트 몫이거나 이미 수집함) | 끝까지 돌면 늘 `true`(스캔 실패는 throw 한다) |

`marketOrders` 는 번역 결과와 상관없이 모든 스냅샷에서 만든다 — 격리되거나 번역에 실패한 주문도 마켓은 이미 팔았다. 조회에 실패한 주문(`fetchFailures`)은 상품을 몰라 들어가지 않고 `caughtUp` 도 바꾸지 않는다(설계 §5.2).

- [ ] **Step 1: 실패하는 테스트** — 네이버: 입금 대기 2개 → 2, 처음 3·남은 1 → 1, 취소 완료 → 0, `parentProductId` / 30시간 전부터 읽으면 `caughtUp: false`, 1시간 전부터면 `true`, 페이지 상한이면 `false`. 쿠팡: 결제완료 3개 중 1개 취소 → 2, 상품준비중뿐 → 0. provider: 격리·번역 실패 스냅샷도 `marketOrders` 에 있다. Medusa 는 `marketOrders`·`caughtUp` 키가 없다
- [ ] **Step 2: 구현 → 통과** — `npx jest order-collection`. 기존 해시 스펙이 그대로 통과해야 한다
- [ ] **Step 3: 커밋** — `[channel-adapter] 수집기가 아직 core 에 없는 마켓 주문 수량을 낸다 (#1246)`

### Task 3: 기록과 수집 주기 연결

**Files:**
- Create: `services/market-stock/market-order-tracker.ts`·`.spec.ts`
- Modify: `order-poller.orchestrator.ts`, `sync-status.service.ts`, `adapter.module.ts`, 오케스트레이터를 만드는 스펙들

**Produces:**

```ts
class MarketOrderTracker {
  observe(channel: SalesChannel, orders: readonly MarketOrder[]): Promise<void>;
  requestResend(channel: SalesChannel, orders: readonly MarketOrder[], changedOrderIds: ReadonlySet<string>): Promise<void>;
  /** core 에 판매주문이 생긴 주문의 줄을 지운다. 조회 실패는 던진다 */
  settleKnown(channel: SalesChannel): Promise<void>;
}
```

`observe` 규칙 (주문마다):

| 뺄 수량 | `wms_order_mappings` | 이미 남긴 줄 | 하는 일 |
|---|---|---|---|
| 있음 | 없음 | 상관없음 | 줄을 바꿔 쓴다. 처음이면 그 상품들에 «다시 보낼 표시» |
| 있음 | 있음 | 있음 | 줄을 바꿔 쓴다(core 가 아직 모를 수 있다) |
| 있음 | 있음 | 없음 | 아무 일도 하지 않는다 — 이미 core 에 들어간 주문이다 |
| 없음 | — | 있음 | 줄을 지우고 «다시 보낼 표시» |
| 없음 | 없음 | 없음 | 처음 본 것이면 그 상품들에 «다시 보낼 표시» — 우리가 보기 전에 취소돼 마켓이 재고를 되돌렸다 |

**주기 연결** (`runChannelCycle`):
1. `fetchOrders` 직후, 항목을 처리하기 **전에** `observe`. 매핑은 항목 처리에서 생기므로 순서가 바뀌면 새 주문이 «이미 들어간 주문»으로 보인다.
2. 항목 처리에서 `emitted > 0` 인 주문을 모아 끝에서 `requestResend`.
3. `recordSyncStart` 는 `caught_up_at` 을 비운다. `recordSyncComplete` 는 `caughtUp: true` 일 때만 지금으로 채운다. 항목이 전부 실패한 주기(`processingFailed > 0 && itemsHandled === 0`)는 `false` 다.

`observe`·`requestResend` 가 던지면 주기가 실패로 끝난다. 기록 없이 수집만 앞서가면 팔린 수량을 빼지 못한다.

- [ ] **Step 1: 실패하는 테스트** — 위 규칙 표 다섯 줄. 오케스트레이터: 격리된 주문의 줄이 남는다 / 새 주문을 수집한 주기에 줄이 남고 매핑도 생긴다 / 조회가 실패한 주기 뒤 `caught_up_at` 은 비어 있다 / 전부 실패한 주기도 비어 있다 / Medusa 주기는 추적기를 부르지 않는다. `settleKnown`: core 가 아는 주문만 지우고, 조회가 던지면 아무것도 지우지 않는다
- [ ] **Step 2: 구현 → 통과** — `npx jest order-collection market-stock sync-status`
- [ ] **Step 3: 커밋** — `[channel-adapter] 수집 주기마다 core 에 없는 마켓 주문을 기록한다 (#1246)`

### Task 4: 보낼 것을 정하는 크론

**Files:**
- Create: `services/market-stock/market-stock.plan.ts`·`.spec.ts`, `market-stock.manager.ts`·`.spec.ts`, `market-stock.job.ts`, `services/clients/market-quantity.client.ts`·`.spec.ts`
- Modify: `adapter.module.ts`, `config/env.validation.ts`, `deployments/lcnine/services/infra/services.ts`(`MARKET_STOCK_OBSERVE_CHANNELS: ''`)

**Produces:**

```ts
// market-stock.plan.ts
export type SendCause = 'zero' | 'changed' | 'resend';
export type PlannedSend = { channelItemId: string; quantity: number; cause: SendCause };
export function planMarketStock(input: {
  targets: readonly { channelItemId: string; quantity: number | null }[];
  items: ReadonlyMap<string, Pick<MarketStockItem, 'lastSentQuantity' | 'lastSentAt' | 'resendRequestedAt' | 'nextAttemptAt'>>;
  caughtUp: boolean;
  now: Date;
}): PlannedSend[];

// market-quantity.client.ts — POST /internal/channel-listings/market-quantities, 30초
fetch(channelCode: SalesChannel, pendingItems: PendingItem[]): Promise<{ channelItemId: string; variantId: string; quantity: number | null; reason: string }[]>;
```

**`planMarketStock`:** `null` 은 건너뛴다 → `nextAttemptAt` 이 미래면 건너뛴다 → 마지막으로 보낸 값과 같고, 다시 보낼 표시가 없고, 보낸 지 24시간이 안 됐으면 건너뛴다 → 0 이 아닌데 `caughtUp` 이 아니면 건너뛴다. 순서는 `zero`(값이 바뀌었거나 표시가 있는 0) → `changed` → `resend`, 같은 갈래에서는 오래전에 보낸 것(보낸 적 없음이 먼저).

**매니저 한 회차:** 모든 마켓 채널의 `settleKnown` → `allUnsettled` → core 조회 → `sync_statuses.caught_up_at` 확인 → `planMarketStock` → `savePlan` 과 요약 로그(대상·0·변경·다시·기다림 건수, 1시간 넘게 core 에 없는 주문 수).

**크론:** `@CronOnce('* * * * *', { name: 'market-stock' })`. 스위치가 비면 바로 끝난다. 판매채널이 꺼져 있으면 그 채널을 건너뛴다. 앞 회차가 돌고 있으면 건너뛴다. 한 채널의 실패가 다른 채널을 막지 않는다.

- [ ] **Step 1: 규칙의 실패하는 테스트**

| 이름 | 기대 |
|---|---|
| 재고 5 → 보낸 적 없음, 따라잡음 | `changed` 5 |
| 같은 값, 표시 없음, 1시간 전에 보냄 | 없음 |
| 따라잡기 전: 0 과 5 | 0 만 |
| 같은 0 인데 취소가 들어와 표시가 있음, 따라잡기 전 | `zero` 0 |
| 같은 5, 25시간 전에 보냄 | `resend` 5 |
| `null` | 없음 |
| 다음 시도 시각이 미래 | 없음 |
| 섞인 목록 | `zero` → `changed` → `resend` 순 |

- [ ] **Step 2: 매니저·클라이언트·크론의 실패하는 테스트** — core 조회가 던지면 `savePlan` 을 부르지 않는다 / 쿠팡의 줄도 네이버 요청에 실린다 / 스위치가 비면 core 를 부르지 않는다 / 응답 모양이 틀리면 던진다 / 네이버·쿠팡 상품 클라이언트가 주입되지 않는다
- [ ] **Step 3: 구현 → 통과** — `npx jest market-stock market-quantity env.validation`
- [ ] **Step 4: 전체 확인** — `npm run type-check`, `npx jest apps/channel-adapter libs/cron-once scripts`, `nest build channel-adapter`
- [ ] **Step 5: 커밋** — `[channel-adapter] 마켓에 보낼 재고 수량을 매분 정해 기록한다 (#1246)`

## 배포

`migrate → channel-adapter`. core(PR 1)가 먼저 떠 있어야 한다. 스위치가 비어 있어 라이브 동작은 바뀌지 않는다.
