# 마켓에 보낼 재고 수량 — PR 1 (core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 채널을 주면 그 채널의 리스팅마다 «마켓에 보낼 수량»을 돌려주는 내부 라우트를 만든다.

**Architecture:** 기존 판매가능수량 계산(`getByVariantIds`)을 그대로 쓰되, 이미 팔렸지만 예약되지 않은 수량을 SKU 단위로 먼저 뺀다. 결과를 마켓 규칙(순수 함수 하나)으로 바꾼다. 아무것도 쓰지 않고, 부르는 곳은 PR 2 에서 생긴다.

**Tech Stack:** NestJS, Drizzle, jest(실 Postgres 스펙)

**Spec:** `docs/superpowers/specs/2026-12-31-market-stock-sync-design.md` §5.1·§5.2

## Global Constraints

- 마이그레이션·이벤트 변경 없음. 기존 투영 테이블과 `ProductSellableQuantityChanged` 값은 바뀌지 않는다.
- 많아야 `9_999`. «보내지 않음»은 `null` 이다. `0` 과 섞지 않는다.
- 라우트는 `@InternalOnly()`. 트랜잭션은 `dbService.run` 과 `tx?` 전달을 쓴다. `any`·`as` 금지.
- **재고와 수요는 한 스냅샷(`repeatable read`)에서 읽는다.** 따로 읽으면 그 사이 풀린 예약이 어느 쪽에서도 빠지지 않아 수량이 부푼다.

## Review Focus

- 같은 SKU 를 세트와 낱개가 함께 쓴다 → 한쪽 주문이 양쪽 수량을 줄인다 (Task 2)
- 예약이 일부만 된 주문 → 예약된 만큼은 다시 빼지 않는다 (Task 1)
- 출고가 끝났거나 취소된 주문 → 빼지 않는다 (Task 1)
- 재고보다 팔린 수량이 많다 → 음수가 아니라 0 (Task 2)
- 매핑 없는 마켓 상품이 `pendingItems` 에 섞여 온다 → 오류 없이 무시 (Task 2)

---

### Task 1: 팔렸지만 예약되지 않은 수량을 SKU 별로 읽기

**Files:**
- Create: `apps/core/src/modules/sales-order/line-quantities/unheld-demand.reader.ts`
- Modify: `apps/core/src/modules/sales-order/line-reservation-state/line-reservation-state.reader.ts` (끝난 상태 목록을 상수로 함께 쓴다)
- Test: `apps/core/src/modules/sales-order/line-quantities/unheld-demand.reader.integration.spec.ts`

**Interfaces:**
- Consumes: `lineSkuQuantitiesSql`, `lineDemandSql` (`line-quantities.sql.ts`)
- Produces:
  - `CLOSED_SALES_ORDER_STATUSES = ['cancelled', 'shipped', 'delivered', 'timeout'] as const`
  - `readUnheldDemandBySku(trx: DbTx, skuIds: readonly string[]): Promise<Map<string, number>>` — 양수인 SKU 만 담는다. 빈 입력이면 조회 없이 빈 Map.

**계산** (끝나지 않은 모든 채널의 주문, 줄 × SKU 마다 0 아래로 내려가지 않게 자른 뒤 SKU 로 합한다):

| 줄 | 수량 |
|---|---|
| 출고 항목이 있는 (줄, SKU) | `outstanding − reserved − forwarded` |
| 출고 항목 없음, 굳은 구성 있음(교환·추가 발송 줄 포함) | `demand × 구성 수량` |
| 출고 항목 없음, 구성 없음 | `demand × 매칭 링크 수량` (`matched` + `variant` 만) |

디지털·외주 인쇄 줄(`lineRouteOf` 가 `warehouse` 가 아닌 줄)은 세지 않는다.

주문마다 도는 `readLineQuantities` 를 반복하지 않는다. core 가 출고한 주문은 `sales_orders.status` 가 바뀌지 않아 계속 «끝나지 않음»으로 남으므로, 미출고 항목이 있는 주문만 골라 읽는다.

- [x] **Step 1: 실패하는 테스트** — `seedWorld`·`seedOrder`·`seedFo`·`seedBox`·`seedConfirmedReservation` 픽스처와 `inRollbackTx` 사용. FO 가 있는 경우에는 `sales_order_line_compositions` 에 `qtyPerUnit: 1` 을 넣는다.

| 이름 | 기대 |
|---|---|
| FO 없는 3개 주문은 매칭 링크 수량(2)을 곱해 센다 | `6` |
| 3개 주문에 1개만 예약되면 나머지만 센다 | `2` |
| 전부 예약되면 키가 없다 | `has(skuId) === false` |
| 출고 전 취소 1개는 뺀다(3개 주문, FO 없음, 링크 1) | `2` |
| `cancelled`·`shipped` 주문은 세지 않는다 | `has(skuId) === false` |
| 한 줄이 초과 예약돼도 다른 주문의 수요를 깎지 않는다(1개 주문에 예약 2, 다른 주문 3개 예약 0) | `3` |

- [x] **Step 2: 실패 확인** — `npm run test:core:integration:local -- unheld-demand` → 모듈을 찾지 못해 FAIL
- [x] **Step 3: 구현.** `readLineReservationCandidates` 의 상태 목록도 새 상수로 바꾼다.
- [x] **Step 4: 통과 확인** — `npm run test:core:integration:local -- 'unheld-demand|line-reservation-state'` → PASS
- [x] **Step 5: 커밋** — `[core] 예약되지 않은 판매 수량을 SKU 별로 읽는다 (#1246)`

### Task 2: 채널 리스팅마다 보낼 수량

**Files:**
- Create: `apps/core/src/modules/catalog/core/channels/market-quantity.ts` (규칙), `market-quantity.reader.ts` (조회)
- Modify: `apps/core/src/modules/inventory/product-sellable-quantity/services/product-sellable-quantity.service.ts` (`getByVariantIds`)
- Test: `market-quantity.spec.ts`, `market-quantity.reader.integration.spec.ts` (같은 폴더)

**Interfaces:**
- Consumes: `readUnheldDemandBySku` (Task 1)
- Produces:

```ts
// market-quantity.ts
export const MAX_MARKET_QUANTITY = 9_999;
export type MarketQuantityReason = ProductSellableQuantityReason | 'LISTING_INACTIVE';
export type MarketQuantity = { quantity: number | null; reason: MarketQuantityReason };
export function marketQuantityOf(input: {
  listingActive: boolean;
  projection: Pick<ProductSellableQuantityResult, 'reason' | 'isSellable' | 'components'>;
}): MarketQuantity;

// market-quantity.reader.ts
export type PendingMarketItem = { channelCode: string; channelItemId: string; quantity: number };
export type MarketQuantityRow = MarketQuantity & { channelItemId: string; variantId: string };
class MarketQuantityReader {
  read(channelCode: string, pendingItems: readonly PendingMarketItem[], tx?: AnyTx): Promise<MarketQuantityRow[]>;
}

// ProductSellableQuantityService — 셋째 인자 추가. 없으면 지금과 같다.
getByVariantIds(variantIds: string[], tx?: AnyTx, options?: { soldBySku?: ReadonlyMap<string, number> })
```

`soldBySku` 는 SKU 의 `availableQuantity`(판매 창고 합계)에서 빼고 0 아래로 내리지 않는다.

**규칙 순서** (`marketQuantityOf`): 리스팅 꺼짐 → 0 / `MATCHING_*` → `null` / `isSellable` 아님 → 0 / 그 밖 → 창고 재고를 세는 구성품 중 가장 작은 수량과 9,999 중 작은 값. 세는 구성품이 없으면(직배송·무한 SKU·void 매칭) 9,999. 선판매·항상 판매는 실제 재고 수량이 나간다.

**읽기**: `sales_channels.site = channelCode` 가 없으면 `NotFoundError`. `pendingItems` 는 각자의 채널 리스팅 → 매칭 링크(`matched` + `variant`)로 SKU 수량이 되고 Task 1 의 결과와 더한다. 리스팅이 없는 항목은 무시한다.

- [x] **Step 1: 규칙의 실패하는 테스트** (`market-quantity.spec.ts`)

| 입력 | 기대 `quantity` |
|---|---|
| `SELLABLE`, 재고 5 | 5 |
| `SELLABLE`, 재고 20,000 | 9,999 |
| `PRE_STOCK_SELLABLE`, 재고 0 | 0 |
| `ALWAYS_SELLABLE_ZERO_STOCK`, 재고 3 | 3 |
| `ALWAYS_SELLABLE_ZERO_STOCK`, 재고 0, `unlimitedStock` | 9,999 |
| `MANUAL_OUT_OF_STOCK`, 재고 7 | 0 |
| `NOT_ACTIVE_VERSION` | 0 |
| `MATCHING_MISSING`·`MATCHING_PENDING`·`MATCHING_IGNORED`·`MATCHING_STRATEGY_UNSUPPORTED`·`MATCHING_LINK_MISSING` | `null` |
| 리스팅 꺼짐, `SELLABLE`, 재고 5 | 0, `LISTING_INACTIVE` |

- [x] **Step 2: 실패 확인 후 규칙 구현, 통과** — `npx jest market-quantity.spec`
- [x] **Step 3: 읽기의 실패하는 테스트** (`market-quantity.reader.integration.spec.ts`). 재고는 ON_HAND 원장 행으로 만든다.

| 이름 | 기대 |
|---|---|
| 재고 5, 예약 안 된 주문 2개 | 3 |
| 재고 5, `pendingItems` 5개 (설계 §4 의 되살아나는 예) | 0 |
| 다른 채널의 `pendingItems` 도 같은 SKU 면 뺀다 | 5 − 2 = 3 |
| 재고 10, 낱개 주문 4개 예약 안 됨, 2개짜리 세트 리스팅 | 3 |
| 재고 1, `pendingItems` 3개 | 0 |
| 리스팅 없는 상품이 `pendingItems` 에 있어도 나머지 값은 그대로다 | 5 |
| 다른 채널의 리스팅은 나오지 않는다 | 행 1개 |
| 없는 채널 코드 | `NotFoundError` |

- [x] **Step 4: 실패 확인 → 구현 → 통과** — `npm run test:core:integration:local -- 'market-quantity|product-sellable-quantity|channel-variant-list'` 와 `npx jest product-sellable-quantity`
- [x] **Step 5: 커밋** — `[core] 채널 리스팅마다 마켓에 보낼 수량을 계산한다 (#1246)`

### Task 3: 내부 라우트

**Files:**
- Create: `apps/core/src/modules/catalog/core/channels/market-quantity.service.ts`, `dto/channel-listings/market-quantity.dto.ts`
- Modify: `channel-listings-internal.controller.ts`, `channels.module.ts`, `dto/channel-listings/index.ts`
- Test: `channel-listings-internal.controller.spec.ts`, `dto/channel-listings/market-quantity.dto.spec.ts`

**Interfaces:**
- Consumes: `MarketQuantityReader.read` (Task 2)
- Produces (PR 2 의 channel-adapter 가 부른다):

```text
POST /internal/channel-listings/market-quantities   200
요청 { channelCode: string, pendingItems: { channelCode: string, channelItemId: string, quantity: number }[] }
응답 { items: { channelItemId: string, variantId: string, quantity: number | null, reason: string }[] }
```

`pendingItems` 는 필수다(없으면 `[]` 를 보낸다). 빠뜨린 호출이 조용히 «뺄 것 없음»이 되지 않게 한다. `quantity` 는 1 이상의 정수.

- [x] **Step 1: 실패하는 테스트** — 컨트롤러가 본문을 그대로 넘기고 `{ items }` 로 감싼다. DTO: 정상 본문 통과, `pendingItems` 없음·`quantity` 0·1.5·빈 `channelCode` 거절.
- [x] **Step 2: 실패 확인 → 구현 → 통과** — `npx jest channel-listings-internal market-quantity`
- [x] **Step 3: 전체 게이트** — `npm run type-check`, `npx jest --maxWorkers=2`(로컬이 멈추면 CI 결과로 확인), `npm run test:core:integration:local`
- [x] **Step 4: 커밋** — `[core] 마켓에 보낼 수량을 내부 라우트로 낸다 (#1246)`

## 배포 전 확인 (사람)

- [ ] 라이브 읽기 복제본이나 터널에서 `readUnheldDemandBySku` 의 SQL 을 `EXPLAIN ANALYZE`. PR 2 가 매분 부르므로 1초를 넘으면 조건을 좁힌다.
- [ ] 전액 환불됐지만 취소하지 않은 주문도 계속 빠진다. 몇 건인지 본다.
- [ ] 끝나지 않은 채 남은 옛 주문이 있으면 그만큼 계속 빠진다. 켜기 전에 몇 건인지 본다.
