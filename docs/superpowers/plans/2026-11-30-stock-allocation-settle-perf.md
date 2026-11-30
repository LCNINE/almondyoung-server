# 재고 배정 맞추기 성능 묶음 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 재고 배정 맞추기(settle)의 **동작은 그대로 두고** 비용만 줄인다 — 2단계 최종 리뷰가 미룬 성능 묶음 ①~⑧.

**Architecture:** 맞추기가 한 번 돌 때 같은 읽기·같은 잠금을 여러 번 하고(원장 명령의 어림 + 맞추기의 어림 + 잠금 아래 계산), 상자마다 문장을
하나씩 보낸다(묶음 잠금·버전·투영·불변식). 묶음은 이 반복을 «맞추기 한 번에 한 번», «표마다 한 문장»으로 바꾼다. 잠금 순서
(상자 묶음 → (SKU, 창고))와 `allocate` 결과는 바꾸지 않는다.

**Tech Stack:** NestJS · Drizzle ORM(postgres.js) · Postgres 16 · Jest(통합 스펙은 스크래치 DB, `--runInBand`)

**Spec:** `docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md`(§4 맞추기, §10 잠금). 묶음 목록의 출처는 PR #1629 본문의 «측정» 절과
2단계 계획 `docs/superpowers/plans/2026-11-29-stock-allocation-function-phase2.md`.

## 기준선 (이 브랜치 시작 때 다시 잼 — 2026-11-30, develop 0edd99cd0)

로컬 도커 postgres 16, 14 코어, 측정 단독 실행. 측정 스펙 `allocation-load.integration.spec.ts`.

| # | 크기 | 기준 | 잰 값 |
|---|---|---|---|
| L1(+1) | 받는 상자 300 | 5초 | 12.9초 |
| L1(+3) | 받는 상자 900 | 5초 | 18.1초 |
| L1(+10) | 받는 상자 3,000 | 5초 | 44.8초(상자당 14.9ms) |
| L2 | 줄 500, +50 | 1초 | 715ms |
| L3 | 줄 500 | 1초 | 82ms |
| L4 | 입력 읽기 키 300 / 키 없음, 지금 배정 키 300 / 키 없음 | 500ms | 164 / 457 / 39 / 110ms |
| L5 | 연결 8 × 60초 | BUSY + 교착 ≤ 5% | BUSY 4.58% + 교착 1.07% = **5.65%** |
| L6 | 키 5,000 | 5분 | 120.0초 |

L1(+10) 걸음별 몫(누적 ms / 호출 수): 맞추기 전체 35,313 / 300 · 불변식 13,268 / 3,000 · 투영 11,838 / 3,000 · 묶음 잠금 9,593 / 601 ·
입력 읽기 3,890 / 901 · 지금 배정 1,048 / 901 · 버전 1,123 / 3,000.

## Global Constraints

- **동작 불변.** 수용 기준은 무작위 시나리오 검사 500씨앗 전부 초록(판정자가 오라클). 개발 중에는 씨앗 40.
- 잠금 순서: 상자 묶음(출고주문 항목 → 상자 → 줄 → 확정 예약 행) → (SKU, 창고) advisory 잠금. 한 표 안에서는 id 순.
- 다시 계산은 예약 행이나 그 이력을 입력으로 읽지 않는다. 순서는 `allocate` 만 정한다(`allocation-purity.guard.spec.ts`).
- 트랜잭션은 `DbService.run(fn, tx)` 하나로 잇는다(ADR-0025). public 메서드는 `tx?: DbTx` 를 마지막에, private 은 `tx: DbTx`. inTx 헬퍼 금지.
- Inventory 쿼리 규칙: `db.query.*`·`with` 관계 금지. `any`/`as` 는 `execute()` 원시 결과 타이핑처럼 이미 문서화된 캐스트만.
- 칼럼·라우트는 지우지 않는다. 마이그는 ④ 의 색인 하나(expand)뿐.
- 공개 레포 — 테넌트 값(이름·DB 이름·도메인)을 코드·주석·커밋에 적지 않는다.
- 주석·테스트 이름·커밋 메시지는 한국어. 커밋 제목은 `[core] …`.
- 통합 스펙은 `describeIfDb` 로 감싸고 스펙 안에서 `dotenv.config()` 를 부르지 않는다.

## 측정 절차 (모든 태스크 공통)

`$ALLOC_SCRATCH_URL`(시나리오·통합 스펙용)과 `$ALLOC_LOAD_URL`(측정용)은 컨트롤러가 브리프에 적어 준다. 측정은 **다른 jest·tsc 없이 단독으로**.

```bash
# 측정 (약 5분)
REQUIRE_ALLOC_LOAD=1 ALLOC_LOAD_REPORT=<보고서 폴더>/task-N.json DATABASE_URL="$ALLOC_LOAD_URL" \
  npx jest --runInBand --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocation-load.integration.spec.ts
# 시나리오 (씨앗 40)
ALLOC_SCENARIO_SEEDS=40 DATABASE_URL="$ALLOC_SCRATCH_URL" \
  npx jest --runInBand --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocation-scenarios.integration.spec.ts
# 잠금 스펙
DATABASE_URL="$ALLOC_SCRATCH_URL" npx jest --runInBand --runTestsByPath \
  apps/core/src/modules/fulfillment/stock-allocation/allocation-lock-facts.integration.spec.ts \
  apps/core/src/modules/fulfillment/stock-allocation/allocation-locks.concurrency.integration.spec.ts
```

측정 스펙은 기준을 넘으면 그 케이스가 빨갛다(L1·L5 는 지금도 빨갛다). **빨강 자체는 실패가 아니다** — 보고서에 앞 태스크의 JSON 과 견준 표
(L1 세 크기·L2·L3·L4 넷·L5·L6, 그리고 L1(+10) 걸음별 몫)를 적는다. L2·L3·L4·L6 이 기준을 넘거나 앞 태스크보다 10% 넘게 나빠지면 멈추고
DONE_WITH_CONCERNS 로 보고한다. L5 는 60초 표본이라 ±1%p 흔들린다 — 두 번 재서 둘 다 적는다(⑧ 태스크와 끝 확인만).

## Review Focus

1. **잠금 순서가 문장 안에서 바뀌는 것** — `UPDATE … WHERE id IN (…)` 는 훑는 순서대로 잠근다. 앞선 `SELECT … ORDER BY id FOR UPDATE` 없이
   여러 행을 한 문장으로 쓰면 id 순이 깨져 교착이 는다. Task 1·2 가 EXPLAIN 과 동시성 스펙으로 지킨다.
2. **«부르는 쪽이 키 잠금을 쥐고 있다»는 약속이 깨진 호출** — 그 약속 위에서 빈 어림을 믿으면 바뀔 줄을 놓친다. Task 5 의 런타임 가드가
   잠금 없이 부르면 던진다. 키 잠금은 «입력이 못 바뀐다»가 아니다(`plan`·배치 시작은 키 잠금 없이 상자를 고정분으로 굳힌다) — 비지 않은 계획을
   잠금 아래 다시 계산 없이 적용하지 않는다.
3. **입고 커널 밖에서 «상자를 이미 잠갔다» 표시를 다는 호출** — 표시만 달고 잠그지 않으면 잠금 순서가 깨진다. Task 4 의 배선 가드가 허용 파일
   밖의 사용을 막는다.
4. **한 맞추기에서 여러 상자가 바뀌고 그중 하나의 출고주문 불변식이 깨진 경우** — 묶어 검사해도 409 `FULFILLMENT_INVARIANT_VIOLATION` 과
   로그(키·상자·위반)가 그대로 나와야 한다. Task 3 의 케이스.
5. **교착 다시 시도가 같은 자리에서 또 맞서는 경우** — savepoint 밖에서 쥔 잠금이 고리에 끼면 다시 해도 같은 교착이다. 다시 시도는 한 번뿐이고
   두 번째 교착은 409 `STOCK_ALLOCATION_BUSY`. Task 8 의 유닛 케이스.

## 파일 지도

| 파일 | 바뀌는 것 | 태스크 |
|---|---|---|
| `apps/core/src/modules/fulfillment/services/shipment-reservation.service.ts` | 묶음 잠금 표마다 한 문장 · 버전·투영 여러 상자 한 번에 | 1, 2 |
| `apps/core/src/modules/fulfillment/stock-allocation/allocation-settler.ts` | 버전·투영·불변식을 맞추기 한 번에 · 키 잠금 약속 | 3, 5 |
| `apps/core/src/modules/inventory/core/repositories/stock-event.store.ts` | 상자를 이미 잠근 이벤트는 건너뜀 · 키 잠금 약속 전달 | 4, 5 |
| `apps/core/src/modules/inventory/core/services/inventory-command.service.ts`(receive) | 표시를 저장소로 넘김 | 4 |
| `apps/core/src/modules/inventory/inbound/kernel/inbound-receipt.kernel.ts` | 미리 잠근 도착에 표시 | 4 |
| `apps/core/src/modules/inventory/shared/locks/stock-availability-lock.ts` | 키 잠금을 쥐었는지 확인하는 가드 | 5 |
| `apps/core/src/modules/inventory/shared/ports/stock-allocation.port.ts` | 포트 문서(약속) | 5 |
| `apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.ts` | `readPinnedQty` 한 문장 | 6 |
| `apps/core/src/modules/inventory/schema/inventory.schema.ts` + `apps/core/drizzle/…` | 부분 색인 | 7 |
| `apps/core/src/modules/fulfillment/stock-allocation/allocation-locks.ts` | 교착 한 번 다시 시도 · BUSY 까닭 | 8 |
| `apps/core/src/modules/fulfillment/stock-allocation/allocation-load.integration.spec.ts` | BUSY 를 까닭별로 셈 | 8 |

`receive` 의 실제 파일 위치는 `grep -rn "async receive(" apps/core/src/modules/inventory` 로 찾는다.

---

### Task 1: ⑦ 묶음 잠금을 표마다 한 문장으로

**Files:**
- Modify: `apps/core/src/modules/fulfillment/services/shipment-reservation.service.ts` (`lockShipmentConnectedComponentGraph`)
- Test: 기존 `allocation-lock-facts`·`allocation-locks.concurrency`·`F/services/` 의 shipment-reservation 통합 스펙

**Interfaces:**
- Produces: `lockShipmentConnectedComponentGraph(tx, seedIds)` — 시그니처·반환값(잠긴 항목 id 정렬)·예외(ConflictException «retry the command») 그대로.

지금은 출고주문 항목·상자·줄을 **행마다** `SELECT … FOR UPDATE` 한 문장씩 보낸다. 표마다 한 문장으로 바꾼다 — 같은 저장소의
`fulfillment-invariant.service.ts` 가 이미 쓰는 꼴(`.where(inArray(t.id, ids)).orderBy(asc(t.id)).for('update')`)을 따른다. 확정 예약 행
잠금(`lockConfirmedShipmentReservations`)은 이미 한 문장이라 그대로. 묶음 서명 비교(처음·잠근 뒤)도 그대로.

- [ ] **Step 1: 행마다 잠그는 세 루프를 표마다 한 문장으로 바꾼다.** 잠그는 집합과 순서(id 오름차순)는 같다.
- [ ] **Step 2: EXPLAIN 으로 잠금 순서를 확인한다.** 스크래치 DB(`$ALLOC_SCRATCH_URL`)에서 세 문장을 `EXPLAIN` 하고 계획 맨 위가
  `LockRows → Sort(id)` 인지(정렬된 순서로 잠그는지) 본다. id 가 1개·50개·500개일 때. 계획 원문을 보고서에 붙인다.
  `LockRows` 가 `Sort` 아래에 있으면 멈추고 BLOCKED.
- [ ] **Step 3: 잠금 스펙·묶음 잠금을 부르는 통합 스펙을 돌린다.** `grep -rln "lockShipmentConnectedComponentGraph\|lockShipmentGraph" apps/core/src --include=*.integration.spec.ts`
  로 찾은 파일 전부 + 측정 절차의 잠금 스펙. Expected: 전부 PASS.
- [ ] **Step 4: 시나리오(씨앗 40)·측정.** 측정 절차대로. 보고서에 표(기준선 대비). 기대: L1 의 «묶음 잠금» 몫이 준다.
- [ ] **Step 5: 커밋** — `[core] 재고 배정 묶음 잠금을 표마다 한 문장으로 잠근다`

### Task 2: ⑥ 버전 올리기·투영을 여러 상자 한 번에

**Files:**
- Modify: `apps/core/src/modules/fulfillment/services/shipment-reservation.service.ts` (`bumpReservationVersions`, `syncReservationProjection`)
- Test: `apps/core/src/modules/fulfillment/services/shipment-reservation.service.integration.spec.ts`(없으면 그 폴더의 shipment-reservation 통합 스펙에 케이스를 더한다)

**Interfaces:**
- Produces:
  - `bumpReservationVersions(shipmentIds: readonly string[], tx: DbTx): Promise<void>` — 시그니처 그대로, 문장 둘(아래).
  - `syncReservationProjections(shipmentIds: readonly string[], tx: DbTx, at?: Date): Promise<string[]>` — **새 메서드.** 상자 여럿의 투영을
    한 번에 맞추고 다시 투영한 출고주문 id(정렬·중복 없음)를 돌려준다. 상자 하나라도 줄이 없으면 지금처럼 `NotFoundException`.
  - `syncReservationProjection(shipmentId, tx, at?)` — 그대로 두되 `syncReservationProjections([shipmentId], tx, at)` 를 부른다.

여러 행 쓰기를 한 문장으로 하면 그 문장이 훑는 순서대로 잠그므로, **먼저 `SELECT id … WHERE id IN (…) ORDER BY id FOR UPDATE` 한 문장으로
id 순 잠금을 잡은 뒤** 쓰기 한 문장을 보낸다(이미 쥔 행이면 바로 지난다). 부르는 쪽 전부를 조사해 생략하는 길은 택하지 않는다 — 호출자가 열 곳이 넘고
(`grep -rn "bumpReservationVersions\|syncReservationProjection\|\.recompute(" apps/core/src --include=*.ts`) 뒤에 생길 호출자도 지켜야 한다.

- `bumpReservationVersions`: 상자 잠금 한 문장 → `UPDATE shipments SET reservation_version = reservation_version + 1, last_updated = now WHERE id IN (…)` 한 문장.
- `syncReservationProjections`: 줄 읽기 한 번(상자들의 줄 전부) → 확정 예약 합 한 번 → 줄 잠금 한 문장 → `reserved_qty` UPDATE 한 문장
  (`UPDATE shipment_lines SET reserved_qty = v.qty FROM (VALUES …) v(id, qty) WHERE shipment_lines.id = v.id` 꼴) → 항목→출고주문 한 번 →
  `reprojectFulfillmentOrders(tx, foIds, at)` 한 번 → 상자 `last_updated` UPDATE 한 문장(상자는 위 잠금 꼴로). 값은 지금과 같다.

- [ ] **Step 1: 실패하는 테스트.** `syncReservationProjections — 상자 둘을 한 번에 맞추면 상자마다 따로 맞춘 것과 줄 reserved_qty·출고주문 투영·반환 id 가 같다`:
  같은 시드를 두 벌(상자 A·B, 줄 셋, 확정 예약 일부) 만들고 한 벌은 `syncReservationProjection(A)`·`(B)`, 다른 벌은 `syncReservationProjections([B, A])` 로
  맞춘 뒤 `shipment_lines.reserved_qty`, `fulfillment_orders` 의 투영 칼럼, 반환값(정렬된 출고주문 id)을 견준다. 그리고
  `상자 하나라도 줄이 없으면 NotFoundException` 케이스.
- [ ] **Step 2: 실패 확인.** `DATABASE_URL="$ALLOC_SCRATCH_URL" npx jest --runInBand --runTestsByPath <그 스펙>` — Expected: FAIL(`syncReservationProjections is not a function`).
- [ ] **Step 3: 위 꼴대로 구현한다.**
- [ ] **Step 4: 통과 확인.** 같은 명령 PASS. 이어서 `F/services/` 통합 스펙 전부와 잠금 스펙.
- [ ] **Step 5: 시나리오(씨앗 40)·측정.** 이 태스크만으로는 settler 가 아직 상자마다 부르므로 «버전» 몫만 조금 준다 — 나빠지지 않았는지 본다.
- [ ] **Step 6: 커밋** — `[core] 예약 버전·투영을 여러 상자 한 번에 맞춘다`

### Task 3: ⑤ 맞추기 한 번에 버전·투영·불변식 한 번

**Files:**
- Modify: `apps/core/src/modules/fulfillment/stock-allocation/allocation-settler.ts` (`applySettle`, `reportRecomputeFailure`)
- Test: `apps/core/src/modules/fulfillment/stock-allocation/allocation-settler.integration.spec.ts`

**Interfaces:**
- Consumes: Task 2 의 `bumpReservationVersions(ids)`·`syncReservationProjections(ids)`, 기존 `FulfillmentInvariantService.assertFulfillmentOrders(foIds, tx)`.
- Produces: `applySettle` 동작(반환 `SettleResult`) 그대로.

`applySettle` 의 상자 루프(상자마다 버전 → `recompute`)를: 배정이 바뀐 상자 전부 `bumpReservationVersions` 한 번 → `syncReservationProjections` 한 번 →
그 출고주문 id 로 `assertFulfillmentOrders` 한 번. 떠돌이를 푼 상자는 지금처럼 투영만(불변식 없음) — `syncReservationProjections` 한 번.
`ShipmentReservationService` 에 `invariant` 가 있으니 settler 는 `recompute` 대신 쓸 메서드 하나를 거기에 둔다:
`recomputeMany(shipmentIds: readonly string[], tx: DbTx): Promise<void>`(투영 한 번 + 불변식 한 번). 불변식이 던지면 `reportRecomputeFailure` 가
**바뀐 상자 전부**와 그 키들을 한 줄로 남기고 그대로 다시 던진다(로그 문구: `재고 배정 맞추기: 상자 <id, …> 의 재계산이 실패했다 — 키(창고:SKU) <…> · <위반>`).

- [ ] **Step 1: 실패하는 테스트.** `한 맞추기에서 상자 셋이 바뀌면 불변식 검사는 한 번이다`(`assertFulfillmentOrders` spy 호출 1회, 인자에 세 상자의 출고주문 전부).
  그리고 기존 «재계산 실패 로그» 케이스를 새 문구로: 상자 둘이 바뀌고 그중 하나의 출고주문 불변식이 깨져 있으면 409 `FULFILLMENT_INVARIANT_VIOLATION`
  이 나오고 로그에 두 상자 id·키·위반 내용이 있다.
- [ ] **Step 2: 실패 확인** — 호출 3회로 FAIL.
- [ ] **Step 3: 구현.**
- [ ] **Step 4: 통과 확인.** settler 통합 스펙 + `F/stock-allocation/` 통합 전부(측정 스펙 제외) + 잠금 스펙.
- [ ] **Step 5: 시나리오(씨앗 40)·측정.** 기대: L1(+10) 의 불변식·투영 몫이 크게 준다. L5 가 1%p 넘게 나빠지면 보고서에 적는다(불변식이 잠그는 행이
  한꺼번에 늘어난다).
- [ ] **Step 6: 커밋** — `[core] 재고 배정 맞추기가 바뀐 상자를 한 번에 투영·검사한다`

### Task 4: ② 입고 커널이 미리 잠근 도착은 이벤트별 상자 잠금을 건너뜀

**Files:**
- Modify: `stock-event.store.ts`(`CreateEventInput`, `createEvent`), `receive` 가 있는 command 서비스, `inbound-receipt.kernel.ts`(`recordArrival`)
- Modify: `apps/core/src/modules/fulfillment/stock-allocation/allocation-wiring.guard.spec.ts` — 새 규칙 하나
- Test: `apps/core/src/modules/inventory/inbound/kernel/` 의 도착 통합 스펙(없으면 `allocation-open-and-arrival.integration.spec.ts` 에 케이스)

**Interfaces:**
- Produces: `CreateEventInput.allocationBoxesLockedByCaller?: true` — «이 이벤트로 배정이 바뀔 상자를 부르는 쪽이 이미 잠갔다».
  `tx` 없이 주면 `createEvent` 가 `Error('allocationBoxesLockedByCaller requires the caller transaction')` 를 던진다(`deferSellableProjection` 과 같은 꼴).
  `receive` 의 입력에도 같은 이름으로 넘긴다.

`recordArrival` 은 `lockBoxesForArrival` 로 모든 줄의 상자를 한 번에 잠근 뒤 줄마다 `receive` → `createEvent` 를 부르고, `createEvent` 가 이벤트마다
`lockAllocationBoxes`(어림 읽기 + 묶음 잠금)를 또 한다. `recordArrival` 의 `receive` 호출에만 표시를 달고, 표시가 있으면 `createEvent` 가 그 걸음을 건너뛴다.
도착 밖(취소·회송·적치)은 이벤트가 하나라 건드리지 않는다.

- [ ] **Step 1: 실패하는 테스트.** `SKU 셋을 한 번에 도착시키면 원장 쪽 상자 잠금 어림은 커널의 한 번뿐이다` — `StockAllocationPort.lockBoxes` spy(또는
  `lockBoxesForStockChange` spy) 호출 1회(지금은 1 + 3). 결과(예약·판매 가능 수량)는 표시 없이 한 것과 같다. `tx 없이 표시를 주면 던진다` 케이스.
- [ ] **Step 2: 실패 확인** — 호출 4회로 FAIL.
- [ ] **Step 3: 구현.**
- [ ] **Step 4: 배선 가드 규칙 더하기.** `allocationBoxesLockedByCaller` 를 쓰는 파일은 허용 셋(`stock-event.store.ts`, receive 의 command 서비스,
  `inbound-receipt.kernel.ts`)뿐 — 그 밖에서 쓰면 빨강. 허용 파일이 실제로 쓰는지도 단언(기존 규칙 1 과 같은 꼴). 가드 스펙을 돌려 초록.
- [ ] **Step 5: 통과 확인.** 도착 스펙 + `I/inbound` 통합 전부 + 잠금 스펙.
- [ ] **Step 6: 시나리오(씨앗 40)·측정.** 기대: L1 의 묶음 잠금 호출이 601 → 301, 입력 읽기·지금 배정이 901 → 601.
- [ ] **Step 7: 커밋** — `[core] 입고 커널이 미리 잠근 도착은 원장의 이벤트별 상자 잠금을 건너뛴다`

### Task 5: ① 원장 경로 — 키 잠금을 쥔 채 부르면 어림이 곧 계획이다

> 사용자 결정(2026-11-30): 찢긴 읽기의 틈 때문에 걷어 냈다. 원장 경로도 develop 처럼 어림 + 잠금 아래 다시 계산을 지난다.

**Files:**
- Modify: `stock-availability-lock.ts`(새 가드), `allocation-settler.ts`(`SettleOptions`, `settle`, `settleAfterLedger`), `stock-allocation.port.ts`(문서)
- Test: `allocation-settler.integration.spec.ts`, 새 `apps/core/src/modules/inventory/shared/locks/stock-availability-lock.integration.spec.ts`

**Interfaces:**
- Produces:
  - `assertStockAvailabilityLocksHeld(trx: DbTx, pairs: StockPair[]): Promise<void>` — 이 트랜잭션이 각 키의 `pg_advisory_xact_lock(hashtext('<sku>:<warehouse>'))`
    를 쥐고 있지 않으면 `Error('stock availability lock not held: <sku>:<warehouse>, …')`(500 — 코드가 약속을 어긴 것). `pg_locks` 한 문장:
    `locktype='advisory' AND pid = pg_backend_pid() AND granted AND objsubid = 1` 이고 `classid`/`objid` 가 `hashtext(key)::bigint` 의 위·아래 32비트.
  - `SettleOptions.keyLocksHeldByCaller?: true` — «부르는 쪽이 `keys` 의 (SKU, 창고) 잠금을 이미 쥐었다». `settleAfterLedger` 가 넘긴다.

왜 빈 어림을 믿어도 되나: 키 잠금을 쥐고 있으면 **배정을 바꾸는 명령**(같은 트랜잭션에서 그 키를 맞추는 명령)은 커밋하지 못한다. 키 잠금 없이 입력을
바꾸는 명령도 있다 — `plan`(draft → planned)·배치 시작·재계획 대기·미룬 합포장. 이들은 상자 잠금만 쥐고 **전량 예약된 상자를 고정분으로 굳힌다**
(`allocation-settle:` 마커의 근거). 그 상자의 목표가 곧 지금 예약이면 남의 목표는 그대로라, 바꿀 것이 없던 키는 그 뒤에도 바꿀 것이 없다.
**비지 않은 계획은 믿을 수 없다** — 계획이 건드리려는 상자가 그 사이 고정분이 될 수 있어서, 잠금 아래 다시 계산(그 상자의 잠금을 쥔 채 다시 읽기)이 그것을 거른다.
그래서 이 태스크는 빈 계획에서만 끝내고, 잠금 아래 다시 계산은 건드리지 않는다. `settle` 이 `keyLocksHeldByCaller` 를 받으면: 가드 → `planSettle` 한 번 → 계획이 비면(`lines`·`strays` 둘 다 0)
savepoint·잠금 없이 `NO_CHANGE` → 비지 않으면 그 계획의 항목 id 를 `withAllocationLocks` 의 어림으로 넘긴다(어림 읽기를 다시 하지 않는다 — 안 그러면 읽기가 하나 는다).
잠금 아래 다시 계산은 그대로 둔다. 그래서 읽기 수는 **바꿀 것이 없는 원장 명령만** 줄고(원장 어림 + 맞추기 어림 + 잠금 아래 = 3 → 2), 바꿀 것이 있는 명령은 그대로 3 이다.
포트 문서에 «`settleAfterLedger` 는 `keys` 의 (SKU, 창고) 잠금을 쥔 채 부른다 — 쥐지 않으면 던진다»를 적는다.

측정 스펙에 기준 없는 보고 케이스 **L7 — 기다리는 줄이 없는 SKU 300종을 한 트랜잭션에 입고**를 더한다(L1 의 시드에서 기다리는 줄만 뺀 꼴, 걸음별 몫 포함).
이 태스크의 효과는 L1 이 아니라 L7 에 보인다.

- [ ] **Step 1: 실패하는 테스트(가드).** `잠금을 쥐면 통과하고, 안 쥐었거나 다른 키를 쥐었으면 그 키 이름으로 던진다` — 한 트랜잭션에서 키 A 를
  `acquireStockAvailabilityLocks` 로 잡고 `[A]` 통과, `[A, B]` 는 B 이름이 든 오류. `hashtext` 가 음수인 키도 하나 넣는다(위 32비트가 0xffffffff).
- [ ] **Step 2: 실패 확인** — 함수가 없어 FAIL.
- [ ] **Step 3: 가드 구현 → 통과 확인.**
- [ ] **Step 4: 실패하는 테스트(맞추기).** settler 통합 스펙에: `keyLocksHeldByCaller 인데 키 잠금이 없으면 던진다`, `키 잠금을 쥐고 바꿀 것이 없으면
  savepoint 를 열지 않고 입력을 한 번만 읽는다`(`lockShipmentConnectedComponentGraph`·`readAllocationInputs` spy: 0회·1회),
  `키 잠금을 쥐고 바꿀 것이 있으면 입력 읽기는 두 번(어림·잠금 아래)이고 결과는 옵션 없이 한 것과 같다`.
- [ ] **Step 5: 실패 확인 → 구현 → 통과 확인.** 그리고 `F/stock-allocation/` 통합 전부 + `I/core` 통합 + 잠금 스펙.
- [ ] **Step 6: 측정(후).** L7 은 이 태스크 맨 앞(Step 1 전)에 측정 스펙에 더해 커밋하고 «전» 을 재 둔다. 기대: L7 의 입력 읽기 호출이
  커널 1 + 300×2 → 커널 1 + 300×1(Task 4 뒤라 원장 어림은 커널 한 번이고, 맞추기는 어림 한 번에 끝난다). L1·L6 은 그대로(나빠지지 않는지만).
- [ ] **Step 7: 시나리오(씨앗 40)·잠금 스펙.**
- [ ] **Step 8: 커밋** — `[core] 원장 경로의 맞추기는 키 잠금을 쥔 채 바꿀 것이 없으면 잠그지 않고 끝낸다` (L7 측정 케이스는 따로 커밋해도 된다)

### Task 6: ③ `readPinnedQty` 를 합계 문장 하나로

**Files:**
- Modify: `apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.ts` (`readPinnedQty`)
- Test: `apps/core/src/modules/fulfillment/stock-allocation/allocation-inputs.reader.integration.spec.ts`

**Interfaces:**
- Produces: `readPinnedQty(trx: DbTx, key: StockKey): Promise<number>` — 시그니처·값 그대로.

지금은 `readAllocationInputs` 전체(수요 줄·떠돌이·합계 문장 셋 + 셀메이트 줄 읽기)를 돌려 `pinnedQty` 하나를 꺼낸다. 고정분 = 그 키의 확정 예약 합 − 수요 줄에 붙은 확정 합 −
떠돌이 확정 합 — 이 셋을 한 문장으로 낸다. 정의가 두 벌이 되지 않게 **같은 조각**(`demandLinesSql`·`strayReservationsSql`)을 쓴다.

- [ ] **Step 1: 실패하지 않는 동치 테스트를 먼저 쓴다.** `readPinnedQty 는 readAllocationInputs 의 pinnedQty 와 같다` — 예약 없음 / 수요 줄 예약만 /
  작업에 들어간 상자(배치 작업 항목) 예약 / 떠돌이(canceled 상자) 예약 / 넷 다 섞임, 다섯 상태에서 두 값을 견준다. 이 테스트는 지금 코드에서도 초록이어야 한다(안전망).
- [ ] **Step 2: 동치 테스트 PASS 확인(지금 코드).**
- [ ] **Step 3: 한 문장으로 바꾼다.** `allocation-purity.guard.spec.ts` 가 계속 초록인지 함께 본다.
- [ ] **Step 4: 동치 테스트·리더 통합 스펙·순수성 가드 PASS.**
- [ ] **Step 5: 시나리오(씨앗 40)·측정.** 기대: L5 의 차감 지연이 조금 준다(차감 가드가 부른다).
- [ ] **Step 6: 커밋** — `[core] 고정분 읽기를 합계 문장 하나로`

### Task 7: ④ 확정 예약 부분 색인 (expand 마이그)

**Files:**
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts` (`stockReservations` 색인)
- Create: `apps/core/drizzle/<timestamp>_add-stock-reservations-confirmed-sku-warehouse-index.sql` + `drizzle/meta/` (generate 가 만든다)

**Interfaces:**
- Produces: 색인 `idx_stock_reservations_confirmed_sku_warehouse` ON `stock_reservations (sku_id, warehouse_id) WHERE status = 'confirmed'`.

입력 읽기 합계 문장의 «그 키의 확정 예약 합»과 떠돌이 문장이 지금은 `status` 색인으로 **DB 의 확정 예약 전부**를 읽은 뒤 키로 거른다.

- [ ] **Step 1: 색인 전 EXPLAIN 을 남긴다.** 측정 스펙 L4 의 키 1·키 300 입력 읽기 합계 문장과 Task 6 의 고정분 문장을 `$ALLOC_LOAD_URL` 에서 EXPLAIN(ANALYZE)
  — 측정 스펙을 돌린 직후 세계는 치워지므로 L4 의 시드를 다시 깐 상태에서(측정 스펙의 L4 만 `-t 'L4'` 로 돌리며 그 안의 EXPLAIN 출력을 쓴다).
- [ ] **Step 2: schema 에 색인을 더한다**(주석: 무엇을 빨리 하려는지·측정 L4). `npm run db:generate:core -- --name add-stock-reservations-confirmed-sku-warehouse-index`.
  생성 SQL 이 `CREATE INDEX … WHERE "status" = 'confirmed'` 한 문장인지 본다. 대화형 질문이 나오면 멈추고 BLOCKED.
- [ ] **Step 3: 스크래치 DB 둘에 적용.** `DATABASE_URL=<각 URL> npx drizzle-kit migrate --config apps/core/drizzle.config.ts`, `pg_indexes` 로 확인.
- [ ] **Step 4: 색인 뒤 EXPLAIN.** 같은 문장들이 새 색인을 타는지(키 1·키 300). 안 타면 보고서에 그대로 적는다(색인은 그래도 두지 않는다 — 안 타면 지운다, 컨트롤러 판단).
- [ ] **Step 5: 마이그 이력을 읽는 스펙.** `npx jest scripts/ops/batch-deploy-preflight.spec.ts`. 시나리오(씨앗 40)·측정.
- [ ] **Step 6: 보고서에 라이브 잠금 시간 어림.** `stock_reservations` 행 수는 배포 전 라이브에서 `count(*)` 로 잰다 — 스크래치의 20만 행에서 `CREATE INDEX` 걸린 시간을 재고
  비례로 어림한다(쓰기가 막히는 시간). PR 본문에 들어간다.
- [ ] **Step 7: 커밋(schema + SQL + meta 한 커밋)** — `[core] 확정 예약 (SKU, 창고) 부분 색인`

### Task 8: ⑧ 교착이면 한 번 다시 시도

**Files:**
- Modify: `apps/core/src/modules/fulfillment/stock-allocation/allocation-locks.ts` (`withAllocationLocks`, `StockAllocationBusyError`, `lockBoxesForStockChange`)
- Modify: `apps/core/src/modules/fulfillment/stock-allocation/allocation-load.integration.spec.ts` (L5 의 BUSY 를 까닭별로)
- Test: 새 `apps/core/src/modules/fulfillment/stock-allocation/allocation-locks.spec.ts`(유닛)

**Interfaces:**
- Produces:
  - `StockAllocationBusyError` 에 `readonly busyReason: 'deadlock' | 'lock-attempts'` — 응답(409 `STOCK_ALLOCATION_BUSY`, 문구)은 그대로. 생성자 인자로 받는다.
  - `DEADLOCK_RETRIES = 1` (export) — `withAllocationLocks` 가 savepoint 안 40P01 에 다시 시도하는 횟수. `SETTLE_LOCK_ATTEMPTS` 와 따로 센다.

지금 `withAllocationLocks` 는 savepoint 안에서 40P01 이 나면 곧바로 BUSY 다. savepoint 를 되돌리면 그 안에서 잡은 잠금이 풀려 상대가 지나갈 수 있으니
같은 씨앗으로 한 번 더 한다. 고리에 savepoint 밖에서 쥔 잠금(원장 경로의 키 잠금·커널이 미리 잡은 상자)이 끼면 다시 해도 같은 교착이 나고 그때는 BUSY(`deadlock`).
`lockBoxesForStockChange` 는 savepoint 가 없어 40P01 이 바깥 트랜잭션을 끝내므로 다시 시도하지 않는다(까닭만 `deadlock` 으로).
모듈 머리 주석의 «다시 하지 않는 까닭» 문단을 이 동작으로 고친다.

- [ ] **Step 1: L5 를 까닭별로 세게 한다(측정 먼저).** 측정 스펙 L5 의 BUSY 를 `busyReason` 별로 나눠 보고서 JSON 에 싣는다. 이 걸음만 커밋 전에 한 번 재서
  «다시 시도 전» 의 deadlock/lock-attempts/스펙이 따로 세는 교착(드라이버 40P01 → 전역 필터) 셋을 보고서에 적는다. L5 를 두 번.
- [ ] **Step 2: 실패하는 유닛 테스트.** 가짜 `tx`(`transaction(fn)` 이 첫 호출에 `{ code: '40P01' }` 을 던지고 다음 호출에 `fn(savepoint)` 를 돌림, `execute` 는 아무것도 안 함,
  씨앗은 빈 배열이라 묶음 잠금을 부르지 않음):
  `savepoint 안 교착 한 번이면 다시 해서 body 결과를 돌려준다` / `두 번 연달아 교착이면 StockAllocationBusyError(busyReason 'deadlock')` /
  `cause 로 감싼 40P01 도 같다` / `넓히기 상한을 넘기면 busyReason 'lock-attempts'` / `다른 드라이버 오류(23505)는 그대로 던진다`.
- [ ] **Step 3: 실패 확인** — 첫 케이스가 BUSY 로 FAIL.
- [ ] **Step 4: 구현 → 유닛 PASS.** 잠금 스펙(동시성 포함) PASS.
- [ ] **Step 5: 시나리오(씨앗 40)·측정(L5 두 번).** 보고서에 Step 1 과 견준 까닭별 표.
- [ ] **Step 6: 커밋** — `[core] 재고 배정 잠금 절차가 savepoint 안 교착에 한 번 다시 시도한다`

### Task 9: 끝 확인 (컨트롤러)

- [ ] 측정 두 번(L5 두 번 포함), 기준선·태스크별·끝 표.
- [ ] `ALLOC_SCENARIO_SEEDS=500` 시나리오 — 전부 초록(2단계 때 24분 45초).
- [ ] 잠금 사실·동시성 스펙, `F/stock-allocation/`·`F/services/`·`I/inbound`·`I/core` 통합.
- [ ] `npm run type-check` 에러 0, `npx jest --maxWorkers=2` 실패 0(기준선에 있는 환경 탓 실패는 이름만).
- [ ] 최종 리뷰 세 자리(하나는 잠금 순서·교착 전담).
- [ ] PR 본문: 측정표(전·후·기준), 배포 순서 `migrate → deploy`(④), 결정 대기 둘(L1 5초 기준, L5 5% 기준).
