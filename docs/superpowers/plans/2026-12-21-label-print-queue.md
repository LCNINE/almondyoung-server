# 바코드 인쇄대기 목록 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 물류앱과 어드민 웹이 같이 쓰는 바코드 인쇄대기 목록(쌓기·인쇄·인쇄 뒤 매수 빼기·미입고 입고하기)을 만든다.

**Architecture:** core inventory 모듈에 `label-queue` 하위 모듈(새 스키마 파일 + 테이블 하나)을 더한다. 라벨 ZPL·PNG 는 기존 `POST /inventory/labels/skus` 가 만들고, 인쇄대기 API 는 목록 관리와 인쇄 뒤 빼기(`consume`)·미입고 입고(`receive`)만 한다. 앱은 재고 화면 위 큰 창, 웹은 새 창 페이지로 연다.

**Tech Stack:** NestJS + Drizzle(postgres.js), React + TanStack Query + vitest(물류앱), Next.js + TanStack Query(어드민 웹), xlsx.

**Spec:** `docs/superpowers/specs/2026-12-21-label-print-queue-design.md`

## Global Constraints

- 새 테이블은 `apps/core/src/modules/inventory/label-queue/label-queue.schema.ts` 에 둔다. `inventory.schema.ts` 는 고치지 않는다.
- 테이블 `label_queue_lines`: id uuid pk defaultRandom, sku_id uuid not null → skus.id (on delete cascade), received boolean not null, copies integer not null (check copies > 0), created_at·updated_at timestamptz not null default now(). unique (sku_id, received).
- 마이그레이션 이름: `npm run db:generate:core -- --name add-label-queue-lines`. 손으로 고치지 않는다.
- 권한: 목록·쌓기·매수 고치기·삭제·consume 은 `inventory.stock.read`, receive 는 `inventory.stock.operate`. 새 권한 키를 만들지 않는다.
- 한 줄 매수 상한은 `@packages/domain-types` 의 `LABEL_MAX_COPIES`. 쌓기에서 합이 넘으면 상한으로 자른다.
- inventory 쿼리 규칙: `db.query`·`with`·`any`·`as` 금지, `trx.select().from()…`, 트랜잭션은 `dbService.run(fn, tx)`, 공개 메서드 마지막 인자 `tx?: DbTx`.
- 서비스는 `@app/shared` 도메인 예외만 던진다.
- 화면 문구(그대로 쓴다)
  - 인쇄 안내: `인쇄하면 인쇄한 줄은 목록에서 지워져요. 다시 뽑으려면 다시 넣어 주세요.`
  - 미입고 확인 제목: `미입고 {n}줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?`
  - 미입고 확인 안내: `입고는 매수만큼, {창고명}로 해요.`
  - 미입고 확인 버튼: `취소` `입고 없이 인쇄` `입고하고 인쇄`
  - 인쇄 버튼: `선택한 {n}줄 인쇄 · {m}장`
  - 입고 버튼: `미입고 {n}줄 입고하기`
  - 입출고 쌓기 실패: `{입고|출고}는 됐는데 인쇄대기에 못 넣었어요`
  - 메뉴 항목: `인쇄대기에 추가`, `인쇄대기 목록 {n}`
- 주석: 설명 주석 금지, 이슈 번호 금지, 특수 인용부호(« » 「 」) 금지.
- 커밋 메시지에 다른 회사 서비스 이름을 쓰지 않는다. Claude 공동저자 줄을 넣지 않는다.
- 테스트는 `--maxWorkers=2`, 바뀐 파일 스펙만 돌린다. core 통합 스펙은 `describeIfDb` 가드 + rollback, 실행은 `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/core npx jest --testPathPattern=<p> --runInBand`.

## Review Focus

1. 인쇄하는 사이에 같은 옵션이 더 쌓인 경우: consume 은 보낸 매수만 빼고 더해진 매수는 남겨야 한다 (Task 2 통합 스펙).
2. 같은 consume 요청이 두 번 오는 경우(동시 인쇄): 에러 없이 0 아래로 내려가지 않고 줄이 지워져야 한다 (Task 2).
3. 앱에서 라벨 프린터가 없거나 보내기 실패: consume 을 부르지 않아 줄이 남아야 한다 (Task 4).
4. 라벨 묶음의 `skipped`(바코드 없음·지운 SKU) 옵션은 consume 에서 빠져 줄이 남아야 한다 (Task 4, Task 6).
5. receive 중 입고가 실패하면 줄도 바뀌지 않아야 한다(한 트랜잭션) (Task 3).

---

### Task 1: 스키마·마이그레이션

**Files:**
- Create: `apps/core/src/modules/inventory/label-queue/label-queue.schema.ts`
- Modify: `apps/core/drizzle.config.ts` (schema 배열에 새 파일 추가, inventory.schema.ts 바로 아래)
- Create: `apps/core/drizzle/<timestamp>_add-label-queue-lines.sql` + `apps/core/drizzle/meta/*` (generate 결과)
- Test: `apps/core/src/modules/inventory/label-queue/label-queue.schema.integration.spec.ts`

**Interfaces:**
- Produces: `export const labelQueueLines` (pgTable), `export type LabelQueueLine = InferSelectModel<typeof labelQueueLines>`.

- [ ] **Step 1: 스키마 파일 작성.** Global Constraints 의 칸 그대로. `skus` 는 `../schema/inventory.schema` 에서 import.
- [ ] **Step 2: drizzle.config.ts 에 경로 추가 후 generate.** `npm run db:generate:core -- --name add-label-queue-lines`. 생성된 SQL 이 `CREATE TABLE "label_queue_lines"` + unique + check + FK 만 담는지 확인한다(다른 테이블 변경이 섞이면 멈추고 보고).
- [ ] **Step 3: 로컬 도커 DB 에만 적용.** `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/core npx drizzle-kit migrate --config apps/core/drizzle.config.ts` (적용 기록이 남아 나중 migrate 와 어긋나지 않는다). 라이브·다른 스테이지에는 적용하지 않는다. 앞선 마이그가 밀려 실패하면 멈추고 보고한다.
- [ ] **Step 4: 통합 스펙.** `describeIfDb('label_queue_lines', …)` rollback 안에서
  - 같은 (sku_id, received) 두 번 insert → unique 위반
  - copies 0 insert → check 위반
  - 같은 sku 의 received true·false 두 줄은 들어간다
- [ ] **Step 5: 실행해 통과 확인, `npm run type-check` 0.**
- [ ] **Step 6: 커밋** `[core] 바코드 인쇄대기 줄 테이블을 더한다` (schema + drizzle.config + drizzle/ 한 커밋).

### Task 2: 목록·쌓기·매수·삭제·consume API

**Files:**
- Create: `apps/core/src/modules/inventory/label-queue/label-queue.module.ts`, `label-queue.controller.ts`, `label-queue.service.ts`, `label-queue.manager.ts`, `label-queue.reader.ts`, `label-queue.dto.ts`
- Modify: `apps/core/src/modules/inventory/inventory.module.ts` (imports 에 `LabelQueueModule`, `InventoryLabelsModule` 옆)
- Test: `label-queue.manager.integration.spec.ts`, `label-queue.dto.spec.ts`

**Interfaces:**
- Consumes: `labelQueueLines` (Task 1).
- Produces (HTTP, 컨트롤러 `@Controller('inventory/label-queue')`):
  - `GET /inventory/label-queue?sort=created|name|supplier` → `LabelQueueListDto { lines: LabelQueueLineDto[] }`, `LabelQueueLineDto { id, skuId, skuCode, barcode: string|null, productName, optionName, supplierName: string|null, received: boolean, copies: number, deleted: boolean, createdAt: string }`
  - `POST /inventory/label-queue` body `{ items: { skuId: string; copies: number; received: boolean }[] }` (1~500개) → `{ added: number }`
  - `PATCH /inventory/label-queue/:id` body `{ copies: number }` (1~LABEL_MAX_COPIES) → `LabelQueueLineDto`, 없는 id 404
  - `POST /inventory/label-queue/delete` body `{ ids?: string[]; all?: boolean }` (둘 중 하나만, 아니면 400) → `{ deleted: number }`
  - `POST /inventory/label-queue/consume` body `{ items: { id: string; copies: number }[] }` → `{ consumed: number; removed: number }`
- Manager 메서드: `add(items, tx?)`, `setCopies(id, copies, tx?)`, `remove(input, tx?)`, `consume(items, tx?)`. Reader: `list(sort, tx?)`.

- [ ] **Step 1: 통합 스펙(실패) 작성** — `label-queue.manager.integration.spec.ts`, 실 SKU 픽스처 2개를 rollback 안에서 만든다.
  - `add` 같은 sku·received 두 번(2, 3) → 한 줄 copies 5, created_at 처음 값 유지
  - `add` received true·false → 두 줄
  - `add` 합이 LABEL_MAX_COPIES 를 넘으면 LABEL_MAX_COPIES
  - `add` 없는 skuId → BadRequestError
  - `consume` copies 5 줄에 3 → copies 2, removed 0
  - `consume` 3 을 본 뒤 `add` 로 5 더해 8 이 된 줄에 3 → copies 5 (더해진 매수 남음)
  - `consume` copies 3 줄에 3 → 줄 삭제, removed 1
  - `consume` 같은 요청 두 번(copies 3 줄에 3, 3) → 두 번째도 에러 없음, 줄 없음
  - `consume` 없는 id → 건너뜀, consumed 0
  - `remove({ ids })`, `remove({ all: true })` → 지워진 수
  - `list('name')` 상품명순, `list('supplier')` 공급처명순(null 은 끝), 지운 SKU(`skus.isDeleted`) 줄은 `deleted: true`
- [ ] **Step 2: 실행해 실패 확인.**
- [ ] **Step 3: 구현.**
  - `add`: `insert … onConflictDoUpdate({ target: [skuId, received], set: { copies: sql\`least(${labelQueueLines.copies} + excluded.copies, ${LABEL_MAX_COPIES})\`, updatedAt: now } })`. 들어온 items 를 먼저 (skuId, received) 로 합치고 상한으로 자른다. SKU 존재 확인은 `skus.isDeleted = false` 기준.
  - `consume`: 한 `run` 안에서 줄마다 `update set copies = copies - x where id = ? returning`, 그 뒤 `delete where id in (…) and copies <= 0`. 0 아래 값이 check 를 깨지 않도록 update 를 `greatest(copies - x, 0)` 로 쓰지 말고 `copies - x <= 0` 이면 바로 delete, 아니면 update 로 갈라 쓴다(check copies > 0 유지).
  - `list`: 상품명은 `sku_groups.name`(그룹 없으면 `skus.name`), 옵션명 `skus.name`, 대표 바코드와 공급처명은 `stock-projection.reader.ts` 의 `skuPrimaryBarcode`·`skuSupplierName` 서브쿼리 방식을 따른다.
  - 컨트롤러 모든 라우트 `@RequirePermission('inventory.stock.read')`.
- [ ] **Step 4: DTO 스펙** — `label-queue.dto.spec.ts`: copies 0·소수·LABEL_MAX_COPIES+1 거절, delete 에 ids·all 둘 다/둘 다 없음 거절.
- [ ] **Step 5: 통과 확인**, `npx jest apps/core/src/modules/inventory/label-queue --maxWorkers=2`, 통합 스펙 실 DB, `route-classification.spec.ts` 통과, `npm run type-check` 0.
- [ ] **Step 6: 커밋** `[core] 바코드 인쇄대기 목록·쌓기·인쇄 뒤 빼기 API`.

### Task 3: 미입고 입고하기 API

**Files:**
- Modify: `label-queue.controller.ts`, `label-queue.manager.ts`, `label-queue.dto.ts`, `label-queue.module.ts` (InboundService 를 주는 모듈 import)
- Test: `label-queue.receive.integration.spec.ts`

**Interfaces:**
- Consumes: `InboundService.simpleInbound(dto: SimpleInboundDto, tx?: DbTx, actorId?: string)` (`apps/core/src/modules/inventory/inbound/services/inbound.service.ts`) — 바깥 tx 를 받는다.
- Produces: `POST /inventory/label-queue/receive` body `{ ids: string[]; warehouseId: string; idempotencyKey: string }`, `@RequirePermission('inventory.stock.operate')` → `{ received: number; lineIds: string[] }`. `lineIds` = 입고 뒤 그 SKU 들의 입고됨 줄 id.
- Manager: `receive(input, actorId?, tx?)`.

- [ ] **Step 1: 통합 스펙(실패)**
  - 미입고 2줄(copies 3, 2) receive → 원장에 RECEIVE 이벤트 2건(수량 3, 2), 두 줄 received true, `received: 2`
  - 같은 SKU 의 입고됨 줄(copies 4)이 있을 때 미입고(copies 3) receive → 입고됨 줄 하나 copies 7, 미입고 줄 없음
  - ids 에 입고됨 줄·없는 id 섞임 → 그 줄은 건너뜀
  - 미입고가 하나도 없으면 입고 호출 없이 `received: 0`
  - 없는 warehouseId → 에러, 줄은 그대로(미입고 유지)
- [ ] **Step 2: 실패 확인.**
- [ ] **Step 3: 구현.** 한 `run` 안에서: 미입고 줄 select `for update` → `simpleInbound({ warehouseId, idempotencyKey, items: [{ skuId, quantity: copies, memo: '인쇄대기에서 입고' }] }, trx, actorId)` → 줄마다 received true 쪽으로 upsert(copies 합, 상한 자름) 후 미입고 줄 delete. actorId 는 기존 inbound 컨트롤러가 얻는 방식과 같게.
- [ ] **Step 4: 통과 확인**(통합 실 DB, type-check 0).
- [ ] **Step 5: 커밋** `[core] 인쇄대기의 미입고 줄을 입고한다`.
- [ ] **Step 6: PR 1** — base `feat/warehouse-shipper`, 제목 `[core] 바코드 인쇄대기 목록 API`. CI 통과 후 스쿼시 머지(사용자 승인 범위). 본문에 배포 순서 migrate → deploy.

### Task 4: 물류앱 인쇄대기 창

**Files:**
- Create: `native/warehouse-app/src/stock/labelQueue.ts` (API 훅), `native/warehouse-app/src/stock/LabelQueueWindow.tsx`, `native/warehouse-app/src/stock/LabelQueueWindow.test.tsx`, `native/warehouse-app/src/stock/AddToQueueDialog.tsx`, `AddToQueueDialog.test.tsx`
- Modify: `native/warehouse-app/src/stock/StockListPage.tsx` (바코드 인쇄 메뉴 항목 둘), `StockListPage.test.tsx`

**Interfaces:**
- Consumes: Task 2·3 HTTP. 기존 `usePrintLabels` (`src/domains/labels/usePrintLabels.ts`), 기존 SKU 라벨 요청 함수(`src/domains/labels/labelApi.ts`), `readSkuLabelSize`·`SKU_LABEL_SIZES`.
- Produces: `useLabelQueue(sort)`(쿼리 키 `['label-queue', sort]`), `useAddToLabelQueue()`, `useSetQueueCopies()`, `useDeleteQueueLines()`, `useConsumeQueue()`, `useReceiveQueue()`. 모든 뮤테이션 성공 시 `['label-queue']` 무효화, receive 는 `['stock-groups']` 도 무효화. `<LabelQueueWindow onClose warehouseId />`, `<AddToQueueDialog rows onClose />`.

- [ ] **Step 1: 테스트(실패)** — `LabelQueueWindow.test.tsx` (기존 StockListPage 테스트의 api 목 방식)
  - 줄 4개 렌더, 3줄 고르면 버튼 `선택한 3줄 인쇄 · 24장`
  - 입고됨만 골라 인쇄 → 라벨 요청 `items` = 고른 sku·매수, 프린터 보내기 뒤 consume 에 같은 id·매수
  - 프린터 없음(`no-printer`)·`printer-error` → consume 호출 없음
  - 라벨 결과 `skipped` 에 든 sku 의 줄은 consume items 에서 빠짐
  - 미입고 섞여 인쇄 → 확인 창 제목 `미입고 1줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?`; `입고하고 인쇄` → receive 뒤 반환 lineIds 로 인쇄·consume; `입고 없이 인쇄` → receive 없이 인쇄; `취소` → 아무것도 안 함
  - 매수 칸 고치고 벗어나면 PATCH, 선택삭제·전체삭제 → delete, `미입고 1줄 입고하기` → receive
  - `AddToQueueDialog.test.tsx`: 고른 3옵션 기본 1장, `전체적용`, `3줄 추가` → POST `received: false`
  - `StockListPage.test.tsx`: 바코드 인쇄 메뉴에 `인쇄대기에 추가`·`인쇄대기 목록 4`, 고른 옵션 없이 `인쇄대기에 추가` 누르면 기존 선택 안내
- [ ] **Step 2: 실패 확인** `(cd native/warehouse-app && npx vitest run src/stock/LabelQueueWindow src/stock/AddToQueueDialog src/stock/StockListPage --maxWorkers=2)`.
- [ ] **Step 3: 구현.** 창 모양은 시안 판 ①·②·④(재고 화면 위 큰 창, 제목 줄 `인쇄대기 목록 N줄` + 닫기). 기존 `StockWindow`·`stock.css` 클래스를 재사용. 정렬 select 3종, 라벨 크기 select(기기 설정 공유), 창고 select 는 지금 작업 창고로 시작.
- [ ] **Step 4: 통과 확인**, `(cd native/warehouse-app && npx tsc -b)` 0.
- [ ] **Step 5: 커밋** `[warehouse-app] 바코드 인쇄대기 창과 재고 목록의 인쇄대기 메뉴`.

### Task 5: 물류앱 입출고 창 스위치

**Files:**
- Modify: `native/warehouse-app/src/stock/IoDialog.tsx`, `IoDialog.test.tsx`

**Interfaces:**
- Consumes: `useAddToLabelQueue()` (Task 4).
- Produces: 기기 설정 키 `almondwms.ioAddToLabelQueue` ('1'/'0').

- [ ] **Step 1: 테스트(실패)**
  - 체크가 켜지고(disabled 아님), 켜고 입고 저장 → 입고 뒤 POST `items:[{skuId, copies: 입고수량, received: true}]`
  - 출고도 같음(`received: true`, 출고 수량)
  - 꺼져 있으면 쌓기 호출 없음
  - 쌓기 실패 → 입고 결과 메시지는 그대로 두고 `입고는 됐는데 인쇄대기에 못 넣었어요`
  - 켠 값이 다음 창에도 유지(기기 설정)
- [ ] **Step 2: 실패 확인.**
- [ ] **Step 3: 구현.** `write` 가 끝난 뒤(입고·출고 성공 줄만) 쌓는다.
- [ ] **Step 4: 통과 확인**, tsc 0.
- [ ] **Step 5: 커밋** `[warehouse-app] 입출고하며 바코드 인쇄대기에 쌓는다`.
- [ ] **Step 6: PR 2** — base `feat/warehouse-shipper`, `[warehouse-app] 바코드 인쇄대기`. CI 후 스쿼시 머지.

### Task 6: 어드민 인쇄대기 새 창 페이지

**Files:**
- Create: `apps/admin-web/src/lib/api/domains/inventory/label-queue.client.ts`, `apps/admin-web/src/features/inventory/label-queue/hooks/use-label-queue.ts`, `apps/admin-web/src/features/inventory/label-queue/components/label-queue-page.tsx`, `label-queue-page.render.spec.tsx`, `apps/admin-web/src/features/inventory/label-queue/lib/label-queue-excel.ts`, `label-queue-excel.spec.ts`, `apps/admin-web/src/app/(admin)/inventory/label-queue/page.tsx`
- Modify: `apps/admin-web/src/lib/auth/screen-access.ts` (`'/inventory/label-queue': any('inventory.stock.read')`), `apps/admin-web/src/lib/pii/pii-screens.ts` (`PII_SCREEN_NOT_SHOWN` 에 `'/inventory/label-queue': '바코드·상품명·옵션·매수만 보인다'`)

**Interfaces:**
- Consumes: Task 2·3 HTTP. 기존 `features/inventory/labels/lib/print-labels.ts` 의 `printLabelImages(images)`, `labels.client.ts` 의 SKU 라벨 요청(format `png`). labels 폴더는 고치지 않는다.
- Produces: 훅 `useLabelQueue`, `useAddToLabelQueue`(Task 7 이 씀), `useSetQueueCopies`, `useDeleteQueueLines`, `useConsumeQueue`, `useReceiveQueue` — 뮤테이션 훅마다 `.permission` 선언(receive 는 `inventory.stock.operate`, 나머지 `inventory.stock.read`). 쿼리 키 `['label-queue', sort]`. `labelQueueRows(lines): (string|number)[][]` (엑셀 행).

- [ ] **Step 1: 테스트(실패)**
  - render: 줄 렌더, 미입고 섞인 선택으로 인쇄 → 확인 창(문구 Global Constraints), 입고됨만 → 라벨 요청 png → `printLabelImages` 끝난 뒤 consume(skipped 뺌), `printLabelImages` 가 던지면 consume 없음
  - 엑셀: `labelQueueRows` 머리줄 `바코드번호, 공급처명, 상품명, 옵션내용, 입고여부, 매수`, 입고여부 `입고`/`미입고`
  - `screen-access.gate.spec.ts`, `pii-screens.gate.spec.ts`, `mutation-guard.gate.spec.ts` 통과
- [ ] **Step 2: 실패 확인** `npm run test:admin-web -- label-queue --maxWorkers=2`.
- [ ] **Step 3: 구현.** 시안 판 ⑤. 스타일은 `list-styles.ts` (LIST_TABLE, LIST_FORM_TABLE, LIST_BUTTON, LIST_BUTTON_PRIMARY, LIST_SMALL_DANGER, LIST_INPUT, CS_TITLE). 어드민 레이아웃 메뉴 없이 새 창으로 열리므로 페이지는 바깥 사이드바를 쓰지 않는 레이아웃이 필요하면 `(admin)` 밖 그룹에 두는 대신 기존 새 창 페이지 선례를 먼저 찾아 따른다(없으면 `(admin)` 안에 두고 보고서에 적는다). 창고 select 는 쿼리 `warehouseId` 로 시작. 엑셀은 `xlsx` 로 브라우저 다운로드.
- [ ] **Step 4: 통과 확인**, `npm run type-check` 0.
- [ ] **Step 5: 커밋** `[admin-web] 재고 현황 > 바코드 인쇄대기 목록 새 창`.

### Task 7: 어드민 재고 현황 진입점

**Files:**
- Modify: `apps/admin-web/src/features/inventory/status/components/table/index.tsx`, 그 렌더 스펙(없으면 `status-label-queue.render.spec.tsx` 새로)

**Interfaces:**
- Consumes: `useLabelQueue`, `useAddToLabelQueue` (Task 6).

- [ ] **Step 1: 테스트(실패)**
  - 툴바에 `인쇄대기 목록 4` 버튼, 누르면 `window.open('/inventory/label-queue?warehouseId=<현재>', 'label-queue', …)`
  - 줄 기능 메뉴 `인쇄대기에 추가` → 매수 입력(기본 1) → POST `received: false`, 성공 안내
- [ ] **Step 2: 실패 확인.**
- [ ] **Step 3: 구현.** 매수 입력은 작은 Dialog(기존 AdjustGroupDialog 모양 따라).
- [ ] **Step 4: 통과 확인**, type-check 0.
- [ ] **Step 5: 커밋** `[admin-web] 재고 현황에서 인쇄대기를 열고 쌓는다`.
- [ ] **Step 6: PR 3** — base `feat/warehouse-shipper`, `[admin-web] 재고 현황 바코드 인쇄대기`. CI 후 스쿼시 머지.
