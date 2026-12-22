# 상품 입고 창에서 선반까지 넣기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. 태스크마다 구현 → Codex 리뷰(읽기 전용) → 반영 → 커밋.

**Goal:** 상품 입고 창(개별입고)의 위치 칸에서 선반을 고르거나 새로 만들고, 입고와 적치를 한 번에 끝낸다. 물류앱과 관리자 웹이 같은 규칙을 쓴다.

**Architecture:** core 의 `POST /inbound/simple` 품목마다 `locationId` 를 받아 그 선반에 바로 RECEIVE 한다(입고존을 거치지 않으므로 적치 대기가 생기지 않는다). 재고 현황 응답에 «정해진 선반»을 따로 내려주고, 선반 한 칸을 만드는 API 를 하나 둔다. 화면은 위치 칸을 콤보박스로 바꾼다.

**Tech Stack:** NestJS + Drizzle(core), React + TanStack Query + vitest(물류앱), Next.js + jest(관리자 웹)

**Spec:** 이 문서의 «정한 것» 절이 사용자와 시안으로 합의한 내용이다.

## 정한 것 (Spec)

1. 위치 칸을 누르면 정해진 선반(`정해진 선반`)이 맨 위, 그 아래 이 옵션의 재고가 지금 있는 다른 선반(`지금 12개 있음`)이 나온다. 다른 상품이나 «최근» 선반은 보여 주지 않는다.
2. 목록 아래 안내: 후보가 있으면 `다른 선반은 번호를 적거나 찍어 주세요`, 없으면 `선반 번호를 적거나 찍어 주세요`.
3. 글자를 적으면 등록된 선반을 부분일치로 최대 7개 보여 준다. 하이픈 없이 적어도 된다(`z0211` = `Z-02-11`, `z-1-2` = `Z-01-02`).
4. 스캐너로 찍거나 끝까지 적고 Enter 를 누르면 정확히 맞는 선반이 골라지고 그 줄의 입고수량 칸으로 간다. ↑↓ 로 고르고 Enter, Esc 로 닫는다(창은 닫히지 않는다).
5. 없는 번호를 끝까지 적으면 관리자에게만 `Z-02-11 새로 만들기` 가 나온다. **Enter 만으로는 만들어지지 않는다** — 누르거나 ↓ 로 고른 뒤 Enter 여야 한다.
   - 랙이 있으면 안내 없음.
   - 랙이 없으면(열은 있음) 같은 단추 + `Z-01은 처음 쓰는 랙이에요. 번호가 맞는지 확인해 주세요`. 랙까지 함께 만든다.
   - 열이 없으면 만들지 않는다: `Q열이 없어요. 번호를 다시 확인해 주세요`.
   - 끝까지 적지 않은 없는 번호: `없는 선반이에요. A-01-02처럼 끝까지 적으면 새로 만들 수 있어요`.
6. 만들 권한(`inventory.master.write`)이 없으면 `없는 선반이에요. 관리자에게 요청해 주세요`.
7. 위치 칸 밑 작은 글씨: 정해진 선반 그대로면 `정해진 선반`, 다른 선반이면 `원래 선반 Z-02-09`, 정해진 선반이 없고 골랐으면 `이 상품의 선반으로 기억해요`, 비었으면 `정해진 선반이 없어요`, 방금 만든 선반이면 `새로 만든 선반`.
8. 정해진 선반이 이미 있으면 다른 선반에 넣어도 바뀌지 않는다. 없던 상품만 처음 넣은 선반을 기억한다.
9. 수량을 넣은 옵션은 선반이 필수다. 수량이 없는 옵션은 선반을 보지 않는다.
10. 성공 알림: 지금 쓰는 알림(토스트) 그대로에 선반을 붙인다 — 한 옵션 `STEP 1 연화제 10개 → Z-02-09`, 여러 옵션 `STEP 1 연화제 외 1건`.
11. 입력 오류는 표 위 빨간 글 대신 경고 알림 + 해당 칸 빨간 테두리 + 그 칸으로 포커스. 테두리는 고칠 때까지 남는다.
    - `입고수량을 넣어 주세요`(모든 수량 칸), `<옵션>을 넣을 선반을 골라 주세요`, `없는 위치예요 <코드> · 위치 칸에서 고르거나 새로 만들어 주세요` / 권한이 없으면 `없는 위치예요 <코드> · 관리자에게 요청해 주세요`(그 옵션의 위치 칸).
    - 서버 실패 문구는 지금처럼 화면에 남긴다(2.6초 뒤 사라지면 결과를 못 본다).
12. 바코드입고 탭도 선반까지 넣는다.
    - 찍은 상품의 정해진 선반이 등록된 선반이면 바로 그 선반에 입고하고 `화이트 1개 → Z-02-09` 를 알린다. 바코드 칸은 비우고 포커스를 유지해 연달아 찍을 수 있다.
    - 정해진 선반이 없으면 입고하지 않고, 바코드 칸 아래에 `<상품> <수량>개를 넣을 선반을 찍거나 골라 주세요` 와 위치 칸(1~6 과 같은 콤보박스)을 띄우고 포커스를 옮긴다. 선반을 고르면 바로 입고하고 그 선반을 기억한 뒤 바코드 칸으로 돌아간다. `취소` 로 그만둘 수 있다.
    - 선반을 기다리는 동안 상품 바코드를 찍으면 위치 칸에 들어가 없는 선반으로 안내될 뿐 입고되지 않는다.
    - 저장에 실패하면 고른 상품·수량·선반을 남겨 같은 요청으로 다시 보낼 수 있다.
13. 정해진 선반 글자가 등록된 선반이 아니면 정해진 선반이 없는 것으로 본다(개별입고는 그 글자를 칸에 보여 주되 저장 때 `없는 위치예요`, 새로 고른 선반은 기억한다).
14. 출고 창은 이번 범위가 아니다 — 화면과 요청 본문이 지금 그대로여야 한다.

## Global Constraints

- 공개 레포다. 코드·주석·커밋·문서에 외부 주문관리 프로그램 이름, 테넌트 값, 이슈 번호를 적지 않는다. 커밋에 공동저자 줄을 넣지 않는다.
- 새 주석은 꼭 필요한 로직 한 줄만. 특수 인용부호 금지. 있는 주석은 지우지 않는다.
- 논리 단위 사이와 return 앞에 빈 줄. 한 줄 for-if 금지. 화면 문구는 위 Spec 글자 그대로.
- core: 서비스는 `@app/shared` 도메인 예외, 트랜잭션은 `this.dbService.run(cb, tx)`, `any`/`as` 금지, 인벤토리 새 쿼리는 `db.query.*` 금지. DB 스키마 변경 없음(마이그레이션 없음).
- `locationId` 가 없는 `/inbound/simple` 요청의 동작·멱등 해시·이벤트 키는 지금과 같아야 한다(배포된 앱이 계속 쓴다).
- 테스트는 바꾼 스펙 파일만, `--maxWorkers=2`. 전체 스위트·로컬 서버·도커를 띄우지 않는다. DB 통합 스펙은 작성만 하고 실행하지 못했다고 보고한다.
- 배포 순서: core → 관리자 웹 → 물류앱. 옛 core 는 `locationId` 를 버리고 입고존에 넣는다.

## Review Focus

1. 재고가 두 선반에 있을 때 `shelfPosition`(코드순 첫 선반)을 정해진 선반으로 잘못 쓰는 것 → Task 1 의 `usualShelfCode`.
2. 서로 다른 선반의 여러 옵션을 한 번에 입고할 때 회차 헤더·작업 로그가 틀린 선반을 가리키는 것 → 섞이면 null.
3. 두 관리자가 같은 선반을 동시에 만드는 것 → 이미 있으면 그 선반을 돌려준다.
4. 스캐너가 코드 뒤에 Enter 를 보낼 때, 검색 응답이 아직 안 왔는데 «없는 위치»로 판정하거나 입고가 저장되는 것 → 정확 일치 조회를 기다린다.
5. 결과를 모르는 채 다시 시도할 때 멱등 키가 바뀌어 두 번 입고되는 것 → 본문이 같으면 같은 키.

---

### Task 1: core — 품목별 선반 입고, 정해진 선반 내려주기, 선반 한 칸 만들기

**Files:**
- Modify: `apps/core/src/modules/inventory/inbound/dto/simple-inbound.dto.ts`, `inbound/kernel/inbound-receipt.kernel.ts`, `inbound/services/inbound.service.ts`
- Modify: `apps/core/src/modules/inventory/stock-projection/dto/stock-summary-by-group.dto.ts`, `services/stock-projection.reader.ts`, `services/group-stock-summaries.ts`
- Modify: `apps/core/src/modules/inventory/core/dto/location-create.dto.ts`, `services/location.service.ts`, `controllers/location.controller.ts`, `controllers/warehouse-work-context.controller.ts`
- Test: `inbound/services/inbound.service.idempotency.spec.ts`(또는 새 `inbound-to-shelf.spec.ts`), 새 `inbound/services/inbound-to-shelf.integration.spec.ts`, `stock-projection/services/group-stock-summaries.spec.ts`, `core/services/location.service.spec.ts`, `core/controllers/warehouse-work-context.checkpoint.spec.ts`

**Produces:**
- `SimpleInboundItemDto.locationId?: string(uuid)`, `SimpleInboundItemDto.rememberAsUsual?: boolean`. 입고 응답 모양은 그대로.
- `ArrivalLineInput.locationId?: string` — 있으면 그 줄의 RECEIVE·`originLocationId` 가 이 선반. 재고 잠금 뒤 `lockWorkLocations` 로 잠그고 검증한다: 없음·다른 창고·중지·시스템 자리는 `BadRequestError('이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요')`. 입고존은 선반 없는 줄이 있을 때만 구한다.
- 회차 헤더 `locationId`·작업 로그 `toLocationId`: 모든 줄이 같은 자리면 그 자리, 섞이면 null.
- `simpleInbound` 는 `rememberAsUsual === true && locationId` 인 줄에 `rememberUsualShelf(tx, skuId, locationId, warehouseId)` 를 같은 트랜잭션에서 부른다. `simple-fullscan` 도 같은 DTO 를 쓰므로 선반을 똑같이 따른다(조용히 버리지 않는다).
- by-group 응답 `skus[].usualShelfCode: string | null` — `skus.primaryLocationId` 가 그 창고의 사용 중인 일반 로케이션이면 그 코드, 아니면 `skuShelfPositions.positionCode`, 둘 다 없으면 null. `shelfPosition` 은 바꾸지 않는다.
- `GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId` 응답에 `usualShelfCode: string | null` 추가(by-group 과 같은 규칙, 그 창고에 재고 기록이 없는 새 상품도 내려준다). 기존 필드는 그대로.
- `POST /locations/warehouses/:warehouseId/shelves` `{ code }` → `{ id, code }`, `@RequirePermission('inventory.master.write')`. `readShelfCode(normalizePositionCode(code))` 가 `exact`·`fixed(zero-pad)` 일 때만 받는다(그 밖은 `BadRequestError('선반 번호는 A-01-02처럼 적어 주세요')`). 열이 없으면 `BadRequestError('Q열이 없어요. 번호를 다시 확인해 주세요')`. 랙이 없으면 그 칸 하나만 가진 랙을 만든다. 같은 코드의 사용 중인 일반 로케이션이 이미 있으면 그것을 돌려주고, 중지·시스템이면 `ConflictError('쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요')`. 동시 생성은 `onConflictDoNothing` 뒤 다시 읽는다.
- `GET /inventory/work-context` 의 `permissions.createShelf: boolean` (`inventory.master.write`).

- [ ] Step 1: 실패하는 유닛 스펙 — DTO 가 uuid 아닌 `locationId` 를 거절, 선반 없는 요청이 커널에 `locationId` 키를 넘기지 않음, `usualShelfCode` 매핑, 잘못된 코드/없는 열 문구, `createShelf` 권한 판정.
- [ ] Step 2: 구현.
- [ ] Step 3: 통합 스펙 작성(`describeIfDb` 관례) — 두 옵션을 다른 두 선반에 입고하면 각 선반 원장이 늘고 입고존은 0, 적치 대기 0, 헤더 null / 정해진 선반이 없으면 기억하고 있으면 그대로 / 다른 창고·중지·시스템 선반은 400 이고 원장이 안 바뀜 / 선반 입고를 취소하면 그 선반에서 빠짐 / 새 랙까지 만들기와 같은 코드 두 번 만들기.
- [ ] Step 4: `npx jest --maxWorkers=2 <바꾼 유닛 스펙>` 통과, `route-classification.spec.ts` 통과.
- [ ] Step 5: 커밋.

### Task 2: 물류앱 — 위치 칸 콤보박스와 입고 창

**Files:**
- Create: `native/warehouse-app/src/stock/shelfCode.ts`(+`.test.ts`), `native/warehouse-app/src/stock/ShelfField.tsx`(+`.test.tsx`)
- Modify: `stock/IoDialog.tsx`, `stock/IoDialog.test.tsx`, `stock/types.ts`, `stock/stock.css`, `stock/__fixtures__/renderStock.tsx`, `domains/inbound/types.ts`, `core/operations/OperationContext.tsx`

**Consumes:** Task 1 의 API 전부. 기존 `useLocationSearch(warehouseId, term, 'putaway-destination')`, `findShelfByCode`, `useWorkPermissions`, `GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId`, `GET /locations/warehouses/:id/columns`·`/racks?columnName=`.

**Produces:**
- `parseShelfCode(text: string): string | null` — `z0211`·`z-2-11`·`Z-02-11` → `Z-02-11`, `cc0401` → `CC-04-01`, 세 자리 칸 `a-01-105` → `A-01-105`, 못 읽으면 null. 랙·칸 0 과 0 을 덧붙인 세 자리 칸(`Z-01-005`)도 null(서버와 같다).
- `<ShelfField sku warehouseId value={Shelf | null} text invalid canCreate onText onPick(shelf, created) onDone />`, `type Shelf = { id: string; code: string }`. `role="combobox"` + `listbox`/`option`, `aria-activedescendant`, `aria-invalid`.

- [ ] Step 1: `parseShelfCode` 실패 스펙 → 구현.
- [ ] Step 2: `ShelfField` 스펙 — Spec 1~7 각각, Enter 만으로 생성 요청이 나가지 않음, 검색 중 Enter 는 정확 일치 조회 뒤 고름, Esc 가 창을 닫지 않음.
- [ ] Step 3: `IoDialog` 스펙 — 요청 본문 `items: [{ skuId, quantity, locationId, rememberAsUsual?, memo? }]`(정해진 선반이 없거나 고른 선반이 정해진 선반이거나 정해진 글자가 등록된 선반이 아닐 때만 `rememberAsUsual: true`), Spec 9·10·11, 정해진 선반 코드는 저장 때 id 로 바꿈, 출고 창의 본문·화면이 그대로. 바코드입고는 Spec 12 각 줄.
- [ ] Step 4: 구현. 하이픈 없이 적은 말은 `parseShelfCode` 로 바꾸거나 열·랙까지만 끊어(`z02` → `Z-02`) 검색한다. 모양은 시안: 목록 너비 290px, 둥근 10px, 줄 높이 38px, 빨간 테두리 `#d70015`.
- [ ] Step 5: `npx vitest run --maxWorkers=2 <바꾼 스펙>`, `npx tsc -b` 통과. 커밋.

### Task 3: 관리자 웹 — 같은 입고 창

**Files:**
- Create: `apps/admin-web/src/features/inventory/status/components/dialogs/shelf-field.tsx`(+`.render.spec.tsx`), `status/utils/shelf-code.ts`(+`.spec.ts`)
- Modify: `dialogs/io-dialog.tsx`, `io-dialog.render.spec.tsx`, `lib/types/dto/inventory.ts`, `lib/api/domains/inventory/locations.client.ts`, `lib/services/inventory/mutations.ts`, `status/utils/pending-io.ts`, `status/utils/__fixtures__/stock.ts`

**Consumes:** Task 1 의 API. Task 2 의 동작과 문구를 똑같이 따른다(두 앱은 서로 import 하지 않는다).

**Produces:** `useCreateShelf`(`.permission = ['inventory.master.write']`), `locationsClient.createShelf(warehouseId, code)`. 새로 만들기는 `canRun(useCreateShelf)` 로 판정.

- [ ] Step 1: 실패 스펙 — Task 2 의 Step 2·3 과 같은 항목. 입력 오류는 sonner `toast.error` + `aria-invalid`.
- [ ] Step 2: 구현. 결과 확인 중(`pending`)과 «또 입고할까요?» 흐름이 선반을 잃지 않게 `IoLine` 에 선반을 싣고, 성공 문구에 선반을 붙인다.
- [ ] Step 3: `npm run test:admin-web -- --maxWorkers=2 <바꾼 스펙>` 와 `mutation-guard.gate.spec.ts` 통과. 커밋.

### Task 4: 마지막 확인

- [ ] 루트 `npm run type-check`, 물류앱 `npx tsc -b`, 관리자 웹 타입 검사 각각 한 번.
- [ ] core 통합 스펙 실행(로컬 postgres 필요 — 사용자 확인 뒤).
- [ ] 브랜치 전체 Codex 리뷰, 지적 반영, 커밋.
