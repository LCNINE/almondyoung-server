# 재고 배정 순수 함수 — 1단계(함수·입력 읽기·판정자·잠금 확인) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 배정 함수와 «지금 예약이 함수 결과와 얼마나 다른가»를 재는 읽기 전용 판정자를 core 에 넣고, 2단계 잠금 절차가 기대는 Postgres 사실을 스펙으로 못 박는다.

**Architecture:** `fulfillment/stock-allocation/` 에 순수 함수 `allocate`, 입력을 DB 에서 읽는 함수, 차이를 내는 순수 함수, 하루 한 번 도는 판정자를 둔다. 이 단계는 예약 행·원장·상자에 **아무것도 쓰지 않는다** — 기존 예약 경로(10초 워커·우선할당)는 그대로 돈다.

**Tech Stack:** NestJS, Drizzle ORM(postgres.js), Jest, `@app/cron-once`, `@app/db`.

**Spec:** `docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md` (전환 §1). 배경 `docs/order-fulfillment-model-assessment-2026-11.md`.

**이 계획이 다루지 않는 것:** 전환 §2(순위 칼럼·settle 배선·순위 명령·화면·워커 끄기)와 §3(지우기). 각각 직전에 따로 계획한다 — §2 계획은 이 단계의 Task 5(잠금 사실)와 라이브 판정 결과를 입력으로 쓴다.

## Global Constraints

- 이 단계의 코드는 `stock_reservations`·`stock_ledgers`·`shipments`·`shipment_lines`·`fulfillment_*` 에 쓰지 않는다. 마이그레이션이 없다.
- `allocate` 는 DB·시계·난수를 모르고, 입력에 예약 행이나 그 이력이 없다(스펙 «하면 실패인 것»).
- 판정자는 고치지 않는다(스펙 §9). 다른 건수를 메트릭·로그로만 낸다.
- 요청 밖에서 core DB 에 닿는 코드는 `DbService.forEachDatabase` 안에서 돈다. 기본 테넌트 폴백을 넣지 않는다.
- 크론은 `@CronOnce(expr, { name })`. `name` 은 앱 안에서 유일하다(`cron-once-guard.spec.ts`).
- Inventory 쿼리 규칙: `db.query.*`·`with` 관계 금지. `any`/`as` 는 `execute()` 원시 결과 타이핑처럼 기존에 문서화된 캐스트만.
- 통합 스펙은 `describeIfDb`(= `process.env.DATABASE_URL` 가드)로 감싸고 스펙 안에서 `dotenv.config()` 를 부르지 않는다.
- 공개 레포다 — 테넌트 값을 코드·문서·커밋에 적지 않는다.
- 검증 게이트: `npm run type-check` 에러 0, `npx jest --maxWorkers=2` 실패 0. E2E 스택이 떠 있으면 전체 jest·type-check 를 돌리지 않는다.
- 워크트리에서 통합 스펙: `COMPOSE_PROJECT_NAME=almondyoung-server npm run test:core:integration:local -- <패턴>`.

## Review Focus

1. **나눌 재고가 음수로 들어온다**(원장이 고정분보다 적다 — 실사 전 흔한 상태). 기대: 던지지 않고 전 줄 0. → Task 1.
2. **입력 줄의 순서가 섞여 들어온다.** 기대: 결과가 같다(정렬은 함수 안에서, 끝은 줄 id). → Task 1.
3. **판매주문이 없는 출고주문의 줄**(`fulfillment_orders.sales_order_id` NULL). 기대: 접수 시각이 출고주문 생성 시각으로 떨어지고 줄이 빠지지 않는다. → Task 2.
4. **수요 줄이 하나도 없는 DB**(새 테넌트). 기대: 판정이 0건으로 끝나고 게이지에 0 을 쓴다(이전 값 잔존 금지). → Task 4.
5. **테넌트 DB 하나에서 판정이 던진다.** 기대: 다른 DB 는 끝까지 돌고 크론은 던지지 않는다. → Task 4.

## File Structure

| 파일 | 책임 |
|---|---|
| `apps/core/src/modules/fulfillment/stock-allocation/allocate.ts` | 타입과 순수 함수 `allocate` |
| `…/stock-allocation/allocation-diff.ts` | 순수 함수 `diffAllocation`·`summarizeDrift` |
| `…/stock-allocation/allocation-inputs.reader.ts` | DB 에서 입력(`readAllocationInputs`)과 지금 배정(`readCurrentAllocation`)을 읽는 함수 |
| `…/stock-allocation/stock-allocation.judge.ts` | 판정 서비스 + 크론 |
| `…/stock-allocation/allocation-purity.guard.spec.ts` | 순수성 가드(파일 스캔) |
| `…/stock-allocation/allocation-lock-facts.integration.spec.ts` | 2단계 잠금 절차가 기대는 Postgres 사실 |
| `…/fulfillment/services/sellmate-handed-over-shipments.ts` | (수정) 줄 단위 판정 `loadSellmateLineIds` 를 뽑아 낸다 |
| `…/inventory/shared/services/metrics.service.ts` | (수정) 게이지 하나 |
| `…/fulfillment/fulfillment.module.ts` | (수정) 판정자 등록 |

---

### Task 1: 순수 함수 `allocate`

**Files:**
- Create: `apps/core/src/modules/fulfillment/stock-allocation/allocate.ts`
- Test: `apps/core/src/modules/fulfillment/stock-allocation/allocate.spec.ts`

**Interfaces:**
- Produces:

```ts
export type AllocationTier = 'priority' | 'normal' | 'low' | 'hold';

export interface DemandLine {
  lineId: string;                 // shipment_lines.id
  shipmentId: string;
  fulfillmentOrderItemId: string;
  qty: number;                    // 양의 정수
  tier: AllocationTier;
  handedOver: boolean;            // 셀메이트에 넘긴 주문의 줄 — 순위와 상관없이 맨 앞
  discoveredAt: Date;             // core 가 주문을 발견한 시각
  fillOrder: number;              // 같은 항목 안의 줄 순서, 작은 쪽이 먼저
}

/** 모든 입력 줄의 id 가 키로 들어 있다(0 포함). */
export function allocate(freeQty: number, lines: readonly DemandLine[]): Map<string, number>;
```

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`line(overrides)` 헬퍼로 기본값(`tier:'normal'`, `handedOver:false`, `fillOrder:0`, `discoveredAt: new Date('2026-01-01T00:00:00Z')`, `qty:1`)을 만들고 다음을 단언한다.

```ts
it('순위가 같으면 먼저 발견한 주문부터, 모자라면 부분 배정한다', () => {
  const result = allocate(4, [
    line({ lineId: 'b', qty: 3, discoveredAt: new Date('2026-01-02T00:00:00Z') }),
    line({ lineId: 'a', qty: 3, discoveredAt: new Date('2026-01-01T00:00:00Z') }),
  ]);
  expect([...result]).toEqual(expect.arrayContaining([['a', 3], ['b', 1]]));
});

it('우선 → 보통 → 후순위 순이고 보류는 재고가 남아도 0 이다', () => {
  const at = (d: string) => new Date(`2026-01-${d}T00:00:00Z`);
  const result = allocate(10, [
    line({ lineId: 'hold', qty: 2, tier: 'hold', discoveredAt: at('01') }),
    line({ lineId: 'low', qty: 2, tier: 'low', discoveredAt: at('01') }),
    line({ lineId: 'normal', qty: 2, tier: 'normal', discoveredAt: at('02') }),
    line({ lineId: 'priority', qty: 2, tier: 'priority', discoveredAt: at('03') }),
  ]);
  expect(Object.fromEntries(result)).toEqual({ priority: 2, normal: 2, low: 2, hold: 0 });
});

it('엄격하다 — 늦게 온 우선 줄이 먼저 온 보통 줄의 몫을 가져간다', () => {
  const result = allocate(2, [
    line({ lineId: 'early-normal', qty: 2, discoveredAt: new Date('2026-01-01T00:00:00Z') }),
    line({ lineId: 'late-priority', qty: 2, tier: 'priority', discoveredAt: new Date('2026-01-05T00:00:00Z') }),
  ]);
  expect(Object.fromEntries(result)).toEqual({ 'late-priority': 2, 'early-normal': 0 });
});

it('셀메이트에 넘긴 줄은 순위와 상관없이 맨 앞이고 그 안에서는 발견 순이다', () => {
  const result = allocate(3, [
    line({ lineId: 'priority', qty: 2, tier: 'priority' }),
    line({ lineId: 'handed-low', qty: 2, tier: 'low', handedOver: true, discoveredAt: new Date('2026-02-01T00:00:00Z') }),
    line({ lineId: 'handed-hold', qty: 1, tier: 'hold', handedOver: true, discoveredAt: new Date('2026-01-01T00:00:00Z') }),
  ]);
  expect(Object.fromEntries(result)).toEqual({ 'handed-hold': 1, 'handed-low': 2, priority: 0 });
});

it('같은 항목의 줄은 fillOrder 가 작은 쪽이 먼저 받는다', () => {
  const result = allocate(3, [
    line({ lineId: 'z-first', fulfillmentOrderItemId: 'foi', qty: 3, fillOrder: 0 }),
    line({ lineId: 'a-second', fulfillmentOrderItemId: 'foi', qty: 2, fillOrder: 1 }),
  ]);
  expect(Object.fromEntries(result)).toEqual({ 'z-first': 3, 'a-second': 0 });
});

it('나눌 재고가 음수여도 던지지 않고 전부 0 이다', () => {
  expect(Object.fromEntries(allocate(-5, [line({ lineId: 'a', qty: 2 })]))).toEqual({ a: 0 });
});

it('입력 순서가 달라도 결과가 같다(모든 키가 같으면 줄 id 순)', () => {
  const lines = ['c', 'a', 'b'].map((lineId) => line({ lineId, qty: 1 }));
  expect(Object.fromEntries(allocate(2, lines))).toEqual({ a: 1, b: 1, c: 0 });
  expect(Object.fromEntries(allocate(2, [...lines].reverse()))).toEqual({ a: 1, b: 1, c: 0 });
});

it('입력 배열을 바꾸지 않는다', () => {
  const lines = [line({ lineId: 'b' }), line({ lineId: 'a' })];
  allocate(1, lines);
  expect(lines.map((l) => l.lineId)).toEqual(['b', 'a']);
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npx jest --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocate.spec.ts`
Expected: FAIL — `Cannot find module './allocate'`

- [ ] **Step 3: `allocate` 를 구현한다**

정렬 키는 이 순서다: `handedOver`(true 먼저) → 순위(`priority` 0, `normal` 1, `low` 2 — **`handedOver` 줄은 순위를 보지 않는다**) → `discoveredAt` → `fulfillmentOrderItemId` → `fillOrder` → `lineId`.
`handedOver` 가 아닌 `hold` 줄은 정렬에 넣지 않고 0 을 준다. `handedOver` 줄은 `hold` 여도 받는다(스펙 §3: 순위를 바꿀 수 없다).
`freeQty` 는 `Math.max(0, freeQty)` 로 시작한다. 이 파일은 다른 모듈을 import 하지 않는다.

- [ ] **Step 4: 통과를 확인한다**

Run: 위와 같은 명령. Expected: PASS (8 tests)

- [ ] **Step 5: 커밋**

```bash
git add apps/core/src/modules/fulfillment/stock-allocation/allocate.ts apps/core/src/modules/fulfillment/stock-allocation/allocate.spec.ts
git commit -m "[core] 재고 배정을 (수요, 순위, 재고)로 정하는 순수 함수"
```

---

### Task 2: 입력 읽기

**Files:**
- Create: `apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.ts`
- Modify: `apps/core/src/modules/fulfillment/services/sellmate-handed-over-shipments.ts`
- Test: `apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.integration.spec.ts`

**Interfaces:**
- Consumes: `DemandLine`, `AllocationTier` (Task 1).
- Produces:

```ts
export interface StockKey { warehouseId: string; skuId: string }

export interface AllocationInput extends StockKey {
  onHand: number;      // ON_HAND 원장 합 (readWarehouseAvailability 와 같은 범위)
  pinnedQty: number;   // 그 키의 확정 예약 합 − 수요 줄에 붙은 확정 예약 합
  freeQty: number;     // onHand − pinnedQty (음수 그대로 — clamp 는 allocate 가 한다)
  lines: DemandLine[];
}

/** keys 를 주면 그 키만, 안 주면 수요 줄이 하나라도 있는 모든 키. 수요 줄이 없는 키는 결과에 없다. */
export function readAllocationInputs(trx: DbTx, keys?: readonly StockKey[]): Promise<AllocationInput[]>;

/** 수요 줄마다 지금 확정 예약 합. 예약이 없는 줄은 맵에 없다. */
export function readCurrentAllocation(trx: DbTx, keys?: readonly StockKey[]): Promise<Map<string, number>>;

// sellmate-handed-over-shipments.ts
export function loadSellmateLineIds(trx: DbTx, shipmentIds: readonly string[]): Promise<Set<string>>;
```

**수요 줄의 정의(스펙 §1):** `shipments.status = 'draft'` 이고 `shipments.warehouse_id IS NOT NULL` 이며, 그 상자에 `outbound_batch_work_items.status NOT IN ('excluded','completed')` 인 행이 없는 상자의 `shipment_lines`.
(작업 항목 조건은 `stock-priority.reader.ts` 의 `inBatch` 와 같은 판정이다.)

**이 단계의 순위 출처:** 순위 칼럼은 2단계에 생긴다. 지금은 `fulfillment_orders.stock_allocation = 'priority'` 면 `'priority'`, 아니면 `'normal'`. `fillOrder` 는 0.

**접수 시각:** `COALESCE(sales_orders.created_at, fulfillment_orders.created_at)` — 판매주문은 `fulfillment_orders.sales_order_id` 로 LEFT JOIN.

- [ ] **Step 1: `loadSellmateLineIds` 를 뽑는다**

`loadSellmateShipmentIds` 안의 줄 판정(넘긴 판매주문의 FO 에 속하고, 판매주문 줄이 교환 줄이 아니며, 줄 참조가 비었거나 uuid 꼴이 아니면 셀메이트 줄)을 줄 id 집합을 돌려주는 `loadSellmateLineIds` 로 옮기고, `loadSellmateShipmentIds` 는 그 결과에서 상자 id 를 모으게 한다. 동작은 바뀌지 않는다.

Run: `npx jest --runTestsByPath apps/core/src/modules/fulfillment/services/sellmate-handed-over-shipments.spec.ts` (있으면) 그리고
`COMPOSE_PROJECT_NAME=almondyoung-server npm run test:core:integration:local -- sellmate`
Expected: 기존 스펙 PASS

- [ ] **Step 2: 실패하는 통합 테스트를 쓴다**

`stock-priority.integration.spec.ts` 의 배선(`makeDb`·`makeDbService`·`wireLogistics(dbService, 'v2')`·`inRollbackTx`)과 헬퍼 모양(`seedWorld`·`addStock`·`addOrder`)을 본으로 쓴다. 헬퍼는 이 스펙 파일 안에 둔다. 케이스:

```ts
it('draft 창고 상자의 줄을 수요로 읽고, 접수 시각은 판매주문 created_at 이다', async () => {
  // 재고 5, 주문 A(qty 3), 주문 B(qty 4). sales_orders.created_at 을 A=01-01, B=01-02 로 UPDATE.
  // 기대: 입력 1건, onHand 5, pinnedQty 0, freeQty 5, lines 2개,
  //       lines 의 discoveredAt 이 각각 그 created_at, tier 'normal', handedOver false, fillOrder 0
});

it('planned 상자의 확정 예약은 고정분이고 그 줄은 수요가 아니다', async () => {
  // 재고 5, 주문 A(qty 3) 전량 예약 뒤 wired 의 plan 으로 planned 전이, 주문 B(qty 4)
  // 기대: lines 는 B 의 줄 하나, pinnedQty 3, freeQty 2
});

it('draft 이지만 살아 있는 배치 작업 항목이 있는 상자는 고정분이다', async () => {
  // 주문 A 상자에 outbound_batch_work_items 행(status 는 excluded·completed 가 아닌 값)을 직접 넣는다
  // 기대: A 의 줄이 lines 에 없고 A 의 확정 예약이 pinnedQty 에 든다
});

it('우선할당한 출고주문의 줄은 priority 다', async () => {
  // fulfillment_orders.stock_allocation 을 'priority' 로 UPDATE → 그 줄 tier 'priority'
});

it('셀메이트에 넘긴 주문의 줄은 handedOver 다', async () => {
  // seedHandedOverOrder(__support__/sellmate-handed-over-fixtures) → handedOver true
});

it('판매주문이 없는 출고주문의 줄은 출고주문 생성 시각으로 떨어진다', async () => {
  // 주문 A 의 fulfillment_orders.sales_order_id 를 NULL 로 UPDATE
  // 기대: 그 줄이 lines 에 있고 discoveredAt = fulfillment_orders.created_at
});

it('입점사 상자의 줄과 수요 줄이 없는 키는 결과에 없다', async () => {
  // 수요가 없는 SKU 에 재고만 넣는다 → 그 키가 결과에 없다
});

it('keys 를 주면 그 키만 읽는다', async () => {
  // SKU 둘에 수요를 만들고 한 키만 넘긴다 → 결과 1건
});

it('readCurrentAllocation 은 수요 줄의 확정 예약 합을 숫자로 준다', async () => {
  // 재고 5, 주문 A(qty 3)·B(qty 4) → Map { A줄: 3, B줄: 2 }, 값의 typeof 가 'number'
});
```

- [ ] **Step 3: 실패를 확인한다**

Run: `COMPOSE_PROJECT_NAME=almondyoung-server npm run test:core:integration:local -- allocation-inputs.reader`
Expected: FAIL — `Cannot find module './allocation-inputs.reader'`

- [ ] **Step 4: 두 함수를 구현한다**

- 클래스가 아니라 `trx` 를 받는 함수다(`reservation-retry-candidates.ts` 와 같은 꼴).
- `onHand`·확정 예약 합은 키마다 **한 문장**에서 같이 읽는다(`readWarehouseAvailability` 의 torn-read 주석과 같은 이유). 여러 키는 `(warehouse_id, sku_id) IN (…)` 한 문장으로 읽는다 — 키마다 왕복하지 않는다.
- `SUM` 은 문자열로 온다 — `Number()` 로 바꾼다.
- `readAllocationInputs` 의 줄 쿼리는 `stock_reservations` 를 조인하지 않는다(순서를 예약에서 읽지 않는다 — Task 6 가드가 지킨다). 고정분 합만 따로 읽는다.
- `lines` 의 순서는 보장하지 않는다(정렬은 `allocate` 의 일).

- [ ] **Step 5: 통과를 확인한다**

Run: Step 3 과 같은 명령. Expected: PASS (9 tests)

- [ ] **Step 6: 커밋**

```bash
git add apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.ts \
  apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.integration.spec.ts \
  apps/core/src/modules/fulfillment/services/sellmate-handed-over-shipments.ts
git commit -m "[core] 재고 배정 함수의 입력(수요 줄·고정분·실물)을 읽는다"
```

---

### Task 3: 차이 내기

**Files:**
- Create: `apps/core/src/modules/fulfillment/stock-allocation/allocation-diff.ts`
- Test: `apps/core/src/modules/fulfillment/stock-allocation/allocation-diff.spec.ts`

**Interfaces:**
- Consumes: `allocate`, `DemandLine` (Task 1); `AllocationInput` (Task 2).
- Produces:

```ts
export interface AllocationDrift {
  warehouseId: string; skuId: string; lineId: string; shipmentId: string;
  currentQty: number; targetQty: number;
}

/** 한 키의 목표(allocate)와 지금 배정을 비교해 다른 줄만 돌려준다. lineId 순. */
export function diffAllocation(input: AllocationInput, current: ReadonlyMap<string, number>): AllocationDrift[];

export interface DriftSummary {
  checkedKeys: number;
  driftedKeys: number;
  driftedLines: number;
  shipmentsLosing: number;      // 목표 < 지금인 줄이 하나라도 있는 상자 수
  shipmentsGaining: number;     // 목표 > 지금인 줄이 하나라도 있는 상자 수
  maxShipmentsPerKey: number;   // 한 키에서 배정이 바뀌는 상자 수의 최댓값 — 2단계 잠금 범위의 어림
  sample: AllocationDrift[];    // 앞 20건
}

export function summarizeDrift(checkedKeys: number, drifts: readonly AllocationDrift[]): DriftSummary;
```

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('목표와 같은 줄은 내지 않고, 예약이 없는 줄의 지금 값은 0 이다', () => {
  // freeQty 3, 줄 a(qty 2, 먼저)·b(qty 2). current = { a: 2 }
  // 기대: [{ lineId: 'b', currentQty: 0, targetQty: 1, … }]
});

it('잃는 줄과 얻는 줄을 모두 낸다', () => {
  // freeQty 2, 줄 a(우선, qty 2)·b(보통, qty 2, 먼저 발견). current = { b: 2 }
  // 기대: a 0→2, b 2→0 (lineId 순)
});

it('summarizeDrift 는 상자 단위로 세고 키당 상자 수의 최댓값을 준다', () => {
  // 키 K1 에 상자 3개가 바뀌고 K2 에 1개가 바뀌는 drifts
  // 기대: driftedKeys 2, maxShipmentsPerKey 3, sample.length ≤ 20
});

it('차이가 없으면 전부 0 이고 sample 은 빈 배열이다', () => {
  expect(summarizeDrift(7, [])).toEqual({
    checkedKeys: 7, driftedKeys: 0, driftedLines: 0,
    shipmentsLosing: 0, shipmentsGaining: 0, maxShipmentsPerKey: 0, sample: [],
  });
});
```

- [ ] **Step 2: 실패를 확인한다**

Run: `npx jest --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocation-diff.spec.ts`
Expected: FAIL — `Cannot find module './allocation-diff'`

- [ ] **Step 3: 두 함수를 구현한다** (둘 다 순수 함수, DB 를 모른다)

- [ ] **Step 4: 통과를 확인한다** — 같은 명령, Expected: PASS (4 tests)

- [ ] **Step 5: 커밋**

```bash
git add apps/core/src/modules/fulfillment/stock-allocation/allocation-diff.ts apps/core/src/modules/fulfillment/stock-allocation/allocation-diff.spec.ts
git commit -m "[core] 저장된 배정과 함수 결과의 차이를 낸다"
```

---

### Task 4: 판정자

**Files:**
- Create: `apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge.ts`
- Modify: `apps/core/src/modules/inventory/shared/services/metrics.service.ts` (좀비 예약 게이지 옆)
- Modify: `apps/core/src/modules/fulfillment/fulfillment.module.ts` (providers)
- Test: `apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge.spec.ts`,
  `…/stock-allocation.judge.integration.spec.ts`

**Interfaces:**
- Consumes: `readAllocationInputs`, `readCurrentAllocation` (Task 2); `diffAllocation`, `summarizeDrift`, `DriftSummary` (Task 3).
- Produces:

```ts
@Injectable()
export class StockAllocationJudge {
  /** 지금 맥락의 DB 하나를 잰다. 읽기 전용. */
  judge(): Promise<DriftSummary>;

  /** 주어진 트랜잭션에서 잰다. keys 를 주면 그 키만(통합 스펙·운영 확인용). */
  judgeIn(trx: DbTx, keys?: readonly StockKey[]): Promise<DriftSummary>;

  @CronOnce('15 3 * * *', { name: 'stock-allocation-judge', timeZone: 'Asia/Seoul' })
  scheduledJudge(): Promise<void>;
}

// MetricsService
setStockAllocationDrift(lines: number): void;   // 게이지 이름은 좀비 예약 게이지와 같은 접두어 + `stock_allocation_drift_lines`
```

- [ ] **Step 1: 실패하는 유닛 테스트를 쓴다** (`stock-allocation.judge.spec.ts`)

`libs/db/src/testing/single-database.ts` 의 헬퍼로 `forEachDatabase` 를 붙인 가짜 `DbService` 와 가짜 `MetricsService` 를 쓴다. `judge` 는 `jest.spyOn` 으로 바꿔 끼운다.

```ts
it('모든 DB 의 다른 줄 수를 더해 게이지에 쓴다', async () => {
  // forEachDatabase 가 두 번 부르고 judge 가 driftedLines 2, 3 을 준다 → setStockAllocationDrift(5)
});

it('차이가 없으면 게이지에 0 을 쓴다', async () => {
  // judge → driftedLines 0 → setStockAllocationDrift(0)
});

it('DB 하나가 던져도 나머지를 끝까지 재고 크론은 던지지 않는다', async () => {
  // 첫 DB 의 judge 가 throw, 둘째가 driftedLines 1
  // 기대: scheduledJudge 가 resolve, setStockAllocationDrift(1), logger.error 1회
});
```

- [ ] **Step 2: 실패하는 통합 테스트를 쓴다** (`stock-allocation.judge.integration.spec.ts`)

```ts
it('기존 예약이 함수 결과와 같으면 차이가 0 이다', async () => {
  // 재고 5, 주문 A(qty 3)·B(qty 4) 를 차례로 만든다(기존 경로가 A 3, B 2 를 잡는다)
  // sales_orders.created_at 을 A 가 먼저가 되게 맞춘다 → driftedLines 0, checkedKeys 1
});

it('발견 순서가 예약 순서와 다르면 잃는 상자와 얻는 상자를 센다', async () => {
  // 위와 같되 sales_orders.created_at 을 B 가 먼저가 되게 뒤집는다
  // 기대: driftedLines 2 (A 3→1, B 2→4), shipmentsLosing 1, shipmentsGaining 1, maxShipmentsPerKey 2
});

it('수요 줄이 없는 키는 0건으로 끝난다', async () => {
  // 재고만 있고 주문이 없는 SKU 의 키를 넘긴다 → checkedKeys 0, driftedLines 0, sample []
});

it('아무것도 쓰지 않는다', async () => {
  // judge 앞뒤로 stock_reservations 의 (id, quantity, status, updated_at) 전체가 같다
});
```

통합 스펙은 `judgeIn(trx, [이 스펙이 만든 키])` 를 부른다 — rollback tx 안의 데이터를 봐야 하고, 로컬 core DB 에 다른 스펙이 남긴 행이 있어도 숫자가 흔들리지 않아야 한다. `judge()` 는 스냅샷 트랜잭션을 열어 `judgeIn(trx)` 을 부르는 얇은 껍데기다.

- [ ] **Step 3: 실패를 확인한다**

Run: `npx jest --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge.spec.ts`
Expected: FAIL — `Cannot find module './stock-allocation.judge'`

- [ ] **Step 4: 구현한다**

- `judge()` 는 `this.dbService.db.transaction(fn, { isolationLevel: 'repeatable read', accessMode: 'read only' })` 로 연다 — 입력과 지금 배정을 **한 스냅샷**에서 읽어야 돌고 있는 예약 워커 때문에 생기는 가짜 차이가 없다.
- `judgeIn` = `readAllocationInputs(trx, keys)` → `readCurrentAllocation(trx, keys)` → 키마다 `diffAllocation` → `summarizeDrift`.
- `scheduledJudge` = `forEachDatabase` 로 DB 마다 `judge()`. `forEachDatabase` 가 돌려주는 DB 별 결과(성공·실패)를 보고, 성공한 것의 `driftedLines` 를 더해 `setStockAllocationDrift` 를 한 번 부른다. 실패는 DB 마다 `logger.error`.
- 로그: 차이가 0 이면 `log`, 아니면 `warn` 한 줄에 `DriftSummary` 를 JSON 으로 싣는다(`sample` 포함). 로그·메트릭에 테넌트 값을 적지 않는다 — DB 키는 `forEachDatabase` 가 주는 것만 쓴다.
- 바로 위에 주석으로 «고치지 않는다 — 판정자가 고치면 초록불이 뜻을 잃는다(스펙 §9)»를 남긴다.
- 게이지는 `metrics.service.ts` 의 좀비 예약 게이지와 같은 방식으로 등록한다.
- `fulfillment.module.ts` 의 providers 에 `StockAllocationJudge` 를 더한다(`StockPriorityService` 옆).

- [ ] **Step 5: 통과를 확인한다**

Run: `npx jest --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge.spec.ts` → PASS (3 tests)
Run: `COMPOSE_PROJECT_NAME=almondyoung-server npm run test:core:integration:local -- stock-allocation.judge` → PASS (4 tests)
Run: `npx jest --runTestsByPath libs/cron-once/src/guards/cron-once-guard.spec.ts` → PASS (이름 유일·모듈 등록)

- [ ] **Step 6: 커밋**

```bash
git add apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge.ts \
  apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge.spec.ts \
  apps/core/src/modules/fulfillment/stock-allocation/stock-allocation.judge.integration.spec.ts \
  apps/core/src/modules/inventory/shared/services/metrics.service.ts \
  apps/core/src/modules/fulfillment/fulfillment.module.ts
git commit -m "[core] 저장된 재고 배정이 함수 결과와 다른 줄을 하루 한 번 센다(고치지 않는다)"
```

---

### Task 5: 잠금 절차가 기대는 Postgres 사실

스펙 §10 의 절차는 «savepoint 안에서 잡은 잠금은 그 savepoint 를 되돌리면 풀린다»에 기댄다. 2단계 계획을 쓰기 전에 이 저장소의 드라이버·트랜잭션 방식에서 참인지 스펙으로 못 박는다.

**Files:**
- Create: `apps/core/src/modules/fulfillment/stock-allocation/allocation-lock-facts.integration.spec.ts`
- Modify: `docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md` (§10 끝)

**Interfaces:**
- Consumes: `acquireStockAvailabilityLock` (`inventory/shared/locks/stock-availability-lock.ts`), `makeDb` (`fulfillment/services/__support__`).
- Produces: 스펙 §10 에 «확인된 사실» 문단.

- [ ] **Step 1: 통합 테스트를 쓴다**

연결 둘(A, B)을 `makeDb` 로 따로 연다. A 의 바깥 트랜잭션은 테스트 끝에 롤백한다(커밋하지 않는다).

```ts
it('savepoint 안에서 잡은 행 잠금은 그 savepoint 를 되돌리면 풀린다', async () => {
  // 준비: 창고 한 행을 트랜잭션 밖에서 넣는다(커밋형 — B 가 봐야 한다. unique 접미사, afterEach 에서 지운다)
  // A: 바깥 tx 안에서 tx.transaction(async (sp) => { SELECT id FROM warehouses WHERE id = X FOR UPDATE; throw 표식 }) 를 catch
  // A 의 바깥 tx 가 열린 채로 — B: SELECT id FROM warehouses WHERE id = X FOR UPDATE NOWAIT 이 성공한다
});

it('savepoint 안에서 잡은 advisory xact 잠금도 풀린다', async () => {
  // A: 바깥 tx 안에서 tx.transaction(async (sp) => { acquireStockAvailabilityLock(sp, sku, wh); throw … }) 를 catch
  // B: SELECT pg_try_advisory_xact_lock(hashtext('<sku>:<wh>')) 가 true
});

it('savepoint 를 되돌리지 않으면 둘 다 바깥 tx 가 끝날 때까지 잡혀 있다', async () => {
  // 대조군: 되돌리지 않은 경우 B 의 NOWAIT 가 실패하고 pg_try_advisory_xact_lock 이 false
});
```

- [ ] **Step 2: 돌린다**

Run: `COMPOSE_PROJECT_NAME=almondyoung-server npm run test:core:integration:local -- allocation-lock-facts`
Expected: PASS (3 tests).

**하나라도 실패하면 여기서 멈추고 보고한다** — 스펙 §10 의 절차를 다시 정해야 하고, 그것은 설계 결정이다. 테스트를 통과하게 고치지 않는다.

- [ ] **Step 3: 스펙 §10 끝에 결과를 적는다**

통과했으면 다음 문단을 더한다(실패했으면 Step 2 의 지시를 따른다):

```markdown
**확인된 사실(1단계 Task 5, `allocation-lock-facts.integration.spec.ts`)**: 이 저장소의 트랜잭션 방식(drizzle `tx.transaction` = savepoint)에서
savepoint 안에서 잡은 행 잠금과 advisory xact 잠금은 그 savepoint 를 되돌리면 풀리고, 되돌리지 않으면 바깥 트랜잭션이 끝날 때까지 잡혀 있다.
위 절차 2~3 은 이 사실에 기댄다.
```

- [ ] **Step 4: 커밋**

```bash
git add apps/core/src/modules/fulfillment/stock-allocation/allocation-lock-facts.integration.spec.ts docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md
git commit -m "[core] 재고 배정 잠금 절차가 기대는 savepoint 잠금 해제를 스펙으로 못 박는다"
```

---

### Task 6: 순수성 가드

**Files:**
- Create: `apps/core/src/modules/fulfillment/stock-allocation/allocation-purity.guard.spec.ts`

**Interfaces:**
- Consumes: Task 1·2·3 의 파일(텍스트로 읽는다).

- [ ] **Step 1: 가드 스펙을 쓴다** (`shipment-writes.guard.spec.ts` 와 같은 파일 스캔 방식)

```ts
it('allocate.ts 와 allocation-diff.ts 는 타입 말고는 아무것도 import 하지 않는다', () => {
  // allocate.ts: import 문이 0개
  // allocation-diff.ts: './allocate', './allocation-inputs.reader' 에서 온 `import type` 과 `allocate` 뿐
});

it('수요 줄의 타입에 예약에서 온 값이 없다', () => {
  // allocate.ts 본문에 /reserv|requestedAt|requested_at|stateReason/i 가 없다
});

it('readAllocationInputs 의 줄 쿼리는 예약 테이블로 순서를 정하지 않는다', () => {
  // allocation-inputs.reader.ts 에 /ORDER BY/i 가 없다 (정렬은 allocate 의 일)
  // 그리고 /requested_at|requestedAt|demand_requested_at|demandRequestedAt|short-pick/ 가 없다
});

it('이 폴더의 스펙 아닌 파일은 DB 에 쓰지 않는다(1단계)', () => {
  // stock-allocation/*.ts 중 *.spec.ts 가 아닌 파일에 /\.insert\(|\.update\(|\.delete\(|INSERT INTO|UPDATE |DELETE FROM/ 가 없다
});
```

마지막 케이스 위에 주석: «2단계에서 settle 이 들어오면 이 케이스를 „쓰는 파일은 settle 하나“로 바꾼다».

- [ ] **Step 2: 돌린다**

Run: `npx jest --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocation-purity.guard.spec.ts`
Expected: PASS (4 tests). 실패하면 Task 1~4 의 코드를 고친다(가드를 느슨하게 하지 않는다).

- [ ] **Step 3: 가드가 실제로 잡는지 확인한다**

`allocate.ts` 의 `DemandLine` 에 `reservedQty: number` 를 잠깐 더하고 같은 명령을 돌린다. Expected: FAIL. 되돌린다.

- [ ] **Step 4: 커밋**

```bash
git add apps/core/src/modules/fulfillment/stock-allocation/allocation-purity.guard.spec.ts
git commit -m "[core] 재고 배정 함수가 예약 이력을 읽거나 DB 에 쓰지 않게 지킨다"
```

---

### Task 7: 게이트와 PR

- [ ] **Step 1: 타입 검사** — Run: `npm run type-check` · Expected: 에러 0
- [ ] **Step 2: 유닛 전체** — Run: `npx jest --maxWorkers=2` · Expected: 실패 0 (E2E 스택이 떠 있으면 먼저 내린다)
- [ ] **Step 3: core 통합 중 건드린 범위** — Run: `COMPOSE_PROJECT_NAME=almondyoung-server npm run test:core:integration:local -- "(stock-allocation|stock-priority|sellmate)"` · Expected: 실패 0
- [ ] **Step 4: 린트** — Run: `npm run lint` · Expected: 이 PR 이 건드린 파일에 남은 오류 0
- [ ] **Step 5: PR 을 연다** — 본문은 `mattpocock-skills:pr` 를 따른다. 본문에 반드시 적을 것:
  - 배포는 core 한 번, 마이그 없음. 기존 예약 동작은 바뀌지 않는다.
  - 배포 뒤 볼 것: 다음 03:15(KST) 뒤 core 로그의 판정 한 줄과 새 게이지(`…stock_allocation_drift_lines`). 이 숫자와 `maxShipmentsPerKey` 가 2단계 계획의 입력이다.
  - 설계·진단 문서가 같은 PR 에 실려 있다.

## 2단계 계획을 쓸 때 가져갈 것

- 라이브 판정 결과: `driftedLines`, `shipmentsLosing`, `maxShipmentsPerKey`.
- Task 5 의 결과(통과 / 절차 재설계).
- `readAllocationInputs` 의 순위 출처를 `fulfillment_order_items` 의 새 칼럼으로, `fillOrder` 를 `shipment_lines` 의 새 칼럼으로 바꾼다(스펙 §2·§3).
- Task 6 의 마지막 가드를 «쓰는 파일은 settle 하나»로 바꾼다.
