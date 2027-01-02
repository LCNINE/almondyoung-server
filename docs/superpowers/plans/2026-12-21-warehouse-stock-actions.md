# 물류앱 재고관리 꺼진 기능 살리기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 재고관리 화면의 위치변경·삭제·입고예정일·재고연동·엑셀·옵션 수정·입출고 목록을 동작시킨다.

**Architecture:** core 는 by-group 옵션 줄에 필드 셋(`variantIds`·`stockType`·`barcodes`)과 위치 칸 규칙을 더하고, 입출고 목록용 읽기 API(`GET /inventory/stocks/events`) 하나를 새로 둔다. 나머지 쓰기는 앱이 기존 API 를 하나씩 부르고, 공용 일괄 실행기(`runEach`)와 결과 창(`BatchResultDialog`)으로 결과를 보여 준다.

**Tech Stack:** NestJS + Drizzle(core), React 19 + TanStack Query + vitest(물류앱), Tauri 2 플러그인 dialog·fs.

**Spec:** `docs/superpowers/specs/2026-12-21-warehouse-stock-actions-design.md`

## Global Constraints

- 작업 위치: 워크트리 `.claude/worktrees/feat+warehouse-stock-actions`, 브랜치 `feat/warehouse-stock-actions`. 커밋 직전 `git branch --show-current` 로 브랜치를 확인한다.
- 같은 값을 쓰는 서버 경로를 새로 만들지 않는다. 새 서버 라우트는 Task 2 의 `GET /inventory/stocks/events` 하나뿐이다.
- 서버의 SKU 삭제 거절 규칙은 바꾸지 않는다.
- 화면 문구는 스펙 문구 그대로. 특수 인용부호(« » 「 」 『 』) 금지. 설명 주석 금지(번역·로직 흐름 한 줄만), 주석에 이슈 번호 금지.
- 논리 단위 사이 빈 줄, `return` 앞 빈 줄, 한 줄 for-if 금지.
- 셀렉터는 `core/design/Select` 만 쓴다(기본 `<select>` 금지, 가드 테스트가 있다).
- 앱 테스트: `cd native/warehouse-app && npx vitest run --maxWorkers=2 <바뀐 테스트 파일>`, 끝에 `npx tsc -b`.
- core 테스트: `npx jest --maxWorkers=2 <바뀐 스펙>`, 끝에 `npm run type-check`. DB 통합 스펙은 `describeIfDb` 가드를 따른다.
- Inventory 쿼리 규칙: `db.query.*`·`with` 금지, `trx.select().from().innerJoin().where().orderBy()`, `any`/`as` 금지.
- 커밋 메시지 형식 `[core] …` / `[warehouse-app] …`, 한국어. 공동저자 줄을 달지 않는다. 다른 회사 제품 이름을 쓰지 않는다.

## Review Focus

- 고른 옵션이 지금 쪽에 없는 경우(쪽을 넘긴 뒤): `picked` 는 쪽을 넘기면 지금 쪽 데이터로만 풀린다. 처리 대상은 지금 쪽에 보이는 옵션뿐이어야 하고, 보이지 않는 id 로 서버를 부르면 안 된다 → Task 3 테스트.
- 같은 판매 옵션에 연결된 옵션 둘을 함께 골라 입고예정일 저장: PUT 이 판매 옵션당 한 번만 나가야 한다 → Task 5 테스트.
- 위치변경에서 새 선반이 출발 선반과 같은 줄: 그 줄만 빼고(`이미 그 위치에 있어요`) 나머지는 옮긴다. 서버의 동일 로케이션 400 에 걸리면 안 된다 → Task 6 테스트.
- 엑셀 전체 다운로드 중 한 쪽이 실패: 파일을 쓰지 않고 오류를 보인다(반쪽 파일 금지) → Task 8 테스트.
- 입출고 목록에서 이미 취소된 줄·반대 기록 줄: 체크칸이 꺼져 있어 cancel 을 부르지 않는다 → Task 9 테스트.

---

### Task 1: [core] by-group 옵션 줄 필드 추가와 위치 칸 규칙

**Files:**
- Modify: `apps/core/src/modules/inventory/stock-projection/dto/stock-summary-by-group.dto.ts` (`StockSummaryGroupSkuDto`)
- Modify: `apps/core/src/modules/inventory/stock-projection/services/stock-projection.reader.ts` (by-group 조회 ~L200-460, `keywordMatch` ~L600)
- Modify: `apps/core/src/modules/inventory/stock-projection/services/group-stock-summaries.ts`
- Test: `apps/core/src/modules/inventory/stock-projection/services/stock-projection-by-group.integration.spec.ts`

**Interfaces:**
- Produces: `StockSummaryGroupSkuDto` 에 `variantIds: string[]`, `stockType: 'physical' | 'infinite' | 'drop_shipped' | 'consignment'`, `barcodes: string[]` (대표 먼저, 그다음 바코드 오름차순). `shelfPosition` 의 뜻이 바뀐다: 그 창고의 ON_HAND·qty>0·`locationType='standard'` 로케이션 코드 중 오름차순 첫 번째, 없으면 `sku_shelf_positions.position_code`, 둘 다 없으면 null.

- [ ] **Step 1: 실패하는 통합 테스트** (기존 스펙의 시드 헬퍼 재사용)
  - SKU 하나를 판매 옵션 둘에 연결 → 응답 sku 의 `variantIds` 가 그 둘(순서 무관), 연결 없는 SKU 는 `[]`.
  - 바코드 `'B2'`(대표 아님), `'A1'`(대표 아님), `'Z9'`(대표) → `barcodes` 가 `['Z9','A1','B2']`.
  - `stockType` 이 SKU 값 그대로.
  - 이름표 `'OLD-1'` + 선반 `'C-02'`·`'C-01'` 에 ON_HAND 재고 → `shelfPosition === 'C-01'`. 선반 재고를 0 으로 만들면 `'OLD-1'`.
  - `searchBy=location&search=C-02` 로 위 SKU 가 나온다. 선반 재고가 있는 SKU 는 이름표 `'OLD-1'` 로는 안 나온다.
- [ ] **Step 2:** `npm run test:core:integration:local -- stock-projection-by-group` → 새 케이스 FAIL
- [ ] **Step 3: 구현**
  - 쪽의 skuId 를 다 모은 뒤 보조 쿼리 두 개로 채운다: 판매 옵션(`productVariantSkuLinks` ⨝ `productMatchings`, distinct), 바코드(`skuBarcodes`, `isPrimary desc, barcode asc`). `stockType` 은 `group_stock_rows` CTE 에 `skus.stockType` 한 칸.
  - 선반 코드는 `stockLedgers` ⨝ `locations` 서브쿼리 `min(code)` 를 CTE 에 두고 `coalesce(선반, 이름표)`. `keywordMatch` 의 location 분기는 `sku-field-capture.reader.ts` 의 위치 검색과 같은 규칙(선반 코드 아무거나 또는 선반 재고 없을 때 이름표).
- [ ] **Step 4:** 같은 명령 PASS, `npx jest --maxWorkers=2 apps/core/src/modules/inventory/stock-projection`, `npm run type-check` → 0
- [ ] **Step 5:** 커밋 `[core] 재고 목록 옵션 줄에 판매 옵션·재고 유형·바코드를 싣고 위치는 실제 선반 기준으로 보인다`

### Task 2: [core] 입출고 목록 API `GET /inventory/stocks/events`

**Files:**
- Create: `apps/core/src/modules/inventory/stock-projection/dto/stock-event-list.dto.ts`
- Create: `apps/core/src/modules/inventory/stock-projection/services/stock-event-list.ts` (순수 함수)
- Modify: `apps/core/src/modules/inventory/stock-projection/services/stock-projection.reader.ts` (`listWarehouseEvents`)
- Modify: `apps/core/src/modules/inventory/stock-projection/services/stock-projection.service.ts`
- Modify: `apps/core/src/modules/inventory/stock-projection/controllers/stock-projection.controller.ts` (`/stocks/history` 바로 아래)
- Test: `apps/core/src/modules/inventory/stock-projection/services/stock-event-list.spec.ts`, `apps/core/src/modules/inventory/stock-projection/dto/stock-event-list.dto.spec.ts`

**Interfaces:**
- Produces (HTTP): `GET /inventory/stocks/events?warehouseId&from&to&type&search&page&limit`, `@RequirePermission('inventory.stock.read')`. 응답 `{ data: StockEventListRowDto[]; total: number }`.
- `StockEventListQueryDto`: `warehouseId` UUID 필수, `from`·`to` `YYYY-MM-DD` 필수, `to - from ≤ 92일`(넘으면 400 `기간은 92일까지 볼 수 있어요`), `type?: 'in'|'out'|'adjust'|'move'`, `search?: string`, `page` 기본 1, `limit` 기본 20 최대 100.
- `StockEventListRowDto`: `{ id, occurredAt: string, type: 'in'|'out'|'adjust'|'move', transitionType, skuId, skuName, groupName: string|null, locationCode: string|null, quantity: number, reason: string|null, actorId: string|null, cancelled: boolean, isReversal: boolean }`.
- `stock-event-list.ts`: `eventTypeOf(t: TransitionType): StockEventListType | null` (`RECEIVE`→in, `SHIP`→out, `ADJUST_UP`·`ADJUST_DOWN`·`SCRAP`→adjust, `MOVE`→move, 나머지 null), `transitionsOf(type): TransitionType[]`, `signedQuantity(row: { transitionType; quantity; toWarehouseId; warehouseId }): number` (창고로 들어오면 +, 나가면 −, MOVE 는 +), `kstDayRange(from, to): { start: Date; end: Date }` (`fromZonedTime`, Asia/Seoul, end 는 to 다음 날 00:00 미포함).

- [ ] **Step 1: 실패하는 단위 테스트**
  - `eventTypeOf('ADJUST_DOWN') === 'adjust'`, `eventTypeOf('MARK_DEFECT') === null`.
  - `signedQuantity({ transitionType:'SHIP', quantity:3, toWarehouseId:null, warehouseId:'w' }) === -3`, `RECEIVE` 는 `+3`, `ADJUST_DOWN` 은 `-3`, `MOVE` 는 `+3`.
  - `kstDayRange('2026-12-21','2026-12-21')` → start `2026-12-20T15:00:00.000Z`, end `2026-12-21T15:00:00.000Z`.
  - DTO: `from` 2026-01-01·`to` 2026-04-30 → 검증 오류, `limit=101` → 오류, `type='scrap'` → 오류.
- [ ] **Step 2:** `npx jest --maxWorkers=2 apps/core/src/modules/inventory/stock-projection/services/stock-event-list.spec.ts apps/core/src/modules/inventory/stock-projection/dto/stock-event-list.dto.spec.ts` → FAIL
- [ ] **Step 3: 구현**
  - reader `listWarehouseEvents(query, tx?)`: `stockEvents` ⨝ `skus` ⟕ `skuGroups` ⟕ `stockJournals`(actorId) ⟕ `locations`(창고로 들어오면 `toLocationId`, 나가면 `fromLocationId`). 조건 `eventStatus='POSTED'`, `(fromWarehouseId = w or toWarehouseId = w)`, `occurredAt ∈ [start,end)`, `transitionType in transitionsOf(type)`(type 없으면 매핑되는 6종 전부), search 는 `skus.name ilike` 또는 `skuGroups.name ilike`. `orderBy(desc(occurredAt), desc(id))`, total 은 같은 조건 `count(*)`.
  - 컨트롤러는 위임만, service 는 2~3줄.
- [ ] **Step 4:** Step 2 명령 PASS, `npx jest --maxWorkers=2 scripts/security/route-classification.spec.ts` PASS, `npm run type-check` → 0
- [ ] **Step 5:** 커밋 `[core] 창고 전체 입출고 기록을 기간·구분·상품명으로 쪽 나눠 보는 API 를 둔다`

### Task 3: [warehouse-app] 일괄 실행기·결과 창 + 재고연동사용·미사용

**Files:**
- Create: `native/warehouse-app/src/stock/batch.ts`, `native/warehouse-app/src/stock/BatchResultDialog.tsx`
- Modify: `native/warehouse-app/src/stock/types.ts` (`StockSku` 에 `variantIds: string[]`, `stockType`, `barcodes: string[]`)
- Modify: `native/warehouse-app/src/stock/api.ts` (`useUpdateSku`)
- Modify: `native/warehouse-app/src/stock/StockListPage.tsx` (메뉴 `off(...)` 를 실제 항목으로, `pickedTargets`)
- Modify: `native/warehouse-app/src/stock/__fixtures__/renderStock.tsx` (`sku()` 기본값에 세 필드)
- Test: `native/warehouse-app/src/stock/batch.test.ts`, `native/warehouse-app/src/stock/StockActions.test.tsx`

**Interfaces:**
- `batch.ts`:
  - `interface BatchNote { name: string; reason: string }`
  - `interface BatchResult { done: number; failed: BatchNote[]; skipped: BatchNote[] }`
  - `type Outcome = 'done' | { skip: string }`
  - `runEach<T>(items: T[], nameOf: (t: T) => string, run: (t: T) => Promise<Outcome>): Promise<BatchResult>` — 순서대로 하나씩, throw 는 `failed` 에 `stockErrorText(err)` 로.
  - `pickedTargets(groups: StockGroup[], picked: Set<string>): Array<{ group: StockGroup; sku: StockSku }>` — 지금 쪽에 보이는 옵션만.
  - `pickedGroups(groups: StockGroup[], picked: Set<string>): StockGroup[]` — 고른 옵션이 하나라도 든 상품.
- `BatchResultDialog({ title: string; doneText: string; result: BatchResult; onClose(): void })` — 머리 `doneText`(예 `3개 바꿨어요`), 실패가 있으면 `N개는 못 했어요` 와 `옵션명 · 이유` 줄, 건너뛴 것도 같은 모양. 닫으면 목록 재조회(`['stock-groups']` 무효화는 각 mutation 의 onSuccess 가 아니라 일괄이 끝난 뒤 한 번).
- `useUpdateSku()` → mutation `{ skuId: string; body: { name?: string; stockType?: StockType } }` → `PUT /inventory/skus/:skuId`.
- 메뉴 항목 `run` 은 고른 옵션이 0 이면 없다(꺼진 상태 유지).

- [ ] **Step 1: 실패하는 테스트**
  - `runEach` 셋 중 둘째가 throw `new StockError('안 돼요')`, 셋째가 `{skip:'이미 그래요'}` → `{ done:1, failed:[{name:'b',reason:'안 돼요'}], skipped:[{name:'c',reason:'이미 그래요'}] }`.
  - 화면: 옵션 셋(physical, infinite, drop_shipped) 골라 [선택된 옵션 설정 > 재고연동미사용] → PUT 은 physical 옵션 하나에만 `{ stockType:'infinite' }`; 결과 창에 `1개 바꿨어요`, 건너뜀 `직배송·위탁 옵션은 바꾸지 않았어요`(drop_shipped), infinite 는 부르지도 결과에 넣지도 않는다.
  - [재고연동사용] 은 infinite → `{ stockType:'physical' }`.
  - 2쪽으로 넘긴 뒤(1쪽에서 고른 옵션은 화면에 없다) 메뉴 항목이 꺼져 있다.
- [ ] **Step 2:** `npx vitest run --maxWorkers=2 src/stock/batch.test.ts src/stock/StockActions.test.tsx` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** 같은 명령 + `src/stock/StockListPage.test.tsx` PASS, `npx tsc -b` → 0
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고 목록에서 고른 옵션의 재고연동을 켜고 끈다`

### Task 4: [warehouse-app] 상품 삭제·옵션삭제

**Files:**
- Modify: `native/warehouse-app/src/stock/api.ts` (`useDeleteSku`, `useDeleteSkuGroup`, `deleteReason`)
- Modify: `native/warehouse-app/src/stock/StockListPage.tsx`
- Test: `native/warehouse-app/src/stock/StockActions.test.tsx`

**Interfaces:**
- Consumes: Task 3 `runEach`, `pickedTargets`, `pickedGroups`, `BatchResultDialog`.
- `useDeleteSku()` → `DELETE /inventory/skus/:skuId`. `useDeleteSkuGroup()` → `DELETE /inventory/sku-groups/:groupId`.
- `deleteReason(err: unknown): string` — 메시지에 `active stock` → `재고가 남아 있어요`, `product matching` → `쇼핑몰 상품에 연결돼 있어요`, `reservation` → `주문 예약이 있어요`, 그 밖은 `stockErrorText(err)`.
- 확인 창 문구: 옵션삭제 `옵션 N개를 지울까요?`, 상품 삭제 `상품 N개(옵션 M개)를 지울까요?`. 버튼 [지우기]·[취소]. 결과 머리 `N개 지웠어요`.

- [ ] **Step 1: 실패하는 테스트**
  - 옵션 둘 골라 [옵션삭제] → 확인 창 `옵션 2개를 지울까요?` → [지우기] → DELETE 두 번. 둘째가 409 `Cannot delete SKU x: Used in 1 product matching(s)` → 결과 `1개 지웠어요`, `<옵션명> · 쇼핑몰 상품에 연결돼 있어요`.
  - [취소] → DELETE 0건.
  - 옵션 둘인 상품의 옵션 하나만 골라 [상품 삭제] → 그 상품의 옵션 둘 다 DELETE, 둘 다 성공하면 `DELETE /inventory/sku-groups/<groupId>` 한 번. 하나라도 실패하면 그룹 DELETE 없음. `groupId` null 이면 그룹 DELETE 없음.
- [ ] **Step 2:** FAIL 확인 (`npx vitest run --maxWorkers=2 src/stock/StockActions.test.tsx`)
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고 목록에서 고른 상품·옵션을 지우고 못 지운 이유를 보여 준다`

### Task 5: [warehouse-app] 입고예정일 설정

**Files:**
- Create: `native/warehouse-app/src/stock/RestockDialog.tsx`
- Modify: `native/warehouse-app/src/stock/api.ts` (`useSetRestockDate`)
- Modify: `native/warehouse-app/src/stock/StockListPage.tsx`
- Test: `native/warehouse-app/src/stock/RestockDialog.test.tsx`

**Interfaces:**
- Consumes: Task 1 `variantIds`, Task 3 `runEach`·`BatchResultDialog`.
- `useSetRestockDate()` → `{ variantId: string; restockDate: string | null; restockApproximate: boolean }` → `PUT /matchings/variants/:variantId/stock-policy` body `{ restockDate, restockApproximate }`.
- `RestockDialog({ targets: Array<{ group: StockGroup; sku: StockSku }>; onClose(): void; onDone(result: BatchResult): void })` — 날짜(`input type="date"`, 라벨 `입고예정일`), 체크 `대략적인 날짜`, 버튼 [저장]·[날짜 지우기]·[닫기]. [날짜 지우기] 는 `restockDate: null, restockApproximate: false`. 날짜 없이 [저장] 은 꺼져 있다.
- 일괄 단위는 판매 옵션(중복 제거). 결과 이름은 그 판매 옵션에 연결된 첫 옵션명. `variantIds` 가 빈 옵션은 건너뜀 `쇼핑몰 상품에 연결 안 된 옵션이에요`. 결과 머리 `N개 저장했어요`.

- [ ] **Step 1: 실패하는 테스트**
  - 옵션 A(`['v1','v2']`)·B(`['v2']`)·C(`[]`) → 날짜 `2027-01-15`, 대략 체크, [저장] → PUT 정확히 두 번(v1, v2), body `{ restockDate:'2027-01-15', restockApproximate:true }`; 건너뜀 `C옵션명 · 쇼핑몰 상품에 연결 안 된 옵션이에요`.
  - [날짜 지우기] → body `{ restockDate:null, restockApproximate:false }`.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현 (창 모양은 `AdjustDialog`·`StockWindow` 의 `FormRow` 를 따른다)
- [ ] **Step 4:** PASS + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고 목록에서 고른 옵션의 입고예정일을 넣고 지운다`

### Task 6: [warehouse-app] 상품위치변경·옵션위치수정

**Files:**
- Create: `native/warehouse-app/src/stock/MoveDialog.tsx`, `native/warehouse-app/src/stock/movePlan.ts`
- Modify: `native/warehouse-app/src/stock/StockListPage.tsx`
- Test: `native/warehouse-app/src/stock/movePlan.test.ts`, `native/warehouse-app/src/stock/MoveDialog.test.tsx`

**Interfaces:**
- Consumes: `findShelfByCode(api, warehouseId, code, null, { includeSystem: false })` (`src/domains/warehouse/findShelf.ts`), `GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId` 의 `details: StockDetailRow[]` (`src/domains/inventory/types.ts`), Task 3 `BatchResultDialog`.
- `movePlan.ts`:
  - `interface MoveSource { locationId: string; locationCode: string; quantity: number }`
  - `sourcesOf(details: StockDetailRow[]): MoveSource[]` — ON_HAND, quantity > 0, 같은 로케이션은 합친다, 코드 오름차순.
  - `interface MoveLine { skuId: string; fromLocationId: string; toLocationId: string; quantity: number }`
  - `planMoves(items: Array<{ name: string; skuId: string; sources: MoveSource[]; picks?: Record<string, number> }>, toLocationId: string): { lines: MoveLine[]; skipped: BatchNote[] }` — sources 없음 → `옮길 재고가 없어요`; 출발 = 도착인 source 는 빼고, 남는 게 없으면 `이미 그 위치에 있어요`; `picks` 가 있으면 그 수량(0 이면 그 줄 없음), 없으면 전량.
- `MoveDialog({ targets; warehouseId; onClose(); onDone(result: BatchResult) })` — 열 때 대상마다 창고 재고를 읽는다. 입력 `새 위치`(스캔 가능, Enter 로 확인), source 가 둘 이상인 옵션은 선반별 줄(`<코드> 현재 N개` + 옮길 수량 입력, 기본 전량). [변경하기] 한 번에 `POST /movement/move` 한 번: `{ warehouseId, idempotencyKey, lines: lines.map(l => ({ ...l, rememberAsUsual: true })) }`, idempotencyKey 는 창을 열 때 `crypto.randomUUID()` 하나. 코드를 못 찾으면 저장 없이 `없는 위치예요`. 옮길 줄이 0 이면 POST 없이 결과만. 결과 머리 `N개 옮겼어요`(옵션 수). 성공 후 `['stock-groups']`, `['sku-warehouse-stock']` 무효화.

- [ ] **Step 1: 실패하는 테스트**
  - `sourcesOf`: ON_HAND 2곳(C-02 3개, C-01 1개) + DEFECTIVE 1곳 + ON_HAND 0개 1곳 → `[C-01 1, C-02 3]`.
  - `planMoves`: 한 곳 → 전량 한 줄; 출발 = 도착 → skipped `이미 그 위치에 있어요`; 두 곳 중 하나가 도착과 같음 → 나머지 한 줄; sources 없음 → `옮길 재고가 없어요`; picks `{loc1:2, loc2:0}` → loc1 2개 한 줄.
  - 화면: 새 위치 `D-01` 입력 → `/locations/warehouses/w-1?search=D-01…` 응답으로 id → [변경하기] → move body 의 lines 에 `rememberAsUsual:true`, 헤더·body 의 idempotencyKey 가 같다. 없는 코드 → `없는 위치예요`, POST 0건.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현 (`useMoveStock` 은 한 줄 전용이라 쓰지 않고 `useApiClient().request` 로 직접 부른다)
- [ ] **Step 4:** PASS + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고 목록에서 고른 상품·옵션의 재고를 새 선반으로 옮긴다`

### Task 7: [warehouse-app] 옵션 수정 창

**Files:**
- Create: `native/warehouse-app/src/stock/SkuEditDialog.tsx`
- Modify: `native/warehouse-app/src/stock/api.ts` (`useAddBarcode`, `useRemoveBarcode`)
- Modify: `native/warehouse-app/src/stock/StockRows.tsx` ([수정] 켜기, `actions.edit(g, s)`)
- Modify: `native/warehouse-app/src/stock/OptionHistoryDialog.tsx` ([옵션 수정] 켜기, `onEdit` prop)
- Modify: `native/warehouse-app/src/stock/StockListPage.tsx`
- Test: `native/warehouse-app/src/stock/SkuEditDialog.test.tsx`, `native/warehouse-app/src/stock/OptionHistoryDialog.test.tsx`

**Interfaces:**
- Consumes: `useSkuDetail(skuId)` (`src/domains/inventory/useSkuDetail.ts`, `SkuDetail.barcodes: {id, barcode, isPrimary}[]`), Task 3 `useUpdateSku`.
- `useAddBarcode()` → `{ skuId, barcode }` → `POST /inventory/skus/:skuId/barcodes` body `{ barcode }`. `useRemoveBarcode()` → `{ skuId, barcodeId }` → `DELETE /inventory/skus/:skuId/barcodes/:barcodeId`.
- `SkuEditDialog({ skuId: string; onClose(): void; onDone(msg: string): void })` — `옵션명` 입력, 바코드 줄마다 [삭제](대표 바코드에는 `대표` 표시), `바코드 추가` 입력 + [추가]. [저장] 은 이름이 바뀌었을 때만 PUT `{ name }`. 바코드 추가·삭제는 누르는 즉시 부르고 상세를 다시 읽는다. 저장 완료 문구 `옵션 정보를 바꿨어요`. 빈 이름은 [저장] 꺼짐.

- [ ] **Step 1: 실패하는 테스트**
  - 이름 바꿔 [저장] → `PUT /inventory/skus/s-1` body `{ name:'새 이름' }`; 안 바꾸고 [저장] → 요청 0건, 닫힘.
  - 바코드 `8800000000001` 추가 → POST body `{ barcode:'8800000000001' }`; 줄 [삭제] → DELETE 경로에 barcodeId.
  - 목록 줄 [수정] 과 내역 창 [옵션 수정] 이 둘 다 켜져 있고 같은 창을 연다.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS (+ 기존 `StockListPage.test.tsx`) + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고 목록과 옵션 내역에서 옵션명·바코드를 고친다`

### Task 8: [warehouse-app] 엑셀(CSV) 다운로드

**Files:**
- Modify: `native/warehouse-app/package.json`, `native/warehouse-app/src-tauri/Cargo.toml`, `native/warehouse-app/src-tauri/src/lib.rs`(플러그인 등록), `native/warehouse-app/src-tauri/capabilities/default.json`
- Create: `native/warehouse-app/src/stock/stockCsv.ts`, `native/warehouse-app/src/core/hardware/saveTextFile.ts`
- Modify: `native/warehouse-app/src/stock/StockListPage.tsx`
- Test: `native/warehouse-app/src/stock/stockCsv.test.ts`, `native/warehouse-app/src/stock/StockActions.test.tsx`

**Interfaces:**
- 의존성: `@tauri-apps/plugin-dialog@^2`, `@tauri-apps/plugin-fs@^2`, `tauri-plugin-dialog = "2"`, `tauri-plugin-fs = "2"`. capability 에 `dialog:allow-save`, `fs:allow-write-text-file` 만(경로 범위는 `$DOWNLOAD/**`, `$DESKTOP/**`, `$DOCUMENT/**`, `$HOME/**`).
- `saveTextFile(defaultName: string, text: string): Promise<boolean>` — `save({ defaultPath, filters:[{name:'CSV', extensions:['csv']}] })` → 경로 없으면 false, 있으면 `writeTextFile` 후 true. 테스트에서는 `vi.mock('../core/hardware/saveTextFile')`.
- `stockCsv.ts`:
  - `CSV_HEADER = ['상품명','옵션명','상품코드','위치','현재재고','안정재고','미발송','바코드']`
  - `stockCsv(rows: Array<{ group: StockGroup; sku: StockSku }>): string` — 앞에 `\uFEFF`, 줄바꿈 `\r\n`, 칸에 `"`·`,`·줄바꿈이 있으면 따옴표로 감싸고 `"` 는 `""`. 상품코드·바코드는 `="<값>"` 형태(바코드 여럿은 `/` 로 이음). 빈 값은 빈 칸.
  - `csvFileName(warehouseName: string, now: Date): string` → `재고현황_<창고명>_<YYYYMMDD-HHmm>.csv` (로컬 시각).
- 전체: 지금 조건 그대로 `stockGroupsPath({...q, page, limit:100})` 를 1쪽부터 `ceil(total/100)` 쪽까지 차례로 부른다. 받는 동안 메뉴 버튼 글자 `받는 중 3/12`. 한 쪽이라도 실패하면 저장 창을 띄우지 않고 `엑셀을 만들지 못했어요. 다시 시도해 주세요`. 저장하면 `엑셀로 저장했어요`. 선택항목: `pickedTargets` 만, 0 개면 메뉴 항목 꺼짐.

- [ ] **Step 1: 실패하는 테스트**
  - `stockCsv` 한 줄(이름 `펜슬, "화이트"`, 바코드 `['8801','8802']`) → 결과가 `\uFEFF상품명,…\r\n` 로 시작하고 `"펜슬, ""화이트"""` 와 `="8801/8802"` 를 포함.
  - `csvFileName('부천', new Date(2026,11,21,9,5))` → `재고현황_부천_20261221-0905.csv`.
  - 화면: total 150 → [검색결과 전체 다운로드] → by-group `page=1&limit=100`, `page=2&limit=100` 두 번 → `saveTextFile` 이 한 번, 본문 줄 수 = 옵션 수 + 1. 둘째 쪽이 500 → `saveTextFile` 호출 0, 오류 문구.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현 + `npm install` (warehouse-app), Rust 쪽 `cargo check --manifest-path src-tauri/Cargo.toml`
- [ ] **Step 4:** PASS + `npx tsc -b` + `cargo check` 성공
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고 목록을 검색결과 전체나 고른 옵션만 CSV 로 저장한다`

### Task 9: [warehouse-app] 입출고 목록 화면

**Files:**
- Modify: `native/warehouse-app/src/stock/StockLogPage.tsx`
- Modify: `native/warehouse-app/src/stock/api.ts` (`useStockEvents`, `useCancelStockEvent`), `native/warehouse-app/src/stock/types.ts` (`StockEventRow`, `StockEventType`)
- Test: `native/warehouse-app/src/stock/StockLogPage.test.tsx`

**Interfaces:**
- Consumes: Task 2 응답, `core/design/Pager`, `core/design/Select`, Task 3 `runEach`·`BatchResultDialog`.
- `useStockEvents(q: { warehouseId; from; to; type?: StockEventType; search?: string; page: number } | null)` → `GET /inventory/stocks/events?...&limit=20`. `useCancelStockEvent()` → `DELETE /inventory/stocks/events/:eventId/cancel` body `{ reason: '물류앱 입출고 목록에서 취소' }`.
- 화면: 기간 두 칸 기본 오늘(KST `YYYY-MM-DD`), 구분 `Select` (`전체`·`입고`·`출고`·`조정`·`이동`), 상품명 입력, [검색] → 1쪽. 표 칸은 지금 그대로; 값: 일자 `MM-DD HH:mm`, 구분 한글, 상품명 `groupName ?? skuName`, 옵션명 `skuName`, 창고명은 현재 창고명, 입력구분·작업구분·작업자 `-`, 수량 부호 그대로, 메모 `reason ?? ''`. 줄마다 체크칸(`cancelled || isReversal` 이면 꺼짐, 그 줄은 `취소됨`/`취소 기록` 표시). [선택 취소] → 확인 `N건을 취소할까요? 반대 기록이 남아요` → 줄마다 cancel → 결과 `N건 취소했어요` → 목록 재조회. 기존 빈 목록 안내 문구는 지우고, 결과가 없으면 `조건에 맞는 기록이 없어요`.

- [ ] **Step 1: 실패하는 테스트**
  - 들어오면 `/inventory/stocks/events?warehouseId=w-1&from=<오늘>&to=<오늘>&page=1&limit=20` (vi.setSystemTime 으로 오늘 고정).
  - 구분 `출고` + 상품명 `펜슬` + [검색] → `type=out&search=%ED%8E%9C%EC%8A%AC&page=1`.
  - `cancelled:true` 줄과 `isReversal:true` 줄의 체크칸이 disabled. 보통 줄 체크 → [선택 취소] → 확인 → DELETE `/inventory/stocks/events/e-1/cancel` 한 번.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 입출고 목록에서 창고 전체 기록을 찾아보고 고른 기록을 취소한다`

### Task 10: 시안 맞추기 (서브에이전트가 아닌 메인 세션)

- [ ] 시안 캔버스 "물류앱 출고 화면 시안 (발송기 구조)"의 재고 화면에 위치변경 창, 입고예정일 창, 옵션 수정 창, 처리 결과 창, 채워진 입출고 목록을 코드와 같은 문구로 더한다. 눌러 보고 확인한 뒤 링크를 채팅으로 알린다(PR 본문에는 넣지 않는다).

### Task 11: 마무리

- [ ] 전체 검증: `cd native/warehouse-app && npx vitest run --maxWorkers=2 src/stock && npx tsc -b`, 루트 `npm run type-check`, `npx jest --maxWorkers=2 apps/core/src/modules/inventory/stock-projection scripts/security`.
- [ ] 원격 브랜치에 push → PR (base `feat/warehouse-shipper`, 제목 `[warehouse-app·core] 재고관리 화면 위치변경·삭제·입고예정일·재고연동·엑셀·옵션 수정·입출고 목록`) → CI 통과 확인 → 스쿼시 머지 → 워크트리·로컬 브랜치 정리.
