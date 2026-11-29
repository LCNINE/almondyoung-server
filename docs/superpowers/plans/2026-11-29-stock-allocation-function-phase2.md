# 재고 배정 순수 함수 — 2단계(순위 칼럼·맞추기 배선·순위 명령·화면·워커 끄기) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 예약 행을 고치는 길을 «맞추기(settle)» 하나로 줄이고, 입력(재고·수요·순위)이 바뀌는 트랜잭션 안에서 그 (창고, SKU)를 `allocate` 결과에 맞추며, 사람이 주문의 순위(우선·보통·후순위·보류)를 미리보기와 함께 바꿀 수 있게 한다. 10초 워커와 입고 직후 재시도는 없앤다.

**Architecture:** `fulfillment/stock-allocation/` 에 맞추기(`StockAllocationSettler`)를 두고, 원장 쪽은 inventory 가 선언한 포트로, 상자 쪽은 커널을 부르는 명령이 끝에서 한 번 부른다. 순위는 `fulfillment_order_items.allocation_tier` 에 두고 새 명령(`allocation-tier/`)이 미리보기·적용·기록을 한 트랜잭션으로 묶는다. 미리보기·적용·판정자는 같은 `allocate` 를 쓴다.

**Tech Stack:** NestJS, Drizzle ORM(postgres.js), Jest, `@app/db`, `@app/cron-once`, Next.js(admin-web), TanStack Query.

**Spec:** `docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md` (전환 §2). 1단계 계획 `docs/superpowers/plans/2026-11-29-stock-allocation-function-phase1.md`. 배경 `docs/order-fulfillment-model-assessment-2026-11.md`.

**이 계획이 다루지 않는 것:** 전환 §3(칼럼·옛 라우트 지우기). 2단계가 배포된 뒤 따로 계획한다. 라이브 판정 숫자는 기다리지 않는다(사용자 결정 2026-11-29) — 배포 전 건전성 확인용으로만 본다.

**경로 줄임:** `F/` = `apps/core/src/modules/fulfillment/`, `I/` = `apps/core/src/modules/inventory/`, `A/` = `apps/admin-web/src/`, `RSV` = `F/services/shipment-reservation.service.ts`. 줄번호는 기준 커밋 `00214ee12` 의 것이다 — 어긋나면 이름으로 찾는다.

## PR 경계

| PR | 내용 | 머지 뒤 develop 을 배포하면 |
|---|---|---|
| 1 | 칼럼(expand)·기록 테이블·맞추기 본체·잠금 절차 | 휴면. 옛 경로가 그대로 돈다. `migrate → deploy` |
| 2 | 배선·옛 예약 명령 제거·워커 끄기·무작위 시나리오 검사·부하·동시성 측정 | 배정이 함수를 따른다. 옛 우선할당·예약 해제 라우트는 409 안내만 답한다 |
| 3 | 순위 명령·미리보기·읽기 모델·일괄 맞추기 운영 명령(core) | 순위 API 가 열린다 |
| 4 | admin-web 화면 | 화면이 순위로 바뀐다 |

PR 2·3·4 는 차례로 쌓아 한자리에서 머지하고 **한 번에 배포한다.** PR 2 만 실린 배포는 깨지지 않지만 그동안 사람이 순위를 바꿀 길이 없다. PR 1 은 따로 먼저 배포해도 된다.

## Global Constraints

- 다시 계산은 예약 행이나 그 이력을 **입력으로 읽지 않는다.** 순서는 `allocate` 만 정한다(`allocation-purity.guard.spec.ts`).
- 작업에 들어간 상자(고정분)의 예약은 맞추기·순위 변경으로 움직이지 않는다.
- 어긋남을 조용히 고치는 주기 작업을 넣지 않는다. 판정자는 고치지 않는다.
- 미리보기와 적용은 같은 `allocate` 로 계산한다. 규칙을 SQL 로 한 벌 더 쓰지 않는다(목록 정렬용 `allocationOrderSql` 은 예외이고 Task 15 의 스펙이 `allocate` 와 견준다).
- 순위 값: `priority`(우선) · `normal`(보통, 기본) · `low`(후순위) · `hold`(보류). 화면에서 보통은 표시하지 않는다.
- 호출 순서는 **배정 → 판매 가능 수량**이다. 여러 걸음인 명령은 상태가 맞아떨어진 끝에서 한 번 맞춘다.
- 잠금 순서는 «상자 묶음(출고주문 항목 → 상자 → 줄 → 확정 예약 행) → (SKU, 창고) advisory 잠금»이다. 새 코드는 이 순서를 지키고, 못 지키는 자리(원장 명령)는 Task 4·8 의 `lockBoxes` 를 먼저 지난다.
- 칼럼·라우트는 지우지 않는다(expand 만). 쓰기를 멈추는 것까지가 이 단계다.
- 트랜잭션은 `DbService.run(fn, tx)` 하나로 잇는다. 클래스마다 `inTx` 를 만들지 않는다. public 메서드는 `tx?: DbTx` 를 마지막에, private 은 `tx: DbTx` 를 받는다.
- Inventory 쿼리 규칙: `db.query.*`·`with` 관계 금지. `as` 는 `execute()` 원시 결과 타이핑처럼 이미 문서화된 캐스트만.
- 요청 밖에서 core DB 에 닿는 코드는 `DbService.forEachDatabase` 안에서 돈다. 기본 테넌트 폴백을 넣지 않는다.
- 공개 레포다 — 테넌트 값을 코드·문서·커밋·PR 에 적지 않는다.
- 통합 스펙은 `describeIfDb`(= `process.env.DATABASE_URL`)로 감싸고 스펙 안에서 `dotenv.config()` 를 부르지 않는다.
- 통합 스펙 실행(워크트리): 스크래치 DB 에 직접 붙인다 — `DATABASE_URL=postgres://…/core_alloc_scratch npx jest --runInBand --runTestsByPath <파일>`. `npm run test:core:integration:local` 러너는 워크트리에서 postgres 컨테이너를 재생성하므로 쓰지 않는다. 스크래치 DB 는 `createdb` 뒤 `npx drizzle-kit migrate --config apps/core/drizzle.config.ts` 로 준비한다.
- 검증 게이트: `npm run type-check` 에러 0, `npx jest --maxWorkers=2` 실패 0. E2E 스택이 떠 있으면 둘 다 돌리지 않는다. admin-web 은 `npm run test:admin-web` 과 `(cd apps/admin-web && npx tsc --noEmit)`.
- 마이그 이름은 뜻을 적는다. 일반 생성과 `--custom` 생성을 연달아 돌릴 때는 사이에 `sleep 2`(같은 초면 스냅샷이 덮인다). 생성한 SQL 은 스크래치 DB 에서 먼저 돌려 본다.
- 작업자 문구는 현장 말로, 필요한 것만.

## Review Focus

1. **나눌 재고가 음수인 키를 맞춘다**(실물이 고정분보다 적다 — 실사 전 흔하다). 기대: 던지지 않고 draft 줄의 예약이 전부 0 이 되며 고정분은 그대로다. → Task 3.
2. **수요 줄이 하나도 없는 SKU 의 원장 이벤트**(입고의 대부분). 기대: 맞추기가 잠금을 하나도 잡지 않고 쓰기 없이 끝난다. → Task 3, Task 8.
3. **순위를 바꾸려는 주문의 상자가 전부 작업 중이다.** 기대: 미리보기는 «작업 중이라 영향 없음»만 보이고, 적용은 값과 기록만 남기며 예약은 한 행도 안 바뀐다. → Task 17, Task 18.
4. **미리 본 뒤 적용 전에 입고·다른 순위 변경이 끼어든다.** 기대: 409 `ALLOCATION_TIER_PREVIEW_STALE`, 아무것도 안 바뀌고, 다시 미리 보면 된다. 같은 `Idempotency-Key` 로 다시 보내면 첫 응답을 그대로 받는다. → Task 18.
5. **같은 품절 SKU 를 다투는 두 명령이 동시에 돈다.** 기대: 둘 다 끝나거나 한쪽이 409 `STOCK_ALLOCATION_BUSY`(«다시 시도해 주세요»)를 받는다. 멈춰 서거나 500 이 나지 않는다. → Task 4, Task 16.

## File Structure

| 파일 | 책임 |
|---|---|
| `I/schema/inventory.schema.ts` | (수정) 칼럼 둘, 기록 테이블 셋 |
| `F/stock-allocation/allocation-inputs.reader.ts` | (수정) 순위·줄 순서를 새 칼럼에서, 키를 주면 빈 키도, 떠돌이 예약 |
| `F/stock-allocation/allocation-settler.ts` | 맞추기 — 예약 행을 고치는 유일한 길 |
| `F/stock-allocation/allocation-locks.ts` | 잠금 절차(어림 → savepoint → 잠금 → 다시 계산 → 넓히기) |
| `F/stock-allocation/settle-cause.ts` | 맞춘 까닭 타입과 `state_reason` 문자열 |
| `F/stock-allocation/new-item-tier.ts` | 나중에 생긴 항목의 순위 규칙(순수 함수) |
| `F/stock-allocation/allocation-order.sql.ts` | 목록 정렬용 SQL 조각 |
| `F/stock-allocation/stock-allocation.module.ts` | inventory 가 import 하는 소형 모듈(포트 구현 등록) |
| `F/stock-allocation/allocation-scenarios.integration.spec.ts` + `__support__/scenario-*.ts` | 무작위 시나리오 검사 |
| `F/stock-allocation/allocation-load.integration.spec.ts` | 부하·동시성 측정 |
| `F/stock-allocation/allocation-wiring.guard.spec.ts` | 새 가드 셋 |
| `I/shared/ports/stock-allocation.port.ts` | inventory 가 선언하는 포트 |
| `F/allocation-tier/tier-change.preview.ts` | 미리보기 순수 함수 |
| `F/allocation-tier/allocation-tier.reader.ts` · `.manager.ts` · `.service.ts` | 순위 명령 |
| `F/controllers/allocation-tier.controller.ts` · `F/dto/allocation-tier.dto.ts` | 라우트·DTO |
| `scripts/ops/settle-stock-allocation.ts` | 테넌트 DB 하나를 통째로 맞추는 운영 명령 |
| `A/features/order/allocation-tier/*` | 순위 고르기·미리보기 창·문구 |

---

# PR 1 — 칼럼과 맞추기 본체

브랜치 `feat/stock-allocation-phase2`(이 계획이 실린 브랜치)에서 시작한다.

### Task 1: 칼럼과 기록 테이블(expand)

**Files:**
- Modify: `I/schema/inventory.schema.ts` (`fulfillment_order_items` :3597, `shipment_lines` :2670)
- Modify: `F/stock-allocation/allocation-inputs.reader.ts`
- Modify: `F/stock-priority/stock-priority.manager.ts:176` (`setAllocation`)
- Create: `apps/core/drizzle/<timestamp>_add-allocation-tier-and-fill-order.sql` (생성), `…_backfill-allocation-tier-from-stock-priority.sql` (`--custom`)
- Test: `F/stock-allocation/allocation-inputs.reader.integration.spec.ts`

**Interfaces:**
- Produces (스키마):

```ts
// fulfillment_order_items
allocationTier: varchar('allocation_tier', { length: 16 }).$type<AllocationTier>().notNull().default('normal')
// check ck_fulfillment_order_items_allocation_tier: IN ('priority','normal','low','hold')
// shipment_lines
fillOrder: integer('fill_order').notNull().default(0)

// 순위 변경 기록 (Task 18 이 쓴다)
allocationTierChanges      // id, actor_id, reason varchar(500) NN, reason_code, request_channel, cs_case_id, note,
                           // idempotency_key NN unique, preview_token varchar(64) NN, created_at
allocationTierChangeItems  // change_id FK cascade, fulfillment_order_item_id FK restrict, from_tier, to_tier — PK(change_id, item)
allocationTierChangeEffects// change_id FK cascade, shipment_line_id FK restrict, shipment_id, sku_id, warehouse_id,
                           // from_qty int, to_qty int — PK(change_id, shipment_line_id); index (shipment_id)
```

`AllocationTier` 는 `F/stock-allocation/allocate.ts` 에서 type-only import 한다(스키마는 값 import 를 늘리지 않는다).

- [ ] **Step 1: 실패하는 테스트를 쓴다** — 기존 통합 스펙에 더한다.

```ts
it('순위는 출고주문 항목의 칼럼에서, 줄 순서는 줄의 칼럼에서 읽는다', async () => {
  await inRollbackTx(db, async (tx) => {
    const world = await seedWorld(tx, 0);
    const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
    await setTier(tx, box, 'hold');           // fulfillment_order_items.allocation_tier
    await setFillOrder(tx, box.lineId, 3);    // shipment_lines.fill_order
    const [input] = await readAllocationInputs(tx, [world]);
    expect(input.lines[0]).toMatchObject({ tier: 'hold', fillOrder: 3 });
  });
});
```

`setTier`·`setFillOrder` 는 `__support__/allocation-world.ts` 에 더한다(직접 UPDATE).

- [ ] **Step 2: 실패를 확인한다** — Run: `DATABASE_URL=… npx jest --runInBand --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.integration.spec.ts`. Expected: 칼럼 없음으로 FAIL.

- [ ] **Step 3: 스키마를 고치고 마이그를 만든다**

```bash
npm run db:generate:core -- --name add-allocation-tier-and-fill-order
sleep 2
npm run db:generate:core -- --name backfill-allocation-tier-from-stock-priority --custom
```

custom SQL 본문:

```sql
UPDATE fulfillment_order_items item
   SET allocation_tier = 'priority'
  FROM fulfillment_orders fo
 WHERE fo.id = item.fulfillment_order_id
   AND fo.stock_allocation = 'priority'
   AND item.allocation_tier = 'normal';
```

스크래치 DB 에 `npx drizzle-kit migrate --config apps/core/drizzle.config.ts` 로 적용해 본다.

- [ ] **Step 4: 읽는 쪽을 새 칼럼으로 바꾼다** — `readAllocationInputs` 의 `fo.stock_allocation` 을 `item.allocation_tier` 로, `fillOrder: 0` 을 `line.fill_order` 로. `demandLinesSql` 주석의 «2단계에 생긴다»를 지운다.

- [ ] **Step 5: 옛 우선할당이 새 칼럼도 쓰게 한다** — `setAllocation(ids, value, trx)` 가 같은 출고주문의 항목 `allocation_tier` 를 `value` 로 함께 쓴다(`'normal'|'priority'` 그대로). PR 2 가 이 파일을 비울 때까지 판정자가 맞는 순위를 본다.

- [ ] **Step 6: 통과를 확인하고 커밋한다** — `schema.ts` + 마이그 SQL 둘 + `drizzle/meta/` 를 **한 커밋**에.

```bash
git commit -m "[core] 출고주문 항목에 배정 순위, 상자 줄에 채우는 순서 칼럼을 더한다"
```

### Task 2: 맞추기가 읽는 상태

**Files:**
- Modify: `F/stock-allocation/allocation-inputs.reader.ts`
- Modify: `F/stock-allocation/stock-allocation.judge.ts`, `allocation-diff.ts`
- Test: `F/stock-allocation/allocation-inputs.reader.integration.spec.ts`, `allocation-diff.spec.ts`

**Interfaces:**
- Produces:

```ts
/** 수요 줄도 고정분도 아닌 확정 예약 — 살아 있지 않은 상자(canceled·superseded·shipped·delivered)의 줄에 남은 것. 맞추기가 푼다. */
export interface StrayReservation { reservationId: string; lineId: string; shipmentId: string; qty: number }

export interface AllocationInput extends StockKey {
  onHand: number; pinnedQty: number; freeQty: number; lines: DemandLine[];
  strays: StrayReservation[];   // 새로
}

/** `keys` 를 주면 **그 키 전부**를 돌려준다(수요 줄이 없어도 lines: []). 안 주면 수요 줄이나 떠돌이 예약이 있는 모든 키. */
export function readAllocationInputs(trx: DbTx, keys?: readonly StockKey[]): Promise<AllocationInput[]>;

/** 한 키의 고정분만. 원장 명령의 차감 가드가 쓴다(Task 9). */
export function readPinnedQty(trx: DbTx, key: StockKey): Promise<number>;
```

고정분의 정의를 좁힌다: 확정 예약 가운데 **살아 있는 상자**(`ACTIVE_SHIPMENT_STATUSES`, `F/fulfillment-order/fulfillment-order-projection.ts`)의 줄에 붙었고 수요 줄이 아닌 것. 살아 있지 않은 상자의 것은 `strays` 다. `DriftSummary` 에 `strayReservations: number` 를 더하고 판정자가 로그에 싣는다(고치지 않는다).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('키를 주면 수요 줄이 없는 키도 돌려준다', …  expect(await readAllocationInputs(tx, [emptyKey])).toEqual([
  expect.objectContaining({ ...emptyKey, onHand: 5, pinnedQty: 0, freeQty: 5, lines: [], strays: [] }) ]));

it('취소된 상자의 줄에 남은 확정 예약은 고정분이 아니라 떠돌이다', …
  // addOrder 로 2개 예약 → 상자를 canceled 로 직접 UPDATE
  expect(input).toMatchObject({ pinnedQty: 0, freeQty: 5, strays: [{ lineId: box.lineId, qty: 2 }] }));

it('planned 상자의 확정 예약은 고정분이다', … expect(input).toMatchObject({ pinnedQty: 2, freeQty: 3, lines: [], strays: [] }));
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** — 합계 문장의 `reserved` 를 상자 상태로 갈라 한 문장에서 읽는다(torn read 를 막는 기존 구조 유지). 정렬 금지·순번 장치 금지 가드는 그대로 통과해야 한다.
- [ ] **Step 4: 통과 확인, 판정자 통합 스펙도 다시 돌린다** → **Step 5: 커밋** `[core] 배정 입력 읽기가 빈 키와 떠돌이 예약을 낸다`.

### Task 3: 맞추기(settle) — 한 트랜잭션 안의 본체

**Files:**
- Create: `F/stock-allocation/settle-cause.ts`, `F/stock-allocation/allocation-settler.ts`
- Modify: `RSV` — `recompute`·`bumpReservationVersions` 는 그대로 쓴다(K2 가드의 허용 목록을 건드리지 않는다)
- Test: `F/stock-allocation/allocation-settler.integration.spec.ts`

**Interfaces:**
- Consumes: `readAllocationInputs`, `readCurrentAllocation`, `allocate`, `RSV.recompute(shipmentId, tx)`, `RSV.bumpReservationVersions(ids, tx)`, `UnifiedReservationService.recalculateSellableForSku(skuId, tx)`, Task 4 의 `withAllocationLocks`.
- Produces:

```ts
// settle-cause.ts
export type SettleCause =
  | { kind: 'ledger'; eventId: string }
  | { kind: 'shipment'; operation: string; shipmentId: string }   // 줄·상자 변경. operation 예: 'open','amend','split','cancel','return-to-draft'
  | { kind: 'tier-change'; changeId: string }
  | { kind: 'bulk'; runId: string };
/** `alloc:<kind>:<id>` — 128자 안. 예: alloc:tier-change:<uuid> */
export function stateReasonOf(cause: SettleCause): string;

// allocation-settler.ts
export interface SettledLine { lineId: string; shipmentId: string; skuId: string; warehouseId: string; fromQty: number; toQty: number }
export interface SettleResult { changed: SettledLine[]; releasedStrays: number }
export interface SettleOptions { /** 부르는 쪽이 곧 판매 가능 수량을 다시 계산한다(원장 경로) */ sellableByCaller?: boolean }

@Injectable()
export class StockAllocationSettler {
  /** 주어진 키들을 `allocate` 결과에 맞춘다. 반드시 부르는 쪽 트랜잭션 안에서 돈다. 키가 비면 아무것도 하지 않는다. */
  settle(keys: readonly StockKey[], cause: SettleCause, tx: DbTx, options?: SettleOptions): Promise<SettleResult>;
}
```

적용 규칙(스펙 §4):
- 한 키 안에서 **줄이는 줄을 먼저, 늘리는 줄을 나중에** 쓴다.
- draft 줄의 확정 행은 줄당 하나. 목표 0 → 행을 `released` + `state_reason` + `invalidated_at`. 목표 > 0 이고 행이 여럿 → 가장 오래된 행의 수량을 목표로 고치고 나머지는 `released`. 행이 없음 → INSERT(`target_type='SHIPMENT_LINE'`, `status='confirmed'`, `reason='stock-allocation'`). `requested_at` 은 쓰지 않는다.
- 떠돌이 예약은 `released` 로.
- 배정이 바뀐 상자마다(id 순) `bumpReservationVersions` → `recompute`. 안 바뀐 상자는 건드리지 않는다.
- 확정 합이 바뀐 SKU 는 `recalculateSellableForSku`(단 `sellableByCaller` 면 건너뛴다).
- 예약 행 INSERT 는 `UnifiedReservationService.reserveStock` 을 거치지 않는다(가용 확인을 다시 하면 함수와 두 벌이 된다).

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `wireLogistics` 로 세계를 만들고 `addOrder`(1단계 헬퍼, 옛 경로로 예약을 잡는다) 뒤 직접 UPDATE 로 입력을 바꾼 다음 맞춘다.

```ts
it('먼저 발견한 주문이 못 받고 있으면 뒤 주문의 재고를 옮긴다', async () => {
  // 재고 5. A(3, 01-02 발견) 가 3 을, B(4, 01-01 발견) 가 2 를 쥐고 있다
  const result = await settler.settle([world], { kind: 'bulk', runId: 'spec' }, tx);
  expect(await confirmedByLine(tx)).toEqual({ [a.lineId]: 1, [b.lineId]: 4 });
  expect(result.changed.map((line) => line.lineId).sort()).toEqual([a.lineId, b.lineId].sort());
  expect((await judge.judgeIn(tx, [world])).driftedLines).toBe(0);
});
it('보류로 바꾸면 쥔 재고를 놓고 판매 가능 수량이 는다', …);           // setTier(hold) → 예약 0, released 행의 state_reason = 'alloc:bulk:spec'
it('이미 맞으면 한 행도 쓰지 않고 reservation_version 도 그대로다', …);  // changed: [], 버전 불변
it('바뀐 상자의 reservation_version 이 오르고 reserved_qty 가 확정 합과 같다', …);
it('한 줄에 확정 행이 여럿이면 하나로 합친다', …);                       // 행을 직접 둘로 쪼갠 뒤 settle → confirmed 행 1개
it('떠돌이 예약을 푼다', …);                                            // 상자를 canceled 로 → releasedStrays: 1
it('나눌 재고가 음수면 던지지 않고 draft 줄을 전부 0 으로 한다', …);      // Review Focus 1: planned 상자 4, 원장을 2 로 낮춤 → draft 0, planned 예약 4 그대로
it('수요 줄도 떠돌이도 없는 키는 쓰기 없이 끝난다', …);                   // Review Focus 2: changed: [], releasedStrays: 0
it('여러 키를 한 번에 맞춘다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** (`settle` 본체는 Task 4 의 `withAllocationLocks` 콜백 안에서 «읽기 → `allocate` → 차이 → 적용»을 돈다. Task 4 를 끝내기 전에는 잠금 없이 같은 순서로 돌려 이 태스크의 스펙을 통과시킨다.)
- [ ] **Step 4: 통과 확인** → **Step 5: 커밋** `[core] 재고 배정 맞추기 — 한 (창고, SKU)의 예약 행을 함수 결과에 맞춘다`.

### Task 4: 잠금 절차와 동시성 스펙

**Files:**
- Create: `F/stock-allocation/allocation-locks.ts`
- Modify: `F/stock-allocation/allocation-settler.ts`
- Test: `F/stock-allocation/allocation-locks.concurrency.integration.spec.ts`

**Interfaces:**
- Consumes: `lockShipmentConnectedComponentGraph(tx, seedFulfillmentOrderItemIds)` (RSV:269), `acquireStockAvailabilityLocks(trx, pairs)`, `tx.transaction`(= savepoint, 1단계 `allocation-lock-facts` 가 확인한 사실).
- Produces:

```ts
export const SETTLE_LOCK_ATTEMPTS = 3;
/** 잠근 집합 밖의 상자가 바뀌어야 한다 — savepoint 를 되돌리고 넓혀 다시 한다 */
export class WidenLocks extends Error { constructor(readonly fulfillmentOrderItemIds: string[]) }

/**
 * 절차(스펙 §10):
 *  1) estimate() — 잠금 없이 «바뀔 줄의 출고주문 항목 id» 를 어림한다
 *  2) savepoint 를 열고 그 항목들의 상자 묶음을 잠근 뒤 keys 의 (SKU, 창고) 잠금을 잡는다
 *  3) body(locked) — 잠금 아래에서 다시 계산한다. 잠근 집합 밖이 필요하면 WidenLocks 를 던진다
 *  4) WidenLocks 면 savepoint 가 되돌려지고(잠금이 풀린다) 넓힌 집합으로 2) 부터. SETTLE_LOCK_ATTEMPTS 를 넘기면
 *     ConflictError('잠시 뒤 다시 시도해 주세요', code STOCK_ALLOCATION_BUSY)
 * 드라이버가 40P01(교착)을 내면 같은 ConflictError 로 바꿔 던진다 — 500 이 아니라 409 다.
 */
export function withAllocationLocks<T>(
  tx: DbTx, keys: readonly StockKey[],
  estimate: () => Promise<string[]>,
  body: (lockedItemIds: ReadonlySet<string>) => Promise<T>,
): Promise<T>;

/** 원장 명령이 (SKU, 창고) 잠금을 잡기 **전에** 부른다 — 그 변화로 배정이 바뀔 상자를 미리 잠가 순서를 지킨다. */
export function lockBoxesForStockChange(tx: DbTx, changes: readonly { warehouseId: string; skuId: string; delta: number }[]): Promise<void>;
```

`lockBoxesForStockChange` 는 `freeQty + delta` 로 `allocate` 를 돌려 지금 배정과 다른 줄의 항목을 잠근다(savepoint 없이). 어림이 빈 집합이면 아무것도 잠그지 않는다.

`ConflictError` 에 code 를 싣는 방식은 `F/stock-priority/stock-priority.errors.ts` 를 본다.

- [ ] **Step 1: 실패하는 동시성 스펙을 쓴다** — 연결 둘(`makeDb` ×2), 커밋하는 데이터라 유일한 창고·SKU 를 쓰고 `afterAll` 에서 지운다. `Promise.race` 로 5초 안에 끝나는지 본다.

```ts
it('맞추기가 상자의 재고를 빼는 동안 그 상자의 plan 은 기다렸다가 SHIPMENT_NOT_FULLY_RESERVED 로 거절된다', …);
it('plan 이 먼저 끝나면 맞추기는 그 상자를 고정분으로 보고 건드리지 않는다', …);
it('같은 키를 두 연결이 동시에 맞춰도 결과가 같고 판정 차이가 0 이다', …);
it('어림한 뒤 잠그기 전에 새 수요 줄이 끼어들면 넓혀서 다시 한다', …);      // estimate 와 body 사이에 다른 연결이 주문을 커밋
it('SETTLE_LOCK_ATTEMPTS 번 넓혀도 안 되면 STOCK_ALLOCATION_BUSY 409 다', …); // body 가 매번 WidenLocks 를 던지게 주입
it('두 SKU 를 반대 순서로 다투는 두 명령은 멈춰 서지 않는다 — 둘 다 끝나거나 한쪽이 STOCK_ALLOCATION_BUSY 다', …); // Review Focus 5
it('입고 명령이 lockBoxesForStockChange 를 먼저 지나면 그 상자를 쥔 명령과 교착하지 않는다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현하고 `settle` 을 이 절차 위에 올린다** → **Step 4: 통과 확인(동시성 스펙은 20회 반복해 흔들림이 없는지 본다: `for i in $(seq 20); do … || break; done`)**.
- [ ] **Step 5: 절차가 성립하지 않으면 멈춘다** — 위 스펙 가운데 «멈춰 서지 않는다»를 절차 안에서 만족시킬 수 없으면 테스트를 고치지 말고, 재현 스펙과 함께 사람에게 보고한다(스펙 §10 을 다시 정해야 한다).
- [ ] **Step 6: 커밋** `[core] 재고 배정 맞추기의 잠금 절차 — 어림하고 잠근 뒤 다시 계산한다`.

### Task 5: 가드 갱신과 PR 1

**Files:**
- Modify: `F/stock-allocation/allocation-purity.guard.spec.ts`

- [ ] **Step 1: 마지막 케이스를 바꾼다** — «이 폴더의 스펙 아닌 파일 가운데 DB 에 쓰는 것은 `allocation-settler.ts` 하나다»(`expect(writers).toEqual(['allocation-settler.ts'])`). `allocation-settler.ts`·`allocation-locks.ts` 에도 «정렬하지 않고 순번 장치를 읽지 않는다» 검사를 건다(`ORDER BY` 는 잠금용 `lockShipmentConnectedComponentGraph` 안에만 있고 이 폴더 밖이다).
- [ ] **Step 2: 게이트** — `npm run type-check`, `npx jest --maxWorkers=2`, 이 PR 의 통합 스펙 전부.
- [ ] **Step 3: PR** — 제목 `[core] 재고 배정 2단계 ①: 순위·줄 순서 칼럼과 맞추기 본체(휴면)`. 본문: 배포 순서 `migrate → deploy`(expand), 마이그 미리보기 SQL, «옛 경로가 그대로 돈다».

---

# PR 2 — 배선, 옛 예약 명령 제거, 워커 끄기

PR 1 위에 쌓는다. 이 PR 의 수용 기준은 Task 6 의 무작위 시나리오 검사가 전 동작에서 초록인 것과 Task 16 의 측정이다.

### Task 6: 무작위 시나리오 검사의 뼈대

**Files:**
- Create: `F/stock-allocation/__support__/scenario-world.ts`, `scenario-ops.ts`, `scenario-invariants.ts`
- Create: `F/stock-allocation/allocation-scenarios.integration.spec.ts`

**Interfaces:**
- Consumes: `wireLogistics`, `assembleOutbound(tx)`(`F/services/__support__/simple-outbound-wiring.ts:59` — `planning`·`batches`·`dispatch`·`withdrawals`), `receiveStock`, `seedSalesOrder`·`seedMatching`, `assertStockConsistent`·`assertFulfillmentInvariantsFor`(`logistics-assertions.ts`), `StockAllocationJudge.judgeIn`.
- Produces:

```ts
// scenario-world.ts
export interface ScenarioWorld { warehouseId: string; locationId: string; skuIds: string[]; orders: ScenarioOrder[]; services: ScenarioServices }
export function seedScenarioWorld(tx: DbTx, random: () => number): Promise<ScenarioWorld>;   // 창고 1, SKU 3

// scenario-ops.ts — 실제 서비스만 부른다. 예약 행·원장을 직접 고치지 않는다
export interface ScenarioOp {
  name: string;
  /** 지금 세계에서 할 수 있으면 실행하고 true. 할 수 없으면(대상 없음) false. 도메인 거절(409 등)은 삼키고 true */
  run(tx: DbTx, world: ScenarioWorld, random: () => number): Promise<boolean>;
}
export const SCENARIO_OPS: ScenarioOp[];

// scenario-invariants.ts
/** 매 걸음 뒤 부른다. 깨지면 씨앗·걸음·동작 이름을 메시지에 싣는다 */
export function assertAllocationHolds(tx: DbTx, world: ScenarioWorld, before: PinnedSnapshot, context: string): Promise<void>;
export function snapshotPinned(tx: DbTx, world: ScenarioWorld): Promise<PinnedSnapshot>;
```

매 걸음 뒤 확인하는 것(판정자가 오라클이다):
1. `judge.judgeIn(tx)` 의 `driftedLines === 0` 이고 `strayReservations === 0` — 저장된 배정 = 함수 결과.
2. 고정분 불변 — 걸음 전후로, 그 걸음의 동작이 직접 다룬 상자가 아닌 «살아 있고 draft 가 아닌 상자»의 줄별 확정 수량이 같다.
3. 판매 가능 수량 — SKU 마다 `stock_summary_view.available_qty = ON_HAND 합 − 확정 합` 이고 0 이상, `assertStockConsistent`.
4. 수요 줄마다 확정 행이 하나 이하이고 `shipment_lines.reserved_qty` = 그 줄의 확정 합, `assertFulfillmentInvariantsFor`.

동작 목록(이름은 고정 — 뒤 태스크가 하나씩 켠다):

| 이름 | 부르는 서비스 | 켜는 태스크 |
|---|---|---|
| `order` | `fulfillments.create` (줄 1~2, 수량 1~4) | 10 |
| `receive` | `receiveStock`(RECEIVE, 1~6) | 8 |
| `deduct` | `command.adjustDown`(1~3, `bypassReservationGuard` 없이) | 9 |
| `stocktake-down` | `command.adjustDown`(`bypassReservationGuard: true`) | 9 |
| `tier` | 직접 `allocation_tier` UPDATE + `settle` (Task 18 에서 실제 순위 명령으로 바꾼다) | 6 |
| `split` | `planning.split`(일부 수량, `newBoxFillsFirst` 무작위) | 12 |
| `plan` | `planning.plan`(전량 예약된 draft 상자) | 13 |
| `back-to-draft` | planned 상자를 draft 로(`planning` 의 revert 경로) | 13 |
| `dispatch` | 배치 투입·피킹·출고(`outbound-v2-lifecycle-scenarios.integration.spec.ts` 의 조합을 따른다) | 13 |
| `cancel-line` | `planning.cancelOutstanding`(일부·전부 무작위) | 11 |
| `amend` | `lineCompositionManager`(수량 늘리기·줄이기·SKU 교체) | 11 |

- [ ] **Step 1: 스펙을 쓴다**

```ts
const SEEDS = Number(process.env.ALLOC_SCENARIO_SEEDS ?? 40);
const STEPS = 30;
const ENABLED = new Set(['tier']);   // 뒤 태스크가 이름을 더한다. Task 14 끝에서 이 집합을 없애고 SCENARIO_OPS 전부를 돈다

it.each(seeds(SEEDS))('씨앗 %i — 매 걸음 저장된 배정이 함수 결과와 같다', async (seed) => {
  await inRollbackTx(db, async (tx) => {
    const random = randomOf(seed);                 // allocate.properties.spec.ts 의 mulberry32 를 __support__ 로 옮겨 함께 쓴다
    const world = await seedScenarioWorld(tx, random);
    for (let step = 0; step < STEPS; step += 1) {
      const before = await snapshotPinned(tx, world);
      const op = pick(SCENARIO_OPS.filter((candidate) => ENABLED.has(candidate.name)), random);
      const ran = await op.run(tx, world, random);
      if (ran) await assertAllocationHolds(tx, world, before, `seed=${seed} step=${step} op=${op.name}`);
    }
  });
});

it('만든 시나리오에 부족·순위 섞임·작업 중 상자가 충분히 들어 있다', …);   // 빈 세계로 통과하지 않게: 전 씨앗 합쳐 부족 걸음 ≥ 20%, 고정분 있는 걸음 ≥ 10%
```

- [ ] **Step 2: `tier` 하나로 초록인지 확인한다** → **Step 3: `order` 를 켜 보고 빨강인지 확인한다**(옛 경로가 발견 순을 안 지킨다 — 하네스가 실제로 잡는다는 증거. 확인 뒤 다시 끈다) → **Step 4: 커밋** `[core] 재고 배정 무작위 시나리오 검사의 뼈대`.

### Task 7: inventory 가 선언하는 포트와 모듈

**Files:**
- Create: `I/shared/ports/stock-allocation.port.ts`
- Create: `F/stock-allocation/stock-allocation.module.ts`
- Modify: `I/core/inventory.module.ts:35`, `F/fulfillment.module.ts`, `F/services/__support__/logistics-wiring.ts`

**Interfaces:**
- Produces:

```ts
export interface StockKeyRef { warehouseId: string; skuId: string }
export abstract class StockAllocationPort {
  /** (SKU, 창고) 잠금을 잡기 전에 — 그 변화로 배정이 바뀔 상자를 먼저 잠근다 */
  abstract lockBoxes(changes: readonly (StockKeyRef & { delta: number })[], tx: DbTx): Promise<void>;
  /** 작업에 들어간 상자가 쥔 확정 예약 합 */
  abstract pinnedQty(key: StockKeyRef, tx: DbTx): Promise<number>;
  /** 원장이 바뀐 키를 맞춘다. 판매 가능 수량은 부르는 쪽이 곧 다시 계산한다 */
  abstract settleAfterLedger(keys: readonly StockKeyRef[], eventId: string, tx: DbTx): Promise<void>;
}
/** Nest 밖(스크립트)에서 원장만 쓸 때. 맞추기는 스크립트가 끝에서 따로 부른다 */
export class DeferredStockAllocation extends StockAllocationPort { /* 셋 다 no-op, pinnedQty 는 0 */ }
```

`StockAllocationModule` 은 `StockRemovalModule`(`F/stock-removal/stock-removal.module.ts`)과 같은 꼴이다 — `imports: [SharedModule]`, `ShipmentReservationService`·`FulfillmentProgressService`·`FulfillmentInvariantService` 를 이 모듈 안에서 세우고 `{ provide: StockAllocationPort, useExisting: StockAllocationSettler }` 와 `StockAllocationSettler` 를 export 한다. `CoreInventoryModule` 이 import 한다.

- [ ] **Step 1: 포트·모듈을 만들고 `StockAllocationSettler` 가 포트를 구현하게 한다**(`lockBoxes` → `lockBoxesForStockChange`, `pinnedQty` → `readPinnedQty`, `settleAfterLedger` → `settle(keys, { kind: 'ledger', eventId }, tx, { sellableByCaller: true })`).
- [ ] **Step 2: 순환이 없는지 확인한다** — Run: `npx nest build core && npm run start:main:dev`(부팅 로그에 `Nest application successfully started`, 순환 경고 없음. 확인 뒤 끈다). E2E 스택이 떠 있으면 `nest build` 만.
- [ ] **Step 3: 커밋** `[core] inventory 가 선언하고 fulfillment 가 구현하는 배정 포트`.

### Task 8: 원장이 바뀌면 맞춘다

**Files:**
- Modify: `I/core/repositories/stock-event.store.ts` (`createEvent` :91·:157, `reverseEvent` :595·:715)
- Modify: `new StockEventStore(` 호출부 — `grep -rn "new StockEventStore(" apps/core scripts` (스펙 포함 35곳)
- Modify: `RSV` `finalizeDispatchConsumption` :1038, `finalizeRecallRestoration` :1168
- Test: `I/core/repositories/stock-event.store.allocation.integration.spec.ts`

**Interfaces:**
- Consumes: `StockAllocationPort`.
- Produces: `StockEventStore` 생성자에 `StockAllocationPort` 가 더해진다. `CreateEventInput.deferSellableProjection` 이 켜지면 배정도 미룬다(이름은 그대로 두고 주석에 적는다).

규칙:
- `createEvent`·`reverseEvent` 는 `applyProjection` 뒤, `recalculateAndPublishForSku` **앞**에서 `settleAfterLedger` 를 부른다. 키는 그 이벤트로 **창고의 ON_HAND 합이 바뀌는** (창고, SKU)뿐이다 — 같은 창고 안 MOVE 는 키가 없다. 이 계산을 순수 함수 `onHandKeysOf(event): StockKeyRef[]` 로 뽑는다.
- 출고(`deferSellableProjection`)는 `finalizeDispatchConsumption` 이, 회수는 Task 13 이 끝에서 맞춘다.
- 스크립트(`scripts/sellmate/move-stock-to-shelf.ts`, `scripts/qa/seed-qa7-dev.ts`)와 맞추기가 필요 없는 스펙은 `new DeferredStockAllocation()` 을 넘긴다. `logistics-wiring.ts`·하네스들은 진짜 settler 를 넘긴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('입고하면 기다리던 줄이 같은 트랜잭션에서 재고를 받는다', …);            // 재고 0, 주문 3 → receiveStock 2 → 확정 2, 워커 호출 없음
it('먼저 발견한 주문부터 받는다', …);
it('수요 줄이 없는 SKU 의 입고는 예약 행도 상자도 건드리지 않는다', …);      // Review Focus 2: 예약 행 수·모든 상자의 reservation_version 불변
it('같은 창고 안 이동(MOVE)은 맞추기를 부르지 않는다', …);                  // settleAfterLedger spy 호출 0
it('onHandKeysOf: RECEIVE 는 도착 창고, 창고 간 이동은 두 창고, 같은 창고 MOVE 는 없음', …);  // 순수 함수 단위 스펙
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 시나리오 검사에 `receive` 를 켜고 초록 확인** → **Step 5: 커밋** `[core] 원장이 바뀌면 그 (창고, SKU)의 배정을 같은 트랜잭션에서 맞춘다`.

### Task 9: 재고가 줄 때 — 고정분만 지킨다

**Files:**
- Modify: `I/shared/locks/reservation-invariant.ts` (`assertReservationInvariant` :29)
- Modify: 호출부 넷 — `stock-event.store.ts:647`, `I/core/services/inventory-command.service.ts:348`·`:669`, `I/inbound/kernel/inbound-receipt.kernel.ts:415`
- Modify: `I/inbound/kernel/inbound-receipt.kernel.ts` (`release` 호출 :230·:289·:403), `I/stocktaking/services/stocktaking.service.ts` (`releaseAvailable` :693, STALE 판정 :729, 경고 :783)
- Modify: `I/inbound/kernel/inbound-reservation-release.port.ts`, `F/stock-removal/stock-removal-reservations.ts`
- Delete: `F/stock-removal/reservation-release.plan.ts` 와 그 스펙
- Test: `F/stock-removal/stock-removal-reservations.integration.spec.ts`, `stocktaking-reservations.integration.spec.ts`(고쳐 쓴다)

**Interfaces:**
- Produces:

```ts
/** 차감 뒤 실물이 **고정분**보다 적어지면 409. 그 위의 draft 예약은 맞추기가 순서 뒤부터 놓는다. */
export function assertReservationInvariant(trx: DbTx, allocation: StockAllocationPort, skuId: string, warehouseId: string, removingQty: number): Promise<void>;

// 포트는 미리보기만 남는다
export abstract class InboundReservationRelease {
  /** 이만큼 줄면 어느 주문이 재고를 잃는가 — `allocate` 를 (나눌 재고 − 수량)으로 돌려 답한다 */
  abstract preview(removal: StockRemoval, tx: DbTx): Promise<ReservationReleasePreview>;
}
```

`release`·`releaseAvailable` 과 그 호출을 지운다. `StockRemovalReservations.preview` 는 `readAllocationInputs` + `allocate` 로 다시 쓴다(잃는 줄의 주문 번호·수량, `missingQty` = 고정분까지 파고드는 수량). 409 문구는 «작업 중인 주문이 잡아 둔 재고라 줄일 수 없습니다»로 바꾼다.

원장 차감 명령은 (SKU, 창고) 잠금을 잡기 전에 `allocation.lockBoxes([{ …key, delta: -qty }], tx)` 를 부른다 — 대상: `adjustDown`, `transferShip`, `returnLine`, `reverseEvent`(순감소분이 있을 때), 실사 완료 루프.

실사: 예약을 미리 놓지 않는다. 차감(`bypassReservationGuard: true`) → 맞추기가 draft 를 놓는다 → 실물이 고정분보다 적으면 지금처럼 `logger.warn`. STALE 판정(:729)은 «미리 본 잃는 수량과 잠근 뒤 다시 본 수량이 다르면 409»로 바꾼다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('draft 주문이 쥔 재고는 줄일 수 있고, 순서가 가장 뒤인 줄이 잃는다', …);   // 재고 5, A(3, 먼저)·B(2, 나중) → adjustDown 2 → A 3, B 0
it('고정분 아래로 내려가는 차감은 409 다', …);                               // planned 상자 4, 재고 5 → adjustDown 2 → ConflictException
it('실사는 고정분 아래로도 내리고 경고만 남긴다', …);
it('입고 취소는 예약을 따로 풀지 않고 원장을 되돌린 뒤 맞춰진다', …);
it('preview 는 실제 차감 뒤 잃는 주문과 같은 답을 낸다', …);                  // preview → 차감 → 비교
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 시나리오 검사에 `deduct`·`stocktake-down` 을 켜고 초록 확인** → **Step 5: 커밋** `[core] 재고를 줄일 때 고정분만 지키고 draft 예약은 맞추기가 뒤에서부터 놓는다`.

### Task 10: 상자를 열 때와 입고 뒤처리

**Files:**
- Create: `F/stock-allocation/new-item-tier.ts`, `new-item-tier.spec.ts`
- Modify: `F/services/fulfillments.service.ts` (:270 항목 INSERT, :336~345 예약), `F/exchange-shipment/exchange-shipment-opener.ts` (:78, :95~106)
- Modify: `I/inbound/kernel/inbound-receipt.kernel.ts` (`recordArrival` :108~118), `I/inbound/services/inbound.service.ts` (:84·:122·:164·:167), `I/procurement/services/purchase-order-receiving.manager.ts:136`, `I/inbound-shipment/services/inbound-shipment-receiving.manager.ts:188`
- Delete: `I/inbound/services/inbound-arrival-follow-up.ts`, `I/inbound/kernel/inbound-arrival-reservations.port.ts`, `F/stock-removal/arrival-reservation-retry.ts` 와 스펙, `stock-removal.module.ts` 의 그 provider

**Interfaces:**
- Produces:

```ts
/**
 * 나중에 생긴 항목의 순위(스펙 §3).
 * - 기존 항목을 대신해 생겼으면 그 항목의 순위
 * - 아니면 그 주문의 살아 있는 항목이 모두 같은 순위일 때 그 순위, 섞였거나 없으면 'normal'
 */
export function tierForNewItem(input: { replaces?: AllocationTier; siblings: readonly AllocationTier[] }): AllocationTier;
```

- [ ] **Step 1: `tierForNewItem` 단위 스펙** — `({siblings:[]}) → 'normal'`, `({siblings:['hold','hold']}) → 'hold'`, `({siblings:['hold','normal']}) → 'normal'`, `({replaces:'low', siblings:['priority']}) → 'low'`.
- [ ] **Step 2: 실패하는 통합 테스트**

```ts
it('새 주문은 발견 순 제자리에 들어가 뒤 주문이 쥔 재고를 가져온다', …);   // 늦게 매칭된 주문(sales_orders.created_at 이 이르다) — 스펙 §2
it('보류한 주문에 교환 상자가 열리면 새 항목도 보류다', …);
it('입고는 트랜잭션 안에서 맞추고, 커밋 뒤 따로 도는 재시도가 없다', …);   // afterArrival 이 없다
```

- [ ] **Step 3: 구현** — 두 opener 에서 `reservePartial` 루프를 지우고 끝에서 `settler.settle(keys, { kind: 'shipment', operation: 'open', shipmentId }, trx)` 를 한 번 부른다(`fulfillments.service.ts` 의 «재고 잠금 먼저» :336 도 지운다 — 맞추기가 순서를 지킨다). 교환 opener 는 `tierForNewItem` 으로 항목 순위를 정한다. `recordArrival` 은 :110 의 잠금 **앞**에 `allocation.lockBoxes(줄들의 +수량, tx)` 를 넣는다.
- [ ] **Step 4: 시나리오 검사에 `order` 를 켜고 초록 확인** → **Step 5: 커밋** `[core] 상자를 열 때와 입고할 때 배정을 맞춘다 — 입고 직후 재시도를 없앤다`.

### Task 11: draft 상자 수정·취소·직배

**Files:**
- Modify: `F/draft-box/draft-box-amender.ts` (:158, :184, :229~231, `growItem` :285)
- Modify: `F/services/draft-line-shrink.ts` (:34~40)
- Modify: `F/services/shipment-planning.service.ts` (`applyDraftCancellation` :1663~1737)
- Modify: `F/supplier-shipment/one-order-direct/one-order-direct.manager.ts` (`takeover` :109~184, `returnToWarehouse` :336~410)

**Interfaces:**
- Consumes: `StockAllocationSettler.settle`, `tierForNewItem`.
- Produces: `shrinkDraftLines` 에서 `reservations` 인자와 `releasePartial` 이 빠진다 — 줄만 줄이거나 묘비 상자로 옮긴다.

각 명령은 줄 쓰기를 모두 끝낸 뒤(커널 끝맺음 `editShipmentManifest` 가 돌고, 상자 전이까지 끝난 뒤) 영향받은 (창고, SKU)를 **한 번** 맞춘다. 키는 «이 명령이 수량을 바꾸거나 옮긴 줄의 SKU × 그 상자의 창고»다. 묘비 상자로 옮겨진 줄의 예약은 떠돌이가 되어 맞추기가 푼다. `growItem` 은 `tierForNewItem` 을 지난다(SKU 교체면 `replaces`). 직배 넘기기는 창고 상자가 `superseded` 가 된 뒤, 되받기는 새 창고 상자가 생긴 뒤 맞춘다 — 되받은 줄이 워커 없이 곧바로 받는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — 각 기존 통합 스펙(`draft-box-amender`, `shipment-planning`, `one-order-direct`)에 더한다.

```ts
it('수량을 줄이면 놓은 재고가 같은 트랜잭션에서 다음 주문으로 간다', …);
it('수량을 늘리면 발견 순에 따라 받는다 — 뒤 주문이 쥔 재고도 가져온다', …);
it('줄을 전부 취소하면 예약이 풀리고 떠돌이가 남지 않는다', …);          // judge strayReservations 0
it('직배에서 되받은 줄은 워커 없이 곧바로 재고를 받는다', …);
it('보류한 주문에서 SKU 를 바꾸면 새 항목도 보류다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 시나리오 검사에 `cancel-line`·`amend` 를 켜고 초록 확인** → **Step 5: 커밋** `[core] draft 상자 수정·취소·직배가 줄을 바꾼 뒤 배정을 맞춘다`.

### Task 12: 분할과 합포장

**Files:**
- Modify: `F/dto/shipment-planning.dto.ts:41` (`ShipmentSplitMoveDto`)
- Modify: `F/services/shipment-planning.service.ts` (split :232~279, `applySplit` :1796~1868, `splitUnreserved` :337)
- Modify: `F/services/consolidation.service.ts` (:642~691)
- Modify: `F/shipment/shipment-manifest-edit.ts` (`ManifestWriter.addLine`·`setLineQty`)
- Modify: `A/lib/types/dto/fulfillment.ts:904` (`targetReservedQty?` 를 지운다 — 쓰는 곳이 없다)

**Interfaces:**
- Produces:

```ts
export class SplitShipmentDto {            // 기존 필드 + 
  /** 켜면 새 상자가 재고를 먼저 받는다. 기본은 원래 상자가 먼저 */
  @IsOptional() @IsBoolean() newBoxFillsFirst?: boolean;
}
// ShipmentSplitMoveDto 에서 targetReservedQty 를 지운다
// ManifestWriter.addLine(…, { fillOrder?: number }) — 기본 0. setLineQty 의 reservedQty 인자를 지운다(맞추기가 쓴다)
```

분할 규칙(스펙 §2 ③): 일부 수량을 옮길 때 새 줄의 `fill_order` = 원래 줄의 `fill_order + 1`(기본) 또는, `newBoxFillsFirst` 면 새 줄이 원래 줄의 값을 갖고 원래 줄이 `+1`. 줄을 통째로 옮기면 `fill_order` 는 그대로다(예약 행은 줄을 따라간다). 수량은 정하지 않는다 — 끝에서 맞춘다. `demand_requested_at` 은 더 쓰지 않는다. 미예약 몫 분할(`split-unreserved`)은 «지금 예약 안 된 수량»을 새 상자로 옮기는 뜻이 그대로 남도록 옮길 수량을 지금 확정 합에서 계산하고, 원래 줄이 먼저 받게 둔다.

합포장: `retargetConfirmed` 를 부르지 않는다. 대상 상자에 줄을 만들고 원본 상자가 `superseded` 가 된 뒤 맞춘다 — 원본 줄의 예약은 떠돌이로 풀리고 대상 줄이 같은 수량을 받는다(같은 항목·같은 순위라 순서가 같다). 원본이 `planned`·`recovery_required` 였으면 고정분이 수요 줄로 바뀌는 것이므로, 합친 뒤 대상 줄이 전량을 못 받는 경우가 있다 — 그때 결과에 그대로 드러낸다(스펙의 «엄격함»).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('일부를 나누면 원래 상자가 먼저 받는다', …);                         // 5개 줄·재고 3 → 2개를 새 상자로 → 원래 3/3, 새 0/2
it('newBoxFillsFirst 면 새 상자가 먼저 받는다', …);                     // → 새 2/2, 원래 1/3
it('targetReservedQty 를 보내면 400 이다', …);                          // forbidNonWhitelisted 가 아니면 «무시된다»로 단언을 바꾸고 주석에 적는다
it('합포장 뒤 대상 줄의 예약 = 원본 줄 예약의 합이고 떠돌이가 없다', …);
it('나눈 뒤 판정 차이가 0 이다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 시나리오 검사에 `split` 을 켜고 초록 확인** → **Step 5: 커밋** `[core] 분할은 채우는 순서만 정하고 수량은 배정 함수가 정한다`.

### Task 13: 상자가 draft 에 들어오고 나갈 때

**Files:**
- Modify: `F/services/shipment-planning.service.ts` (:620 plan, :1486·:1652 →draft, :863)
- Modify: `F/waybill/waybill.manager.ts:670` (`returnIdleToDraft`)
- Modify: `F/services/short-pick-exit.service.ts` (:87~98)
- Modify: `F/services/shipment-recall.service.ts` (:544~620)
- Modify: `RSV` `finalizeDispatchConsumption` :1038, `finalizeRecallRestoration` :1168

draft 에 **들어오는** 전이(`planned`·`recovery_required` → `draft`)는 고정분이 수요 줄로 바뀌는 것이라 맞춘다. draft 에서 **나가는** 전이 가운데 `canceled`·`superseded` 는 떠돌이를 만들므로 맞춘다. `draft → planned` 는 같은 수량이 수요에서 고정분으로 옮겨 갈 뿐이라 나눌 재고가 그대로다 — 맞추지 않고 그 자리에 `// allocation-settle: plan 은 전량 예약된 상자만 통과해 나눌 재고가 바뀌지 않는다` 를 단다.

- 실물 부족(short-pick): `invalidateForShortPick` 호출(:96~98)을 지우고, `planned → draft` 뒤에 그 상자 줄의 키를 맞춘다. 원장이 그대로면 같은 줄이 다시 받는다(지금과 같은 결과, 스펙 §11). `short-pick:` 사유 행을 읽어 멱등을 판정하던 곳(`RSV:1267~1320`, `shortPickOperationIntentOf`)이 남아 있으면 작업 기록(operation 행의 상태)으로 판정하게 바꾼다.
- 회수: `restoreForRecall` 은 그대로(고정분을 되살리는 예외). `recovery_required → draft` 뒤 `finalizeRecallRestoration` 이 판매 가능 수량을 다시 계산하기 **전에** 맞춘다.
- 출고: `finalizeDispatchConsumption` 이 판매 가능 수량 재계산 앞에서 맞춘다(실물과 고정분이 같이 줄어 보통은 변화가 없다 — 규칙을 지키려고 부른다).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('planned 상자가 draft 로 돌아오면 제 순서대로 다시 받는다 — 더 앞선 주문이 기다리면 내준다', …);
it('피킹 중 실물 부족으로 draft 에 돌아온 상자는 원장이 그대로면 같은 줄이 곧바로 다시 받는다', …);
it('회수로 draft 에 돌아온 상자는 순위가 낮으면 앞선 주문에 재고를 내준다', …);
it('출고 뒤 다른 draft 상자의 배정은 그대로다', …);
it('전량 취소된 상자에 떠돌이 예약이 남지 않는다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 시나리오 검사에 `plan`·`back-to-draft`·`dispatch` 를 켜고 초록 확인** → **Step 5: 커밋** `[core] 상자가 draft 에 들어오고 나갈 때 배정을 맞춘다`.

### Task 14: 옛 예약 명령·워커·우선할당을 걷어 낸다

**Files:**
- Delete: `F/services/fulfillment-order-reservation-retry.worker.ts`, `reservation-retry-candidates.ts`, 그 스펙들, `F/stock-priority/` 의 `stock-priority.reader.ts`·`.manager.ts`·`.plan.ts`·`.service.ts` 와 스펙
- Modify: `RSV` — `reservePartial`·`releasePartial`·`releaseReservation`·`invalidateForShortPick`·`transfer`·`takeFrom`·`moveConfirmed`·`retargetConfirmed`·`loadPriorityOutstanding` 과 거기서만 쓰는 타입·헬퍼를 지운다. 남는 것: 잠금(`lockShipmentConnectedComponentGraph` 등), `consumeForDispatch`·`restoreForRecall`·두 finalize, `recompute`, `bumpReservationVersions`
- Modify: `I/shared/services/unified-reservation.service.ts` — `reserveStock`·`releaseReservation` 을 지운다(쓰는 곳이 없어진다)
- Modify: `F/controllers/stock-priority.controller.ts`, `F/controllers/reservation-release.controller.ts`, `F/services/reservation-release.service.ts`
- Modify: `F/fulfillment.module.ts` (:176·:203·:261~263), `F/services/__support__/logistics-wiring.ts:128`, `F/services/fulfillment-workflow-gate.service.ts:106` (`shouldRunReservationRetry`)
- Modify: `F/stock-priority/stock-given.ts`, `F/outbound-preparation/outbound-preparation.reader.ts:153`, `F/services/shipment-planning.service.ts:1349·1379`, `F/services/consolidation-shipment-reads.ts:86`
- Scenario: `allocation-scenarios.integration.spec.ts` 의 `ENABLED` 를 없앤다

옛 라우트 넷은 이 단계에서 지우지 않는다(3단계). 본문만 비운다:

```ts
// GET·POST /shipments/:id/stock-priority, POST …/stock-priority/cancel, DELETE /inventory/reservations/:id
throw new ConflictError('우선할당과 예약 해제는 주문 순위로 바뀌었습니다. 화면을 새로 고쳐 주세요.');   // code: STOCK_PRIORITY_REPLACED
```

권한 데코레이터·DTO 는 그대로 둔다(`route-classification.spec.ts`). 응답 DTO 의 `stockPriority: boolean` 은 «그 상자의 줄 가운데 순위가 `priority` 인 항목이 있다»로 계산해 계속 내고(admin-web 이 PR 4 까지 읽는다), `stockGiven` 은 `null` 을 낸다(PR 3 이 새 기록에서 다시 채운다). `fulfillment_orders.stock_allocation` 은 읽지도 쓰지도 않는다.

- [ ] **Step 1: 지울 것의 호출자가 0 인지 잰다**

```bash
grep -rn "reservePartial(\|releasePartial(\|releaseReservation(\|invalidateForShortPick(\|\.transfer(\|\.takeFrom(\|retargetConfirmed(\|reserveStock(" \
  apps/core/src scripts --include=*.ts | grep -v "spec\|__support__"
```

Expected: 정의부만 남는다. 스펙·`__support__` 가 옛 명령으로 예약을 잡던 곳은 `settler.settle` 로 바꾼다(`allocation-world.ts` 의 `addOrder` 는 이제 `fulfillments.create` 가 맞추므로 그대로다).

- [ ] **Step 2: 지우고 껍데기로 바꾼다** → **Step 3: 옛 라우트 스펙 하나** `it('옛 우선할당 라우트는 409 STOCK_PRIORITY_REPLACED 를 답한다', …)`.
- [ ] **Step 4: 시나리오 검사를 전 동작으로 돌린다** — Run: `ALLOC_SCENARIO_SEEDS=40 DATABASE_URL=… npx jest --runInBand --runTestsByPath …/allocation-scenarios.integration.spec.ts`. Expected: 전부 PASS.
- [ ] **Step 5: 크론 가드 확인** — Run: `npx jest libs/cron-once`. Expected: PASS(지운 크론 이름이 목록에서 빠진다).
- [ ] **Step 6: 커밋** `[core] 옛 예약 명령과 10초 재시도 워커를 걷어 낸다 — 예약 행은 맞추기만 고친다`.

### Task 15: 목록 정렬과 순번 장치 끊기

**Files:**
- Create: `F/stock-allocation/allocation-order.sql.ts`, `allocation-order.sql.integration.spec.ts`
- Modify: `F/reader/ready-shipments.reader.ts:223`, `F/reader/waiting-orders.reader.ts:100`
- Delete: `F/services/reservation-queue-key.ts` 와 스펙

**Interfaces:**
- Produces:

```ts
/**
 * 목록을 «재고를 받는 순서»로 보여 주기 위한 ORDER BY 조각. **배정을 정하지 않는다** — 배정은 `allocate` 뿐이다.
 * 별칭: line(shipment_lines) · item(fulfillment_order_items) · fo(fulfillment_orders).
 */
export function allocationOrderSql(aliases: { line: SQL; item: SQL; fo: SQL }): SQL;
```

- [ ] **Step 1: 실패하는 테스트** — 무작위로 만든 줄 30개(순위·발견 시각·넘긴 주문·`fill_order` 를 섞는다)를 DB 에 넣고, `allocationOrderSql` 로 정렬한 줄 id 순서가 `allocate(무한 재고)` 대신 `allocate` 의 순서 정의(1단계 `allocate.properties.spec.ts` 의 `orderKey`)로 정렬한 것과 같은지 본다. 씨앗 50개.
- [ ] **Step 2: 실패 확인** → **Step 3: 구현하고 두 reader 를 옮긴다** → **Step 4: 재는 명령**

```bash
grep -rn "demandRequestedAt\|demand_requested_at\|reservationQueue\|hasStockPrioritySql\|requestedAt\b" apps/core/src --include=*.ts | grep -v "spec\|__support__\|schema"
```

Expected: 0줄(칼럼 정의는 스키마에 남는다 — 3단계가 지운다).

- [ ] **Step 5: 커밋** `[core] 목록 정렬을 배정 순서로 바꾸고 예약 순번 장치를 끊는다`.

### Task 16: 새 가드, 부하·동시성 측정, PR 2

**Files:**
- Create: `F/stock-allocation/allocation-wiring.guard.spec.ts`
- Create: `F/stock-allocation/allocation-load.integration.spec.ts`, `__support__/load-seed.ts`
- Modify: `F/shipment/shipment-writes.guard.spec.ts`(주석만 — 허용 목록은 그대로)

**가드 셋**(파일 스캔, `I/arch-spec.helpers.ts` 의 `collectTsFiles`·`readCodeWithoutComments` 를 쓴다. 범위는 `apps/core/src` 전체, 스펙·`__support__` 제외):

1. `stock_reservations` 에 쓰는 파일(`.insert(…stockReservations`·`.update(…stockReservations`·`.delete(`·raw `insert into stock_reservations`·`update stock_reservations`)은 `fulfillment/stock-allocation/allocation-settler.ts` 와 `fulfillment/services/shipment-reservation.service.ts`(출고 소모·회수 복원) 둘뿐이다.
2. 커널을 부르는 파일 — `openShipment(`, `editShipmentManifest(`, 그리고 `from`·`to` 에 `'draft'` 가 든 `transitionShipments(` — 은 같은 파일에서 `.settle(` 을 부르거나 `// allocation-settle: <까닭>` 을 단다. 입점사 상자만 다루는 파일(`supplier-shipment/` 의 `supplier-*.ts`)은 마커로 «우리 재고를 쓰지 않는다»를 적는다.
3. `recalculateAndPublishForSku(`·`recalculateSellableForSku(` 를 부르는 파일은 같은 파일에서 배정을 맞추거나(`settle`·`settleAfterLedger`) `// allocation-settle:` 마커를 단다. 그리고 `fulfillmentOrderItems` 에 INSERT 하는 파일은 `tierForNewItem` 을 import 하거나 마커를 단다(`fulfillments.service.ts` 는 «새 주문의 항목은 보통» 마커).

규칙 자체를 픽스처 문자열로 고정하는 케이스를 하나씩 둔다(`inventory-write-boundary.arch.spec.ts:71` 의 방식).

**측정**(`allocation-load.integration.spec.ts`): `describe` 는 `process.env.REQUIRE_ALLOC_LOAD === '1'` 이고 `DATABASE_URL` 의 DB 이름에 `scratch` 가 들어 있을 때만 돈다(`scripts/sellmate/evening-reconcile.integration.spec.ts` 의 관례). 커밋하는 데이터를 쓰므로 전용 스크래치 DB 에서만 돌린다. 시드는 `generate_series` 로 넣는다(`load-seed.ts`).

| # | 무엇을 | 크기 | 통과 기준 |
|---|---|---|---|
| L1 | 한 트랜잭션에 SKU 300종이 들어오는 입고, SKU 마다 기다리는 줄 20개 | 줄 6,000 | 5초 안. 잠근 상자 수를 적는다 |
| L2 | 기다리는 줄 500개인 SKU 하나에 재고 +50 | 줄 500 | 1초 안. 잠근 상자 ≤ 재고를 받는 줄 수 + 10 |
| L3 | 같은 SKU 에서 순서가 맨 앞인 줄 하나를 보류로 | 줄 500 | 1초 안 |
| L4 | `readAllocationInputs`(키 300개 / 키 없음 전체)와 `readCurrentAllocation` 의 `EXPLAIN (ANALYZE, BUFFERS)` | 수요 줄 20,000·예약 행 200,000(대부분 released) | 각 500ms 안, `stock_reservations` 순차 훑기 없음 |
| L5 | 연결 8개가 60초 동안 무작위 명령(주문·입고·차감·순위·분할·plan·취소)을 SKU 5종에 몰아 돌린다 | — | 5초 넘게 기다린 명령 0, 500 응답 0, 끝난 뒤 `judge` 차이 0·떠돌이 0, `assertStockConsistent`. `STOCK_ALLOCATION_BUSY` 비율을 적는다(기준: 5% 이하) |
| L6 | 테넌트 DB 하나 통째로 맞추기(Task 20 의 스크립트 본체) | 키 5,000 | 5분 안, 키 하나당 한 트랜잭션 |

- [ ] **Step 1: 가드 스펙을 쓰고 빨강인 곳을 고친다**(마커가 빠진 호출자).
- [ ] **Step 2: 측정 스펙을 쓰고 돌린다** — Run: `REQUIRE_ALLOC_LOAD=1 DATABASE_URL=postgres://…/core_alloc_load_scratch npx jest --runInBand --runTestsByPath …/allocation-load.integration.spec.ts`. 숫자를 표로 PR 본문에 적는다.
- [ ] **Step 3: 기준을 못 넘으면 멈춘다** — 인덱스 하나로 풀리는 L4 는 expand 마이그로 더하고 다시 잰다. L1·L2·L5 가 기준을 못 넘으면 조정하지 말고 숫자와 함께 사람에게 보고한다(스펙 «방법 C 기각»을 다시 볼 일이다).
- [ ] **Step 4: 시나리오 검사를 크게 한 번** — Run: `ALLOC_SCENARIO_SEEDS=500 …`. Expected: 전부 PASS. 걸린 시간을 PR 본문에 적는다.
- [ ] **Step 5: 게이트** — `npm run type-check`, `npx jest --maxWorkers=2`, `npx jest scripts/security`, 이 PR 이 건드린 통합 스펙 전부(`F/services/*.integration.spec.ts`, `F/stock-removal/`, `I/inbound/`, `I/stocktaking/`).
- [ ] **Step 6: PR** — 제목 `[core] 재고 배정 2단계 ②: 입력이 바뀌면 그 자리에서 맞춘다 — 10초 워커 제거`. 본문: 동작이 바뀌는 곳 목록(재고 차감이 draft 예약을 뒤에서부터 놓는다 / 분할의 예약 분배 입력이 없어졌다 / 옛 우선할당·예약 해제는 409), 측정 표, «PR 3·4 와 함께 배포».

---

# PR 3 — 순위 명령과 미리보기(core)

### Task 17: 미리보기 순수 함수

**Files:**
- Create: `F/allocation-tier/tier-change.preview.ts`, `tier-change.preview.spec.ts`

**Interfaces:**
- Consumes: `allocate`, `AllocationInput`, `AllocationTier`.
- Produces:

```ts
export interface TierChangeRequest { fulfillmentOrderItemId: string; tier: AllocationTier }

export interface LineEffect { lineId: string; shipmentId: string; skuId: string; warehouseId: string; fromQty: number; toQty: number }
export interface BoxEffect {
  shipmentId: string;
  /** 바꾸려는 항목의 줄이 든 상자면 'target', 재고만 움직이는 남의 상자면 'other' */
  role: 'target' | 'other';
  lines: LineEffect[];
  readyBefore: boolean;   // 그 상자의 모든 줄이 전량 배정
  readyAfter: boolean;
}
export interface TierChangePreview {
  boxes: BoxEffect[];                                   // 배정이 바뀌는 상자만, shipmentId 순
  /** 순위는 바뀌지만 작업에 들어가 예약이 안 움직이는 항목 */
  unaffected: Array<{ fulfillmentOrderItemId: string; reason: 'in_progress' | 'handed_over' | 'no_draft_line' }>;
  /** 순위를 바꿀 수 없는 항목 — 하나라도 있으면 적용은 거절 */
  rejected: Array<{ fulfillmentOrderItemId: string; reason: 'handed_over' | 'supplier_box' }>;
}

/**
 * `inputs` 는 영향받는 키들의 지금 입력, `boxLines` 는 그 키의 줄이 든 상자의 **모든** 줄(다른 SKU 포함)과 지금 배정.
 * 순위만 바꾼 가상 입력으로 `allocate` 를 다시 돌려 차이를 낸다. DB·시계를 모른다.
 */
export function previewTierChange(
  inputs: readonly AllocationInput[],
  current: ReadonlyMap<string, number>,
  boxLines: ReadonlyMap<string, ReadonlyArray<{ lineId: string; qty: number }>>,
  requests: readonly TierChangeRequest[],
  facts: { handedOverItemIds: ReadonlySet<string>; inProgressItemIds: ReadonlySet<string>; supplierItemIds: ReadonlySet<string> },
): TierChangePreview;

/** 미리 본 것과 적용할 것이 같은지 견줄 토큰 — 요청과 boxes 의 줄별 from→to 의 정렬된 JSON sha256 */
export function tierChangeToken(requests: readonly TierChangeRequest[], preview: TierChangePreview): string;
```

`tierChangeToken` 은 `canonicalFulfillmentRequestHash`(`F/services/fulfillment-command.service.ts:29`)를 쓴다 — 이 파일만 그 import 를 갖는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('우선으로 올리면 그 줄이 얻고 뒤로 밀린 줄이 잃는다', …);   // 재고 5, A(3)·B(4): B 를 priority → B 2→4, A 3→1; A 상자 readyBefore true → readyAfter false
it('보류로 내리면 쥔 재고를 놓고 기다리던 줄이 받는다', …);
it('아무 줄도 안 바뀌면 boxes 가 비어 있다', …);                // 재고가 넉넉하다
it('작업 중인 항목은 unaffected: in_progress 다', …);           // Review Focus 3
it('셀메이트에 넘긴 주문의 항목은 rejected: handed_over 다', …);
it('상자의 다른 SKU 줄이 모자라면 이 SKU 를 다 받아도 readyAfter 는 false 다', …);
it('같은 요청·같은 결과면 토큰이 같고, 줄 하나의 수량이 달라지면 토큰이 다르다', …);
it('입력 순서를 섞어도 결과와 토큰이 같다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 통과 확인** → **Step 5: 커밋** `[core] 순위 변경 미리보기 — 같은 배정 함수를 가상 입력으로 돌린다`.

### Task 18: 순위 명령 — 미리보기·적용·기록

**Files:**
- Create: `F/allocation-tier/allocation-tier.reader.ts`, `.manager.ts`, `.service.ts`, `allocation-tier.errors.ts`
- Create: `F/controllers/allocation-tier.controller.ts`, `F/dto/allocation-tier.dto.ts`
- Modify: `F/fulfillment.module.ts`, `F/shipment/shipment-operation-reasons.ts` (사유 코드), `apps/core/src/platform/auth/fulfillment-permissions.ts`
- Modify: `libs/authorization/src/permissions/permission-catalog.ts:219` (설명 문구만: «주문의 재고 배정 순위를 바꾼다»)
- Modify: `F/stock-allocation/__support__/scenario-ops.ts` (`tier` 동작을 실제 명령으로)
- Test: `F/allocation-tier/allocation-tier.integration.spec.ts`

**Interfaces:**
- Consumes: `previewTierChange`, `tierChangeToken`, `StockAllocationSettler.settle`, `FulfillmentCommandService.execute`, `resolveOperationReason`, `AuditService.logUserActionRequired`, Task 1 의 기록 테이블.
- Produces (라우트):

| 메서드·경로 | 권한 | 입력 → 출력 |
|---|---|---|
| `POST /allocation-tiers/preview` | `fulfillment.shipment.read` | `AllocationTierTargetDto` → `AllocationTierPreviewDto` |
| `POST /allocation-tiers` | `fulfillment.reservation.transfer` | `ChangeAllocationTierDto` + `Idempotency-Key` → `AllocationTierResultDto` |

미리보기가 POST 인 까닭은 대상 묶음이 본문이기 때문이다 — `route-classification.spec.ts` 의 `READ_VIA_WRITE_VERB` 에 한 줄 더한다.

```ts
export class AllocationTierTargetDto {
  /** 주문 전체 */                 @IsOptional() @IsUUID() fulfillmentOrderId?: string;
  /** 또는 주문 라인들 — 세트면 그 라인의 항목 전부 */ @IsOptional() @IsArray() @IsUUID('all', { each: true }) fulfillmentOrderItemIds?: string[];
  @IsIn(['priority', 'normal', 'low', 'hold']) tier: AllocationTier;
}   // 둘 중 정확히 하나. 주문 라인 단위는 같은 sales_order_line_id 의 항목으로 넓힌다
export class ChangeAllocationTierDto extends IntersectionType(AllocationTierTargetDto, ShipmentCommandReasonDto) {
  @IsString() previewToken: string;
}
export class AllocationTierPreviewDto {
  tier: AllocationTier; orderNos: string[]; token: string;
  gains: AllocationTierLineDto[];    // 재고를 받는 줄: orderNo, skuName, fromQty, toQty, readyBefore, readyAfter
  losses: AllocationTierLineDto[];   // 내주는 줄
  unaffected: Array<{ orderNo: string; reason: 'in_progress' | 'handed_over' | 'no_draft_line' }>;
  blocked: 'handed_over' | 'supplier_box' | null;
}
export class AllocationTierResultDto { changeId: string; changedItems: number; gains: AllocationTierLineDto[]; losses: AllocationTierLineDto[] }
```

적용 순서(한 트랜잭션, `commands.execute({ commandType: 'allocation.tier_change', … })`):
1. 대상 항목을 id 순으로 `FOR UPDATE`, 지금 순위를 읽는다. `rejected` 가 있으면 409 `ALLOCATION_TIER_BLOCKED`.
2. 잠금 없이 미리보기를 계산해 영향받는 키와 상자를 어림한다.
3. `withAllocationLocks` 아래에서 다시 미리보기를 계산한다. 토큰이 `previewToken` 과 다르면 409 `ALLOCATION_TIER_PREVIEW_STALE`.
4. `allocation_tier_changes`·`_items` 를 쓰고 항목의 `allocation_tier` 를 바꾼다.
5. `settler.settle(keys, { kind: 'tier-change', changeId }, trx)` — 결과의 `changed` 를 `_effects` 에 쓴다. `changed` 가 3 의 미리보기와 다르면 `Error` 를 던진다(미리보기와 적용이 다른 코드가 됐다는 뜻이다 — 500 이 맞다).
6. `audit.logUserActionRequired('allocation.tier_change', 'fulfillment', …, { changeId, items, gains, losses })`.

사유 코드(`shipment-operation-reasons.ts` 의 방식으로 `allocation_tier` 한 묶음): `customer_urgent`(급한 주문) · `promised_next_arrival`(다음 입고 때 먼저 보내기로 함) · `can_wait`(늦어도 됨) · `exclude_from_allocation`(배정에서 빼 둠) · `undo`(되돌림) · `other`.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it('미리 본 대로 적용된다 — 기록·항목·예약이 한 트랜잭션에 남는다', …);
  // gains/losses 가 미리보기와 같고, allocation_tier_change_items 에 from normal → to priority, effects 에 줄별 from→to,
  // 잃은 줄의 released 행 state_reason = `alloc:tier-change:${changeId}`, 판정 차이 0
it('미리 본 뒤 입고가 끼어들면 409 ALLOCATION_TIER_PREVIEW_STALE 이고 아무것도 안 바뀐다', …);   // Review Focus 4
it('같은 Idempotency-Key 로 다시 보내면 첫 응답을 그대로 받고 기록은 하나다', …);                // Review Focus 4
it('상자가 전부 작업 중이면 순위와 기록만 남고 예약 행은 한 줄도 안 바뀐다', …);                  // Review Focus 3
it('주문 라인을 주면 세트의 항목 전부가 같은 순위가 된다', …);
it('셀메이트에 넘긴 주문은 409 ALLOCATION_TIER_BLOCKED 다', …);
it('이미 그 순위인 주문은 changedItems 0 이고 기록을 남기지 않는다', …);
it('보류한 주문을 보통으로 되돌리면 발견 순 제자리에서 다시 받는다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현**(Service 는 흐름만, Manager 가 판단과 쓰기, Reader 가 읽기) → **Step 4: 시나리오 검사의 `tier` 를 실제 명령으로 바꾸고 `ALLOC_SCENARIO_SEEDS=40` 초록 확인**.
- [ ] **Step 5: 순위 쓰기 가드** — `allocation-wiring.guard.spec.ts` 에 넷째 규칙을 더한다: `allocationTier` 를 `.set({…})` 으로 쓰는 파일은 `fulfillment/allocation-tier/allocation-tier.manager.ts` 하나뿐이다(항목 INSERT 때 값을 주는 것은 Task 16 의 셋째 규칙이 본다). 순위를 바꾸고 맞추지 않는 길이 생기지 않게 한다.
- [ ] **Step 6: 권한 가드** — Run: `npx jest scripts/security libs/authorization`. Expected: PASS.
- [ ] **Step 7: 커밋** `[core] 주문의 재고 배정 순위를 미리 보고 바꾼다`.

### Task 19: 읽기 모델 — 순위가 보이게

**Files:**
- Modify: `F/dto/outbound-preparation.dto.ts:177`, `F/dto/shipment-planning.dto.ts:393`, `F/outbound-preparation/outbound-preparation.reader.ts`, `F/services/shipment-planning.service.ts:1349~1392`
- Modify: `F/stock-priority/stock-given.ts` → `F/allocation-tier/stock-given.ts` 로 옮긴다
- Modify: 정체 보드·CS 주문조회가 쓰는 응답(`ProgressItem`, `ShipmentAdminSummary`)의 core 쪽 DTO

**Interfaces:**
- Produces: 상자 요약 DTO 에 `allocationTier: AllocationTier | 'mixed'`(상자 줄의 항목 순위가 모두 같으면 그 값, 아니면 `'mixed'`)와 `fulfillmentOrderIds: string[]`(순위 명령의 대상)를 더한다. `stockPriority` 는 그대로 둔다(3단계에서 지운다). `stockGiven` 은 `allocation_tier_change_effects` 에서 «그 상자가 재고를 잃은 마지막 순위 변경»의 시각과 재고를 받은 주문 번호로 채운다.

- [ ] **Step 1: 실패하는 테스트** — `it('보류한 주문의 상자는 allocationTier 가 hold 다')`, `it('세트의 한 항목만 순위가 다르면 mixed 다')`, `it('순위 변경으로 재고를 잃은 상자는 stockGiven 에 받은 주문 번호가 실린다')`.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** → **Step 5: 커밋** `[core] 상자 요약에 배정 순위와 재고를 내준 기록을 싣는다`.

### Task 20: 테넌트 DB 를 통째로 맞추는 운영 명령과 PR 3

**Files:**
- Create: `scripts/ops/settle-stock-allocation.ts`
- Modify: `F/stock-allocation/allocation-settler.ts` (`settleAll`)

**Interfaces:**
- Produces:

```ts
/** 수요 줄·떠돌이 예약이 있는 모든 키를 **키마다 트랜잭션 하나로** 맞춘다. 요청 밖이므로 부르는 쪽이 DB 맥락을 세운다. */
settleAll(runId: string, options: { apply: boolean; onKey?: (key: StockKey, result: SettleResult) => void }): Promise<{ keys: number; changedLines: number; releasedStrays: number }>;
```

스크립트는 `scripts/ops/close-sellmate-csv-inbound.ts` 의 꼴을 따른다 — `DATABASE_URL` 하나, 기본은 dry-run(`🔍 DRY-RUN — DB 미반영`, 판정자 요약만 낸다), `--apply` 면 맞추고 끝에 판정자를 다시 돌려 차이를 낸다. 테넌트마다 URL 을 바꿔 사람이 돌린다. 테넌트 값을 출력에 적지 않는다(DB 키만).

- [ ] **Step 1: 통합 스펙** — `it('dry-run 은 한 행도 안 바꾸고 판정 요약을 낸다')`, `it('--apply 뒤 판정 차이가 0 이다')`, `it('한 키가 STOCK_ALLOCATION_BUSY 로 실패해도 나머지 키를 계속하고 실패한 키를 끝에 낸다')`.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** → **Step 5: 게이트**(Task 16 Step 5 와 같다) → **Step 6: PR** — 제목 `[core] 재고 배정 2단계 ③: 순위 명령·미리보기·일괄 맞추기`. 본문에 배포 뒤 할 일을 체크박스로 적는다:

```
- [ ] migrate → deploy (PR 1 의 마이그가 아직이면 함께)
- [ ] 테넌트 DB 마다: npx tsx scripts/ops/settle-stock-allocation.ts            (dry-run 으로 움직일 줄 수 확인)
- [ ] 테넌트 DB 마다: npx tsx scripts/ops/settle-stock-allocation.ts --apply    (판정 차이 0 까지)
- [ ] 다음 03:15(KST) 판정 로그 «다른 줄 없음»
```

---

# PR 4 — admin-web 화면

### Task 21: API·훅·타입

**Files:**
- Modify: `A/lib/types/dto/fulfillment.ts` (`ShipmentAdminSummary` :697, `PreparationShipmentDto` :1202, 새 타입)
- Modify: `A/lib/api/domains/orders/fulfillment-order.client.ts`, `A/lib/services/orders/mutations.ts`·`queries.ts`·`query-keys.ts`·`index.ts`

**Interfaces:**
- Produces:

```ts
export type AllocationTier = 'priority' | 'normal' | 'low' | 'hold';
export interface AllocationTierTarget { fulfillmentOrderId?: string; fulfillmentOrderItemIds?: string[]; tier: AllocationTier }
export interface AllocationTierPreview { /* core AllocationTierPreviewDto 와 같다 */ }
export interface ChangeAllocationTierRequest extends AllocationTierTarget, ShipmentCommandReason { previewToken: string }

previewAllocationTier(target: AllocationTierTarget): Promise<AllocationTierPreview>          // POST /allocation-tiers/preview
changeAllocationTier(data: ChangeAllocationTierRequest, idempotencyKey: string): Promise<AllocationTierResult>

useAllocationTierPreview(target: AllocationTierTarget | null)   // staleTime 0, gcTime 0 — 열 때마다 새로
useChangeAllocationTier()                                        // 무효화는 지금 invalidateStockPriority 가 하는 범위 그대로
useChangeAllocationTier.permission = ['fulfillment.reservation.transfer'] as const satisfies PermissionRequirement;
```

쿼리 키에 `undefined` 를 넣지 않는다(대상이 없으면 `enabled: false` 이고 키는 `['allocation-tier', 'none']`).

- [ ] **Step 1: 타입·클라이언트·훅을 쓴다** → **Step 2:** `npx jest apps/admin-web/src/lib/auth` (`mutation-guard.gate.spec.ts` — 화면이 아직 없어 훅만으로 통과하는지 확인) → **Step 3: 커밋** `[admin-web] 배정 순위 API 와 훅`.

### Task 22: 문구와 미리보기 모델(순수 함수)

**Files:**
- Create: `A/features/order/allocation-tier/allocation-tier-copy.ts`, `allocation-tier-copy.spec.ts`

**Interfaces:**
- Produces:

```ts
export const TIER_LABEL: Record<AllocationTier, string> = { priority: '우선', normal: '보통', low: '후순위', hold: '보류' };
/** 보통은 null — 정상 상태는 표시하지 않는다. 'mixed' 는 '순위 섞임' */
export function tierBadgeText(tier: AllocationTier | 'mixed'): string | null;
export function tierDialogTitle(orderText: string, tier: AllocationTier): string;        // «주문 A-1023 을 «우선»으로»
export interface PreviewRow { text: string; qtyText: string; outcome: string | null }    // outcome: «나갈 수 있음 → 못 나감» 등
export function previewRowsOf(preview: AllocationTierPreview): { gains: PreviewRow[]; losses: PreviewRow[]; unaffected: string[]; nothingMoves: boolean };
export function tierBlockedText(blocked: AllocationTierPreview['blocked']): string | null; // handed_over: «셀메이트로 내보내는 주문은 순위를 바꿀 수 없습니다»
export function tierErrorText(error: unknown): string;   // ALLOCATION_TIER_PREVIEW_STALE: «그 사이 재고가 바뀌었습니다. 다시 확인해 주세요» / STOCK_ALLOCATION_BUSY: «잠시 뒤 다시 시도해 주세요»
export function confirmButtonText(tier: AllocationTier): string;                          // «우선으로 바꾸기»
```

- [ ] **Step 1: 실패하는 테스트** — 스펙 §8 의 예시를 그대로 단언한다.

```ts
expect(tierDialogTitle('A-1023', 'priority')).toBe('주문 A-1023 을 «우선»으로');
expect(previewRowsOf(sample).gains[0]).toEqual({ text: '블랙 네일팁 M', qtyText: '2개 → 5개', outcome: '이 주문이 나갈 수 있게 됩니다' });
expect(previewRowsOf(sample).losses[0]).toEqual({ text: '주문 B-0991 · 블랙 네일팁 M', qtyText: '3개 → 0개', outcome: '나갈 수 있음 → 못 나감' });
expect(previewRowsOf(sample).unaffected).toEqual(['주문 C-1002 — 영향 없음 (작업 중)']);
expect(previewRowsOf(empty).nothingMoves).toBe(true);
expect(tierBadgeText('normal')).toBeNull();
```

- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** → **Step 5: 커밋** `[admin-web] 배정 순위 문구와 미리보기 모델`.

### Task 23: 순위 고르기와 미리보기 창, 옛 자리 바꾸기

**Files:**
- Create: `A/features/order/allocation-tier/allocation-tier-dialog.tsx`, `allocation-tier-menu.tsx`, `allocation-tier-badge.tsx`, `allocation-tier-dialog.render.spec.tsx`
- Modify: `A/features/order/outbound-preparation/components/bucket-list.tsx` (:84, :155, :243, :339~360, :420~433, :533) 와 `bucket-list.spec.tsx` (:767~850)
- Modify: `A/features/cs/order-lookup/order-fulfillment-section.tsx` (:96~145) 와 그 render spec (:289~315)
- Modify: `A/features/inventory/reservations/components/reservations-table/index.tsx`, `A/hooks/table/columns/use-reservations-table-columns.tsx` (:25, :99~104)
- Modify: `A/features/order/fulfillments/detail/shipment-actions.tsx` (:680~741, :424~434), `A/features/order/fulfillments/detail/fulfillment-labels.ts`, `operation-reasons.ts`
- Delete: `A/features/order/stock-priority/` 폴더, `A/features/inventory/reservations/components/release-reservation-dialog/` 폴더, `useSetStockPriority`·`useCancelStockPriority`·`useStockPriorityPreview`·`useReleaseReservation` 과 그 클라이언트 함수·타입

**Interfaces:**
- Consumes: Task 21 의 훅, Task 22 의 문구.
- Produces:

```tsx
/** 순위 넷을 고르는 메뉴. 지금 순위에 표시가 붙는다. 고르면 onPick */
<AllocationTierMenu current={tier} onPick={(tier) => …} />
/** 미리보기 → 사유 → 적용. target 이 null 이면 닫힘 */
<AllocationTierDialog target={{ fulfillmentOrderId, orderText, tier } | null} onClose={…} />
<AllocationTierBadge tier={tier} />   // 보통이면 아무것도 그리지 않는다
```

창의 흐름(옛 `StockPriorityDialog` 의 것을 잇는다): 열면 곧바로 미리보기를 읽는다 → `blocked` 면 안내만 → 아니면 «재고를 받습니다 / 재고를 내줍니다 / 영향 없음» 세 묶음과 사유 입력(`OperationReasonFields type="allocation_tier"`) → 적용은 `crypto.randomUUID()` 키로. 응답이 없거나 5xx 면 같은 키·같은 본문으로 «같은 요청 다시 보내기», `ALLOCATION_TIER_PREVIEW_STALE` 이면 미리보기를 다시 읽고 «그 사이 재고가 바뀌었습니다»를 띄운다. 움직이는 재고가 없으면(`nothingMoves`) 묶음 대신 «다른 주문의 재고는 움직이지 않습니다» 한 줄.

자리:
- 출고 준비 목록: 우선할당·취소 버튼 → `<Can run={useChangeAllocationTier}><AllocationTierMenu/></Can>`. 조건에서 «출고불가·부분일 때만»을 뺀다(다 채워진 주문도 보류·후순위로 내릴 수 있어야 한다). 배지와 `stockGivenText` 는 새 것으로.
- CS 주문조회(정체 보드가 같은 컴포넌트를 쓴다): 같은 교체. 조건은 `status === 'draft' && supplierId === null`.
- 재고 예약 화면: «해제» 버튼과 창을 없애고, 그 줄에 «순위 바꾸기»(그 예약의 주문으로 `AllocationTierDialog` 를 연다 — 예약 응답에 `fulfillmentOrderId` 가 없으면 Task 19 에 그 필드를 더한다).
- 상자 나누기 창(상품별 모드): 수량 입력 아래에 체크박스 하나 «새 상자가 재고를 먼저 받는다»(기본 꺼짐) → 본문의 `newBoxFillsFirst`.
- 이력 라벨: `allocation_tier` 를 더하고 `stock_priority`·`stock_priority_cancel` 라벨은 남긴다(옛 기록을 읽는다).

- [ ] **Step 1: 실패하는 render spec 을 쓴다**

```tsx
it('열면 미리보기를 읽고 받는 줄·내주는 줄·영향 없는 줄을 보인다', …);
it('사유 없이 누르면 보내지 않는다', …);
it('적용하면 미리보기의 토큰과 Idempotency-Key 를 싣는다', …);
it('ALLOCATION_TIER_PREVIEW_STALE 이면 다시 읽고 안내를 띄운다', …);
it('응답이 없으면 같은 키로 다시 보낼 수 있다', …);
it('blocked 면 안내만 보이고 적용 버튼이 없다', …);
// bucket-list.spec.tsx
it('권한이 없으면 순위 메뉴가 안 보인다', …);
it('보류한 주문에 «보류» 배지가 보이고 보통인 주문에는 배지가 없다', …);
```

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 통과 확인** — Run: `npm run test:admin-web -- allocation-tier bucket-list order-fulfillment-section`.
- [ ] **Step 5: 남은 옛 이름이 없는지 잰다**

```bash
grep -rn "stock-priority\|StockPriority\|stockPriority\|releaseReservation\|planToken\|targetReservedQty" apps/admin-web/src | grep -v "fulfillment-labels\|operation-reasons"
```

Expected: 0줄(응답 타입의 `stockPriority?` 필드도 지운다 — 화면이 더 읽지 않는다).

- [ ] **Step 6: 커밋** `[admin-web] 우선할당·예약 해제 자리를 주문 순위 고르기와 미리보기로 바꾼다`.

### Task 24: 화면 확인과 PR 4

- [ ] **Step 1: 게이트** — `npm run test:admin-web`, `(cd apps/admin-web && npx tsc --noEmit)`(CI 는 admin-web 타입을 안 본다 — 여기서 본다), `npx jest apps/admin-web/src/lib/auth apps/admin-web/src/lib/pii`.
- [ ] **Step 2: 로컬 스택에서 눈으로 본다** — `npm run bootstrap:e2e:local` → `npm run start:all:local` → `npm run seed:order-path:local` → `npm run order:place:local -- --count 3`(같은 상품, 재고가 모자라게). 브라우저 로그인은 사람이 한다. 볼 것: 출고 준비에서 뒤 주문을 «우선»으로 → 미리보기에 앞 주문이 «나갈 수 있음 → 못 나감» → 적용 뒤 목록이 바뀐다 → 그 주문을 «보류»로 → 재고가 돌아간다. 스택이 떠 있는 동안 전체 jest·type-check 를 돌리지 않는다.
- [ ] **Step 3: PR** — 제목 `[admin-web] 재고 배정 2단계 ④: 주문 순위 고르기와 미리보기`. 본문: 화면 캡처, «PR 2·3 과 함께 배포», 사람이 확인할 것(위 Step 2 의 흐름을 라이브 데모 테넌트에서 한 번).

---

## 배포 (PR 2·3·4 를 함께)

1. `npm run deploy:preflight -- --stage live` — 대기 마이그가 expand 뿐인지 본다.
2. 배포 전: `readAllocationInputs` 두 문장의 `EXPLAIN (ANALYZE)` 를 라이브 크기에서 한 번(5초 게이트 관행). 1단계 판정 로그가 있으면 `driftedLines`·`maxShipmentsPerKey` 를 읽어 첫 맞추기에 움직일 줄 수를 어림한다.
3. `migrate → deploy`(core·admin-web).
4. Task 20 의 체크박스(테넌트 DB 마다 dry-run → `--apply` → 판정 0).
5. 되돌리기: 직전 `deploy/<stage>/…` 태그를 코드째 재배포한다. 칼럼은 남아도 옛 코드가 읽지 않는다. 단 되돌린 뒤에는 옛 워커가 «먼저 잡은 순»으로 다시 잡으므로 순위 변경의 효과가 사라진다.

## 3단계 계획을 쓸 때 가져갈 것

- 지울 칼럼: `fulfillment_orders.stock_allocation`(+인덱스·check), `shipment_lines.demand_requested_at`, `stock_reservations.requested_at`(+인덱스), 쓰는 곳이 없는 `pending`·`active`·`timeout_at`·`fulfillment_order_item_id`.
- 지울 라우트·DTO: `/shipments/:id/stock-priority` 셋, `DELETE /inventory/reservations/:id`, `F/dto/stock-priority.dto.ts`, 응답의 `stockPriority`.
- 지울 enum 값은 없다(`shipment_operation_type` 의 `stock_priority*` 는 옛 기록이 쓴다).
- Task 16 의 측정 숫자와 `STOCK_ALLOCATION_BUSY` 비율, 배포 뒤 첫 주의 판정 로그.
