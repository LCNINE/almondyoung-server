# 재고 배정 3단계(contract) — 옛 길 지우기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 재고 배정 2단계가 이미 쓰지 않는 라우트·응답 필드·옛 출고주문 대상 예약 경로·칼럼을 지운다. 동작은 바꾸지 않는다.

**Architecture:** expand-contract(ADR-0005 §5)의 contract 다. PR 은 배포 경계로 둘이다.
PR1 은 코드에서 사용을 멈춘다(라우트·DTO·응답 필드·옛 경로 삭제, 칼럼을 명시적으로 읽고 쓰는 곳 끊기, 마이그 없음). PR1 은 칼럼을 명시적으로 읽고 쓰지 않는다 — 드리즐의 암묵 전 칼럼 나열(INSERT 열 목록·인자 없는 select·returning·db.query)은 스키마가 칼럼을 들고 있는 한 남는다.
PR1 이 라이브에 배포된 뒤 PR2 가 칼럼을 DROP 한다(`deploy → migrate`).

**Tech Stack:** NestJS · drizzle-orm(postgres.js) · Next.js admin-web · jest

**Spec:** `docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md` §11·«전환» 3. 2단계 계획 끝 «3단계 계획을 쓸 때 가져갈 것»(`docs/superpowers/plans/2026-11-29-stock-allocation-function-phase2.md`).

## 전수 결과 (2026-11-30, develop 4ca6290e7)

- **2단계에서 이미 지워짐:** `ShipmentReservationService` 의 옛 메서드 일곱, `reservation-queue-key.ts`, 10초 워커, `arrival-reservation-retry.ts`, `reservation-retry-candidates.ts`, `stock-priority.service.ts`, `loadPriorityOutstanding`, `hasStockPrioritySql`, short-pick 순번 규칙.
- **남음 → 이 계획:** 409 껍데기 라우트 넷과 DTO·에러, 응답 `stockPriority`, 옛 출고주문 대상(`target_type='FULFILLMENT_ORDER'`) 예약 경로 전부, 칼럼·인덱스·CHECK, 예약 상태 기본값.
- **라이브 근거:** 2단계 배포(11-30 14:53 KST) 뒤 core 로그에 옛 라우트 호출 0. 03:05 좀비 정리 크론은 30일 내내 «clean». 두 테넌트 core DB 에서 옛 대상 예약·`pending`/`active`·`timeout_at`·`fulfillment_order_item_id`·`stock_allocation<>'normal'` 은 0. 값이 남은 칼럼은 `stock_reservations.requested_at`(전부 해제된 행)과 `shipment_lines.demand_requested_at` 둘이다.
- **사용자 결정(11-30):**
  1. «예약 정합성 정리» 버튼·라우트·크론과 옛 출고주문 대상 갈래를 함께 지운다.
  2. 값이 남은 두 칼럼은 백업 없이 DROP 한다.
  3. 예약 상태 enum 값은 두고 기본값 `'pending'` 을 없앤 뒤 `status IN ('confirmed','released')` CHECK 와 TS 타입 좁히기를 단다.
- **설계자 판단(이 계획에서 넓힌 곳):** 재고 예약 화면의 «대상 검색» 모드와 `GET /inventory/reservations/by-target` 도 지운다. 선택지가 `FULFILLMENT_ORDER`·`MOVEMENT_TASK` 뿐이라 언제나 빈 목록이고, 남은 유일한 서버 호출자인 `getReservationsByTarget` 를 옛 경로와 함께 지우기 때문이다. 출고주문으로 찾는 길은 «주문» 모드(`by-fulfillment-order`)가 그대로 맡는다.
- **지우지 않는 것:**
  - 권한 키 `fulfillment.reservation.transfer`: 순위 명령(`allocation-tier.controller.ts`)이 쓴다.
  - `inventory.stock.adjust`: 다른 라우트가 쓴다.
  - enum `shipment_operation_type` 의 `stock_priority*`: 옛 기록이 쓴다.
  - enum `reservation_status` 의 값.
  - 출고주문 상세 응답의 `reservations[].requestedAt`: 칼럼이 아니라 발견 시각이다(`fulfillments.service.ts:687`).

## Global Constraints

- 동작 불변. 수용 기준:
  - 무작위 시나리오 500씨앗(`ALLOC_SCENARIO_SEEDS=500`, `allocation-scenarios.integration.spec.ts`) 통과
  - `npm run type-check` 0
  - `npx jest --maxWorkers=2` 0. 이 머신에서만 빨간 ICU 스펙 셋(admin-web 근태 둘·core `waybill-failure-text.spec.ts`)은 제외한다.
  - `npm run test:admin-web` 0
- PR1 에는 마이그가 없다. PR2 에는 core 마이그 하나만 있고, contract 라 `deploy → migrate` 다. PR2 는 PR1 이 라이브에 배포되기 전엔 머지하지 않는다. rebase 때 develop 에 이 마이그보다 늦게 만든 core 마이그가 있으면 이 마이그를 다시 생성한다(아니면 drizzle 가 영영 건너뛴다 — `deploy:preflight`·점검 ③ 이 잡는다). expand 마이그와 같은 배치에 싣지 않는다.
- 통합 스펙은 스크래치 DB 에 `DATABASE_URL` 을 직접 준다. `test:core:integration:local` 러너는 쓰지 않는다. 새 DB `core_alloc_contract_scratch` 를 만들어 마이그를 적용한다:

  ```bash
  psql postgresql://postgres:postgres@localhost:5432/postgres -c 'CREATE DATABASE core_alloc_contract_scratch'
  DATABASE_URL=postgresql://postgres:postgres@localhost:5432/core_alloc_contract_scratch npx drizzle-kit migrate --config apps/core/drizzle.config.ts
  ```
- 무거운 실행(전체 jest·type-check·500씨앗)은 하나씩 돌린다. E2E 스택이 떠 있으면 전체 jest 를 돌리지 않는다.
- 공개 레포다. 테넌트 값과 라이브 행 수를 커밋·PR 에 적지 않는다. 커밋·PR 은 한국어로 쓴다.
- 레이어 규칙·`@RequirePermission` 규칙은 CLAUDE.md 를 따른다. 지우기만 하는 계획이라 새 라우트는 없다.

## Review Focus

1. **raw SQL 안의 칼럼 이름.** drizzle 타입은 `sql\`…\`` 안의 `r.requested_at` 같은 참조를 못 잡는다. PR2 를 적용한 뒤 그 경로가 런타임에 죽는다. → Task 4 의 가드 스펙이 막는다(admin-web 은 Task 5 가 범위에 더한다).
2. **스크립트·물류앱·스토어프론트가 지운 필드나 라우트를 부르는 경우.** `scripts/`, `native/warehouse-app/src`, `apps/admin-web/src` 까지 본다. → Task 4 가드의 범위, Task 6 의 grep.
3. **소비자 없는 출고주문의 불변식.** 상자 줄이 하나도 없는 출고주문에서 불변식이 예약을 읽으려다 빈 `inArray` 로 실패하거나 SQL 오류를 내면 안 된다. 줄이 없으면 예약 읽기를 건너뛴다. → Task 4 Step 1.
4. **회수 복원(restoreForRecall) 뒤 예약 행.** `timeout_at` 복사를 지워도 되살린 행이 같은 수량·상태·사유를 가져야 한다. → Task 4 Step 1, 기존 `shipment-recall.integration.spec.ts`.
5. **PR2 마이그를 옛 코드(PR1 이전)가 만나는 경우.** contract 라 배포가 먼저다. 그래도 drizzle 가 지운 FK·인덱스를 또 지우는 함정(메모리 `drizzle-drop-table-cascade-order`)과 `stock_summary_view` 의존을 스크래치에서 먼저 돌려 본다. → Task 7.

---

# PR1 — 코드에서 사용 중단 (브랜치 `feat/stock-allocation-contract`, 마이그 없음)

### Task 1: 409 껍데기 라우트 넷과 DTO·에러 지우기

**Files:**
- Delete:
  - `apps/core/src/modules/fulfillment/controllers/stock-priority.controller.ts`
  - `apps/core/src/modules/fulfillment/controllers/reservation-release.controller.ts`
  - `apps/core/src/modules/fulfillment/controllers/stock-priority.controller.spec.ts`
  - `apps/core/src/modules/fulfillment/dto/stock-priority.dto.ts`
  - `apps/core/src/modules/fulfillment/stock-priority/`(폴더째, 남은 건 `stock-priority.errors.ts` 하나)
- Modify: `apps/core/src/modules/fulfillment/fulfillment.module.ts`(import 90·125, controllers 180·197)
- Modify: `apps/core/src/modules/fulfillment/controllers/allocation-tier.controller.ts:15` 주석(옛 라우트를 대신한다는 문장 — 경로 이름은 지워도 된다)

- [ ] **Step 1:** 위 파일을 지우고 모듈 등록을 뺀다.
- [ ] **Step 2:** `grep -rn "stock-priority\|StockPriority\|STOCK_PRIORITY_REPLACED\|ReservationReleaseController" apps libs scripts native/warehouse-app/src --include=*.ts --include=*.tsx | grep -v node_modules` 가 0줄인지 확인한다. 예외: `stock_priority`(밑줄) enum 값, `stockPriority` 응답 필드(Task 2 가 지운다).
- [ ] **Step 3:** `npx jest --maxWorkers=2 apps/core/src/modules/fulfillment libs/authorization scripts/security` PASS. 라우트 분류·IDOR·PII 가드는 라우트가 없어지면 그대로 초록이어야 한다. 빨갛면 그 가드의 목록에서 줄을 뺀다.
- [ ] **Step 4:** 커밋 `[core] 재고 배정 3단계 — 옛 우선할당·예약 해제 409 라우트를 지운다`

### Task 2: 응답 필드 `stockPriority` 지우기

**Files:**
- Modify: `apps/core/src/modules/fulfillment/dto/outbound-preparation.dto.ts:175-176`, `outbound-preparation/outbound-preparation.reader.ts:295`
- Modify: `apps/core/src/modules/fulfillment/dto/shipment-planning.dto.ts:388-389`, `services/shipment-planning.service.ts:1362,1367`
- Test: `services/shipment-planning.shipment-totals.integration.spec.ts`(165·171·203·243·326), `outbound-preparation/outbound-preparation.reader.integration.spec.ts:688`

`outbound-preparation.reader.ts` 의 `priority` 집합(153)은 남긴다. 정렬(159)과 `stockGiven` 판정이 쓴다. 지우는 것은 응답에 싣는 줄뿐이다.

- [ ] **Step 1:** 스펙의 기대값에서 `stockPriority` 를 뺀다. `outbound-preparation.reader.integration.spec.ts:688` 의 «상자별 stockPriority» 단언은 같은 사실을 `allocationTier` 로 단언하도록 바꾼다. 우선 줄이 있는 상자는 `'priority'` 또는 `'mixed'` 다.
- [ ] **Step 2:** DTO 두 곳과 생산 코드 두 곳에서 필드를 지운다.
- [ ] **Step 3:** 스크래치 DB 로 두 통합 스펙을 돌린다(`DATABASE_URL=…core_alloc_contract_scratch npx jest --runInBand --runTestsByPath <두 파일>`) → PASS.
- [ ] **Step 4:** `grep -rn "stockPriority" apps native/warehouse-app/src scripts --include=*.ts --include=*.tsx | grep -v node_modules` → 0줄.
- [ ] **Step 5:** 커밋 `[core] 응답의 stockPriority 를 지운다 — 순위는 allocationTier 가 싣는다`

### Task 3: 옛 출고주문 대상 예약 경로 지우기 (core)

**Files:**
- Delete:
  - `apps/core/src/modules/inventory/core/services/fulfillment-reservation-reconciliation.service.ts`(+`.spec.ts`). 크론 `zombie-reservation-reconciliation` 이 함께 사라진다.
  - `apps/core/src/modules/inventory/shared/services/reservation-lifecycle.service.ts`(+`.spec.ts`)
  - `apps/core/src/modules/inventory/core/controllers/reservation.controller.fulfillment-order.integration.spec.ts` 중 옛 대상 행을 심는 케이스. 파일 전체가 옛 대상만 다루면 파일째 지운다.
- Modify:
  - `inventory/core/controllers/reservation.controller.ts`: `reconcileReservations`(148-170)와 `getReservationsByTarget`(52-80) 라우트, 생성자 주입. `reservation.controller.spec.ts` 의 reconcile 케이스.
  - `inventory/core/inventory.module.ts:29,60`, `inventory/shared/shared.module.ts:9,25,35`
  - `inventory/shared/services/metrics.service.ts`: `wms_zombie_reservations_grains` 게이지와 `wms_zombie_reservations_healed_total` 카운터, `setZombieReservations`·`incZombieReservationsHealed`
  - `inventory/shared/services/unified-reservation.service.ts`: `releaseReservation`(48-84), `getReservationsByTarget`(97-105). 각각을 쓰는 `unified-reservation.service.lifecycle.integration.spec.ts` 케이스도.
  - `inventory/core/dto/reservation/reservation-response.dto.ts`: `targetType` 의 enum·example 을 `'SHIPMENT_LINE'` 으로, `status` enum 을 `['confirmed','released']` 로, reconcile 응답 DTO(93 근처)를 지운다.
  - `inventory/core/readers/fulfillment-order-reservations.reader.ts`: `candidate_ids` 의 `UNION … target_type = 'FULFILLMENT_ORDER'` 갈래(76-80), `targetMatches` 의 FULFILLMENT_ORDER 갈래(44)
  - `fulfillment/stock-allocation/allocation-wiring.guard.spec.ts`: `RESERVATION_WRITERS` 의 `unified-reservation.service.ts` 항목(64)과 `arrival-reservation-retry.ts` 언급(726)이 아직 필요한지 본다. 가드는 «목록에 있는데 안 쓰면 실패»라 반드시 뺀다.
  - `fulfillment/services/__support__/logistics-wiring.ts:14,59,90`, `fulfillment/services/fulfillments.service.spec.ts:246-247`, `sales-order/order-cancellation/order-cancellation.guard.spec.ts:88` 정규식의 `ReservationLifecycleService`

**Interfaces:**
- Produces: `UnifiedReservationService` 에 `releaseReservation`·`getReservationsByTarget` 이 없다. `ReservationLifecycleService`·`FulfillmentReservationReconciliationService` 는 없다. `GET /inventory/reservations/by-target`·`POST /inventory/reservations/reconcile` 는 없다. Task 5 는 이 둘을 부르는 admin-web 코드를 지운다.

- [ ] **Step 1:** `fulfillment-order-reservations.reader.integration.spec.ts:95` 처럼 옛 대상 행을 심어 «보인다»를 단언하는 케이스가 있으면, «상자 줄 예약만 보인다»로 바꾸거나 지운다. 옛 행은 이제 만들 수 없는 상태다. 그런 다음 리더에서 갈래를 지운다.
- [ ] **Step 2:** 위 목록을 지운다.
- [ ] **Step 3:** `grep -rn "FULFILLMENT_ORDER'\|ReservationLifecycleService\|FulfillmentReservationReconciliationService\|releaseReservation(\|getReservationsByTarget\|reconcileAndHeal\|ZombieReservation" apps/core/src scripts --include=*.ts` → 남는 것은 `unboxed-demand-cancellation.ts`(Task 4)와 그 스펙뿐이다.
- [ ] **Step 4:** `npx jest --maxWorkers=2 apps/core/src/modules/inventory apps/core/src/modules/fulfillment/stock-allocation libs/cron-once` PASS. 크론 가드가 이름 목록을 들고 있으면 거기서도 뺀다. 이어 스크래치 DB 로 `fulfillment-order-reservations.reader.integration.spec.ts`·`unified-reservation.service.lifecycle.integration.spec.ts` 를 돌려 PASS.
- [ ] **Step 5:** 커밋 `[core] 옛 출고주문 대상 예약 경로를 지운다 — 정합성 정리 라우트·03:05 크론·좀비 메트릭·대상별 조회`

### Task 4: 지울 칼럼의 읽기·쓰기를 끊고 가드를 단다 (core)

**Files:**
- Modify: `apps/core/src/modules/fulfillment/services/fulfillment-invariant.service.ts`
  - 위반 갈래(200-212, «confirmed V2 fulfillment reservation has no shipment line») — 지운다.
  - 예약 읽기(550-567) — `fulfillmentOrderItemId` 조건을 지우고 `shipmentLineId IN (줄)` 만 남긴다. 줄이 없으면 쿼리 없이 `[]`. select 에서도 `fulfillmentOrderItemId` 를 뺀다.
  - 스냅샷 타입의 그 필드도 지운다.
- Modify: `fulfillment/services/fulfillment-reconciliation.service.ts:125-127` — `CONFIRMED_RESERVATION … has no shipment line` UNION 갈래를 지운다(`shipment_line_id` 는 이미 NOT NULL 이라 도달할 수 없다).
- Modify: `fulfillment/unboxed-demand/unboxed-demand-cancellation.ts:180-212` `assertNoConfirmedReservations` — 옛 두 갈래 대신 «이 항목들의 상자 줄에 걸린 확정 예약»을 본다: `stock_reservations r JOIN shipment_lines sl ON sl.id = r.shipment_line_id WHERE sl.fulfillment_order_item_id IN (항목) AND r.status = 'confirmed' LIMIT 1`. 오류 문구의 foId 는 `items` 에서 찾는다.
- Modify: `fulfillment/services/shipment-reservation.service.ts:502` — 회수 복원이 `timeoutAt` 을 옮기지 않는다. 같은 파일의 `Reservation` 류 타입(52 근처)에 `timeoutAt`·`requestedAt` 이 있으면 뺀다.
- Modify: `inventory/shared/services/unified-reservation.service.ts` 의 `Reservation` 인터페이스와 `reservation-response.dto.ts` 에서 `fulfillmentOrderItemId`·`timeoutAt` 을 뺀다. `confirmedReservationsWhere` 는 `getTableColumns` 를 펼치므로 select 를 명시 칼럼으로 바꾼다.
- Create: `apps/core/src/modules/fulfillment/stock-allocation/allocation-contract.guard.spec.ts`

**Interfaces:**
- Produces: `Reservation`(core)에 `fulfillmentOrderItemId`·`timeoutAt` 이 없다. Task 5 의 admin-web 타입이 이를 따른다.

- [ ] **Step 1: 가드와 동작 스펙을 먼저 쓴다.**
  - `allocation-contract.guard.spec.ts`: 생산 코드(`apps/core/src`, `native/warehouse-app/src`, `scripts` — spec·`__support__`·`__fixtures__`·`drizzle/` 제외)를 읽어 아래 패턴이 0 인지 단언한다. 뿌리 목록은 상수 `GUARDED_ROOTS` 하나로 둔다(Task 5 가 `apps/admin-web/src` 를 더한다). 실패 메시지에 파일:줄을 싣는다.
    - `/\bstock_allocation\b(?!_)/`, `/\bdemand_requested_at\b|\bdemandRequestedAt\b/`, `/\btimeout_at\b/`
    - `/stockReservations\.(requestedAt|timeoutAt|fulfillmentOrderItemId)\b/`
    - `stock_reservations` 를 별칭(`stock_reservations r`·`sr`)과 함께 여는 파일 안의 `<별칭>.requested_at`·`<별칭>.fulfillment_order_item_id`
    - `/['"]FULFILLMENT_ORDER['"]/`
    - 예외는 스키마 파일 `inventory.schema.ts` 하나. PR2 에서 예외를 없앤다.
    - PR1 에서는 스키마가 칼럼을 아직 정의하므로 스키마 파일은 예외다. 가드가 «허용 목록이 낡지 않게»를 따르도록, 예외 파일에 실제로 칼럼이 있는지도 단언한다(PR2 에서 이 단언을 뒤집는다).
  - `fulfillment-invariant` 통합 스펙: «상자 줄이 없는 출고주문을 검사해도 예약 읽기에서 실패하지 않는다»를 더한다. 쓰는 스펙 파일은 기존 불변식 스펙 가운데 하나를 implementer 가 고른다.
  - `unboxed-demand-cancellation.integration.spec.ts:140`: 옛 대상 행을 심던 케이스를 «상자 줄에 확정 예약이 걸린 항목은 취소를 거절한다»로 바꾼다.
- [ ] **Step 2:** 가드를 돌려 FAIL 을 본다(`npx jest apps/core/src/modules/fulfillment/stock-allocation/allocation-contract.guard.spec.ts`). 걸린 곳이 위 Files 와 같은지 견준다. 목록에 없는 곳이 걸리면 이 태스크에서 함께 고치고 보고서에 적는다.
- [ ] **Step 3:** 위 Files 를 고친다.
- [ ] **Step 4:** 가드 PASS. 이어 스크래치 DB 로 `fulfillment-invariant*`·`unboxed-demand-cancellation`·`shipment-recall`·`fulfillment-reconciliation*` 통합 스펙을 돌려 PASS.
- [ ] **Step 5:** 커밋 `[core] 지울 예약 칼럼의 읽기·쓰기를 끊고 다시 들어오지 않게 가드를 단다`

### Task 5: admin-web — 정합성 정리 버튼과 대상 검색 지우기

**Files:**
- Delete:
  - `apps/admin-web/src/features/inventory/reservations/components/reconcile-reservations-button.tsx`(+`.spec.tsx`)
- Modify:
  - `features/inventory/reservations/template/index.tsx`
    - 버튼(16·55)을 지운다.
    - `'target'` 모드와 그 상태·select·결과 표(23-37, 85-100 근처)를 지운다.
    - `SearchMode` 는 `'sku' | 'order' | 'summary'` 가 된다.
  - `lib/services/inventory/mutations.ts:600-609` `useReconcileReservations`
  - `lib/services/inventory/queries.ts:454` `useReservationsByTarget`, `query-keys.ts:139-140`
  - `lib/api/domains/inventory/reservations.client.ts:44-52,75-81`
  - `lib/types/dto/inventory.ts:1122-1140,1196`
    - `ReservationTargetType` → `'SHIPMENT_LINE'`
    - `ReservationStatus` → `'confirmed' | 'released'`
    - `ReservationDto` 에서 `fulfillmentOrderItemId`·`timeoutAt` 을 뺀다
    - `ReconcileReservationsResponseDto` 를 지운다
  - `hooks/table/columns/use-reservations-table-columns.tsx:54` FULFILLMENT_ORDER 갈래
  - 스펙 목:
    - `order-reservation-search.spec.tsx:46`, `sku-reservation-search.spec.tsx:30`(버튼 목)
    - `reservations-table.render.spec.tsx:114`(`timeoutAt`)

**Interfaces:**
- Consumes: Task 3·4 가 지운 core 라우트·필드.

- [ ] **Step 1:** 위를 지운다. 버튼만 쓰던 import(대화상자 등)가 남지 않게 한다.
- [ ] **Step 2:** `allocation-contract.guard.spec.ts` 의 `GUARDED_ROOTS` 에 `apps/admin-web/src` 를 더하고 PASS 를 본다. `(cd apps/admin-web && npx tsc --noEmit -p .)` 0. CI 는 admin-web tsc 를 안 돌리므로 여기서 꼭 본다. 이어 `npm run test:admin-web -- src/features/inventory src/lib/auth` PASS. `mutation-guard.gate.spec.ts`·`screen-access.gate.spec.ts` 가 초록이어야 한다.
- [ ] **Step 3:** 커밋 `[admin-web] 재고 예약 화면에서 정합성 정리 버튼과 대상 검색을 지운다`

### Task 6: PR1 검증과 PR

- [ ] **Step 1:** 지운 것을 부르는 곳이 0 인지 한 번에 본다:

  ```bash
  grep -rn "stock-priority\|stockPriority\|reservations/reconcile\|by-target\|releaseReservation\|ReservationLifecycle\|wms_zombie" \
    apps libs scripts native/warehouse-app/src --include=*.ts --include=*.tsx --include=*.sh | grep -v node_modules
  ```
  0줄이어야 한다(`stock_priority` enum 은 패턴에 걸리지 않는다). 걸리면 원인 태스크로 돌아간다.
- [ ] **Step 2:** `ALLOC_SCENARIO_SEEDS=500 DATABASE_URL=…core_alloc_contract_scratch npx jest --runInBand --runTestsByPath apps/core/src/modules/fulfillment/stock-allocation/allocation-scenarios.integration.spec.ts` → 전부 PASS(지난번 25분). 걸린 시간을 PR 본문에 적는다.
- [ ] **Step 3:** `npm run type-check` → 0. 끝난 뒤 `npx jest --maxWorkers=2` → 실패는 ICU 셋뿐이다.
- [ ] **Step 4:** push, PR 생성(base develop).
  - 본문에 «지운 것·남긴 것·근거(전수 결과 절, 행 수 없이)», 배포 줄(core·admin-web 함께, 마이그 없음), «PR2 는 이 PR 이 라이브에 배포된 뒤»를 적는다.
  - 좀비 메트릭 둘이 사라지므로 Grafana 에 그 패널·알림이 있으면 지우라는 줄도 넣는다.

---

# PR2 — DROP (브랜치 `feat/stock-allocation-contract-drop`, PR1 위)

PR1 이 develop 에 머지되면 develop 위로 다시 올린다. PR1 이 라이브에 배포되기 전엔 머지하지 않는다.

### Task 7: 스키마에서 칼럼을 지우고 contract 마이그를 만든다

**Files:**
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts`
  - `fulfillment_orders`:
    - 2330 `StockAllocation` 타입
    - 2346 `stockAllocation`
    - 2378-2381 `idx_fulfillment_orders_stock_priority`
    - 2382-2385 `ck_fulfillment_orders_stock_allocation`
  - `stock_reservations`:
    - `fulfillmentOrderItemId`(+`idx_stock_reservations_fulfillment_order_item`, 5178 근처 relation)
    - `timeoutAt`
    - `requestedAt`(+`idx_stock_reservations_requested_at`)
    - 2539 주석을 «상자 줄(`SHIPMENT_LINE`)만»으로 고친다
    - `status` 는 `.default('pending')` 을 지우고 `.$type<'confirmed' | 'released'>()`, CHECK `ck_stock_reservations_status_live` = `status IN ('confirmed','released')`. enum 84-85 주석에 «pending·active 는 값만 남고 CHECK 가 막는다»를 적는다.
  - `shipment_lines`: 2714 `demandRequestedAt`
- Modify: `fulfillment/services/shipment-aggregate.ts:15`, `services/consolidation.service.ts:47` 의 `Omit<…, 'demandRequestedAt'>` → `Omit` 을 없앤다.
- Modify(이미 죽은 필드 — core 가 한 번도 채우지 않는다): 출고주문 상세 예약 요약의 `fulfillmentOrderItemId` — `apps/core/src/modules/fulfillment/dto/fulfillment-order-response.dto.ts:52`, `apps/admin-web/src/lib/types/dto/fulfillment.ts:46`, `apps/admin-web/src/features/order/fulfillments/detail/inventory-tab.tsx:27`(항목 대조를 SKU 대조만으로), `items-tab.tsx:103`(열 제거 또는 상자 줄 기준 — 구현자 판단, 화면 변화 최소).
- Modify: `allocation-contract.guard.spec.ts` — 스키마 예외를 없애고, «스키마에 칼럼이 남았다» 단언을 «없다»로 뒤집는다.
- Create: `apps/core/drizzle/<timestamp>_drop-legacy-stock-allocation-columns.sql`(+`meta/`)
- Test: type-check 가 가리키는 스펙·픽스처(`requestedAt: new Date()` 를 넣는 통합 스펙 열 남짓, `__support__/simple-outbound-fixtures.ts:109`, `order-progress.fixtures.ts`, `one-order-direct.integration.spec.ts:405-409`, `consolidation.integration.spec.ts:565-616`, `shipment-planning.integration.spec.ts:1625`, `shipment-recall.integration.spec.ts:307·465`, `shipment-reservation.integration.spec.ts:110·133`, `apps/core/src/modules/fulfillment/services/batch-inventory-session.integration.spec.ts:183`(옛 대상·FOI·requestedAt 예약 시드), `scripts/sellmate/reconcile/reconcile-store.integration.spec.ts:132`(via :62, raw SQL 로 status 'pending' 예약 시드 — PR2 CHECK 에 걸린다. type-check·가드 모두 못 잡는다), `shipment-planning.shipment-totals`·`outbound-preparation.reader` 스펙의 `.set({ stockAllocation: 'priority' })`). 지운 칼럼을 쓰는 값·단언은 지운다. 순위를 세우던 픽스처는 출고주문 항목 순위로 세운다(2단계 순위 칼럼, `allocation-tier` 스펙들의 방식).

- [ ] **Step 1:** 가드 스펙을 뒤집어 FAIL 을 본다.
- [ ] **Step 2:** 스키마를 고치고 `npm run db:generate:core -- --name drop-legacy-stock-allocation-columns` 를 돌린다.
- [ ] **Step 3:** 생성 SQL 을 읽는다. 들어 있어야 할 것:
  - `DROP INDEX` 셋
  - `fulfillment_orders` 의 `DROP CONSTRAINT ck_fulfillment_orders_stock_allocation`
  - `stock_reservations` FK(`…fulfillment_order_item_id…_fk`) `DROP CONSTRAINT`
  - `DROP COLUMN` 다섯
  - `ALTER COLUMN status DROP DEFAULT`
  - `ADD CONSTRAINT ck_stock_reservations_status_live CHECK`

  그 밖의 문장이 있으면 스키마를 고쳐 다시 만든다.
- [ ] **Step 4:** 마이그를 스크래치에서 돌려 본다.
  - 마이그 이전 상태의 새 스크래치 DB(`core_alloc_contract_drop_scratch`)를 만들고 develop 의 마이그를 적용한다.
  - 지울 칼럼에 값이 든 행을 몇 개 넣는다(`requested_at`·`demand_requested_at`, 해제 예약).
  - 새 마이그를 적용한다. FK·인덱스 이중 DROP 실패(메모리 `drizzle-drop-table-cascade-order`)나 `stock_summary_view` 의존 오류가 나면 SQL 을 손보지 말고 원인을 보고한다.
  - 이어서 `scripts/ops/batch-deploy-preflight.lib.ts` 의 `classifyMigration(sql)` 에 이 SQL 을 넣어 `kind === 'contract'` 인지 본다(`npx tsx -e` 한 줄로 충분하다).
- [ ] **Step 5:** `npm run type-check` 가 가리키는 스펙·픽스처를 고친다 → 0. 고친 통합 스펙을 새로 마이그한 스크래치 DB 로 돌려 PASS.
- [ ] **Step 6:** 커밋 `[core] 재고 배정 옛 칼럼을 지운다(contract) — stock_allocation·demand_requested_at·예약 requested_at·timeout_at·fulfillment_order_item_id, 예약 상태 기본값`. schema.ts·SQL·meta 는 한 커밋이다.

### Task 8: 배포 직전 점검 스크립트와 PR2

**Files:**
- Create: `scripts/ops/stock-allocation-contract-preflight.js`. READ ONLY 다. 테넌트 core DB 마다 돌린다. 실행법은 `scripts/ops/1063-pr4-contract-preflight.js` 머리말과 같은 꼴이고, 다른 테넌트는 `DB_NAME` 으로 고른다.
  - ① 지울 칼럼이 남아 있으면 값이 든 행 수: `stock_allocation<>'normal'` · `demand_requested_at IS NOT NULL` · 예약 `requested_at`/`timeout_at`/`fulfillment_order_item_id IS NOT NULL` · 예약 `status IN ('pending','active')`. 마지막 셋과 첫째는 0 이어야 한다. 0 이 아니면 «멈추고 사람에게»를 출력한다. 둘째·셋째는 값만 보인다(사용자 결정: 그대로 DROP).
  - ② 지울 칼럼에 기대는 뷰(`pg_depend`): 0 이어야 한다.
  - ③ `drizzle.__drizzle_migrations` 수와 이 체크아웃 journal 수. 대기 마이그가 이 파일 하나인지 본다.
  - ④ 칼럼이 이미 없으면 «적용됨»을 출력한다.

- [ ] **Step 1:** 스크립트를 쓰고 스크래치 DB 두 상태(마이그 전·후)에서 돌려 출력이 맞는지 본다.
- [ ] **Step 2:** PR1 Task 6 Step 2·3 과 같은 검증(500씨앗·type-check·전체 jest)을 한다.
- [ ] **Step 3:** 커밋, push, PR(base: PR1 이 머지됐으면 develop). 본문 첫 줄에 «PR1 이 라이브에 배포된 뒤에만 머지»를 적는다. 배포 절차는 아래 «배포» 절을 옮긴다.

---

## 배포

**PR1** (core·admin-web, 마이그 없음):
1. `npm run deploy:preflight -- --stage live`
2. `sst deploy`
3. `--mark-deployed`, 태그
4. 배포 뒤 확인: core 로그에 `zombie-reservation-reconciliation` 크론 등록이 사라졌는지, 옛 라우트 등록 줄(`RouterExplorer … stock-priority`)이 없는지, 재고 예약 화면 «SKU»·«주문»·«요약» 모드가 뜨는지.
5. 그다음 03:15 재고 배정 판정 로그가 «다른 줄 0»인지 확인한다.

**PR2** (core·admin-web, contract. 두 앱은 순서 무관 — 옛 admin-web 은 빠진 필드를 '-'·SKU 대조로 처리한다. 마이그는 core):
1. PR1 이 라이브인지 태그로 확인한다. 테넌트마다(`DB_NAME`) `scripts/ops/stock-allocation-contract-preflight.js` 를 돌려 exit 0 이어야 한다(④ 5/5 남음, ① 0 이어야 하는 넷 0, ② 뷰 없음, ③ 대기 = 이 마이그 하나, ⑤ 지울 객체 다섯 있고 새 CHECK 는 아직 없음).
2. `npm run deploy:preflight -- --stage live` → 대기 마이그가 contract 하나뿐이어야 한다. lcnine-services 가 contract 로 «deploy → migrate» 로 판정된다(expand 와 섞이면 1 로 끝난다).
3. `sst deploy` → core ECS 배포 COMPLETED 확인: `aws ecs describe-services --cluster <cluster> --services <core service> --query 'services[0].deployments[].[status,rolloutState,runningCount]'` 가 PRIMARY 하나·`COMPLETED` 뿐이어야 한다(옛 ACTIVE 0 — 새 태스크 healthy 만으로는 부족하다). 이름은 `sst` 출력·콘솔에서 찾는다(계획에 적지 않는다). **배포가 먼저**다.
4. 한가한 시간에(03:15 판정 크론·배치 출고 작업 시간대를 피한다) 점검 스크립트를 **한 번 더** 돌리고 `npm run db:migrate -- --stage live --deployment lcnine-services --yes`.
   - 마이그는 테넌트마다 한 트랜잭션으로 커밋까지 `fulfillment_orders`·`fulfillment_order_items`(FK 를 지우며)·`stock_reservations`·`shipment_lines` 에 ACCESS EXCLUSIVE 를 쥔다 — 잠금 대기 동안 출고 읽기·쓰기가 뒤에 줄 선다(최악 수십 초). 마이그 첫 줄 `SET LOCAL lock_timeout = '10s'`(저장소 선례; drizzle migrate 가 대기 마이그를 한 트랜잭션으로 돌려 SET LOCAL 이 유효하다)가 무한정 줄 서는 것을 막는다.
   - migrate 뒤에 PR1 체크아웃으로 돌리는 일회성 ops 스크립트는 금지다(스키마가 지운 칼럼을 INSERT·SELECT 에 싣는다).
5. 어느 테넌트가 잠금 타임아웃·교착으로 실패하면 그 테넌트만 통째로 롤백된다(이력 행 없음) → `--tenant <slug>` 로 다시 돌리거나 `db:migrate` 를 다시 돈다(적용된 테넌트는 건너뛴다). 섞인 상태에서도 PR2 코드는 정상이다(칼럼을 부르지 않는다). 그 사이 `deploy:preflight` 는 테넌트 버전 차이로 1 을 낸다 — 정상.
6. 테넌트마다 점검 스크립트 → ④ «적용됨»·대기 0. **모든 테넌트가 끝난 뒤에만** `--mark-deployed`·태그.
7. 되돌리기: PR2 migrate 뒤에는 PR2 이후 코드로만 되돌린다. PR1 태그를 포함해 PR2 이전 이미지는 drizzle 가 지운 칼럼을 INSERT·SELECT 에 싣기 때문에(드리즐은 스키마의 모든 칼럼을 열 목록에 싣는다) 출고 전체가 멈춘다. migrate 전에는 직전 태그로 되돌려도 안전하다.
