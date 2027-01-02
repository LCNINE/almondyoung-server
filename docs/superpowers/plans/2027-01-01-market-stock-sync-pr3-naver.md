# 마켓에 보낼 재고 수량 — PR 3 (네이버 전송) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PR 2 가 정한 수량을 네이버에 실제로 보낸다. 스위치는 꺼 둔 채로 머지한다.

**Architecture:** 1분 크론이 보낼 것을 정하면(PR 2) 네이버 몫을 원상품별로 묶어 하나씩 보낸다. 원상품마다 조회로 옵션 재고인지 상품 재고인지 정하고, 쓰기 직전에 수집이 아직 «따라잡은» 상태인지 다시 본다. 회차 전체는 DB 잠금 하나 안에서 돈다.

**Tech Stack:** NestJS, Drizzle, `@CronOnce`, zod, jest

**Spec:** `docs/superpowers/specs/2026-12-31-market-stock-sync-design.md` §3, §5.3~§5.6, §6, §8

## Global Constraints

- 요청 본문에 판매가·할인·옵션가·`useStockManagement` 를 싣지 않는다. `usable` 은 조회한 값을 그대로 싣는다.
- `act` 가 아니면 네이버 상품 API 를 한 번도 부르지 않는다. 조회도 하지 않는다.
- 0 이 아닌 값은 따라잡은 상태에서만 보낸다. 0 은 언제든 보낸다.
- 판매자가 멈춘 상품의 판매 상태는 바꾸지 않는다. `OUTOFSTOCK` 만 `SALE` 로 되돌린다.
- 마이그레이션 없음(칸은 PR 2 가 만들었다). Medusa 수집, 변경 해시, 이벤트 payload 는 그대로다.
- 새 스위치 `MARKET_STOCK_ACT_CHANNELS`(쉼표 목록, 기본 비어 있음). 배포 설정에도 빈 값으로 넣는다.
- channel-adapter 의 DB 스펙은 CI 가 돌리지 않는다. 저장소 스펙은 로컬에서 돌리고 결과를 PR 에 적는다.
- 워크트리 이름에 `market-stock` 이 있다. jest 패턴은 `src/services/market-stock` 으로 적는다.

## 설계와 달라지는 곳

| 설계 | 이 PR | 이유 |
|---|---|---|
| §3·§8 «수량만 늘려도 품절이 풀리는지는 답이 없다» | 품절이던 상품만 보낸 뒤 다시 조회하고, 그래도 품절이면 `change-status` | 공식 답변이 둘 있다. #3303·#1758 은 «자동으로 풀린다», #3902 는 «`change-status` 를 쓰라». 어느 쪽이든 맞게 된다 |
| §5.4 «채널 상품 id 가 채널상품번호와 같다» | 상품 목록 조회(`POST /v1/products/search`)로 확인 | 원상품 조회 응답에 채널상품번호가 있다는 공식 근거를 못 찾았다. 목록 조회에는 있다(#3144 의 실제 응답) |
| §5.4 표준형 옵션 → 옵션 재고 | `useStockManagement: true` 일 때만. 아니면 보내지 않고 이유를 남긴다 | 꺼져 있으면 옵션별 재고를 쓰지 않는다(#612). 켜는 것은 상품 설정 변경이다 |
| §5.5 «연달아 3번 실패하면 미룬다» = 쿠팡 | 네이버도 | 네이버 전체가 막히면 모든 상품의 재시도 간격이 1시간까지 늘어, 풀린 뒤에도 품절이 늦게 간다 |
| §3 «여러 상품을 한 번에» | 상품 하나씩 | 상품마다 조회가 먼저라 빨라지지 않고, 묶음 안 하나가 틀리면 100개가 실패한다 |

직접입력형 옵션만 있는 상품은 상품 재고로 보낸다(§3 표대로 — 재고가 하나뿐이다). 단독형 옵션이 있으면 보내지 않는다.

## Review Focus

- 쓰기 응답을 못 받음(시간 초과·프로세스 종료) → 네이버 값이 무엇인지 모른다. 보낼 값이 «마지막으로 보낸 값»으로 돌아와도 다시 보낸다 (Task 4·5)
- 보내는 도중 수집이 시작됨 → 남은 0 아닌 값을 멈추고 0 은 계속 보낸다 (Task 5)
- 보내는 도중 그 상품의 취소가 수집됨 → 성공 기록이 새 «다시 보낼 표시»를 지우지 않는다 (Task 4)
- 지워진 옵션 번호로 된 리스팅인데 지금은 옵션 없는 상품 → 상품 전체 수량을 바꾸지 않는다 (Task 3)
- 네이버 전체 장애 → 한 회차에 상품 3개까지만 실패로 남고, 풀리면 나머지가 바로 나간다 (Task 5)

---

### Task 1: 못 읽은 주문이 있을 때 «따라잡음» 판정

사용자 결정(2027-01-01): 주문 내용을 **2건 이상** 못 읽었고 처리된 주문이 0건일 때만 «따라잡지 않음»으로 본다. 못 읽은 한 건 몫의 초과 판매는 받아들인다.

«못 읽음»은 `processingFailures` 중 `stage: 'fetch'` 다. 번역·적재에 실패한 주문은 내용을 읽었으므로 추적기가 수량을 이미 남겼고, 그만큼 빼고 보낸다.

**Files:** Modify `apps/channel-adapter/src/services/order-collection/order-poller.orchestrator.ts`(`allFailed` 와 `recordSyncComplete` 호출)·`.spec.ts`

- [ ] **Step 1: 실패하는 테스트** — `모든 주문의 처리에 실패한 주기는 따라잡지 않은 것이다` 를 지우고 아래로 바꾼다. 모두 source 는 `caughtUp: true` 를 낸다.

| 이름 | 못 읽음 | 읽은 주문 | `caughtUp()` |
|---|---|---|---|
| 못 읽은 주문 하나 때문에 채널 전체의 재고 전송을 멈추지 않는다 | 1 | 없음 | `true` |
| 여러 주문을 못 읽고 하나도 처리하지 못했으면 따라잡지 않은 것이다 | 2 | 없음 | `false` |
| 못 읽은 주문이 있어도 처리된 주문이 있으면 따라잡은 것이다 | 2 | 1건 성공 | `true` |
| 적재에 실패한 주문은 수량을 남겼으므로 따라잡은 것이다 | 0 | 2건 적재 실패 | `true`, `store.lines` 에 두 주문 |

- [ ] **Step 2: 실패 확인 → 구현 → 통과** — «전부 처리에 실패했다» error 로그의 조건(`allFailed`)은 그대로 두고 `caughtUp` 판정만 가른다. `npx jest order-poller.orchestrator`
- [ ] **Step 3: 커밋** — `[channel-adapter] 못 읽은 주문 한 건이 마켓 재고 전송 전체를 멈추지 않게 한다 (#1246)`

### Task 2: 네이버 상품 클라이언트를 새로 쓰고 옛 재고 경로를 지운다

**Files:**
- Modify: `adapters/naver/clients/naver-base.client.ts`, `naver-product.client.ts`, `zods/naver/naver.product.zod.ts`, `adapters/naver/naver-smartstore.adapter.ts`, `types.ts`, `adapters/coupang/coupang.adapter.ts`(주석), `NaverSmartstoreAdapter` 를 만드는 스펙 둘
- Create: `adapters/naver/clients/naver-product.client.spec.ts`(`naver-order.client.spec.ts` 의 준비 코드 모양)

**Produces:**

```ts
// naver-base.client.ts
type NaverMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';
interface NaverRequestOptions { version?: 'v2' }  // 주소 끝의 /v1 을 /v2 로. mock 주소엔 버전이 없어 그대로다
// READ_ONLY_POST_PATHS 에 '/products/search' 추가 (조회다)

// naver.product.zod.ts — looseObject. 의존하는 칸이 없으면 throw
type NaverStockOption = { id: number; usable: boolean };
type NaverOriginProduct = {
  statusType: SaleStatusType;
  stockQuantity: number;
  detailAttribute: { optionInfo?: {
    optionSimple?: unknown[] | null; optionCustom?: unknown[] | null;
    optionCombinations?: NaverStockOption[] | null; optionStandards?: NaverStockOption[] | null;
    useStockManagement?: boolean | null;
  } | null };
};
type NaverOptionStock = { id: number; stockQuantity: number; usable: boolean };

class NaverProductClient {
  getOriginProduct(originProductNo: string): Promise<NaverOriginProduct>;
  isChannelProductOf(channelProductNo: string, originProductNo: string): Promise<boolean>;
  updateOptionStock(originProductNo: string, options: { optionCombinations?: NaverOptionStock[]; optionStandards?: NaverOptionStock[] }): Promise<void>;
  updateProductStock(originProductNo: string, stockQuantity: number): Promise<void>;
  reopenSale(originProductNo: string, stockQuantity: number): Promise<void>;
}
```

| 메서드 | 요청 |
|---|---|
| `getOriginProduct` | `GET /external/v2/products/origin-products/{no}` → 응답의 `originProduct` |
| `isChannelProductOf` | `POST /external/v1/products/search` `{ searchKeywordType: 'CHANNEL_PRODUCT_NO', channelProductNos: [n], page: 1, size: 50, orderType: 'NO' }` (#3880 에서 200 을 받은 모양) → `contents[].channelProducts[]` 에 두 번호가 함께 있는 줄이 있으면 `true` |
| `updateOptionStock` | `PUT …/origin-products/{no}/option-stock` `{ optionInfo: { optionCombinations \| optionStandards } }` — 빈 배열은 키를 뺀다 |
| `updateProductStock` | `PATCH …/origin-products/multi-update` `{ multiProductUpdateRequestVos: [{ originProductNo: n, multiUpdateTypes: ['STOCK'], stockQuantity }] }` |
| `reopenSale` | `PUT …/origin-products/{no}/change-status` `{ statusType: 'SALE', stockQuantity }` — 품절이 아닐 때 수량을 실으면 네이버가 거절한다(#509·#2156) |

지우는 것: `syncToChannel` 의 `inventory` 갈래, `transformToNaverSaleStatusBody`·`transformToNaverOptionStockBody`, `InternalInventoryData`·`InventorySyncPayload`, 어댑터의 `NaverProductClient` 주입, 옛 요청 스키마(`ChangeSaleStatusBody`·`UpdateOptionStockBody`).

- [ ] **Step 1: 실패하는 테스트** — 표의 다섯 요청이 메서드·주소·본문까지 정확히 같다(`toEqual`) / 목록 조회에서 원상품번호가 다르면 `false`, 결과가 비면 `false` / 옵션에 `usable` 이 없으면 throw(짐작해서 `true` 로 보내지 않는다) / `NAVER_READ_ONLY=true` 면 조회 둘은 나가고 쓰기 셋은 요청 전에 throw
- [ ] **Step 2: 실패 확인 → 구현 → 통과** — `npx jest adapters/naver shipment-dispatch-translations external-order-line-identity`
- [ ] **Step 3: `npm run type-check`** 에러 0 → **커밋** — `[channel-adapter] 네이버 재고 API 를 재고만 바꾸게 다시 쓰고 옛 경로를 지운다 (#1246)`

### Task 3: 옵션 재고인지 상품 재고인지 정하고 쓴다

**Files:** Create `services/market-stock/naver-stock.target.ts`·`.spec.ts`, `naver-stock.writer.ts`·`.spec.ts`

**Consumes:** Task 2 의 `NaverProductClient`, `NaverOriginProduct`

**Produces:**

```ts
// naver-stock.target.ts — 순수 함수
export type NaverStockTarget =
  | { kind: 'combination' | 'standard'; id: number; usable: boolean }
  | { kind: 'product' }                        // 채널상품번호가 맞는지는 writer 가 확인한다
  | { kind: 'unsupported'; reason: string };
export function resolveNaverStockTarget(product: NaverOriginProduct, channelItemId: string): NaverStockTarget;

// naver-stock.writer.ts — 네이버만 부른다. DB 를 모른다(Task 6 의 스크립트도 쓴다)
export type StockSend = { channelItemId: string; quantity: number };
export type PreparedNaverWrite = {
  originProductNo: string;
  wasOutOfStock: boolean;
  sends: (StockSend & { target: Exclude<NaverStockTarget, { kind: 'unsupported' }> })[];
};
class NaverStockWriter {
  prepare(originProductNo: string, sends: readonly StockSend[]): Promise<{ write: PreparedNaverWrite; unsupported: { channelItemId: string; reason: string }[] }>;
  write(write: PreparedNaverWrite): Promise<void>;   // sends 가 비면 아무것도 부르지 않는다
}
```

| 원상품 | 채널 상품 id | 결과 |
|---|---|---|
| 조합형 | 옵션 목록에 있음 | `combination`, 조회한 `usable` |
| 표준형, `useStockManagement: true` | 있음 | `standard`, 조회한 `usable` |
| 표준형, `false`·없음 | 있음 | `unsupported` «표준형 옵션의 재고 관리가 꺼져 있다» |
| 조합형·표준형 | 없음 | `unsupported` «이 상품에 없는 옵션이다» |
| 단독형이 하나라도 있음 | 무엇이든 | `unsupported` «단독형 옵션은 옵션별 재고가 없다» |
| 옵션 없음, 직접입력형만 | 무엇이든 | `product` → `isChannelProductOf` 가 `false` 면 `unsupported` «채널상품번호가 아니다» |

`write`: 옵션은 한 요청에 묶는다. 상품 재고면 `updateProductStock`(같은 상품의 채널상품이 둘이면 작은 수량). `wasOutOfStock` 이고 보낸 값 중 0 이 아닌 것이 있으면 다시 조회해, 아직 `OUTOFSTOCK` 이고 `stockQuantity > 0` 일 때만 그 수량으로 `reopenSale`.

- [ ] **Step 1: 실패하는 테스트** — 위 표 여섯 줄. writer: 숨긴 옵션(`usable: false`)은 `false` 로 나간다 / 옵션 둘은 요청 하나 / 품절 → 5 를 보낸 뒤 `SALE` 로 바뀌어 있으면 `reopenSale` 0회, 아직 품절이면 1회(다시 조회한 수량으로) / 판매 중이던 상품은 다시 조회하지 않는다 / `SUSPENSION` 은 재고만 보내고 `reopenSale` 0회 / 0 만 보내면 다시 조회하지 않는다 / 지워진 옵션 번호 + 지금은 옵션 없는 상품 → `unsupported`, 쓰기 0회
- [ ] **Step 2: 실패 확인 → 구현 → 통과** — `npx jest src/services/market-stock/naver-stock`
- [ ] **Step 3: 커밋** — `[channel-adapter] 네이버 상품마다 옵션 재고인지 상품 재고인지 정해 보낸다 (#1246)`

### Task 4: 보낸 기록과 회차 잠금

**Files:**
- Modify: `services/market-stock/market-stock.repository.ts`·`.integration.spec.ts`, `services/order-collection/channel-cycle-lock.ts`
- Create: `services/cycle-lock.ts`(지금 `startWithChannelCycleLock` 의 본문과 `StartedChannelCycle` 을 옮기고 이름공간·키를 인자로 받는다)

**Produces:**

```ts
// cycle-lock.ts — startWithChannelCycleLock 은 이것을 716_001 로 부르는 얇은 껍데기로 남는다
export function startWithCycleLock(dbService: DbService<typeof channelAdapterSchema>, lock: { namespace: number; key: string }, work: () => Promise<void>): Promise<StartedChannelCycle | null>;
export const MARKET_STOCK_LOCK = { namespace: 716_002, key: 'market-stock' };

// MarketStockRepository
markSent(channel: SalesChannel, sends: readonly { channelItemId: string; quantity: number }[], times: { readAt: Date; sentAt: Date }): Promise<void>;
markFailed(channel: SalesChannel, failures: readonly { channelItemId: string; error: string; failureCount: number; nextAttemptAt: Date }[]): Promise<void>;
```

| 메서드 | 바꾸는 칸 |
|---|---|
| `markSent` | `last_sent_*` 를 채우고 실패 칸 셋을 비운다. `resend_requested_at` 은 `readAt` **이하일 때만** 비운다 |
| `markFailed` | `failure_count`·`last_error`·`next_attempt_at` 만. `last_sent_*` 와 표시는 그대로 |
| `requestResend`(고침) | 기존 표시와 새 시각 중 **늦은 쪽**을 남긴다. 전송 직전 표시(옛 시각)가 수집기의 새 표시를 덮지 않게 |
| `rememberParents`(고침) | 원상품번호가 바뀌면 실패 칸 셋도 비운다. «원상품번호 모름»으로 미뤄 둔 상품이 첫 주문 뒤 바로 나간다 |

raw `sql` 에 `Date` 를 그대로 넣으면 postgres.js 가 던진다. `gt(칸, 값)` 이나 `excluded.*` 를 쓴다. 여러 행은 지금처럼 상품 id 순으로 쓴다(`batchesOf`).

- [ ] **Step 1: 실패하는 DB 테스트** — `markSent` 뒤 옛 표시는 비고 `readAt` 뒤의 표시는 남는다 / `requestResend` 를 옛 시각으로 다시 불러도 새 표시가 남는다 / `markFailed` 는 `last_sent_quantity` 와 표시를 지우지 않는다 / `markFailed` 뒤 `markSent` 면 실패 칸이 빈다 / 원상품번호를 새로 배우면 `next_attempt_at` 이 비고, 같은 번호면 그대로다 / 두 커넥션 풀이 같은 `MARKET_STOCK_LOCK` 을 잡으면 하나는 `null`
- [ ] **Step 2: 실패 확인 → 구현 → 통과** — 마이그까지 끝낸 임시 DB 에서 `DATABASE_URL=… npx jest --runInBand src/services/market-stock/market-stock.repository.integration channel-cycle-lock.integration`. 기존 수집 잠금 스펙이 그대로 통과해야 한다
- [ ] **Step 3: 커밋** — `[channel-adapter] 마켓에 보낸 기록과 회차 잠금을 만든다 (#1246)`

### Task 5: 보내는 회차와 스위치

**Files:**
- Create: `services/market-stock/naver-stock.sender.ts`·`.spec.ts`
- Modify: `market-channels.ts`, `market-stock.job.ts`, `market-stock.manager.ts` 와 각 스펙, `adapter.module.ts`, `config/env.validation.ts`·`.spec.ts`, `services/channel-capabilities.ts`, `deployments/lcnine/services/infra/services.ts`

**Consumes:** Task 3 `NaverStockWriter`, Task 4 `markSent`·`markFailed`·`requestResend`·`startWithCycleLock`

**Produces:**

```ts
// market-channels.ts
export type MarketStockMode = 'observe' | 'act';
/** 두 목록에 다 있으면 act. 전송이 없는 채널(지금은 쿠팡)을 act 에 적으면 던진다 → 기동 거부 */
export function marketStockModes(observe: string | undefined, act: string | undefined): Map<MarketChannel, MarketStockMode>;

// market-stock.manager.ts
run(channels: readonly { channel: MarketChannel; mode: MarketStockMode }[]): Promise<void>;

// naver-stock.sender.ts
export function retryDelayMs(failureCount: number): number;   // 1분에서 두 배씩, 최대 1시간
class NaverStockSender {
  send(input: {
    plan: readonly PlannedSend[];
    items: ReadonlyMap<string, MarketStockItem>;
    readAt: Date;                        // items 를 읽기 직전
    deadline: Date;                      // 회차 시작 + 45초
    canRaise: () => Promise<boolean>;    // 회차 시작 때와 같은 «따라잡음»이 아직 유효한가
  }): Promise<{ sent: number; failed: number; deferred: number }>;
}
```

**`send` 순서** — 계획 순서대로 원상품을 묶고(첫 줄의 자리가 묶음의 자리), 묶음마다:

1. 원상품번호를 모르는 상품은 부르지 않고 `markFailed`(«원상품번호를 모른다 — 첫 주문이 오면 배운다»)
2. `deadline` 이 지났거나 네이버 호출이 연달아 3번 실패했으면 남은 묶음은 `deferred`. 아무것도 쓰지 않는다
3. `prepare` — 던지면 묶음 전부 `markFailed`. `unsupported` 는 그 상품만 `markFailed`(호출 실패로 세지 않는다)
4. 0 이 아닌 값이 있으면 `canRaise()`. `false` 면 그 값들만 `deferred`, 0 은 계속
5. `requestResend(ids, readAt)` → `write` → `markSent`. 5번 앞에서 표시를 달아 두므로 응답을 못 받거나 프로세스가 죽어도 다음 회차가 다시 보낸다
6. `write` 가 던지면 묶음 전부 `markFailed`, `warn` 로그에 원상품번호와 이유

**회차:** 크론은 스위치가 비면 바로 끝난다. 아니면 `startWithCycleLock(MARKET_STOCK_LOCK)` 안에서 돌고, 못 잡으면 `warn` 하나 남기고 끝난다(프로세스 안 `running` 플래그는 잠금이 대신하므로 지운다). 매니저는 `savePlan` 까지 두 모드가 같고, `act` 일 때만 `send` 를 부른다. 요약 로그는 «관찰/전송»을 가르고 보냄·실패·미룸 수를 더한다.

능력 표: 네이버 `inventory` → `{ kind: 'adapter', adapter: 'naver_smartstore' }`, 옛 주석 삭제. 쿠팡은 PR 4 까지 `manual`.

- [ ] **Step 1: sender 의 실패하는 테스트** (writer·저장소는 가짜)

| 이름 | 기대 |
|---|---|
| 같은 원상품의 옵션 셋 | `write` 1회, `markSent` 에 셋 |
| 한 상품이 실패해도 다음 상품을 보낸다 | 실패 1, 보냄 1 |
| 묶음이 거절되면 그 묶음 전부가 실패로 남는다 | `failure_count` +1, 다음 시도 1분 뒤 |
| 7번째 실패 | 다음 시도 1시간 뒤 |
| 쓰기보다 먼저 다시 보낼 표시를 단다 | 호출 순서 `requestResend` → `write` → `markSent`, 던지면 `markSent` 0회 |
| 도중에 수집이 시작되면 0 만 보낸다 | 같은 묶음의 0 은 나가고 5 는 `deferred` |
| 네이버가 연달아 3번 실패 | `prepare` 3회에서 멈추고 나머지는 `markFailed` 없이 `deferred` |
| 지원하지 않는 옵션 셋이 앞에 있어도 | 네 번째 상품을 보낸다 |
| 45초가 지남 | 남은 묶음은 `deferred` |
| 원상품번호 모름 | 네이버 호출 0, 이유가 남는다 |

- [ ] **Step 2: 매니저·크론·스위치의 실패하는 테스트** — `observe` 는 `send` 0회 / `act` 는 `savePlan` 뒤 `send` 1회 / 설계 §4 의 예: 네이버가 5개를 판 뒤 수집 전이면 «4» 가 `send` 에 들어가지 않고, 수집 뒤에는 core 가 준 새 값이 들어간다 / 잠금을 못 잡으면 매니저 0회 / 두 목록에 네이버가 있으면 `act` / `MARKET_STOCK_ACT_CHANNELS=coupang` 이면 기동 거부 / 판매채널이 꺼져 있으면 `act` 여도 0회
- [ ] **Step 3: 실패 확인 → 구현 → 통과** — `npx jest src/services/market-stock env.validation channel-capabilities`
- [ ] **Step 4: 배포 설정** — `MARKET_STOCK_ACT_CHANNELS: ''` 와 한 줄 주석
- [ ] **Step 5: 커밋** — `[channel-adapter] 네이버에 재고 수량을 보낸다 — 스위치는 꺼 둔다 (#1246)`

### Task 6: 상품 하나로 해 보는 점검 스크립트, 문서

설계 §8 의 «상품 하나로 옵션가·판매가·할인이 그대로인지»를 확인하려면 우리 코드로 상품 하나만 보내 볼 방법이 있어야 한다. `act` 를 켜면 연결된 상품 전부가 나간다.

**Files:**
- Create: `scripts/ops/naver-rehearsal/stock.ts`, `product-diff.ts`·`.spec.ts`
- Modify: `scripts/ops/naver-rehearsal/README.md`, 설계 문서, `apps/channel-adapter/CLAUDE.md` §3-5c

```bash
npx tsx scripts/ops/naver-rehearsal/stock.ts --origin=<원상품번호> --item=<옵션 ID 또는 채널상품번호> --quantity=<수량> [--send]
```

- `--send` 가 없으면 `NAVER_READ_ONLY=true` 로 조회만 하고, 어느 재고로 보낼지(옵션/상품/못 보냄과 이유)와 지금 수량·판매 상태를 찍는다
- `--send` 면 `NaverStockWriter` 로 보내고 다시 조회해, 바뀐 칸의 경로와 앞뒤 값을 찍는다. 수량과 판매 상태 말고 바뀐 칸이 있으면 종료 코드 1

```ts
// product-diff.ts
export function changedPaths(before: unknown, after: unknown): { path: string; before: unknown; after: unknown }[];
```

- [ ] **Step 1: 실패하는 테스트** — 옵션 재고만 바뀌면 `detailAttribute.optionInfo.optionCombinations[0].stockQuantity` 한 줄 / 옵션가가 0 이 되거나 할인이 사라지면 그 경로가 나온다 / 같으면 빈 배열
- [ ] **Step 2: 구현 → 통과** — `npx jest scripts/ops/naver-rehearsal`. 실제 네이버에는 부르지 않는다
- [ ] **Step 3: 설계 문서** — §3 품절 해제 줄(#3303·#1758 추가), §5 «모든 주문의 처리에 실패해도»를 Task 1 규칙으로, §5.4·§5.5 를 «설계와 달라지는 곳»대로, §6 의 PR 3 항목 둘 정리, §8 에 «목록 조회로 채널상품번호가 확인되는지» 추가와 스크립트 이름
- [ ] **Step 4: CLAUDE.md §3-5c** — 두 스위치, 회차 잠금, «쓰기 전에 다시 보낼 표시» 규칙. README 에 상품 API 그룹 권한과 스크립트 사용법
- [ ] **Step 5: 전체 확인** — `npm run type-check`, `npx jest --maxWorkers=2 apps/channel-adapter libs/cron-once scripts`, `npx nest build channel-adapter`. `MARKET_STOCK_ACT_CHANNELS=naver` 로 앱 모듈이 뜨는지 확인(판매채널이 꺼져 있어 호출은 없다)
- [ ] **Step 6: 커밋** — `[channel-adapter] 네이버 재고를 상품 하나로 점검하는 스크립트와 문서 (#1246)`

## 배포

channel-adapter 만, 마이그레이션 없음. PR 1(core) → PR 2 의 마이그 → channel-adapter 순서는 그대로 지켜야 한다. 스위치가 비어 있어 라이브 동작은 바뀌지 않는다. 다만 Task 1 의 «따라잡음» 판정은 스위치와 상관없이 바뀌고, 지금 그 값을 쓰는 곳은 이 기능뿐이다.

켜는 순서(사람): 상품 API 그룹 추가 → 스크립트로 옵션 상품·옵션 없는 상품 하나씩 0 → 원래 수량 → `observe` 하루 → `act`.
