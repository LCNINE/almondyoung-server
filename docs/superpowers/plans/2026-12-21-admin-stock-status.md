# 어드민 재고 현황 개편 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 어드민 `/inventory/status` 에서 재고를 찾고, 고치고, 파일로 받고, 입출고 기록을 취소할 수 있게 한다.

**Architecture:** core 는 by-group 응답에 필드를 더하고 원가 보기 권한으로 원가를 비운다. 어드민은 URL 쿼리를 정본으로 두는 검색 상자·툴바·표를 새로 만들고, 창은 물류앱 `native/warehouse-app/src/stock/` 의 규칙과 문구를 어드민 훅 위에 옮긴다. 순수 계산은 `utils/` 에 떼어 단위 테스트로 지킨다.

**Tech Stack:** NestJS + Drizzle(core), Next.js + react-query + Tailwind + xlsx(admin-web), Jest, 물류앱 한 줄만 React 19 + vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-admin-stock-status-design.md`

## Global Constraints

- 새 API·DB 변경 없음. `inventory.schema.ts`, `features/inventory/labels/`, 창고 관리 화면, core warehouse 모듈은 고치지 않는다.
- 인쇄대기 버튼 두 개는 만들지 않는다.
- 화면 문구는 물류앱의 같은 창 것을 그대로 쓴다. 특수 인용부호 금지. 설명 주석과 주석 속 이슈 번호 금지. 논리 단위 사이와 return 앞에 빈 줄.
- 버튼·표·입력칸은 `components/common/list-styles.ts` 와 `merged-data-table.tsx` 의 `HEAD_CELL`·`BODY_CELL`, 창은 `features/order/history/components/list/list-dialog.tsx` 의 `ListDialog` 를 쓴다.
- 새 뮤테이션 훅은 `useX.permission` 을 선언하고, 부르는 버튼은 `canRun(useX)` 로 끈다.
- core 쿼리는 `select().from()` 꼴만, `any`·`as` 금지, 트랜잭션은 받은 `trx` 를 쓴다.
- 살색은 `#ffe7d4`, 입고예정 글자는 보라색 `#6b2fa0`. 알약 배지와 주황·노랑 글자 강조 금지.
- 테스트는 바뀐 파일만 `--maxWorkers=2`. 어드민은 `npm run test:admin-web -- --maxWorkers=2 <파일>`, core 는 `npx jest --maxWorkers=2 <파일>`.
- 통합 스펙을 돌리기 전에 접속 대상이 도커 `almondyoung-server-postgres-1` 인지 확인한다. 라이브 터널이면 돌리지 않는다.
- 커밋 메시지에 다른 회사 제품 이름과 Claude 공동저자를 넣지 않는다. 태스크마다 커밋한다.

## 진행 방식

- 작업 폴더는 이 워크트리 하나다. `node_modules` 가 없으므로 시작할 때 `feat+warehouse-shipper` 워크트리와 같은 방식(메인 체크아웃으로 가는 심볼릭 링크)으로 붙인다. 이 워크트리에서 배포하지 않는다.
- PR 다섯 개. 첫 PR 은 지금 브랜치, 다음부터는 앞 PR 이 머지된 뒤 `origin/feat/warehouse-shipper` 에서 `feat/admin-stock-status-<번호>` 를 새로 딴다. CI 통과 뒤 스쿼시 머지.
- 태스크마다 Codex 가 읽기 전용으로 리뷰하고, 지적을 반영한 뒤 다음 태스크로 간다.

| PR | 태스크 |
|---|---|
| 1 | 1, 2 |
| 2 | 3, 4, 5 |
| 3 | 6, 7 |
| 4 | 8, 9 |
| 5 | 10, 11 |

## Review Focus

- 조정 창을 연 사이 주문이 나가 재고가 바뀐 경우: 덮어쓰지 않고 `STOCK_QUANTITY_CHANGED` 를 재고가 바뀌었다는 안내로 보여 준다 (Task 6).
- 여러 옵션을 저장하다 두 번째에서 실패한 경우: 다시 눌러도 첫 번째가 두 번 반영되지 않는다 (Task 6).
- 엑셀을 받는 중 한 쪽이 실패한 경우: 일부만 든 파일을 내려 주지 않는다 (Task 5).
- 옵션 검색으로 형제 옵션이 가려진 채 상품 삭제를 누른 경우: 확인 창에 가려진 옵션까지 센 수가 나온다 (Task 9).
- 예전 링크 `?queue=shortage` 나 엉뚱한 쿼리 값으로 들어온 경우: 모르는 값만 버리고 목록이 열린다 (Task 3).

---

### Task 1: core — 판매단가·원가·등록일·공급처와 원가 보기 권한

**Files:**
- Modify: `libs/authorization/src/permissions/permission-catalog.ts`
- Modify: `apps/core/src/modules/inventory/stock-projection/dto/stock-summary-by-group.dto.ts`, `services/stock-projection.reader.ts`, `services/stock-projection.service.ts`, `services/group-stock-summaries.ts`, `controllers/stock-projection.controller.ts`
- Modify: `native/warehouse-app/src/stock/types.ts`, `native/warehouse-app/src/stock/StockListPage.tsx:954`
- Test: 같은 폴더의 `group-stock-summaries.spec.ts`, `stock-projection-by-group.integration.spec.ts`, `controllers/stock-projection-by-group.controller.spec.ts`, `native/warehouse-app/src/stock/StockListPage.test.tsx`

**Interfaces — Produces:**
- 권한 키 `inventory.cost.read`, 이름 `원가 조회`, `grant: ADMIN_LOGISTICS_MANAGER`, `requires: ['inventory.stock.read']`
- `StockSummaryGroupDto` 에 `registeredAt: string`, `supplierName: string | null`
- `StockSummaryGroupSkuDto` 에 `unitPrice: number | null`, `unitCost: number | null`
- `StockSummaryCountsDto.totalCostAmount: number | null`
- `listStockSummariesByGroup(query, options: { includeCost: boolean }, tx?)` (service·reader 동일)

- [ ] **Step 1: 실패하는 테스트**
  - 단위: 옵션 A(등록 2026-03-02)·B(2026-03-01) 그룹의 `registeredAt` 이 3월 1일이다. 원가 맵에 없는 SKU 는 `unitCost: null`.
  - 통합 `unitPrice`: 낱개 연결 → `base_price`; SKU 두 개짜리 세트 → null; 연결 수량 2 → null; 낱개 상품 둘 → 먼저 만든 상품 값; 활성 버전 없음 → null.
  - 통합 원가: `includeCost: true` 에서 모든 쪽의 `Σ onHandQuantity × (unitCost ?? 0)` 이 `totalCostAmount` 와 같다. `includeCost: false` 에서 모든 `unitCost` 와 `totalCostAmount` 가 null 이고 `totalQuantity` 와 `unitPrice` 는 그대로다.
  - 컨트롤러: `checkpoints.check` 가 false 면 service 를 `{ includeCost: false }` 로 부른다. true 면 `{ includeCost: true }`. 라우트 문은 여전히 `['inventory.stock.read']`.
  - 물류앱: `totalCostAmount: null` 이면 `재고금액합계` 글자가 없고, 숫자면 있다.
- [ ] **Step 2:** `npx jest --maxWorkers=2 group-stock-summaries stock-projection-by-group.controller` → FAIL, 통합은 `npm run test:core:integration:local` 로 해당 파일만 → FAIL
- [ ] **Step 3: 구현.** 단가와 공급처는 이미지·바코드처럼 `pageSkuIds` 로 따로 읽는다. 낱개 연결은 그 `product_matching_id` 의 링크가 이 SKU 하나뿐이고 `quantity = 1` 인 것이다. 원가는 기존 `skuCosts` CTE 식을 함수로 떼어 줄과 합계가 같이 쓴다. `includeCost` 가 false 면 원가 쿼리를 돌리지 않는다. 컨트롤러는 `checkpoints.check('stock_summary.cost_read', { roles: user?.roles ?? [] }, ['inventory.cost.read'])`. 이 컨트롤러를 만드는 기존 스펙에는 `PermissionCheckpoints` provider 를 더한다.
- [ ] **Step 4:** 같은 명령 → PASS. `npx jest --maxWorkers=2 libs/authorization/src/permissions route-classification` → PASS. 물류앱 폴더에서 `npx vitest run --maxWorkers=2 src/stock/StockListPage.test.tsx && npx tsc -b` → PASS
- [ ] **Step 5:** 커밋 `[core·warehouse-app] 재고 현황에 판매단가·원가를 싣고 원가는 권한이 있을 때만 보낸다`

### Task 2: core — 입고예정일·입고예정수량

**Files:**
- Create: `apps/core/src/modules/inventory/stock-projection/services/incoming-stock.ts`, `incoming-stock.spec.ts`
- Modify: `dto/stock-summary-by-group.dto.ts`, `services/stock-projection.reader.ts`, `services/group-stock-summaries.ts`
- Test: `stock-projection-by-group.integration.spec.ts`

**Interfaces — Produces:**
- `StockSummaryGroupSkuDto` 에 `incomingDate: string | null`, `incomingApproximate: boolean`, `incomingQuantity: number`
- `incomingOf(input: { manual: Array<{ date: string; approximate: boolean }>; arrivals: Array<{ date: string | null; quantity: number; approximate: boolean }>; today: string }): { incomingDate: string | null; incomingApproximate: boolean; incomingQuantity: number }`

- [ ] **Step 1: 실패하는 단위 테스트** (`today = '2026-12-21'`)
  - 손 날짜 `2026-12-30` + 발주 `2026-12-24` 500개 → `2026-12-30`, 500
  - 손 날짜 `2026-12-20`(지남) + 발주 `2026-12-24` 500개 → `2026-12-24`, 500
  - 발주 `2026-12-20` 300개만 → null, 300
  - 날짜 없는 발주 100개 + 선적 `2026-12-28` 200개 → `2026-12-28`, approximate true, 300
  - 같은 날 국내 발주와 선적 → approximate true
  - 아무것도 없음 → null, false, 0
- [ ] **Step 2: 실패하는 통합 테스트**
  - 재고가 5개 남은 옵션도 `incomingDate` 가 나온다.
  - 중국 창고로 오는 발주는 부천 줄의 수량·날짜에 들어가지 않는다.
  - 부천으로 오는 선적의 남은 수량이 들어간다.
  - 일부 받은 발주(500 중 200)는 300 으로 센다.
  - `restockFrom=restockTo=2026-12-24` 가 발주 예정일만 있는 상품을 찾고, 다른 창고로 오는 같은 날짜 발주는 찾지 않는다. 손 날짜로 찾던 기존 테스트는 그대로 통과한다.
- [ ] **Step 3:** `npx jest --maxWorkers=2 incoming-stock` 과 통합 파일 → FAIL
- [ ] **Step 4: 구현.** 수량·조건은 `outstandingQtySql`·`outstandingLineWhere`, `outstandingShipmentQtySql`·`outstandingShipmentLineWhere` 를 불러 쓴다. 해외 발주(`po.type = 'foreign'`)와 선적은 approximate. 오늘은 `restockToday()`. 키는 `(skuId, warehouseId)`. 필터는 `locationMatch` 처럼 `(skuId, warehouseId)` 짝으로 건다.
- [ ] **Step 5:** 같은 명령 → PASS, `npm run type-check` → 0
- [ ] **Step 6:** 커밋 `[core] 재고 현황에 입고예정일과 입고예정수량을 싣는다`

### Task 3: admin-web — 타입·API·URL 상태

**Files:**
- Modify: `apps/admin-web/src/lib/types/dto/inventory.ts`, `lib/api/domains/inventory/stocks.client.ts`, `lib/services/inventory/{queries,query-keys}.ts`
- Create: `apps/admin-web/src/features/inventory/status/utils/stock-query.ts`, `stock-query.spec.ts`

**Interfaces — Produces:**
- `StockSummaryByGroupQuery` 에 `searchBy, search2, searchBy2, optionSearch, optionSearch2, saleStatus, soldOut, registeredFrom, registeredTo, restockFrom, restockTo, sort, optionSort`. 값은 core DTO 와 같다. 응답 타입에는 Task 1·2 필드와 이미 있는 `variantIds`·`stockType`·`barcodes`·`totalQuantity`
- `useStockSummarySuppliers()` → `GET /inventory/stocks/summary/suppliers`
- `type StockListState = Omit<StockSummaryByGroupQuery, 'limit' | 'page' | 'queue'> & { queue: StockQueue[]; page: number }`
- `readStockState(params: URLSearchParams): StockListState`, `writeStockState(state: StockListState): URLSearchParams`, `toStockQuery(state: StockListState, limit: number): StockSummaryByGroupQuery`
- `STOCK_FILTERS`, `SEARCH_BY`, `PRODUCT_SORTS`, `OPTION_SORTS`: `{ value, label }[]`. 문구와 순서는 물류앱 `StockListPage.tsx:55-150`

- [ ] **Step 1: 실패하는 테스트** — 모든 값을 채운 상태를 write 뒤 read 하면 같다. 빈 값과 기본값(`searchBy: 'all'`, 1쪽)은 쿼리에 쓰지 않는다. `queue=shortage,below_safety_stock` → `['below_safety_stock']`. `page=abc`·`page=0` → 1. 모르는 `sort` → undefined. 검색어 양끝 공백은 지운다. 창고 없는 상태의 `toStockQuery` 에도 `limit` 이 들어간다.
- [ ] **Step 2:** `npm run test:admin-web -- --maxWorkers=2 stock-query` → FAIL
- [ ] **Step 3:** 구현. 기존 URL 키 `queue`·`warehouseId`·`supplierId`·`q`·`page` 는 이름을 유지한다.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `[admin-web] 재고 현황 검색 조건을 주소에 담는다`

### Task 4: admin-web — 검색 상자·툴바·표

**Files:**
- Create: `features/inventory/status/components/filter-box/index.tsx`, `components/toolbar/index.tsx`, `utils/selection.ts`, `utils/stock-row.ts`
- Rewrite: `components/table/index.tsx`, `template/index.tsx`
- Test: `utils/selection.spec.ts`, `utils/stock-row.spec.ts`, `template/index.render.spec.tsx`

**Interfaces:**
- Consumes: Task 3
- Produces:
  - `FilterBox({ state, onApply(next: StockListState) })`
  - `StockToolbar({ total, pickedCount, state, onApply, children })` — `children` 자리에 설정 메뉴·엑셀·인쇄 버튼
  - `StockTable({ groups, picked, onPick, showCost, actions })`, `picked: Set<string>`(skuId)
  - `StockRowActions = { adjust(g); io(g, mode: 'in' | 'out'); link(g); edit(g, s); history(g, s, at?: 'unshipped') }`
  - `pickedTargets(groups, picked)`, `pickedGroups(groups, picked)`, `targetName({ group, sku })` — 물류앱 `batch.ts` 와 같은 동작
  - `incomingText(sku): string | null`, `stockAmount(sku): number | null`

- [ ] **Step 1: 실패하는 단위 테스트** — `incomingText`: 날짜+수량 → `입고예정 2026-12-28 · 3,000개`; 대략 → `입고예정 약 2026-12-28 · 3,000개`; 수량만 → `입고예정 날짜 미정 · 300개`; 날짜만 → `입고예정 2026-12-28`; 없음 → null. `stockAmount`: 1500 × 320 → 480000, 원가 null → null.
- [ ] **Step 2: 실패하는 렌더 테스트** (API 는 목)
  - 창고가 주소에 없으면 저장된 창고, 그것도 없으면 `isSellable` 인 첫 창고로 부른다. 창고 선택에 `전체` 가 없다.
  - 검색어를 치는 동안은 부르지 않고 [검색]·Enter 에서 부른다. 표기 방식은 누르면 바로 부르고 3쪽에 있었으면 1쪽으로 간다. [초기화] 는 창고만 남긴다.
  - 상품 체크 → 옵션 전부 선택, 옵션 하나를 빼면 상품 체크가 풀린다. 쪽을 넘기면 선택이 빈다.
  - `belowSafetyStock` 옵션 줄만 배경이 `#ffe7d4` 이고 합쳐진 상품 칸은 칠하지 않는다.
  - `totalCostAmount: null` 이면 `원가`·`재고금액`·`합계금액` 이 없다. 숫자면 있고, 원가 없는 옵션은 `-`.
  - 미발송 0 이면 `미발송` 줄이 없다. 숫자 카드 4개가 없다.
  - 검색조건저장: 이름을 넣어 저장하고 다시 고르면 조건이 돌아오며 창고는 바뀌지 않는다. localStorage 가 막혀도 화면이 열린다.
- [ ] **Step 3:** FAIL 확인
- [ ] **Step 4: 구현.** 칸 구성과 순서는 스펙의 표 절. 표는 `rowSpan` 으로 상품 칸을 합치고 `HEAD_CELL`·`BODY_CELL` 을 쓴다. `MergedDataTable` 은 두 단계 체크박스와 옵션 칸만 칠하기를 받쳐 주지 못해 쓰지 않는다. 저장 키는 `inventory-status:savedSearches`. 창고 키 `inventory-status:warehouseId` 는 그대로. 조정과 내역은 이 태스크에서 기존 `adjust-group-dialog`·`stock-history-drawer`·`unshipped-orders-drawer` 를 연결하고, 아직 없는 동작의 버튼은 그리지 않는다.
- [ ] **Step 5:** PASS, `npm run type-check` → 0, `screen-access.gate`·`mutation-guard.gate`·`pii-screens.gate` 스펙 PASS
- [ ] **Step 6:** 커밋 `[admin-web] 재고 현황 검색 상자와 상품·옵션 표를 새로 짠다`

### Task 5: admin-web — 엑셀 다운로드·바코드 인쇄

**Files:**
- Create: `features/inventory/status/utils/stock-export.ts`, `stock-export.spec.ts`, `components/toolbar/export-menu.tsx`, `export-menu.render.spec.tsx`
- Modify: `template/index.tsx`

**Interfaces — Produces:**
- `fetchAllStockGroups(query, fetchPage: (q: StockSummaryByGroupQuery) => Promise<StockSummaryByGroupResponseDto>, onProgress: (percent: number) => void): Promise<{ groups: StockSummaryGroupDto[]; showCost: boolean }>`
- `stockSheetRows(targets: Array<{ group; sku }>, showCost: boolean): Array<Record<string, string | number | null>>`
- `saveStockWorkbook(rows, date: string): void` — 파일 이름 `재고현황_<date>.xlsx`

- [ ] **Step 1: 실패하는 테스트** — 상품 250개면 `limit=100` 으로 3번 부르고 옵션 전부가 순서대로 나온다. 두 번째 쪽이 실패하면 reject 되고 `saveStockWorkbook` 을 부르지 않는다. 받는 사이 목록이 밀려 같은 옵션이 두 쪽에 나오면 한 줄만 남긴다. 줄의 칸 이름과 순서는 스펙의 엑셀 절과 같다. `showCost: false` 면 `원가`·`재고금액` 키가 없다. 바코드 `0880123` 이 글자 셀로 남는다. 바코드 둘은 `, ` 로 잇는다.
- [ ] **Step 2: 실패하는 렌더 테스트** — 메뉴 문구 `검색결과 전체 다운로드`·`선택항목 다운로드`. 고른 것이 없으면 선택항목이 꺼진다. 받는 중 버튼 글자 `엑셀 만드는 중 33%` 이고 꺼진다. [바코드 인쇄] 는 고른 것이 없으면 `먼저 인쇄할 상품을 선택해 주세요`, 있으면 `SkuLabelDialog` 에 `{ id, code, name, barcode: barcodes[0] ?? null }` 을 넘긴다.
- [ ] **Step 3:** FAIL → 구현 → PASS
- [ ] **Step 4:** 커밋 `[admin-web] 재고 현황을 엑셀로 받고 바코드 라벨을 찍는다`

### Task 6: admin-web — 재고조정·입고·출고 창

**Files:**
- Create: `features/inventory/status/utils/stock-write.ts`, `components/dialogs/adjust-dialog.tsx`, `components/dialogs/io-dialog.tsx`
- Modify: `lib/types/dto/inventory.ts`(`AdjustStockDto` 에 `expectedQuantity?: number`, `idempotencyKey?: string`), `lib/services/inventory/mutations.ts`(`useSetSafetyStock`), `template/index.tsx`
- Delete: `components/adjust-group-dialog/`
- Test: `utils/stock-write.spec.ts`, `components/dialogs/{adjust,io}-dialog.render.spec.tsx`

**Interfaces — Produces:**
- `class StockError extends Error`, `stockErrorText(err: unknown): string`, `scannedIntoQty(v: string): boolean`, `SCANNED_INTO_QTY`
- `pickAdjustLocation(details, systemDefaultId): { locationId: string } | { error: string }`, `useRetryKeys()` — 물류앱 `api.ts:32-47,105-125` 와 같은 동작
- `ADJUST_REASONS = ['실사 조정', '파손', '분실', '반환', '기타']`, `adjustReasonText(reason: string, memo: string): string`
- `useSetSafetyStock()` — 입력 `{ skuId, skuCode, safetyStock }`, 기존 규칙 행을 읽어 나머지 값을 유지, `permission = ['inventory.master.write']`
- `AdjustDialog({ group, warehouse, onClose, onDone(message: string) })`, `IoDialog({ group, mode, warehouse, showCost, onClose, onDone })`

- [ ] **Step 1: 실패하는 단위 테스트** — `adjustReasonText('파손', '뚜껑 깨짐')` → `재고조정 · 파손 · 뚜껑 깨짐`, 메모 빈칸 → `재고조정 · 파손`. `pickAdjustLocation`: 한 곳 → 그곳, 두 곳 → `위치가 여러 곳이라 여기서 바꿀 수 없어요`, 없음 → 기본존.
- [ ] **Step 2: 실패하는 조정 창 테스트**
  - 6 → 4, 사유 파손 → body `delta: -2`, `expectedQuantity: 6`, `reason: '재고조정 · 파손'`, `idempotencyKey` 있음.
  - 현재재고를 바꾸고 사유를 안 고르면 요청 0건, `사유를 골라 주세요`. 안정재고만 바꾸면 사유 없이 저장된다.
  - 안정재고 저장이 기존 `mode: 'excluded'`, `memo` 를 그대로 돌려보낸다.
  - 바꾼 것이 없으면 요청 0건으로 닫힌다. `12345678` 은 요청 0건, `SCANNED_INTO_QTY`.
  - 옵션 둘 중 둘째가 실패한 뒤 다시 누르면 첫째는 다시 부르지 않고 둘째는 같은 키를 쓴다.
  - 409 `STOCK_QUANTITY_CHANGED` → `그 사이 재고가 바뀌었어요. 창을 닫고 다시 열어 주세요`.
  - 재고조정·입고·출고 창의 작업메모 칸 placeholder 는 `(선택)`.
  - 조정 권한만 있으면 안정재고 칸이, 기준정보 권한만 있으면 현재재고 칸이 꺼진다.
- [ ] **Step 3: 실패하는 입출고 창 테스트** — 입고 body 는 `{ warehouseId, items: [{ skuId, quantity }] }`. 출고 3 → 조정 `delta: -3`, `reason: '출고'`, 메모가 있으면 `출고 · 메모`. 재고 5 에 출고 6 → 요청 0건, `<옵션> 재고가 5개뿐이에요`. 바코드 탭에서 없는 바코드 → `등록되지 않은 바코드예요 <번호>`. `showCost: false` 면 원가 칸이 없다. 차수·작업처리여부·인쇄대기 칸이 없다.
- [ ] **Step 4:** FAIL → 구현 → PASS. 조정 직전 `GET .../sku/:id/warehouse/:wid` 를 새로 읽어 위치를 고르고, `expectedQuantity` 는 창에 보이던 수량이 아니라 그 위치의 ON_HAND 수량이다. 단, 창에 보이던 재고와 새로 읽은 합계가 다르면 부르지 않고 409 와 같은 문구를 보인다. 저장 뒤 `inventoryQueryKeys.stocks` 와 by-group 키를 무효화한다.
- [ ] **Step 5:** `mutation-guard.gate` PASS, 커밋 `[admin-web] 재고 현황에서 재고를 조정하고 입출고한다`

### Task 7: admin-web — 재고연동·옵션 수정·옵션 내역 창

**Files:**
- Create: `components/dialogs/{stock-link,sku-edit,option-history,batch-result}-dialog.tsx`, `utils/batch.ts`
- Modify: `template/index.tsx`, `components/table/index.tsx`
- Delete: `components/stock-history-drawer/`, `components/unshipped-orders-drawer/`
- Test: `utils/batch.spec.ts`, 각 창 `*.render.spec.tsx`

**Interfaces — Produces:**
- `runEach<T>(items: T[], nameOf: (t: T) => string, run: (t: T) => Promise<'done' | { skip: string }>): Promise<BatchResult>`, `BatchResult = { done: number; failed: BatchNote[]; skipped: BatchNote[] }`, `BatchNote = { name: string; reason: string }`
- `BatchResultDialog({ title, doneText, result, onClose })`
- `useStockLinkBatch()` → `run(targets, stockType: 'physical' | 'infinite'): Promise<BatchResult>`
- `StockLinkDialog({ group, ... })`, `SkuEditDialog({ sku, ... })`, `OptionHistoryDialog({ group, sku, warehouse, showCost, at, onEdit, onClose })`

- [ ] **Step 1: 실패하는 테스트**
  - 연동: 옵션이 모두 `infinite` 면 미사용이 골라져 있고, 섞여 있으면 아무것도 안 골라져 [저장] 이 꺼진다. 사용 → 옵션마다 `{ stockType: 'physical' }`. `drop_shipped`·`consignment` 는 부르지 않고 `직배송·위탁 옵션은 바꾸지 않았어요`. 하나가 실패해도 나머지를 끝까지 한다.
  - 수정: 창을 열 때 SKU 를 다시 읽는다. 이름이 그대로면 부르지 않는다. 바코드 추가·삭제가 각 API 를 부르고 창의 목록이 갱신된다.
  - 내역: 미발송 표에 `진행` 칸이 있고 `송장번호` 칸이 없다. `not_boxed` → `상자 생성 전`. 최신 기록이 위이고 당시재고가 거꾸로 이어진다(현재 10, 마지막 +3 → 10, 그 앞 줄 7). `at="unshipped"` 면 미발송 제목으로 스크롤한다. `showCost: false` 면 원가 줄이 없다. [옵션 수정] 이 수정 창을 연다.
- [ ] **Step 2:** FAIL → 구현 → PASS. 기록 취소 버튼은 내역 창에 두지 않는다.
- [ ] **Step 3:** 게이트 스펙 셋과 `npm run type-check` → PASS
- [ ] **Step 4:** 커밋 `[admin-web] 재고 현황에서 재고연동과 옵션 정보를 고치고 내역을 본다`

### Task 8: admin-web — 입고예정일·위치변경·재고연동 일괄 설정

**Files:**
- Create: `components/toolbar/bulk-menus.tsx`, `components/dialogs/{restock,move}-dialog.tsx`, `utils/move-plan.ts`, `utils/group-members.ts`
- Modify: `template/index.tsx`
- Test: `utils/move-plan.spec.ts`, `bulk-menus.render.spec.tsx`, 두 창의 `*.render.spec.tsx`

**Interfaces:**
- Consumes: Task 4 `pickedTargets`·`pickedGroups`·`targetName`, Task 7 `runEach`·`BatchResultDialog`·`useStockLinkBatch`
- Produces: `sourcesOf(details)`, `planMoves(items, toLocationId)` — 물류앱 `movePlan.ts` 와 같은 동작·문구. `useLoadGroupOptions(): (groups: StockSummaryGroupDto[]) => Promise<Array<{ group; options: Array<{ skuId: string; skuName: string }> }>>` — 그룹이 있으면 `/members`, 없으면 그 SKU 하나

- [ ] **Step 1: 실패하는 테스트**
  - 메뉴 항목이 정확히 상품 `입고예정일 설정·상품위치변경·상품 삭제`, 옵션 `옵션위치수정·재고연동사용·재고연동미사용·옵션삭제`. 삭제 둘은 Task 9 까지 그리지 않는다. 고른 것이 없으면 `선택한 항목이 없어요`. 목록이 에러 상태면 메뉴가 꺼진다. 권한이 없는 항목만 꺼진다.
  - 입고예정일: 두 옵션이 같은 variant 를 가리키면 한 번만 부른다. body 는 `{ restockDate: '2026-12-30', restockApproximate: true }`, 지우기는 `{ restockDate: null, restockApproximate: false }`. `variantIds: []` → `쇼핑몰 상품에 연결 안 된 옵션이에요`.
  - 위치변경: 없는 선반 코드 → 요청 0건, `없는 위치예요`. 선반 둘에 있으면 줄이 둘이고 고른 수량만 보낸다. 현재보다 많으면 `현재 수량보다 많이 옮길 수 없어요`. 옵션 셋을 옮겨도 `POST /movement/move` 는 한 번, 줄마다 `rememberAsUsual: true`. 상품위치변경은 화면에 가려진 형제 옵션까지 옮긴다.
- [ ] **Step 2:** FAIL → 구현 → PASS. 선반은 그 창고의 로케이션에서 코드가 정확히 같은 것만 인정한다. 어드민 `MoveBatchLineDto` 에 `rememberAsUsual?: boolean` 을 더한다.
- [ ] **Step 3:** 커밋 `[admin-web] 고른 상품의 입고예정일·위치·재고연동을 한 번에 바꾼다`

### Task 9: admin-web — 상품 삭제·옵션삭제

**Files:**
- Create: `components/dialogs/delete-dialog.tsx`, `utils/delete-reason.ts`
- Modify: `components/toolbar/bulk-menus.tsx`, `lib/api/domains/inventory/sku-groups.client.ts`, `lib/services/inventory/mutations.ts`
- Test: `utils/delete-reason.spec.ts`, `delete-dialog.render.spec.tsx`

**Interfaces:**
- Consumes: Task 7 `runEach`, Task 8 `useLoadGroupOptions`
- Produces: `deleteReason(err: unknown): string`, `skuGroupsClient.deleteEmptySkuGroup(id)` → `?requireEmpty=true`, `useDeleteEmptySkuGroup()` (`permission = ['inventory.master.write']`). 기존 `deleteSkuGroup` 은 SKU 그룹 관리 화면이 쓰므로 바꾸지 않는다

- [ ] **Step 1: 실패하는 테스트**
  - 옵션 2개 → `옵션 2개를 지울까요?`, 확인 전에는 요청 0건.
  - 옵션 3개짜리 상품에서 하나만 보이는 상태로 상품 삭제 → `상품 1개(옵션 3개)를 지울까요?` 이고 셋을 지운 뒤 그룹을 지운다.
  - 하나가 재고 때문에 409 → 그룹은 지우지 않고 결과에 `재고가 남아 있어요`. 그룹 409 `SKU_GROUP_NOT_EMPTY` → `옵션이 남아 있어 상품을 지우지 않았어요`. `groupId` null 이면 그룹 요청 0건.
  - 형제 옵션을 읽지 못하면 확인 창을 띄우지 않고 오류를 보인다.
- [ ] **Step 2:** FAIL → 구현 → PASS. 문구 대응은 물류앱 `api.ts:302-317`.
- [ ] **Step 3:** 게이트 스펙 PASS, 커밋 `[admin-web] 재고 현황에서 상품과 옵션을 지운다`

### Task 10: admin-web — 입출고 목록

**Files:**
- Create: `apps/admin-web/src/app/(admin)/inventory/status/events/page.tsx`, `features/inventory/status/components/events/index.tsx`, `utils/event-row.ts`
- Modify: `lib/auth/screen-access.ts`, `lib/api/domains/inventory/stocks.client.ts`, `lib/services/inventory/{queries,query-keys}.ts`, `lib/types/dto/inventory.ts`, `template/index.tsx`(`입출고 목록` 버튼)
- Test: `utils/event-row.spec.ts`, `components/events/index.render.spec.tsx`

**Interfaces:**
- Consumes: Task 7 `runEach`·`BatchResultDialog`, `useOperatorNames`(`features/order/fulfillments/detail/operation-operator`)
- Produces: `useStockEvents(query: StockEventsQuery)` → `GET /inventory/stocks/events`, `rangeError(from: string, to: string): string`, `transitionLabel(type): string`

- [ ] **Step 1: 실패하는 테스트**
  - 기간 기본값은 한국 날짜 오늘. 2026-12-31 → 2026-12-01 은 `시작일이 종료일보다 늦어요`, 93일은 `기간은 92일까지 볼 수 있어요`, 둘 다 요청 0건.
  - 칸이 일자·구분·상품명·옵션명·창고명·위치·작업구분·수량·작업자·메모 순서이고 `입력구분` 이 없다. 이름을 모르는 작업자는 `-`.
  - 취소된 줄과 반대 기록 줄은 체크가 꺼져 있다. 두 건 취소 → 확인 창 `2건을 취소할까요? 반대 기록이 남아요` → DELETE 두 번. 409 `STOCK_EVENT_ALREADY_REVERSED` → `이미 취소된 기록이에요`, 409 `SHIPMENT_DISPATCH_REVERSAL_REQUIRES_RECALL` → `송장 발송으로 나간 기록은 여기서 취소할 수 없어요`.
  - 조정 권한이 없으면 [선택 취소] 가 꺼진다. 창고는 주소의 `warehouseId`, 없으면 재고 현황과 같은 기본값.
- [ ] **Step 2:** FAIL → 구현 → PASS. `RouteGuard screen="/inventory/status/events"`, 권한 `inventory.stock.read`. 왼쪽 메뉴에는 더하지 않고 `재고 현황` 이 켜진 상태인지 확인한다.
- [ ] **Step 3:** 게이트 스펙 셋 PASS, 커밋 `[admin-web] 재고 현황에 입출고 목록을 둔다`

### Task 11: 화면 확인

- [ ] **Step 1:** `npm run type-check` → 0, 바뀐 스펙 전부 PASS
- [ ] **Step 2:** 로컬 core 와 어드민(빌드 모드)을 띄우고 시안과 나란히 본다: 목록, 살색 줄, 창 여섯 개, 설정 메뉴, 엑셀 파일 열기, 입출고 목록. 쓰기는 로컬 DB 에서만 한다.
- [ ] **Step 3:** 관리자·물류 작업자 두 역할로 들어가 원가 칸이 보이고 사라지는지, 응답 본문에도 원가가 없는지 본다.
- [ ] **Step 4:** 다른 곳은 고치고, 화면 캡처를 마지막 PR 본문에 넣는다.

## 배포

마이그레이션 없음. core → admin-web 순서. 물류앱은 다음 정기 배포에 싣는다. 배포는 따로 승인받는다.
