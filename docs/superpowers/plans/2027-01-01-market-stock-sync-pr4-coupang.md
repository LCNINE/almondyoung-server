# 마켓에 보낼 재고 수량 — PR 4 (쿠팡 전송) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PR 2 가 정한 수량을 쿠팡에 실제로 보낸다. 스위치는 꺼 둔 채로 머지한다.

**Architecture:** 네이버 전송의 순서·기록·재시도 부분을 두 채널이 함께 쓰는 `MarketStockSender` 로 옮기고, 채널마다 다른 것(묶는 단위, 조회, 쓰기, 오류 가르기)만 writer 로 나눈다. 쿠팡 writer 는 옵션 하나를 조회 없이 호출 하나로 보낸다. 채널은 한 회차 안에서 나란히 돈다.

**Tech Stack:** NestJS, Drizzle, `@CronOnce`, zod, jest

**Spec:** `docs/superpowers/specs/2026-12-31-market-stock-sync-design.md` §3 쿠팡 줄, §5.2~§5.6, §6, §8. 쿠팡 규칙은 `docs/superpowers/specs/2026-11-11-coupang-order-source-design.md` §2

## Global Constraints

- `act` 가 아니면 쿠팡 재고 API 를 한 번도 부르지 않는다.
- 0 이 아닌 값은 따라잡은 상태에서만 보낸다. 0 은 언제든 보낸다.
- 재고 전송이 쿠팡 주문 수집을 멈추게 하지 않는다. 쿠팡 호출은 전부 `coupangRateLimiter`(프로세스당 초당 2회) 하나를 지난다.
- 판매 중지·재개 API 는 부르지 않는다. 판매자가 멈춘 상품은 멈춘 채로 둔다.
- 네이버 전송의 동작은 바뀌지 않는다.
- 마이그레이션 없음. Medusa 수집, 변경 해시, 이벤트 payload 는 그대로다.
- `MARKET_STOCK_OBSERVE_CHANNELS`·`MARKET_STOCK_ACT_CHANNELS` 의 배포 값은 빈 문자열 그대로다.
- 워크트리 이름에 `market-stock` 이 있다. jest 패턴은 `src/services/market-stock` 으로 적는다.

## 네이버 구조를 다시 쓸 수 있는가

쓸 수 있다. `NaverStockSender` 에서 어려운 부분은 채널과 상관없다.

| 함께 쓴다 | 채널마다 다르다 | 네이버 | 쿠팡 |
|---|---|---|---|
| 쓰기 직전 `canRaise` | 묶는 단위 | 원상품 | 옵션 하나 |
| «다시 보낼 표시» → 쓰기 → 보낸 기록 | 쓰기 전 조회 | 옵션 재고인지 상품 재고인지 | 없음 |
| 실패 기록과 재시도 간격 | 채널 전체의 장애 | 응답 없음·5xx·429·401 | 여기에 403 을 더한다 |
| 45초, 장애 3번 연달아면 중단 | 상품 하나만의 거절 뒤 | 바로 다음 | 2초 쉰다 |

채널마다 sender 를 따로 두면 순서를 지키는 코드가 두 벌이 된다.

## 설계와 달라지는 곳

| 설계 | 이 PR | 이유 |
|---|---|---|
| §5.5 쿠팡은 «한 회차에 연달아 3번 실패하면» 미룬다 | 쿠팡 자체가 안 될 때만 센다. 옵션 하나만의 거절은 세지 않고, 거절 뒤 2초 쉰다 | 거절까지 세면 삭제된 옵션 몇 개가 모든 상품의 품절을 막는다(PR 3 에서 잰 것: 60개면 최대 122분). 제한기는 거절도 오류로 세어 5초에 8건이면 10분 멈추므로 쉬어서 피한다. 2초면 5초에 많아야 3건이다 |
| §6 «채널마다 시간을 따로 준다» | 두 채널을 나란히 돌린다 | 차례로 45초씩 주면 회차가 90초가 되어 다음 분을 건너뛴다. 두 마켓은 API 도 한도도 다르다 |
| (없음) | 쿠팡 호출이 멈춰 있으면 기다리지 않고 회차를 끝낸다 | 지금 `acquire()` 는 최대 10분을 기다린다. 그동안 회차 잠금을 쥐고 있어 네이버 품절까지 멈춘다 |

## 사용자 결정 (2027-01-01): 약 15분의 되살아나는 창을 받아들인다

쿠팡 주문은 결제 뒤 발주서 목록에 잡히기까지 **약 10분** 걸린다(쿠팡 FAQ, 수집 설계 §2). 그래서 수집을 막 끝냈어도 최근 10분의 판매는 모른다. 재고 5 → 쿠팡에서 3개 팔림(아직 목록에 없음) → 자사몰에서 1개 팔려 우리가 «4» 를 보냄 → 쿠팡이 4개를 더 판다. 되살아날 수 있는 창이 네이버는 최대 5분, 쿠팡은 **최대 15분**쯤이다. 늦게 보내도 이 지연은 사라지지 않는다.

마지막 몇 개가 15분 안에 팔린 상품에서만 초과 판매가 난다. 올리기 전에 쿠팡의 지금 재고를 읽어 덜 보내는 방법은 상품마다 호출이 하나 늘고 수집한 수량을 따로 저장해야 해서 하지 않는다.

## Review Focus

- 회차 도중 다른 쿠팡 호출의 오류로 제한기가 멈춤 → 회차가 바로 끝나고 남은 상품은 실패 기록 없이 미뤄진다. 네이버는 계속 나간다 (Task 1·2·3)
- 삭제된 옵션이 앞에 수십 개 → 뒤의 품절이 같은 회차나 다음 몇 회차에 나가고, 주문 수집이 멈추지 않는다 (Task 2)
- HTTP 200 인데 본문이 거절(`code: 'ERROR'`) → 보낸 것으로 기록하지 않는다 (Task 1)
- 키나 허용 IP 가 바뀌어 모든 호출이 403 → 3번에서 멈추고, 재시도 간격이 5분을 넘지 않는다 (Task 1·2)
- 목록에 없는 주문의 단건 조회가 실패하거나 아직 결제완료임 → 계속 뺀다 (Task 4)

---

### Task 1: 쿠팡 재고 호출과 오류 가르기

**Files:** `apps/channel-adapter/src/adapters/coupang/clients/` 안
- Modify: `coupang-rate-limiter.ts`·`.spec.ts`, `coupang-base.client.service.ts`·`.spec.ts`, `coupang-product.client.service.ts`, `../../../zods/coupang/coupang-product.zod.ts`
- Create: `coupang-product.client.spec.ts`(준비 코드는 `coupang-base.client.service.spec.ts` 모양)

**Produces:**

```ts
// coupang-rate-limiter.ts
/** 제한기가 멈춰 있어 호출하지 않았다. */
export class CoupangPausedError extends Error { constructor(readonly resumeAt: Date) }
acquire(options?: { waitWhilePaused?: boolean }): Promise<void>;   // 기본 true — 지금 동작 그대로

// coupang-base.client.service.ts
send(method, path, { query, body, waitWhilePaused })               // acquire 로 넘긴다
/** 쿠팡 전체가 안 되는 실패인가 — 상태 코드 없음, 5xx, 429, 401, 403. */
export function isCoupangUnavailable(error: unknown): boolean;

// coupang-product.client.service.ts
updateStock(vendorItemId: string, quantity: number): Promise<void>;
getStock(vendorItemId: string): Promise<CoupangVendorItemStock>;    // Task 5 의 스크립트만 쓴다

// coupang-product.zod.ts
type CoupangVendorItemStock = { amountInStock: number; salePrice: number; onSale: boolean };
```

| 메서드 | 요청 |
|---|---|
| `updateStock` | `PUT /v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/{id}/quantities/{수량}`, 본문 없음, `waitWhilePaused: false` |
| `getStock` | `GET …/vendor-items/{id}/inventories` → 응답의 `data`. 세 칸 중 하나라도 없으면 throw |

- `updateStock` 은 지금 오류를 새 `Error` 로 감싸 `status` 를 잃는다. 감싸지 않고 그대로 던진다.
- 응답의 `code` 가 `'SUCCESS'` 가 아니면 `status: 200` 을 단 오류를 던진다. 메시지에 `code` 와 `message` 를 싣는다.
- 403 을 장애로 보는 것은 네이버와 다르다. 쿠팡의 403 은 IP 차단이거나 허용되지 않은 IP 다(수집 설계 §2).

- [ ] **Step 1: 실패하는 테스트**

| 대상 | 이름 | 기대 |
|---|---|---|
| 제한기 | 멈춘 동안 기다리지 않는 호출은 바로 던진다 | 429 뒤 `acquire({ waitWhilePaused: false })` 가 `CoupangPausedError`, sleep 0회, `callCount` 그대로 |
| 제한기 | 초당 한도는 기다린다 | 세 번째 `acquire({ waitWhilePaused: false })` 는 sleep 1회 뒤 통과 |
| 통로 | 멈춰 있어 보내지 않은 호출은 오류로 세지 않는다 | `request` 0회, `recordError` 0회 |
| 통로 | `isCoupangUnavailable` | 시간 초과·500·429·401·403 → `true`, 400·404·200 → `false` |
| 상품 | 재고 변경은 정확히 그 주소로 `PUT` 하고 본문이 없다 | `vendorItemId` `'93012345678'`, 수량 `7` |
| 상품 | 본문이 `{"code":"ERROR","message":"삭제된 옵션"}` 이면 던진다 | 메시지에 «삭제된 옵션», `isCoupangUnavailable` 은 `false` |
| 상품 | 400 은 `status: 400` 을 단 채 던진다 | |
| 상품 | `COUPANG_READ_ONLY=true` 면 `updateStock` 은 요청 전에 막히고 `getStock` 은 나간다 | |

- [ ] **Step 2: 실패 확인 → 구현 → 통과** — `npx jest adapters/coupang`
- [ ] **Step 3: 커밋** — `[channel-adapter] 쿠팡 재고 호출이 실패의 종류를 알리고 멈춘 동안 기다리지 않게 한다 (#1246)`

### Task 2: 두 채널이 함께 쓰는 전송기

**Files:** `apps/channel-adapter/src/services/market-stock/` 안
- Create: `market-stock.writer.ts`
- Rename: `naver-stock.sender.ts` → `market-stock.sender.ts`, `.spec.ts` 도(`git mv`)
- Modify: `naver-stock.writer.ts`·`.spec.ts`, `market-stock.manager.ts`·`.spec.ts`, `../../adapter.module.ts`

**Produces:**

```ts
// market-stock.writer.ts — 채널마다 다른 것만. DB 를 모른다
export type StockSend = { channelItemId: string; quantity: number };   // naver-stock.writer 에서 옮긴다
export type Unsendable = { channelItemId: string; reason: string };
export type PreparedWrite = { sends: StockSend[] };
/** rejected = 그 상품만, unavailable = 채널 전체, paused = 부르지 않았다 */
export type StockFailureKind = 'rejected' | 'unavailable' | 'paused';

export interface MarketStockWriter {
  readonly channel: MarketChannel;
  readonly restAfterRejectionMs: number;
  batches(plan: readonly PlannedSend[], items: ReadonlyMap<string, MarketStockItem>):
    { batches: { key: string; sends: StockSend[] }[]; unsendable: Unsendable[] };
  prepare(key: string, sends: readonly StockSend[]): Promise<{ write: PreparedWrite; unsupported: Unsendable[] }>;
  write(write: PreparedWrite): Promise<void>;
  failureKind(error: unknown): StockFailureKind;
}

// market-stock.sender.ts — 지금의 NaverStockSender.send 에 writer 를 더한 것
class MarketStockSender {
  constructor(repository: MarketStockRepository);
  send(input: { writer: MarketStockWriter; plan; items; readAt; deadline; canRaise }): Promise<SendResult>;
}
```

- `NaverStockWriter implements MarketStockWriter`: `groupByParent` 를 `batches` 로 옮긴다. `restAfterRejectionMs` 는 0, `failureKind` 는 `isNaverUnavailable` 로 가른다. `prepare`·`write` 는 그대로다(`scripts/ops/naver-rehearsal/stock.ts` 가 쓴다).
- 로그의 `naver` 와 «원상품» 은 `writer.channel` 과 `batch.key` 로 바꾼다.

| 오류 종류 | 기록 | 다음 |
|---|---|---|
| `rejected` | `markFailed`, 간격 최대 1시간 | 연달은 장애 수를 0 으로, `restAfterRejectionMs` 만큼 쉬고 다음 묶음 |
| `unavailable` | `markFailed`, 간격 최대 5분 | 연달아 3번이면 나머지는 `deferred` |
| `paused` | 남기지 않는다 | 그 묶음과 나머지 전부 `deferred` |

- [ ] **Step 1: 옮기기** — 기존 sender·writer 스펙을 새 이름과 새 모양으로 고쳐 통과시킨다. 기대값은 바꾸지 않는다. 묶음 순서와 «원상품번호 모름» 테스트는 writer 스펙의 `batches` 로 옮긴다
- [ ] **Step 2: 실패하는 테스트**

| 이름 | 기대 |
|---|---|
| 채널이 멈춰 있으면 남은 상품을 실패로 남기지 않고 미룬다 | 셋 중 둘째가 `paused` → `{ sent: 1, failed: 0, deferred: 2 }`, `markFailed` 0회, 셋째는 부르지 않음 |
| 거절이 이어져도 5초에 3건을 넘기지 않는다 | `restAfterRejectionMs: 2000`, 거절 10개 → 쓰기 시각을 모아 어느 5초 창에도 3건 이하 |
| 거절된 상품이 앞에 있어도 뒤의 품절이 나간다 | 거절 5개 뒤의 0 이 같은 회차에 나간다 |
| 쉬는 시간도 45초에 든다 | 거절 40개 → 45초 뒤 나머지는 `deferred` |
| 쉬는 시간이 0 이면 쉬지 않는다 | 거절 10개가 가짜 시계를 움직이지 않고 끝난다 |

- [ ] **Step 3: 실패 확인 → 구현 → 통과** — `npx jest src/services/market-stock`, `npm run type-check` 에러 0
- [ ] **Step 4: 커밋** — `[channel-adapter] 재고 전송의 순서와 기록을 채널이 함께 쓰게 한다 (#1246)`

### Task 3: 쿠팡에 보내고 두 채널을 나란히 돌린다

**Files:**
- Create: `services/market-stock/coupang-stock.writer.ts`·`.spec.ts`
- Modify: `services/market-stock/market-stock.manager.ts`·`.spec.ts`, `market-channels.ts`·`.spec.ts`, `services/channel-capabilities.ts`·`.spec.ts`, `config/env.validation.ts`(주석)·`.spec.ts`, `adapter.module.ts`, `deployments/lcnine/services/infra/services.ts`(주석)

**Consumes:** Task 1 `updateStock`·`isCoupangUnavailable`·`CoupangPausedError`, Task 2 `MarketStockWriter`·`MarketStockSender`

| `CoupangStockWriter` | |
|---|---|
| `batches` | 계획 순서 그대로 옵션마다 하나. `key` 는 `vendorItemId` |
| `prepare` | 쿠팡을 부르지 않는다. `vendorItemId` 가 숫자가 아니면 `unsupported` «쿠팡 옵션 ID 가 아니다» |
| `write` | `updateStock` 1회 |
| `restAfterRejectionMs` | 2,000 |
| `failureKind` | `CoupangPausedError` → `paused`, `isCoupangUnavailable` → `unavailable`, 그 밖 → `rejected` |

- 매니저는 `Record<MarketChannel, MarketStockWriter>` 에서 writer 를 고른다. 채널을 늘리면 컴파일러가 빠진 writer 를 잡으므로 `SENDABLE_CHANNELS` 와 «전송이 없는 채널» 거절은 지운다.
- 매니저의 채널 순회를 `Promise.all` 로 바꾼다. 채널마다 `try/catch` 는 그대로다. 마감은 지금처럼 회차 시작 + 45초이고, 나란히 도니 채널마다 45초를 다 쓴다.
- 능력 표: 쿠팡 `inventory` → `{ kind: 'adapter', adapter: 'coupang' }`.

- [ ] **Step 1: 실패하는 테스트**

| 대상 | 이름 | 기대 |
|---|---|---|
| writer | 옵션마다 한 번씩, 계획 순서대로 | `a=0, b=5` → `updateStock` 이 `('1', 0)`, `('2', 5)` |
| writer | 숫자가 아닌 id 는 부르지 않는다 | `unsupported` 1, 호출 0 |
| writer | 오류 셋의 `failureKind` | `paused`·`unavailable`(403)·`rejected`(400) |
| 매니저 | 쿠팡 `act` 는 쿠팡 writer 로 보낸다 | `send` 의 `writer.channel` 이 `coupang` |
| 매니저 | 네이버가 아직 보내는 중이어도 쿠팡을 보낸다 | 네이버 `send` 가 끝나지 않은 채로 쿠팡 `send` 가 불린다 |
| 매니저 | 한 채널의 실패가 다른 채널을 막지 않는다 | 네이버 `send` 가 던져도 쿠팡 `send` 1회 |
| 매니저 | 수집 전에는 쿠팡에도 0 이 아닌 값을 보내지 않는다 | `caughtUpAt: null` → 계획에 0 만 |
| 스위치 | `naver,coupang` 을 act 로 받는다 | 기동 거부 테스트는 모르는 이름(`cupang`)만 남긴다 |
| 능력 표 | 쿠팡 `inventory` 가 `adapter` | |

- [ ] **Step 2: 실패 확인 → 구현 → 통과** — `npx jest src/services/market-stock env.validation channel-capabilities scripts/ops/cutover-preflight`. 컷오버 점검은 코드를 고치지 않아도 쿠팡을 «스위치가 꺼져 있다»로 바꿔 말한다
- [ ] **Step 3: 커밋** — `[channel-adapter] 쿠팡에 재고 수량을 보낸다 — 스위치는 꺼 둔다 (#1246)`

### Task 4: 쿠팡 목록에서 사라진 주문의 줄을 지운다

격리된 쿠팡 주문을 사람이 WING 에서 바로 출고하면 결제완료·상품준비중 목록에 다시 나오지 않는다. 남긴 수량을 영원히 뺀다. 네이버는 변경 피드가 그 변화를 알려 주므로 필요 없다.

**Files:** `apps/channel-adapter/src/services/` 안
- Modify: `order-collection/channel-order-source.interface.ts`, `channel-order-provider.interface.ts`, `translating-order.provider.ts`·`.spec.ts`, `coupang-order.source.ts`, `order-poller.orchestrator.ts`·`.spec.ts`, `market-stock/market-order-tracker.ts`·`.spec.ts`

**Produces:**

```ts
// channel-order-source.interface.ts
/** 매 주기 열린 주문을 통째로 훑는 source. 남긴 주문이 목록에 없으면 다른 상태로 넘어간 것이다. */
export interface RescanningChannelOrderSource extends ReplayableChannelOrderSource { readonly rescansOpenOrders: true }

// channel-order-provider.interface.ts — source 가 위 인터페이스일 때만 생긴다
readMarketOrder?(externalOrderId: string): Promise<MarketOrder>;   // 번역하지 않는다. 채널이 빈 응답을 주면 lines: []

// market-order-tracker.ts
settleVanished(
  channel: SalesChannel,
  seenOrderIds: ReadonlySet<string>,
  read: (externalOrderId: string) => Promise<MarketOrder>,
): Promise<{ released: string[]; failed: { externalOrderId: string; error: string }[] }>;
```

- 대상 = 남긴 주문 − `seenOrderIds` − 우리가 수집한 주문. 수집한 주문은 core 가 알 때까지 `settleKnown` 이 맡는다.
- 하나씩 `read` → 기존 `observe`. 출고된 주문은 `onlyIfCollected` 줄뿐이라 `observe` 가 줄을 지우고 «다시 보낼 표시»를 단다. 새 삭제 규칙을 만들지 않는다.
- `read` 가 던지면 그 주문은 그대로 두고 다음으로 간다. 한 주기에 3번 던지면 그만둔다.
- **(검토 뒤 고침)** 취소·반품된 주문의 단건 조회는 빈 응답이 아니라 400 «해당 주문이 취소 또는 반품 되었습니다» 다(쿠팡 공식 문서, 검색 결과로 확인. 반복 호출하지 말라고 한다). `CoupangOrderSource.fetchOrder` 만 그 400 을 «발주서 없음»으로 읽는다. 그러지 않으면 취소된 주문의 수량을 영원히 뺀다. 수집 주기의 조회는 지금처럼 그 주문의 실패로 남긴다 — 이미 수집한 주문이 취소된 것을 조용히 넘기지 않게 한다. 그래서 즉시취소된 주문의 수량은 취소 접수가 조회 범위(하루쯤)를 벗어난 뒤에 지워진다. 주문번호가 틀린 400 등 나머지는 그대로 던진다.
- **(검토 뒤 고침)** 3번 실패로 그만둔 다음 주기는 마지막으로 실패한 주문의 다음부터 본다. 늘 실패하는 주문 셋이 뒤를 막지 않게 한다.
- 오케스트레이터는 `retryProcessingFailures` 뒤에 부르고, 던져도 로그만 남긴다. `seenOrderIds` 는 `marketOrders` 와 `stage: 'fetch'` 로 실패한 주문이다.
- **(검토 뒤 고침)** 우리가 수집하지 않은 주문이 채널에서 이미 처리돼(상품준비중·출고) 남긴 줄이 사라지면 `observe` 가 번호와 함께 `warn` 을 남긴다: «채널에서 이미 처리돼 더는 빼지 않는다. 우리 창고에서 나갔다면 core 재고를 손으로 맞춘다». 상품준비중일 때 주기가 먼저 보면 평소 길로 지워지므로 그때도 나와야 한다. 취소로 사라진 주문에는 남기지 않는다.

- [ ] **Step 1: 실패하는 테스트**

| 대상 | 이름 | 기대 |
|---|---|---|
| tracker | 밖에서 출고된 주문의 줄을 지우고 그 상품을 다시 보내게 한다 | 상태 `DEPARTURE`, 수량 2 → 줄 없음, 표시 있음, `released` 에 번호 |
| tracker | 아직 결제완료인 주문은 계속 뺀다 | 줄 그대로, `released` 빈 배열 |
| tracker | 채널이 내용을 돌려주지 않는 주문은 지운다 | `lines: []` → 줄 없음 |
| tracker | 이번 주기에 본 주문과 이미 수집한 주문은 조회하지 않는다 | `read` 0회 |
| tracker | 조회에 실패한 주문은 계속 빼고 다음 주문을 본다 | 첫째 실패, 둘째 삭제 |
| tracker | 3번 실패하면 그만둔다 | 주문 5개 전부 실패 → `read` 3회 |
| provider | 쿠팡 source 만 `readMarketOrder` 가 있다 | Medusa·네이버는 `undefined` |
| 폴러 | 목록에는 있는데 읽지 못한 주문은 사라진 것이 아니다 | `stage: 'fetch'` 실패 주문은 `read` 0회 |
| 폴러 | 정리에 실패해도 주기는 성공이다 | `recordSyncComplete` 1회, `recordSyncFailure` 0회 |

- [ ] **Step 2: 실패 확인 → 구현 → 통과** — `npx jest market-order-tracker translating-order.provider order-poller.orchestrator coupang-order.source`
- [ ] **Step 3: 커밋** — `[channel-adapter] 쿠팡에서 직접 출고한 주문의 수량을 계속 빼지 않게 한다 (#1246)`

### Task 5: 옵션 하나로 해 보는 점검 스크립트, 문서

**Files:**
- Create: `scripts/ops/coupang-rehearsal/stock.ts`
- Modify: `scripts/ops/coupang-rehearsal/README.md`, 설계 문서, `apps/channel-adapter/CLAUDE.md` §3-5c

```bash
npx tsx scripts/ops/coupang-rehearsal/stock.ts --item=<vendorItemId> --quantity=<0~9999> [--send]
```

- 인자 검사, 셸에 `COUPANG_READ_ONLY=true` 가 있을 때 `--send` 를 거절하는 것, 쓰기가 던져도 다시 조회하는 것은 `naver-rehearsal/stock.ts` 와 같다.
- `--send` 가 없으면 `COUPANG_READ_ONLY=true` 로 조회만 하고 지금 수량·판매가·판매 여부(`onSale`)를 찍는다.
- `--send` 면 `updateStock` 뒤 다시 조회해 세 값의 앞뒤를 찍는다. **판매가가 바뀌면 종료 코드 1.** `onSale` 은 바뀌면 알리기만 한다 — 0 일 때 어떻게 되는지가 확인할 것이다.

- [ ] **Step 1: 스크립트** — 실제 쿠팡은 부르지 않는다. 로컬 가짜 HTTP 서버를 `COUPANG_API_ENDPOINT` 로 물려 셋을 확인하고 출력을 PR 에 적는다: `--send` 없이 `PUT` 0회 / `--send` 로 수량만 바뀌면 종료 코드 0 / 서버가 판매가도 바꾸면 1
- [ ] **Step 2: README** — 이 스크립트도 쿠팡 키와 허용 IP 가 우리 쪽이어야 돈다. 리허설 밤이나 키를 옮긴 뒤에 한다
- [ ] **Step 3: 설계 문서**
  - §3 쿠팡 줄: 조회 API 와, 결제 뒤 목록에 잡히기까지 약 10분
  - §5.5 쿠팡 문단: «설계와 달라지는 곳»의 1·3번
  - §5.6: 채널이 나란히 돈다
  - §5.2 표: 목록에서 사라진 쿠팡 주문을 지우는 때
  - §6: PR 4 항목 둘을 지운다
  - §8: 점검 스크립트 이름, 재고 변경 성공 응답이 `code: 'SUCCESS'` 인지, 되살아나는 창이 약 15분이고 사용자가 받아들였다는 것(2027-01-01). 다시 켤 때 SQL 의 `channel` 을 켜는 채널로 바꾸라는 말. 끝난 쿠팡 주문의 단건 조회가 실제로 무엇을 주는지 — 취소·반품은 400 «취소 또는 반품» 문구인지, 출고된 주문은 발주서가 오는지
- [ ] **Step 4: CLAUDE.md §3-5c** — «전송은 네이버만 있어 …» 문장을 지우고, writer 인터페이스, 거절 뒤 2초, 멈췄을 때 기다리지 않음, 사라진 주문 정리를 적는다
- [ ] **Step 5: 전체 확인** — `npm run type-check`, `npx jest --maxWorkers=2 apps/channel-adapter libs/cron-once scripts`, `npx nest build channel-adapter`. `MARKET_STOCK_ACT_CHANNELS=naver,coupang` 으로 앱 모듈이 조립되는지 확인한다
- [ ] **Step 6: 커밋** — `[channel-adapter] 쿠팡 재고를 옵션 하나로 점검하는 스크립트와 문서 (#1246)`

## 배포

channel-adapter 만, 마이그레이션 없음. core(#2078) → PR 2 의 마이그 → channel-adapter 순서는 그대로 지킨다. 스위치가 비어 있어도 바뀌는 것은 하나다: 쿠팡 판매채널이 켜져 있으면 Task 4 의 정리가 돈다. 지금은 꺼져 있다.

켤 때 걸리는 시간: 쿠팡은 묶어 보낼 수 없어 1분에 많아야 90개다. 리스팅 1,000개면 첫 전송에 12분쯤, 주문 수집이 도는 동안은 0 만 나가므로 그보다 더 걸린다.

공식 문서는 자동 조회가 막혀 직접 읽지 못했다. 두 API 의 주소와 조회 응답의 칸은 검색 결과에 인용된 공식 문서로, 변경 응답의 `SUCCESS` 는 우리 코드에 있던 스키마로만 확인했다. 실제 모양은 Task 5 의 스크립트로 사람이 확인한다.
