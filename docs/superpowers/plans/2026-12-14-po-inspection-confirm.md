# 발주 입고 검수 확정·검수 차이 기록 (core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 물류앱이 센 수량과 차이 사유를 한 번에 보내면, 발주 입고·발주 외 초과 입고·검수 차이 기록을 한 트랜잭션으로 남기고, 어드민이 그 차이를 조회하고 발주처 전달을 표시할 수 있게 한다.

**Architecture:** 판정(센 수량 → 받을 수량·초과 입고·차이)은 순수 함수 `planInspection` 이 소유한다. 쓰기는 기존 `PurchaseOrderReceivingManager` 에 `inspect` 를 더하고, 기존 `receive` 본문을 잠근 뒤 받는 부분만 private 메서드로 뽑아 둘이 공유한다. 기록은 새 표 두 개(`purchase_order_inspections` 헤더, `purchase_order_inspection_discrepancies` 줄). 조회는 `PurchaseOrderReader` 에 더한다.

**Tech Stack:** NestJS, Drizzle ORM(postgres.js), class-validator, Jest(통합 스펙은 `DATABASE_URL` 있을 때만).

**Spec:** GitHub 이슈 #1808(결정 사항) · #1809(이 PR 범위).

## Global Constraints

- 발주 품목 CHECK `ck_po_lines_received`(`received_qty <= ordered_qty`)와 `outstandingLineWhere` 식은 바꾸지 않는다.
- 예정 수량 = `outstandingQty(line)`(실발주 − 입고). 확정 시점의 잠근 값으로 판정한다.
- 부족 사유 `not_arrived`(덜 왔어요)·`later`(나중에 와요)·`damaged`(파손): 남은 수량을 열어 두고 기록만. 잔량 포기(short-close)는 하지 않는다.
- 초과 사유 `extra`(더 왔어요): 남은 수량까지 발주 입고 + 넘는 분은 발주 외 입고(`source: 'direct', method: 'simple'`, 입고기본존). `wrong_item`(다른 상품): 넘는 분은 입고하지 않는다.
- 차이가 없는 품목에 온 사유는 무시한다(차이 행 없음).
- 확정 권한 `inventory.stock.operate`, 조회 `inventory.master.read`, 전달 표시 `inventory.master.write`.
- 발주처 자동 발송 없음.
- 트랜잭션 전파: public 메서드는 `tx?: DbTx` 마지막 인자, `this.dbService.run(fn, tx)`. 커널은 `tx` 필수.
- 잠금 순서 PO 행 → PO 라인(sku_id 오름차순) → 커널. 기존 `lockHeader`/`lockLines` 를 쓴다.
- 서비스는 위임만, 검증은 Manager, 도메인 예외는 `@app/shared`.
- 마이그레이션은 추가만(expand). `npm run db:generate:core -- --name add-purchase-order-inspections`, 생성 SQL 손대지 않음. schema.ts + SQL + meta 한 커밋.
- 주석: 설명 주석 금지(로직 흐름 한 줄만), 이슈 번호 꼬리표 금지, 특수 인용부호 금지.
- jest 는 `--maxWorkers=2`, 바뀐 스펙만.

## Review Focus

1. 같은 `idempotencyKey` 로 재전송 → 첫 응답을 그대로 돌려주고 입고·차이 행이 두 번 생기지 않는다. (Task 2 테스트)
2. 센 뒤 확정 사이에 남은 수량이 줄었다(다른 사람이 일부 입고) → 차이가 새로 생겼는데 사유가 없으면 400 "남은 수량이 바뀌었거나 사유가 없어요. 다시 확인해 주세요: <skuId>" 로 거절하고 아무것도 쓰지 않는다. (Task 1·2 테스트)
3. 모든 품목을 0개로 셌다 → 입고 영수증 없이 검수 헤더와 차이 행만 생긴다. (Task 2 테스트)
4. `wrong_item` 초과 → 발주 외 입고가 생기지 않고, `extra` 초과분은 입고기본존 적치 대기로 잡힌다. (Task 2 테스트)
5. 전달함 표시를 두 번 누르거나, 표시 안 된 것을 되돌리기 → 오류 없이 같은 상태. (Task 3 테스트)

---

### Task 1: 검수 판정 순수 함수

**Files:**
- Create: `apps/core/src/modules/inventory/procurement/services/purchase-order-inspection.rules.ts`
- Test: `apps/core/src/modules/inventory/procurement/services/purchase-order-inspection.rules.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export const SHORT_REASONS = ['not_arrived', 'later', 'damaged'] as const;
  export const OVER_REASONS = ['extra', 'wrong_item'] as const;
  export type InspectionReason = (typeof SHORT_REASONS)[number] | (typeof OVER_REASONS)[number];
  export type DiscrepancyKind = 'short' | 'over';
  export interface InspectionLineInput { skuId: string; outstanding: number; countedQty: number; reason?: InspectionReason }
  export interface InspectionPlan {
    receive: { skuId: string; quantity: number }[];   // quantity >= 1, = min(counted, outstanding)
    extra: { skuId: string; quantity: number }[];     // reason 'extra' 의 넘는 분
    discrepancies: { skuId: string; kind: DiscrepancyKind; reason: InspectionReason; quantity: number }[];
  }
  export function planInspection(lines: InspectionLineInput[]): InspectionPlan;
  ```

- [ ] **Step 1: 실패하는 테스트 작성** — `describe('planInspection')`:
  - 같음: `{outstanding:20,countedQty:20}` → receive `[{20}]`, extra `[]`, discrepancies `[]`.
  - 같음 + 사유: `{20,20,reason:'later'}` → discrepancies `[]` (무시).
  - 부족: `{12,10,'not_arrived'}` → receive `[{10}]`, discrepancies `[{kind:'short',reason:'not_arrived',quantity:2}]`.
  - 0개: `{12,0,'later'}` → receive `[]`, discrepancies `[{short,later,12}]`.
  - 초과 extra: `{12,15,'extra'}` → receive `[{12}]`, extra `[{3}]`, discrepancies `[{over,extra,3}]`.
  - 초과 wrong_item: `{12,15,'wrong_item'}` → receive `[{12}]`, extra `[]`, discrepancies `[{over,wrong_item,3}]`.
  - 부족인데 사유 없음 → `BadRequestError` 메시지에 `skuId` 포함: `남은 수량이 바뀌었거나 사유가 없어요. 다시 확인해 주세요: <skuId>`.
  - 부족인데 초과 사유(`extra`) → 같은 `BadRequestError`.
  - 초과인데 부족 사유(`damaged`) → 같은 `BadRequestError`.
  - 음수 counted → `BadRequestError('수량은 0 이상이어야 합니다')`.

- [ ] **Step 2: 실패 확인** — `npx jest apps/core/src/modules/inventory/procurement/services/purchase-order-inspection.rules.spec.ts --maxWorkers=2` → FAIL(모듈 없음).

- [ ] **Step 3: `planInspection` 구현** — `diff = countedQty - outstanding` 로 분기, 예외는 `@app/shared` 의 `BadRequestError`.

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS.

- [ ] **Step 5: 커밋** — `git commit -m "[core] 발주 검수 판정 규칙을 추가한다"`

---

### Task 2: 검수 표 + 확정 API

**Files:**
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts` (enum 2개, 표 2개를 `purchaseOrderReceiptLines` 뒤에, `wmsTables`·`wmsSchema` 등록, 타입 export)
- Create: `apps/core/drizzle/<timestamp>_add-purchase-order-inspections.sql` + `drizzle/meta/*` (생성)
- Modify: `apps/core/src/modules/inventory/procurement/dto/purchase-order/receiving.dto.ts` (요청·응답 DTO)
- Modify: `apps/core/src/modules/inventory/procurement/services/purchase-order-receiving.manager.ts` (`inspect`, `receive` 본문 추출)
- Modify: `apps/core/src/modules/inventory/procurement/services/purchase-order.service.ts` (`inspect` 위임)
- Modify: `apps/core/src/modules/inventory/procurement/controllers/purchase-order.controller.ts` (`POST :poId/inspections`)
- Test: `apps/core/src/modules/inventory/procurement/services/purchase-order-inspection.integration.spec.ts`

**Interfaces:**
- Consumes: Task 1 `planInspection`, `SHORT_REASONS`, `OVER_REASONS`, `InspectionReason`.
- Produces:
  - DB enum `purchase_order_discrepancy_kind` = `['short','over']`, `purchase_order_discrepancy_reason` = `['not_arrived','later','damaged','extra','wrong_item']`.
  - 표 `purchase_order_inspections`(`wmsTables.purchaseOrderInspections`): `id uuid pk default random`, `po_id uuid not null → purchase_orders.id restrict`, `warehouse_id uuid not null → warehouses.id restrict`, `inspected_by uuid null`, `inspected_at timestamptz not null default now()`, `receipt_id uuid null → inbound_receipts.id set null`, `extra_receipt_id uuid null → inbound_receipts.id set null`, `supplier_notified_at timestamptz null`, `supplier_notified_by uuid null`; index `ix_po_inspections_po (po_id, inspected_at)`.
  - 표 `purchase_order_inspection_discrepancies`(`wmsTables.purchaseOrderInspectionDiscrepancies`): `id uuid pk`, `inspection_id uuid not null → purchase_order_inspections.id cascade`, `sku_id uuid not null → skus.id restrict`, `kind`, `reason`, `quantity integer not null`; CHECK `quantity > 0`; CHECK `(kind='short' AND reason IN ('not_arrived','later','damaged')) OR (kind='over' AND reason IN ('extra','wrong_item'))`; unique `(inspection_id, sku_id)`.
  - DTO `InspectPurchaseOrderLineDto { skuId: uuid; countedQty: int >= 0; reason?: InspectionReason (IsIn) }`, `InspectPurchaseOrderDto extends WarehouseOperationVersionDto { idempotencyKey; warehouseId: uuid; lines: InspectPurchaseOrderLineDto[] (min 1, UniqueSkuIdsConstraint) }`.
  - 응답 `PurchaseOrderInspectionResultDto { inspectionId: string; poId: string; receiptId: string | null; extraReceiptId: string | null; lines: { skuId: string; receivedQty: number; extraQty: number; discrepancy: { kind; reason; quantity } | null }[] }`.
  - `PurchaseOrderReceivingManager.inspect(poId: string, dto: InspectPurchaseOrderDto, tx?: DbTx, actorId?: string): Promise<PurchaseOrderInspectionResultDto>`.
  - `PurchaseOrderService.inspect(...)` 같은 시그니처 위임.
  - 라우트 `POST /purchase-orders/:poId/inspections`, `@RequirePermission('inventory.stock.operate')`, 201.

- [ ] **Step 1: 스키마 추가 후 마이그레이션 생성** — `npm run db:generate:core -- --name add-purchase-order-inspections`. 생성 SQL 에 CREATE TYPE 2·CREATE TABLE 2·FK·CHECK·INDEX 만 있고 DROP/ALTER 기존 객체가 없는지 눈으로 확인.

- [ ] **Step 2: 실패하는 통합 테스트 작성** — 기존 `purchase-order-receiving.integration.spec.ts` 의 `inRollbackTx`·`makeInboundReceiptKernel`·`seedOrderedPo`(라인 2개 실발주 10) 패턴을 복사해 `describeIfDb('PurchaseOrderReceivingManager.inspect (DB integration)')`:
  - 맞음+부족: sku0 counted 10, sku1 counted 7 `not_arrived` → `receivedQty` sku0 10·sku1 7, 차이 1행 `{short,not_arrived,3}`, `receiptId` 존재, `extraReceiptId` null, 발주 헤더 상태가 deriver 결과와 같다.
  - extra 초과: sku0 counted 13 `extra` → sku0 `receivedQty` 10, `extraReceiptId` 의 줄 수량 3·`source='direct'`·`origin_location_id` = 입고기본존, `GET putaway pending` 대상(원위치 `is_system`)으로 잡힌다(입고 줄 `quantity - putaway_from_origin_qty = 3`).
  - wrong_item 초과: sku0 counted 12 `wrong_item` → sku0 10 입고, `extraReceiptId` null, 차이 `{over,wrong_item,2}`.
  - 전부 0개: sku0 0 `later`, sku1 0 `damaged` → `receiptId` null, 검수 헤더 1행, 차이 2행, `receivedQty` 그대로 0.
  - 재전송: 같은 dto 두 번 → 두 응답 `inspectionId` 같음, 검수 헤더 1행, `receivedQty` 한 번만 증가.
  - 남은 수량 변동: 먼저 `receive` 로 sku0 4개 입고 → `inspect` sku0 counted 10(사유 없음) → `BadRequestError`, 검수 헤더 0행, `receivedQty` 4 그대로.
  - 다른 창고 `warehouseId` → `BadRequestError`(기존 receive 와 같은 문구).
  - 취소된 발주 → `ConflictError('취소된 발주입니다')`.

- [ ] **Step 3: 실패 확인** — `npx jest apps/core/src/modules/inventory/procurement/services/purchase-order-inspection.integration.spec.ts --maxWorkers=2` (로컬 core DB `.env` 주입: `dotenv -e apps/core/.env -- npx jest …`) → FAIL(`inspect` 없음).

- [ ] **Step 4: Manager 구현**
  - `receive` 의 잠금 후 부분(검증 루프 → `recordArrival` → 링크 insert → `receivedQty` 갱신)을 `private async receiveLocked(trx: DbTx, poId: string, lineBySku: Map<string, PurchaseOrderLine>, input: { warehouseId: string; locationId?: string; lines: { skuId: string; quantity: number; memo?: string }[]; eventKeyBase: string }, actorId?: string): Promise<RecordArrivalResult>` 로 뽑고 `receive` 가 그것을 부른다. 기존 receive 통합 스펙이 그대로 통과해야 한다.
  - `inspect`: `withIdempotency(warehouseEndpoint('purchase_order.inspect', dto), dto.idempotencyKey, warehouseRequest({poId,...dto}, actorId), fn, tx)`. 안에서 `lockHeader` → 취소·창고 검사(receive 와 같은 문구) → `lockLines` → 각 줄 상태 검사(receive 와 같은 문구: 주문 전·불가·잔량 포기·전량 입고) → `planInspection` → `plan.receive` 가 비어 있지 않으면 `receiveLocked`(eventKeyBase `${endpoint}:${key}`) → `plan.extra` 가 비어 있지 않으면 `kernel.recordArrival({ source:'direct', method:'simple', reason:'po_inspection_extra', warehouseId, actorId, lines: …eventKey `${endpoint}:${key}:extra:${i}` })` → 검수 헤더·차이 insert → `headerDeriver.refresh` → `recalculateAndPublishForSkus`(요청 sku 전부).

- [ ] **Step 5: DTO·서비스·컨트롤러** — 컨트롤러는 기존 `receive` 라우트와 같은 모양(`@User() user?: WarehouseActor`, `@Headers('idempotency-key')`, `warehouseOperationContext`).

- [ ] **Step 6: 통과 확인** — Step 3 명령 + 기존 `purchase-order-receiving.integration.spec.ts`·`purchase-order-receiving.concurrency.integration.spec.ts` → PASS. `npx jest libs/authorization --maxWorkers=2 -t route-classification` → PASS.

- [ ] **Step 7: 커밋** — schema.ts + drizzle SQL + meta + 코드 + 스펙 한 커밋. `git commit -m "[core] 발주 입고 검수 확정 API와 검수 차이 기록을 추가한다"`

---

### Task 3: 검수 차이 조회·목록 요약·전달 표시

**Files:**
- Modify: `apps/core/src/modules/inventory/procurement/services/purchase-order.reader.ts`
- Modify: `apps/core/src/modules/inventory/procurement/dto/purchase-order/purchase-order-response.dto.ts`
- Modify: `apps/core/src/modules/inventory/procurement/services/purchase-order-receiving.manager.ts` (`setSupplierNotified`)
- Modify: `apps/core/src/modules/inventory/procurement/services/purchase-order.service.ts`
- Modify: `apps/core/src/modules/inventory/procurement/controllers/purchase-order.controller.ts`
- Test: `apps/core/src/modules/inventory/procurement/services/purchase-order-inspection.integration.spec.ts` (같은 파일에 describe 추가)

**Interfaces:**
- Consumes: Task 2 표·`inspect`.
- Produces:
  - `PurchaseOrderDiscrepancySummaryDto { inspectionCount: number; discrepancyCount: number; shortQty: number; overQty: number; unnotifiedCount: number; lastInspectedAt: Date }` — `PurchaseOrderResponseDto.discrepancySummary: PurchaseOrderDiscrepancySummaryDto | null` (차이 행이 있는 검수가 없으면 null). `unnotifiedCount` = 차이 행이 있고 `supplier_notified_at IS NULL` 인 검수 수.
  - `PurchaseOrderInspectionDto { id; inspectedAt: Date; inspectedBy: string | null; supplierNotifiedAt: Date | null; supplierNotifiedBy: string | null; discrepancies: { skuId; skuName: string; kind; reason; quantity }[] }`.
  - `PurchaseOrderReader.findInspections(poId: string, tx?: DbTx): Promise<PurchaseOrderInspectionDto[]>` — `inspected_at` 내림차순, 차이 없는 검수도 포함.
  - `PurchaseOrderReader.findMany(status?, type?, limit?, offset?, tx?, hasDiscrepancy?: boolean)` — `hasDiscrepancy=true` 면 차이 행이 있는 검수가 하나라도 있는 발주만(EXISTS). 요약은 한 페이지의 poId 들로 집계 쿼리 한 번. `findById` 도 같은 요약을 채운다.
  - `PurchaseOrderReceivingManager.setSupplierNotified(inspectionId: string, notified: boolean, userId: string, tx?: DbTx): Promise<PurchaseOrderInspectionDto>` — true 이고 이미 표시돼 있으면 그대로(시각·사람 안 바꿈), false 면 두 칸 null. 없는 id → `NotFoundError`.
  - 라우트: `GET /purchase-orders/:poId/inspections` (`inventory.master.read`), `PATCH /purchase-orders/inspections/:inspectionId/supplier-notification` body `{ notified: boolean }` (`inventory.master.write`), `GET /purchase-orders?hasDiscrepancy=true`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - 검수 2번(하나는 차이 없음) 후 `findInspections` → 2개, 최신 먼저, 차이 없는 검수의 `discrepancies` `[]`, `skuName` 채워짐.
  - `findById` 요약: 부족 3 + 초과 2 → `{discrepancyCount:2, shortQty:3, overQty:2, unnotifiedCount:1}`; 차이 없는 발주 → `discrepancySummary: null`.
  - `findMany(..., hasDiscrepancy=true)` → 차이 있는 발주만.
  - `setSupplierNotified(id,true,u1)` → 표시, 다시 `(id,true,u2)` → `supplierNotifiedBy` 는 u1 그대로; `(id,false,u1)` → 두 칸 null, 한 번 더 false → 오류 없음; `unnotifiedCount` 가 표시에 따라 0/1.
  - 없는 inspectionId → `NotFoundError`.

- [ ] **Step 2: 실패 확인** — `dotenv -e apps/core/.env -- npx jest apps/core/src/modules/inventory/procurement/services/purchase-order-inspection.integration.spec.ts --maxWorkers=2` → 새 describe FAIL.

- [ ] **Step 3: Reader·Manager·DTO·서비스·컨트롤러 구현** — 컨트롤러 `hasDiscrepancy` 는 `@Query('hasDiscrepancy') hasDiscrepancy?: string` 를 `=== 'true'` 로 넘긴다.

- [ ] **Step 4: 통과 확인** — Step 2 명령 + `npx jest libs/authorization --maxWorkers=2` → PASS.

- [ ] **Step 5: 커밋** — `git commit -m "[core] 발주 검수 차이 조회와 발주처 전달 표시를 추가한다"`

---

## 브랜치·PR

- 통합 브랜치 `feat/inbound-inspection-putaway` (develop 에서), 이 PR 브랜치 `feat/po-inspection-confirm` → 통합 브랜치로 PR, 본문 `Closes #1809`.
- 태스크마다 Codex 리뷰(읽기 전용) → Claude 판정·반영 → 커밋.
