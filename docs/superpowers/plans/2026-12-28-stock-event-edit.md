# 입고 일부 취소와 입출고 기록 수정 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 입고존에 남은 수량만 취소·회송할 수 있게 하고, 관리자 웹 입출고 목록에서 기록을 고치고 그 내역을 볼 수 있게 한다.

**Architecture:** 원장은 append-only 로 두고 고친 차이를 `corrects_event_id` 가 달린 새 이벤트로 쓴다. 수정·삭제 내역은 `withStockEventEdits` 하나가 남긴다. 화면은 관리자 웹(목록·수정·보기·내역 창)과 물류앱(일부 취소 창)만 바꾼다.

**Tech Stack:** NestJS, Drizzle(postgres.js), Next.js + React Query, Tauri/React + Tailwind v4, jest, vitest

**Spec:** `docs/superpowers/specs/2026-12-28-stock-event-edit-design.md` 와 이슈 #1556 본문(`gh issue view 1556`)

**시안(문구와 배치의 정본):**
- 관리자 웹: `/private/tmp/claude-501/s/597639806287/scratchpad/partial-cancel/index.html`
- 물류앱: `/private/tmp/claude-501/s/597639806287/scratchpad/partial-cancel/app.html`

## Global Constraints

- DB, 도커, 로컬 서버를 켜지 않는다. 마이그레이션은 만들기만 하고 적용하지 않는다. 통합 스펙은 쓰되 돌리지 않고, 안 돌렸다고 보고한다.
- 푸시, PR, 머지, 배포, 라이브 데이터 변경을 하지 않는다. 커밋은 이 브랜치에만 한다.
- 테스트는 바꾼 스펙만 `--maxWorkers=2` 로 돌린다. 전체 스위트는 돌리지 않는다.
- `node_modules`, `apps/admin-web/node_modules`, `native/warehouse-app/node_modules` 는 심볼릭 링크다. `git add` 는 파일을 하나씩 지정한다.
- 커밋·코드에 다른 쇼핑몰 관리 프로그램 이름, Claude 공동저자, 테넌트 값을 넣지 않는다. 커밋 제목은 `[core] 입고 취소: …` 처럼 앱과 화면 이름으로 시작하는 한국어 한 줄이다.
- 특수 인용부호를 쓰지 않는다. 주석은 흐름이 안 보일 때만 한 줄, 이슈 번호는 적지 않는다. 논리 단위 사이와 return 앞에 빈 줄을 둔다. 한 줄짜리 for-if 를 쓰지 않는다.
- core: `dbService.run(async (trx) => …, tx)`, `tx?: DbTx` 는 마지막 인자, 예외는 `@app/shared`, `db.query`·`any`·근거 없는 `as` 금지. 원장 쓰기는 `StockEventStore` 만, 발주 테이블 쓰기는 `procurement/` 만 한다. `inbound/` 는 `procurement/` 를 import 하지 않는다. 커널은 `DbService` 를 주입받지 않는다.
- 화면 글자색: 늘면 빨강 `+`, 줄면 파랑 `-`. 화면 문구는 쉬운 존댓말(`~요`).
- 기존 스펙이 옛 동작을 고정하고 있으면 새 동작으로 고친다. 지우지 않는다.

## Review Focus

- 조회와 저장 사이에 다른 사람이 같은 기록을 줄였을 때: 수량을 되돌려 늘리지 않고 409 (Task 6)
- 응답을 못 받아 같은 요청을 다시 보냈을 때: 재고·내역·발주가 한 번만 바뀐다 (Task 3, 6)
- 일부 취소한 기록을 다시 전부 취소할 때: 처음 수량이 아니라 남은 수량만 빠진다 (Task 3, 5)
- 창고를 옮긴 입고를 취소하거나 적치할 때: 새 창고 기준으로 된다 (Task 6)
- 배포 순서 때문에 새 core 를 옛 물류앱이 부를 때: 수량 없는 발주 취소와 전체 수량 취소가 전처럼 된다 (Task 3)

---

### Task 1: 물류앱 토스트를 하나로

이미 구현돼 스테이지돼 있다. 확인하고 커밋만 한다.

**Files:** 스테이지된 7개 파일(`git diff --cached --stat`). `station/ui/Toast.tsx` 는 삭제.

- [ ] **Step 1:** `cd native/warehouse-app && npx tsc -b && npx vitest run src/domains/inbound/SaveToast.test.tsx --maxWorkers=2` → 통과
- [ ] **Step 2:** 스펙·계획 문서를 먼저 `[docs] 입출고 목록: …` 로, 토스트를 `[물류앱] 알림: 모든 화면에서 한 모양으로 아래에서 튀어 오르게 한다` 로 커밋한다.

### Task 2: 저장할 자리와 정정 이벤트

**Files:**
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts` (`stockEvents` 뒤에 새 표 셋, `inventoryTables`·`inventorySchema` 등록)
- Create: `apps/core/drizzle/<ts>_add-stock-event-edits.sql`, `apps/core/drizzle/<ts>_backfill-stock-event-deletions.sql`
- Create: `apps/core/src/modules/inventory/shared/sku-unit-costs.ts`
- Modify: `core/repositories/stock-event.store.ts` (`CreateEventInput`, `createEvent`), `core/services/inventory-command.service.ts` (`receive`·`adjustUp`·`adjustDown`), `stock-projection/services/stock-projection.reader.ts:769`
- Test: `core/repositories/stock-event.store.spec.ts` 가 있으면 거기에, 없으면 새로

**Interfaces:**
- Produces:
  - 표 `stockEventDetails`, `stockEventNotes`, `stockEventEdits` (열은 스펙 §2). `stockEventEdits.kind` 는 `varchar(8)` + check `in ('edit','delete')`, `work varchar(32) not null`, `_before/_after` 는 수량만 not null.
  - 인덱스: `ix_stock_events_corrects` (부분), `ix_stock_events_occurred`(`occurred_at`), `ix_stock_events_recorded`(`recorded_at`), `ix_stock_event_edits_kind_time`(`kind, created_at`), `ix_stock_event_edits_event`(`event_id, created_at`), `ix_stock_event_notes_event`.
  - `CreateEventInput.correctsEventId?: string`, `CreateEventInput.unitCost?: number | null`, `CreateEventInput.supplierId?: string | null`. `receive`·`adjustUp`·`adjustDown` 의 입력도 `correctsEventId` 를, `receive` 는 셋 다 받아 그대로 넘긴다.
  - `skuUnitCosts(trx: DbTx, skuIds?: string[])` — 지금 `StockProjectionReader.skuCosts` 의 쿼리를 그대로 옮긴 것. 리더는 이것을 부른다.

- [ ] **Step 1: 실패하는 테스트** — 스토어 단위 스펙의 가짜 tx 로
  - `정정이 아닌 이벤트는 단가와 공급처를 함께 저장한다`: `unitCost: 5000, supplierId` 를 넘기면 details insert 값이 그대로
  - `단가를 안 넘기면 공급가를 쓴다` / `공급가도 없으면 null`
  - `정정 이벤트는 details 를 만들지 않고 corrects_event_id 를 쓴다`
  - `멱등 재생이면 details 를 다시 만들지 않는다`
- [ ] **Step 2:** `npx jest --maxWorkers=2 <그 스펙>` → 실패 확인
- [ ] **Step 3: 구현.** details insert 는 새 이벤트가 실제로 들어간 뒤, 원장 갱신 전에 한다. `unitCost === undefined` 일 때만 공급가를 조회한다.
- [ ] **Step 4: 마이그레이션 생성.** `npm run db:generate:core -- --name add-stock-event-edits`, 이어서 `npm run db:generate:core -- --custom --name backfill-stock-event-deletions`. 만든 SQL 에 DROP 이 없는지 본다. backfill 은 INSERT 한 문장:
  - 역분개 `r` 와 원래 `o`(`r.reversal_of_event_id = o.id`) 를 이어 `kind='delete'`, `work='이전 취소'`, `created_at=r.recorded_at`
  - 창고는 전후 모두 `coalesce(o.to_warehouse_id, o.from_warehouse_id)`, 수량은 `o.quantity` → 0
  - 적치 취소는 `inbound_work_logs.cancel_event_id = r.id` 의 `canceled_by` 를 사람으로, 나머지는 null
  - `WHERE NOT EXISTS` 로 이미 내역이 있는 기록은 건너뛴다
- [ ] **Step 5:** 스펙 통과 + `npm run type-check` 0 → 커밋

### Task 3: 입고존에 남은 만큼 취소·회송

**Files:**
- Modify: `inbound/kernel/inbound-receipt.kernel.ts`, `inbound/services/{inbound-receipt-policy,inbound-receipt-state.reader,inbound.service}.ts`, `inbound/dto/{inbound-receipt-state,simple-inbound}.dto.ts`, `inbound/mappers/inbound.mapper.ts`
- Modify: `procurement/services/purchase-order-receiving.manager.ts`, `procurement/dto/purchase-order/receiving.dto.ts`
- Test: `inbound-receipt.kernel.spec.ts`, `inbound-receipt-policy.spec.ts`, `inbound.controllers.spec.ts`, 그리고 돌리지 않는 `inbound-receipt.kernel.integration.spec.ts`, `purchase-order-receiving.integration.spec.ts`

**Interfaces:**
- Consumes: `createEvent({ correctsEventId, … })`
- Produces:
  - `CancelLineInput = { receiptLineId; quantity?: number; eventKey?: string; expected }` → `Promise<CancelledLine>`, `CancelledLine = { skuId: string; eventId: string; quantity: number }`. `quantity` 는 이번에 취소한 수량이다.
  - `ReceiptLineState` 에 `cancelableQty: number`(주문이 잡은 수량을 뺀 값), `returnableQty: number`
  - `CancelPurchaseOrderReceiptLineDto.quantity?: number` (`@IsOptional @IsInt @Min(1)`). `CancelInboundDto.quantity`·`ReturnInboundDto.quantity` 는 `@IsInt`.
  - `ArrivalLineInput` 에 `unitCost?: number | null`, `supplierId?: string | null`. 발주 입고는 `line.unitPrice ?? undefined` 와 헤더의 공급처를 넘긴다.

**규칙:**
- `quantity` 가 없으면 적치·회송·취소가 하나도 없는 줄만 전부 취소하고, 거절 문구는 지금 그대로 둔다.
- `quantity` 가 있으면 `1 ≤ quantity ≤ 남은 입고존 수량`. 넘으면 `BadRequestError('취소할 수 있는 수량은 N개예요')`.
- 역분개는 `quantity === line.quantity === 원래 이벤트 수량` 이고 정정 이벤트가 하나도 없을 때만. 아니면 `ADJUST_DOWN`(reason `입고 취소`, `requireNewEvent`), `assertRemovable` 를 회송과 같은 순서로 지킨다.
- 줄의 남은 수량(`quantity - canceled`)이 모든 형제에서 0 이면 회차를 voided 로.
- 회송의 "적치가 있으면 막기"를 없앤다.
- 정책: `CANCELED` 는 `canceledQty >= quantity` 이거나 voided 일 때만. 남은 수량 0 이면 적치가 있으면 `ALREADY_PUTAWAY`, 없으면 `RETURN_EXISTS`. 남았는데 자유 수량이 0 이면 `ORIGIN_STOCK_INCONSISTENT`. 자유 수량은 지금 식의 우변을 쓴다.
- 일부 취소 뒤에도 적치할 수 있다.
- 발주: `receivedQty -= 취소 수량`. 멱등 요청 본문에 `quantity` 가 있으면 넣고, 없으면 지금과 같은 본문이어야 배포 전후 재시도가 같은 요청으로 읽힌다.

- [ ] **Step 1: 실패하는 테스트**
  - 정책: 10개 중 적치 2 → `canCancel true`, `cancelableQty 8` / 적치 10 → `ALREADY_PUTAWAY` / 취소 3 → 적치·취소 모두 가능 / 취소 10 → `CANCELED` / 선반 입고 10, 자유 4 → 4
  - 커널: 10·적치 2 에서 8 취소 → `canceled_qty 8`, `ADJUST_DOWN 8`, `reverseEvent` 호출 0 / 9 취소 → `취소할 수 있는 수량은 8개예요` / 손대지 않은 10 을 10 취소 → 역분개 / 3 취소 뒤 7 취소 → `ADJUST_DOWN 7`, voided / 수량 없이 적치 2 인 줄 → 지금 문구로 거절 / 적치 2 인 줄에서 8 회송 → 된다
  - 발주: 10 받은 줄에서 3 취소 → `receivedQty 7`
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현 → **Step 4:** 바꾼 스펙과 `inbound-kernel-boundary.arch.spec.ts` 통과
- [ ] **Step 5:** `canceledQty > 0`·`canceled_qty = 0` 으로 전체 취소를 판단하는 core 코드가 남았는지 `grep` 하고, 남았으면 `>= quantity` 로 고친다.
- [ ] **Step 6:** 통합 스펙에 이슈 완료 조건 첫 줄(10 → 적치 2 → 취소 8 → 선반 2, 입고존 0)과 발주 미입고 복원을 추가한다(돌리지 않는다). `npm run type-check` 0 → 커밋

### Task 4: 수정·삭제 내역 남기기

**Files:**
- Create: `core/services/stock-event-edits.ts`, `core/services/stock-event-edits.spec.ts`
- Modify: `inbound/services/inbound.service.ts`(취소·적치 취소), `procurement/services/purchase-order-receiving.manager.ts`(취소), `inbound-shipment/services/inbound-shipment-receiving.manager.ts`(상자 취소), `stock-projection/services/stock-projection.manager.ts` 와 컨트롤러(취소, 사람 전달), `core/services/inventory-command.service.ts`(`reverseShipmentDispatch`)

**Interfaces:**
- Produces:
```ts
export type StockEventWork =
  | '입고 취소' | '상자 입고 취소' | '적치 취소' | '선택 취소' | '출고 회수' | '수정';

export interface StockEventSnapshot {
  eventId: string;
  warehouseId: string | null;
  supplierId: string | null;
  quantity: number;
  unitCost: number | null;
}

/** 원래 기록 alias `e`, 회차 줄 alias `irl` 을 전제로 한 남은 수량 */
export const remainingQuantitySql: SQL<number>;

export function readStockEventSnapshots(tx: DbTx, eventIds: readonly string[]): Promise<StockEventSnapshot[]>;

export function withStockEventEdits<T>(
  tx: DbTx,
  input: { eventIds: readonly string[]; work: StockEventWork; actorId?: string },
  fn: () => Promise<T>,
): Promise<T>;
```
- `StockProjectionManager.cancelEvent(eventId, reason?, actorId?, tx?)`

**규칙:** 스펙 §3. 잠금은 `pg_advisory_xact_lock(hashtextextended('stock_event_edit:' || id, 0))` 를 id 순으로. 재고 전후는 끝난 뒤 `고치기 전 창고` ON_HAND 합에서 계산한다: 창고가 그대로면 `부호 × (후 - 전)`, 바뀌었으면 `부호 × -전`. 부호는 창고로 들어온 기록 +1, 나간 기록 -1, 창고 안 이동 0. 이벤트를 찾지 못하면 `fn` 만 부른다. `cancelEvent` 는 정정·역분개 이벤트를 409 로 거절하고, 정정이 있는 재고 조정은 남은 수량만큼 반대로 조정한다.

- [ ] **Step 1: 실패하는 테스트**
  - 20 → 13: `kind 'edit'`, 재고 후 73 이면 전 80
  - 5 → 0: `kind 'delete'`
  - 나간 조정 3 → 0, 재고 후 53 이면 전 50
  - 창고가 바뀌면 옛 창고 재고로 계산한다
  - 달라진 것이 없으면 넣지 않는다 / `fn` 이 던지면 넣지 않고 그대로 던진다
  - 여러 id 는 정렬해 잠근다
  - `cancelEvent`: 3 → 5 로 고친 조정을 취소하면 5 를 되돌린다, 정정 이벤트 id 는 409
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현(멱등 재생이면 감싼 안쪽이 돌지 않게 `withIdempotency` 콜백 `안`에서 감싼다) → **Step 4:** 바꾼 스펙과 `inventory-write-boundary.arch.spec.ts`, `type-check` → 커밋

### Task 5: 새 목록과 수정·삭제 목록 조회

**Files:**
- Modify: `stock-projection/dto/stock-event-list.dto.ts`, `stock-projection/services/{stock-event-list,stock-projection.service}.ts`, `stock-projection/controllers/stock-projection.controller.ts`
- Create: `stock-projection/services/stock-event-list.reader.ts` (`listWarehouseEvents` 를 `StockProjectionReader` 에서 옮긴다), `stock-projection/services/stock-event-edit-list.reader.ts`, `stock-projection/dto/stock-event-edit-list.dto.ts`
- Test: `stock-event-list.spec.ts`, `stock-event-list.dto.spec.ts`(없으면 새로), 컨트롤러 스펙, 돌리지 않는 `stock-event-list.integration.spec.ts`

**Interfaces:**
- `StockEventListQueryDto`: `warehouseId?`, `from?`/`to?`(입출고일), `recordedFrom?`/`recordedTo?`(입력일시), `searchBy?: 'all'|'supplier'|'product'|'option'|'barcode'`(기본 all), `search?`, `type?`, `supplierId?`, `actorId?`, `noteStatus?: 'none'|'in_progress'|'done'`, `eventId?`, `page`, `limit`. 기간은 짝으로 오고 각각 92일까지. `eventId` 가 없으면 기간 하나는 있어야 하고, 없으면 400 `입출고일이나 입력일시 중 하나는 골라 주세요`.
- `StockEventListRowDto` 에 추가: `recordedAt`, `warehouseId`, `warehouseName`, `supplierId`, `supplierName`, `barcode`, `source: 'direct'|'purchase_order'|'inbound_shipment'|null`, `noteStatus`, `hasNote: boolean`, `editable: boolean`, `unitCost?: number|null`, `amount?: number|null`. `cancelled`·`isReversal` 은 항상 false.
- 응답: `{ data, total, totals: { inQty, outQty, moveQty, inAmount?, outAmount? } }`
- `isEditableStockEvent(row): boolean` — 입고 회차 줄이 있거나, `ADJUST_UP`/`ADJUST_DOWN` 이면서 출고 창에서 뺀 것(`출고…`)·`RETURN` 이 아닐 때
- `GET /stocks/event-edits`: `kind`(필수), `from?`/`to?`(92일), `search?`(상품명·옵션명·공급처), `page`, `limit` → `{ data: StockEventEditRowDto[], total }`. 행: `id, eventId, work, actorId, createdAt, occurredAt, type, groupName, skuName, before, after` 이고 `before/after` 는 `{ warehouseId, warehouseName, supplierId, supplierName, quantity, stockQty, unitCost? }`.

**규칙:** 남은 수량은 `remainingQuantitySql` 만 쓴다. 창고는 회차 줄이 있으면 회차의 창고, 없으면 이벤트의 창고. 합계는 페이지가 아니라 조건 전체를 DB 에서 한 번에 낸다: 들어온 것 +, 나간 것 -, 창고 안 이동은 `moveQty`. 부호 있는 조정은 방향대로 들어간다. 원가 판정은 `checkpoints.check('stock_events.cost_read', { roles }, ['inventory.cost.read'])`, 없으면 키 자체를 뺀다. `noteStatus` 의 done 은 지금 메모가 비었고 완료한 메모가 있는 것.

- [ ] **Step 1: 실패하는 테스트** — DTO(기간 둘 다 없음 400, 92일 초과 400, 짝 없음 400), 행 변환(`editable` 표, 부호, 원가 권한 없을 때 `'unitCost' in row === false` 와 `'inAmount' in totals === false`), `noteStatus`
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현 → **Step 4:** 통과
- [ ] **Step 5:** 통합 스펙(돌리지 않음): 일부 취소한 입고는 남은 수량, 전부 취소는 빠지고 delete 목록에, 고친 조정은 고친 수량, 창고를 옮긴 입고는 새 창고에만
- [ ] **Step 6:** `/stocks/events` 를 부르는 옛 물류앱이 보내는 쿼리(`warehouseId, from, to, type, search, page`)가 그대로 통과하는지 DTO 스펙으로 고정 → `type-check` → 커밋

### Task 6: 기록 하나 조회와 수정

**Files:**
- Create: `stock-event-edit/{stock-event-edit.module.ts, stock-event-edit.controller.ts, stock-event-edit.manager.ts, stock-event-edit.reader.ts, stock-event-edit.dto.ts, stock-event-edit.rules.ts}` 와 `rules`·`manager`·`controller` 스펙
- Modify: `inbound/kernel/inbound-receipt.kernel.ts`(늘리기·창고), `procurement/services/purchase-order-receiving.manager.ts`(늘리기·줄이기를 다른 서비스가 부르는 문), 인벤토리 루트 모듈 등록

**Interfaces:**
- Consumes: `withStockEventEdits`, `CancelledLine`, Task 5 의 행 DTO, `ReceiptLineState.cancelableQty`
- Produces:
  - 커널 `increaseLine({ receiptLineId, quantity, eventKey, unitCost? }, tx): Promise<CancelledLine>`, `moveLineWarehouse({ receiptLineId, toWarehouseId, eventKey }, tx): Promise<void>`
  - `PurchaseOrderReceivingManager.changeReceiptLineQuantity({ receiptLineId, delta, eventKey }, tx: DbTx): Promise<void>` — 발주 잠금·남은 수량·`receivedQty`·헤더·판매가능까지. `cancelReceiptLine` 도 안에서 이것을 쓴다.
  - `GET /stocks/events/:eventId` → 목록 행 + `{ lastEditId: string|null, lastEditedAt: string|null, minQuantity: number, maxQuantity: number|null, quantityLock: string|null, warehouseLock: string|null, deleteLock: string|null, cancelableQty: number|null, returnableQty: number|null, heldBy: {orderNo: string|null; quantity: number}[], putawayQty: number, returnedQty: number, memo: string|null, notes: { memo, actorId, createdAt }[] }`
  - `PATCH /stocks/events/:eventId` 본문 `{ idempotencyKey, lastEditId: string|null, quantity?, warehouseId?, supplierId?, unitCost?, memo?, noteStatus?: 'none'|'in_progress'|'done' }` → 위 조회와 같은 응답

**규칙:**
- 순서: 멱등 → advisory lock(감싸기) → `lastEditId` 비교 → 무엇이 바뀌는지 판정 → 권한 → 수량 → 창고 → 공급처·원가 → 메모. 한 트랜잭션.
- 보내지 않은 값은 그대로다. 지금 값과 같으면 바뀐 것이 아니다. 바뀐 것이 없으면 내역도 없다.
- 권한은 이슈 표대로. 컨트롤러가 `PermissionCheckpoints.check` 로 `{ operate, adjust, cost }` 를 만들어 넘기고 매니저가 `ForbiddenError` 를 던진다. 라우트는 `@RequireAnyPermission('inventory.stock.operate','inventory.stock.adjust')`.
- `editable` 이 아닌 기록은 메모·처리여부만 받는다. 나머지는 409 `이 기록은 수정할 수 없어요`.
- 수량 한도 문구는 시안 그대로: `${왜} N개보다 적게 줄일 수 없어요`, `발주에 남은 수량은 N개예요. 넘는 수량은 직접 입고로 받아 주세요`, `1개부터 적을 수 있어요`. 주문이 잡고 있으면 `작업 중인 주문 A-1(5개)이 잡고 있어 N개보다 적게 줄일 수 없어요. 그 주문의 송장을 취소한 뒤 다시 해 주세요`.
- `deleteLock`: 선반에 넣은 것이 있으면 시안 문구(`N개를 이미 선반에 넣어서 삭제할 수 없어요. 삭제하려면 물류앱에서 적치를 먼저 취소해 주세요.`). 취소 안 한 적치 중 오늘(KST) 것이 하나도 없으면 뒷문장이 `적치한 날이 지나 물류앱에서 취소할 수 없어요. 재고 이동으로 옮겨 주세요.` 회송이 있으면 `N개를 이미 회송해서 삭제할 수 없어요.`, 선적 상자면 `상자로 받은 입고라 물류앱에서 상자째 취소해야 해요.`
- 창고 이동은 상자와 재고를 두 창고 모두 먼저 잠그고, 주문이 잡은 수량이 있으면 거절한다. 옛 회차에 줄이 안 남으면 voided. 새 회차는 옛 회차의 `method`·`occurredAt`·`journalId` 를 잇는다.
- `done` 은 메모가 있어야 한다(없으면 400 `작업메모를 적어 주세요`). `stock_event_notes` 로 옮기고 지금 메모를 비우고 `in_progress=false`.
- 완료한 메모와 처리여부는 `lastEditId` 를 바꾸지 않는다.

- [ ] **Step 1: 실패하는 테스트**
  - rules: 이슈 권한 표 전 행(할 수 있음/없음), 한도 문구, 선적 상자 잠금, 적치·회송 있으면 창고 잠금
  - manager: 20 → 13 은 취소 7, 20 → 25 는 늘리기 5, 발주 남은 3 에 4 늘리기 거절, 조정 +3 → +5 는 `ADJUST_UP 2`, -3 → -1 은 `ADJUST_UP 2`, 수량과 창고를 함께 바꾸면 수량 먼저, `lastEditId` 가 다르면 409 이고 아무것도 안 부른다, 같은 멱등 키 재요청은 한 번만
  - 메모: 권한 `operate` 만으로 메모는 되고 원가는 403
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현 → **Step 4:** 통과
- [ ] **Step 5:** 통합 스펙(돌리지 않음): 창고를 옮긴 뒤 새 창고에서 적치·취소, 옛 창고 재고 0, 두 요청 동시 수정에서 하나만 성공
- [ ] **Step 6:** `route-classification.spec.ts`, 경계 스펙 셋, `type-check` → 커밋

### Task 7: 관리자 웹 목록과 검색

**Files:**
- Modify: `apps/admin-web/src/lib/types/dto/inventory.ts`, `lib/api/domains/inventory/stocks.client.ts`, `lib/services/inventory/{queries,mutations,query-keys}.ts`, `features/inventory/status/components/events/index.tsx`, `status/utils/event-row.ts`
- Create: `status/components/events/{search-form.tsx,event-columns.tsx,totals-bar.tsx}`
- Test: `index.render.spec.tsx`, `event-row.spec.ts`

**Interfaces:**
- Produces: `useStockEvent(eventId)`, `useUpdateStockEvent`(`permission = ['inventory.stock.operate','inventory.stock.adjust']` — 하나라도 있으면 되는 기존 표기법을 찾아 쓴다), `useStockEventEdits(query)`, 타입 `StockEventDetailDto`·`UpdateStockEventRequest`·`StockEventEditRowDto`

**화면:** 시안의 검색 5줄(확장필터 접힘), 합계 막대, 목록 16칸, 버튼 `선택 취소`·`수정된 입출고목록`·`삭제된 입출고목록`. 창고는 주소의 `warehouseId` 가 있으면 그것이 처음 값이고, 없으면 전체. `선반에 안 넣은 것만` 과 입고 상세 열기, 주소의 `receiptId` 동작은 지금 그대로. 금액 칸과 합계는 원가 권한이 없으면 열째 없다. 단가가 null 이면 `-`.

- [ ] **Step 1: 실패하는 테스트**: 열 순서, 입고 +20개 빨강 / 출고 -1개 파랑, 단가 null 은 `-`, 원가 권한 없으면 `입출고금액` 열과 금액 합계가 없음, 기간 둘 다 미지정이면 안내 문구와 요청 없음, 확장필터 값이 쿼리로 감, 취소 뒤 `삭제된 입출고목록에 남아요` 안내
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현 → **Step 4:** `npm run test:admin-web -- --maxWorkers=2 <파일>` 와 admin-web 타입 검사 → 커밋

### Task 8: 관리자 웹 수정·보기 창

**Files:**
- Create: `status/components/events/{edit-dialog.tsx,note-dialog.tsx}` 와 각 render 스펙, `status/utils/event-edit.ts`
- Modify: `events/index.tsx`, `inbound/components/line-action-menu/{return-dialog,cancel-dialog,memo-dialog}.tsx`, `inbound/lib/{receipt-line-cancel,receipt-text}.ts`, `inbound/components/receipt-detail/index.tsx`

**화면:** 시안의 `입고내역수정`/`재고조정내역수정`, `작업메모` 창. 칸 순서·문구·버튼(`삭제`·`회송`·`수정완료`)을 그대로. 삭제는 입고면 기존 취소 경로에 `cancelableQty` 를, 재고 조정이면 기존 기록 취소를 부른다. 삭제 버튼은 남은 수량 전부를 지울 수 있을 때만 켜진다. 회송은 기존 `ReturnDialog` 를 열고 처음 값은 `returnableQty`. 금액을 고치면 원가가 `반올림(금액/수량)` 으로 바뀐다. 권한 없는 칸은 잠기고 원가·금액 줄은 원가 권한이 없으면 없다. `내역`을 누르면 창을 닫고 그 기록만 보이며 `전체 목록 보기`로 돌아온다. 입고 상세의 취소 창도 수량 칸을 갖는다.

- [ ] **Step 1: 실패하는 테스트**: 20 → 13 `7개를 취소해요.`, 20 → 25 안내, 발주 남은 3 에 +4 오류와 버튼 꺼짐, 선반 2개면 창고 잠금과 이유, `operate` 만 있으면 창고·공급처·원가 잠금, 409 면 새로 불러오라는 문구와 입력 유지, 저장 중 두 번 눌러도 요청 하나, 응답을 못 받고 다시 누르면 같은 멱등 키, 처리완료인데 메모가 비면 저장 불가, 일부 취소한 줄에 메모를 쓸 수 있음
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현 → **Step 4:** 바꾼 스펙, `mutation-guard.gate.spec.ts`, 타입 → 커밋

### Task 9: 수정된·삭제된 입출고목록 창

**Files:**
- Create: `apps/admin-web/src/app/stock-event-edits-window/page.tsx`, `features/inventory/status/components/event-edits/{index.tsx,open-window.ts,index.render.spec.tsx}`
- Modify: `lib/auth/screen-access.ts`, `events/index.tsx`(버튼 연결), 새 창 레이아웃 목록이 따로 있으면 거기도(`order-add-window` 를 grep)

**화면:** `/stock-event-edits-window?kind=edit|delete`. 창 이름은 종류마다 하나(`stockEventEditsWindow-edit`). 기간(전체·오늘·일주일·한달·임의기간)과 검색, 바뀐 값은 `전 >> 후`. 전체를 고르면 기간 없이 부른다. 삭제 쪽은 아래 줄에 `취소한 사람 / 취소 시간 / 작업`. 화면 권한 `inventory.stock.read`.

- [ ] **Step 1: 실패하는 테스트**: 바뀐 값만 `>>`, 재고가 null 이면 `-`, 원가 권한 없으면 금액·원가 열 없음, 사람을 모르면 `-`, 오늘 기본값
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현 → **Step 4:** 스펙, `screen-access.gate.spec.ts`, 타입 → 커밋

### Task 10: 물류앱 일부 취소

**Files:**
- Modify: `native/warehouse-app/src/domains/inbound/{CancelReceiptDialog.tsx,cancelReceipt.ts,receiptState.ts,mutations.ts,types.ts,receiptHistory.ts,InboundHistoryScreen.tsx,PutawayQueueScreen.tsx,QuickInboundScreen.tsx}`, `src/stock/{StockLogPage.tsx,types.ts,api.ts,stock.css}`, `station/inbound/TodayPutaways.tsx`(지난 적치 안내가 거기 있으면)
- Test: `CancelReceiptDialog.test.tsx`(새로), `StockLogPage.test.tsx`, `receiptState.test.tsx`, `InboundHistoryScreen.test.tsx`

**화면:** 물류앱 시안. 창은 `StockWindow` w1 하나이고 네 화면이 같이 쓴다. 옛 화면에서는 `.stock-app` 으로 감싼다. `StockLogPage` 의 입고 줄(`lineId` 있음) 끝에 `취소` 버튼, 나머지 줄의 `선택 취소` 는 그대로. 입고 줄은 체크할 수 없다.

**규칙:** 수량 처음 값과 최대는 `cancelableQty`. 지금의 복구 흐름(`useReceiptReconciliation`, 누른 순간 다시 읽기, 멱등 키)은 유지하고, 다시 읽은 `cancelableQty` 가 적은 수량보다 작으면 멈추고 안내한다. 응답에 `cancelableQty` 가 없으면(옛 core) `canCancel ? quantity : 0`. 발주 취소에도 `quantity` 를 보낸다. Enter 로 취소되지 않는다. 주문이 잡아 0 이면 주문번호와 할 일을 보여 준다. 성공하면 `SaveToast` 로 `입고 취소 상품명 N개`.

- [ ] **Step 1: 실패하는 테스트**: 처음 값 8 과 `최대 8개 (선반에 넣은 2개 제외)`, 9·0·빈칸이면 버튼 꺼짐, 3 을 적고 누르면 본문 `quantity: 3`(직접·발주 둘 다), Enter 는 요청 없음, 상자 입고는 이유와 `닫기`만, 주문이 전부 잡으면 주문번호, 두 번 눌러도 요청 하나, 옛 응답(필드 없음)에서도 열림
- [ ] **Step 2:** 실패 확인 → **Step 3:** 구현 → **Step 4:** `npx tsc -b` 와 바꾼 테스트 → 커밋

### Task 11: 마무리 검사

- [ ] `npm run type-check` 0, admin-web 타입, 물류앱 `tsc -b`, 바꾼 파일 ESLint
- [ ] 이 브랜치가 바꾼 스펙을 앱마다 한 번씩 `--maxWorkers=2` 로
- [ ] 돌리지 못한 통합 스펙 목록과 배포 순서(core DB 마이그레이션 2개 → core → 옛 core 가 모두 내려간 뒤 backfill INSERT 한 번 더 → 관리자 웹 → 물류앱)를 보고에 적는다
