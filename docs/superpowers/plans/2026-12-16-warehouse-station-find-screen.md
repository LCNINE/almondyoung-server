# 물류앱 찾기 화면 개편 (계획 2d) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 스테이션 찾기 탭(`/inventory`)을 시안대로 한 화면으로 바꾼다. 상품이든 선반이든 한 칸에서 찍고, 선반의 상품 수를 그 자리에서 고치며(사유를 고른다), 다른 선반으로 옮기고, 상품·선반 라벨을 뽑는다.

**Architecture:** 새 화면 `station/find/FindWork.tsx` 가 계획 2a 의 `WorkFrame` 틀에 그린다. 찍은 코드는 새 함수 `station/find/resolveFindCode.ts` 가 선반 먼저, 아니면 상품으로 푼다. 수 고치기는 지금 조정 API(`POST /inventory/stocks/adjust`, `useAdjustStock`), 옮기기는 지금 이동 API(`POST /movement/move`, `useMoveStock`)를 그대로 부른다. core 는 선반 내용 응답에 칸을 더하고, 조정 API 에 선택 입력 `expectedQuantity`(그 수일 때만 조정)를 더한다(마이그 없음).

**Tech Stack:** Tauri 2 + React 19, TanStack Query, Tailwind v4, vitest + Testing Library. core 는 NestJS + Drizzle, jest.

**Spec:** 캔버스 시안 `물류앱 새 구조 시안`(저장소에 링크 없음)의 보드 `Find`(찾기), `FindAdjust`(수량 숫자를 누른 뒤), `FindPress`(버튼을 눌러 볼 수 있는 판), `FindMove`(옮기기를 누른 뒤), `FindMoved`(옮긴 뒤). 시안에서 정해진 것:
- 위: 큰 스캔 칸, 옆에 한 줄 meta `찾기 · 선반 A-01-01을 찍었어요` 와 큰 문장 `상품이나 선반을 찍으세요`.
- 왼쪽: 머리 `A-01-01에 있는 상품 · 숫자를 누르면 고칠 수 있어요`, 오른쪽에 큰 합계 `56 개 · 3종`. 줄마다 사진(72px), 상품명, 바코드, 오른쪽 수량 버튼(누르면 사유 창) + `개`. 고른 줄은 굵은 검정 테두리. 목록 아래 흰 버튼 `이 선반 라벨 출력` · `이 선반 실사하기`.
- 오른쪽 `고른 상품`: 큰 사진(4:3), 이름, `모두 45개 · 선반 2곳`, 선반별 줄(코드는 파랑 굵게, 지금 보는 선반은 회색 바탕에 `지금 보는 선반 · 20 개`), 파란 큰 버튼 `다른 선반으로 옮기기`, 흰 버튼 `라벨 출력`.
- 수량 숫자를 누르면(FindAdjust) 가운데 창: 머리 `루가래쉬 실크모 · 선반 A-01-01`, `20 → [18] 개 · 2개 줄어요`(새 수는 파란 밑줄), 그 아래 숫자 키패드 한 줄 6칸 두 줄(1~9, 0, `지우기`, `처음 수`), `왜 고치나요`, 사유 버튼 `파손` `분실` `발견` `오출고 정정` `기타`(고른 것은 굵은 검정 테두리), 아래 `그만두기 Esc` · 파란 `18개로 저장 Enter`(사유를 안 골랐거나 수가 그대로면 회색으로 꺼짐). 창을 열 때 새 수는 지금 수이고, 처음 누른 숫자가 새로 쓴다(2c 키패드 규칙).
- 옮기기(FindMove·FindMoved): 오른쪽 사진과 두 버튼 자리가 `A-01-01에서 옮길 수` 큰 숫자, `이 선반에서 옮길 수 있는 건 N개까지예요`, 3칸 키패드(1~9, 지우기, 0, 확인), `옮기기 그만두기 Esc` 로 바뀐다. 문장 `옮길 선반을 찍으세요 · N개`, meta `찾기 · 옮기기 · {상품명}`. 선반을 찍으면 바로 옮기고 토스트 `A-01-01 → B-01-02 · 20개 옮겼어요`. 다 옮겨 이 선반에 없으면 그 줄이 목록에서 빠지고 옮기기 버튼은 꺼진다.
- 버튼마다 키를 붙여 보인다: 옮기기 F8, 라벨 출력 F9, 이 선반 라벨 출력 F10, 이 선반 실사하기 F11.

**시안에 없어 정한 것** (계획 리뷰 뒤 사용자에게 보고):
1. **찍은 코드 풀기**: 선반 먼저(`findShelfByCode`, 2c 적치와 같은 함수 — 같은 코드가 나오거나 페이지가 끝날 때까지 본다. 찾기는 입고기본존 같은 시스템 칸도 찾는다: 선택 인자 `{ includeSystem: true }` 를 더해 `isSystem` 조건을 빼고, 적치·옮기기의 받을 선반은 지금처럼 일반 선반만), 선반이 아니면 상품(`GET /inventory/skus?barcode=`). 상품이 여럿이면 첫 상품. 둘 다 아니면 경고 `찾지 못했어요 · 다시 찍어 주세요`. 선반 조회가 실패하면 상품으로 넘기지 않고 `선반을 찾지 못했어요 · 다시 찍어 주세요`.
2. **선반을 찍으면**: 왼쪽이 그 선반의 판매 가능 재고(`stockState === 'ON_HAND'`, 수량 > 0) 목록이 된다. 고른 상품이 그 선반에 있으면 그 줄을, 없으면 첫 줄을 고른다. 빈 선반은 목록 자리에 `이 선반은 비어 있어요`. meta `찾기 · 선반 {code}을 찍었어요`.
3. **상품을 찍으면**: 오른쪽이 그 상품이 된다. 왼쪽 선반은 그대로 두고, 그 선반에 이 상품이 있으면 그 줄을 고른다. 아직 선반을 안 찍었으면 왼쪽 자리에 `선반을 찍으면 그 선반의 상품이 나와요`. meta `찾기 · 상품 {name}을 찍었어요`.
4. **오른쪽 선반 줄**: 고른 상품이 있는 곳은 이 창고의 판매 가능 재고 줄(`useSkuWarehouseStock` 의 `details`, ON_HAND, 수량 > 0) 전부다(입고기본존 같은 시스템 칸도 코드 그대로 보인다). 줄을 누르면 그 선반을 왼쪽에 연다(찍은 것과 같다).
5. **수 고치기**: 왼쪽 줄 수량은 입력칸이 아니라 버튼이다(입력칸에 포커스가 있으면 `ScanProvider` 가 스캔을 무시한다). 누르면 사유 창이 열리고 창 안 키패드로 새 수를 친다. 숫자만, 상한 `MAX_COUNT`(999,999, `domains/inbound/poTally.ts`). 변화량은 창을 여는 순간 읽어 둔 수 기준 `새 수 − 지금 수`이고 `N개 늘어요`/`N개 줄어요`/`그대로예요`. 조정 요청에 `expectedQuantity: 창을 연 순간의 수` 를 실어, 그사이 서버의 수가 바뀌었으면 조정하지 않고 거절된다(Task 1). 사유는 `파손` `분실` `발견` `오출고 정정` `기타`(조정 화면의 `ADJUST_REASONS` 에서 `제조` 를 뺀 것, `제조` 는 제조 완료 화면의 일이다), `기타` 는 글 없이 `기타` 로 보낸다. 사유를 고르기 전에는 저장이 꺼져 있다. 창 안 키: 숫자는 새 수, ←→ 사유 고르기, Enter 저장, Esc 그만두기. 창이 열려 있으면 스캔은 무시한다. 멱등 키는 창을 열 때 하나 만들고 다시 누르면 같은 키를 쓴다.
6. **저장 결과**: 성공이면 창을 닫고 토스트 `{상품명} {선반} {N}개로 고쳤어요`, 선반 내용·상품 재고를 다시 읽는다(`useAdjustStock` 의 `onSuccess` 가 `location-contents` 도 무효화하게 더한다). 거절(`ApiError.outcome === 'rejected'`)이면 창 안에 빨간 글을 보이고 창은 열어 둔다(다시 누르면 새 키). 거절은 코드로 가른다(작업 실행기는 저장된 거절을 `errorCode` 만 남겨 되살린다):
   - `STOCK_QUANTITY_CHANGED`(Task 1 새 코드) → `그사이 수가 {서버 수}개로 바뀌었어요 · 다시 확인해 주세요`, 선반 내용을 다시 읽고 창의 처음 수를 새 수로 바꾼다. 서버 수는 응답 본문에 없을 수 있으니 다시 읽은 값을 쓴다.
   - `BATCH_CONTROLLED_STOCK` → `출고 작업에 잡힌 수라 더 줄일 수 없어요`, `INBOUND_ORIGIN_STOCK_PROTECTED` → `아직 적치하지 않은 입고 수라 줄일 수 없어요`, `RESERVATION_PINNED`(Task 1 에서 예약 보호 거절에 붙이는 코드) → `작업 중인 주문이 잡아 둔 수라 줄일 수 없어요 · 실사로 맞춰 주세요`.
   - 그 밖 → `errorMessage(error, 'adjust')`.
   앞 셋과 `STOCK_QUANTITY_CHANGED`·`RESERVATION_PINNED` 는 `httpClient.ts` 의 확정 거절 목록에 있어야 한다(지금 `BATCH_CONTROLLED_STOCK` 이 빠져 결과 모름으로 남는다). 결과 모름은 지금처럼 작업 잠금이 맡는다.
7. **권한**: `useWorkPermissions().data?.stockAdjust === false` 면 수량은 글자로만 보이고 머리의 `· 숫자를 누르면 고칠 수 있어요` 를 뺀다.
8. **다른 선반으로 옮기기(F8)**: 왼쪽에 선반이 열려 있고 고른 상품이 그 선반에 있으며 그 줄의 `generallyMovableQty > 0` 일 때만 켜진다. 누르면 오른쪽 버튼 자리에 2c 의 `NumberKeypad` 가 열리고(처음 값 `generallyMovableQty`, 상한도 같다), 문장이 `옮길 선반을 찍으세요 · {N}개`. 선반을 찍으면 바로 옮긴다(`useMoveStock`, 사유 `재배치`, 평소 선반 기억 없음, `screen: '/inventory'`). 지금 재고 이동 화면처럼 보내기 전에 `assertInboundWorkflowCapability` 로 서버 호환을 확인하고, 안 되면 옮기기 버튼을 끄고 그 오류 문구를 보인다. 멱등 키는 받을 선반을 찍을 때마다 새로 만들고, 보내는 동안의 스캔은 무시한다(같은 요청이 두 번 나가지 않는다). 거절이면 옮기기 모드를 연 채 빨간 글, 결과 모름은 작업 잠금. 지금 선반과 같은 선반을 찍으면 `같은 선반이에요 · 다른 선반을 찍어 주세요`. 성공 토스트 `{from} → {to} · {N}개 옮겼어요`, 옮기기 모드는 닫히고 왼쪽은 원래 선반 그대로. Esc 는 옮기기 취소. 옮기기 모드에서 찍은 코드가 선반이 아니면 `선반을 찍어 주세요`.
9. **라벨 출력(F9)**: 고른 상품 라벨 1장. 2c 발주 입고와 같은 `fetchSkuLabels(api, { size, items: [{ skuId, copies: 1 }] })` + `usePrintLabels`, 크기는 기기 값(`SKU_LABEL_SIZE_KEY`). 토스트 `라벨 1장을 프린터로 보냈어요`. `usePrintLabels().run` 의 결과가 `sent` 일 때만 이 토스트이고, 그 밖(프린터 미설정·출력 실패·만들 라벨 없음)은 2c `PoReceiveWork` 와 같은 문구로 알린다.
10. **이 선반 라벨 출력(F10)**: `fetchLocationLabels(api, { locationIds: [id] })` + `usePrintLabels`. 토스트 `선반 라벨을 프린터로 보냈어요`(9번과 같이 `sent` 일 때만).
11. **이 선반 실사하기(F11)**: 지금 실사 화면(`/stocktaking`)으로 간다. 선반을 미리 고르지는 않는다(실사는 세션을 먼저 열어야 해서 그 화면의 일이다).
12. **키**: ↑↓ 왼쪽 줄 고르기, Enter 고른 줄의 사유 창 열기, F8~F11 위와 같다. F1~F7 은 탭 키라 쓰지 않는다.
13. **잠금**: 조정이나 이동의 결과를 모르는 작업이 있으면(`useWorkAreaBlocked('adjust') || useWorkAreaBlocked('movement')`) 수량 버튼·옮기기·저장을 끈다. 찍어서 보는 일은 막지 않는다.
14. **토스트**: 2c `PoReceiveWork` 안의 검정 토스트(아래 가운데, 2.5초)를 `station/ui/Toast.tsx` 의 `useToast()` 로 옮겨 둘이 같이 쓴다.
15. **사진·바코드**: core 선반 내용 응답의 줄에 `imageFileIds: string[]` 과 `barcode: string | null`(대표 바코드부터 첫 하나)을 더한다(더하기만). 옛 core 면 사진 자리 회색, 바코드 자리에 `skuCode`.
16. **바꾸지 않는 것**: 핸디의 재고 조회, `/inventory/$sku` 상세·조정 화면, `/locations`·`/movement`(찾기 탭 소속 그대로, 더 보기에서 간다), 실사 화면. 스테이션의 옛 `StockCard` 와 `InventoryLookupScreen` 의 스테이션 갈래는 지운다.

## Global Constraints

- 워크트리 `.claude/worktrees/feat+warehouse-station-find`, 브랜치 `feat/warehouse-station-find`(통합 브랜치 `feat/warehouse-station-integration` 에서 땀). PR 은 통합 브랜치로.
- 검증: 앱은 `cd native/warehouse-app && npx tsc -b && PATH=~/.nvm/versions/node/v24.14.0/bin:$PATH npx vitest run <바뀐 스펙> --maxWorkers=2`, 마지막에 전체. core 는 `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/core npx jest --testPathPattern=<스펙> --runInBand --forceExit` 와 `node --max-old-space-size=8192 node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`(워크트리 루트에서).
- core 변경은 응답에 칸 더하기, 조정 입력에 선택 칸 더하기, 예약 보호 거절에 코드 붙이기뿐. 마이그·새 라우트 없음. 옛 앱(칸을 안 보냄)은 지금과 똑같이 동작해야 한다. 배포는 core 먼저.
- 기능키·명령 바코드는 화면 버튼과 같은 `run` 을 부른다(`useStationActions` + `useShowActions`, 2c 의 `PUTAWAY_ACTIONS` 와 같은 방식으로 `station/find/findActions.ts`).
- 색: 지금 누를 것 파랑 `#1d4ed8`, 주황·노랑 강조 금지. «» 「」 『』 금지, 설명 주석·이슈 번호 금지, 논리 단위 사이와 return 앞 빈 줄.

## Review Focus

- 사유 창을 연 뒤 다른 기기가 같은 선반의 수를 바꿨을 때: `expectedQuantity` 거절로 조정되지 않고 새 수가 보이는지.
- 같은 상품이 그 선반에 ON_HAND 줄이 없는데(0) 늘리기로 고칠 때: `expectedQuantity: 0` 이 서버의 없음(0)과 맞는지.
- 판매 불가(DEFECTIVE 등) 재고만 있는 선반: 왼쪽은 빈 선반 문장, 합계 0.
- 출고 작업 보관분이 있어 `generallyMovableQty` 가 수량보다 작은 줄: 옮기기 키패드 상한이 `generallyMovableQty` 인지.
- 옮기기 모드에서 상품 바코드를 찍었을 때: 고른 상품을 바꾸지 않고 `선반을 찍어 주세요`.

---

### Task 1: core 선반 내용 사진·바코드 + 조정의 기대 수량

**Files:**
- Modify: `apps/core/src/modules/inventory/stock-projection/dto/location-contents.dto.ts`(`LocationContentItemDto`), `services/stock-projection.reader.ts`(`getLocationContents`)
- Modify: `apps/core/src/modules/inventory/core/dto/inventory/adjust-stock.dto.ts`, `core/controllers/inventory.controller.ts`(`adjustStockQuantity`), `core/services/inventory-command.service.ts`(`adjustUp`·`adjustDown`)
- Modify: `apps/core/src/modules/inventory/shared/locks/reservation-invariant.ts`(거절에 코드)
- Test: `stock-projection/services/stock-projection-by-location.integration.spec.ts`, 조정 명령의 기존 통합 스펙(`inventory-command` 쪽, 없으면 같은 폴더에 새로)

**Interfaces:**
- Produces: `LocationContentItemDto` 에 `imageFileIds: string[]`, `barcode: string | null`. 앱 `domains/movement/types.ts` 의 `LocationContentItem` 에 `imageFileIds?: string[]`, `barcode?: string | null`(옛 core 대비 선택).
- Produces: `AdjustStockDto.expectedQuantity?: number`(`@IsOptional() @IsInt() @Min(0)`). 있으면 조정 트랜잭션 안에서 그 위치 ON_HAND 원장 수(행이 없으면 0)와 비교해 다르면 409 `{ code: 'STOCK_QUANTITY_CHANGED' }` 로 거절. 원장 행은 `FOR UPDATE` 로 읽어 비교와 기록 사이에 다른 조정이 끼지 못하게 한다. 앱 `AdjustStockInput.expectedQuantity?: number`.
- Produces: 예약 보호 거절 `ConflictException` 에 `code: 'RESERVATION_PINNED'`. 지금 문구(물류앱이 머리로 알아본다)는 그대로 message 로 남긴다 — 전역 필터가 `{ code, message }` 를 둘 다 내보내는지 스펙으로 확인.

- [ ] **Step 1:** 통합 스펙 넷:
  - `getLocationContents 는 줄마다 대표 사진 id 와 대표 바코드를 싣는다` — 사진 둘(대표 먼저)·바코드 있는 SKU 와 둘 다 없는 SKU 를 한 선반에 넣고 `imageFileIds` 가 `[대표, 다른]` / `[]`, `barcode` 가 대표 바코드 / `null`.
  - `expectedQuantity 가 원장 수와 같으면 조정하고, 다르면 STOCK_QUANTITY_CHANGED 로 거절하며 원장이 그대로다`(20 인데 expected 19 로 -2 → 거절, 원장 20).
  - `원장 행이 없는 위치에 expectedQuantity 0 으로 +3 하면 3이 된다`.
  - `expectedQuantity 가 없으면 지금과 같다`.
- [ ] **Step 2:** 실패를 본다.
- [ ] **Step 3:** 구현. 선반 내용은 `readSkuImageFileIds(trx, skuIds)`(`sku-catalog/services/sku-image-files.ts`)·`readPrimaryBarcodes(trx, skuIds)`(`sku-catalog/services/sku-primary-barcode.ts`)로 붙이고 `readLocationStockAvailability` 는 고치지 않는다. 기대 수량은 컨트롤러가 `input` 에 실어 `adjustUp`·`adjustDown` 이 같은 트랜잭션에서 비교한다. 멱등 요청 비교(`warehouseRequest`)에 새 칸이 들어가는지 확인한다.
- [ ] **Step 4:** 스펙 통과, core tsc 0, 바꾼 파일의 기존 단위 스펙 통과.
- [ ] **Step 5:** 커밋 `[core] 선반 내용에 상품 사진과 대표 바코드를 싣고, 재고 조정은 기대 수량이 맞을 때만 한다`.

### Task 2: 찍은 코드 풀기 + 찾기 화면(보기)

**Files:**
- Create: `native/warehouse-app/src/station/find/resolveFindCode.ts`, `resolveFindCode.test.ts`
- Modify: `native/warehouse-app/src/domains/warehouse/findShelf.ts`(선택 인자 `{ includeSystem?: boolean }`)
- Create: `native/warehouse-app/src/station/find/FindWork.tsx`, `FindWork.test.tsx`, `findActions.ts`
- Modify: `native/warehouse-app/src/app/routes/InventoryLookupRoute.tsx`(스테이션이면 `<FindWork />`)
- Modify: `native/warehouse-app/src/domains/inventory/InventoryLookupScreen.tsx`(스테이션 갈래·`StockCard` import 삭제)
- Delete: `native/warehouse-app/src/station/stock/StockCard.tsx`
- Modify: `native/warehouse-app/src/domains/inventory/InventoryLookupScreen.test.tsx`, `InventoryLookupDetail.test.tsx`(스테이션 갈래를 렌더링해 라벨·조정 진입을 보던 경우를 지우거나 `FindWork.test.tsx` 로 옮긴다. 핸디 검증은 남긴다)

**Interfaces:**
- Produces: `resolveFindCode(api: ApiClient, warehouseId: string, code: string): Promise<{ kind: 'shelf'; id: string; code: string } | { kind: 'sku'; item: SkuSearchItem } | { kind: 'none' }>` — 선반 조회 실패는 throw(상품으로 넘기지 않는다).
- Produces: `FIND_ACTIONS = { move: F8 '다른 선반으로 옮기기', label: F9 '라벨 출력', shelfLabel: F10 '이 선반 라벨 출력', count: F11 '이 선반 실사하기', cancel: Escape '옮기기 취소' }`.
- Produces: `FindWork` 안의 상태 `shelf: { id; code } | null`, `skuId: string | null`(Task 3·4 가 쓴다). 오른쪽은 `skuId` 가 있을 때만 마운트하는 하위 컴포넌트 `SelectedSku({ skuId })` 가 `useSkuWarehouseStock(skuId, warehouseId)` 를 부른다(훅은 `string` 만 받는다).

- [ ] **Step 1:** `resolveFindCode.test.ts`: 선반 코드면 `shelf`(상품 조회 안 부름), 시스템 칸 코드(입고기본존)도 `shelf`(요청에 `isSystem` 없음), `findShelfByCode` 를 인자 없이 부르면 지금처럼 `isSystem=false`, 선반이 아니고 상품이면 `sku`(첫 상품), 둘 다 아니면 `none`, 선반 조회가 500 이면 reject 하고 상품 조회를 안 부른다.
- [ ] **Step 2:** `FindWork.test.tsx`(2c `PutawayWork.test.tsx` 의 `renderStation` 픽스처 방식): 
  - `선반을 찍으면 그 선반의 판매 가능 상품과 합계가 보인다` — 머리 `A-01-01에 있는 상품`, `56`·`개 · 3종`, DEFECTIVE 줄은 안 보임, 첫 줄이 고른 줄.
  - `상품을 찍으면 오른쪽에 모두 몇 개 몇 곳인지와 선반별 수가 보인다` — `모두 45개 · 선반 2곳`, 지금 선반 줄에 `지금 보는 선반`.
  - `선반 없이 상품만 찍으면 왼쪽에 선반을 찍으라는 안내`.
  - `오른쪽 선반 줄을 누르면 그 선반이 왼쪽에 열린다`.
  - `빈 선반` / `찾지 못한 코드` / `선반 조회 실패` 문장.
  - `↑↓ 로 왼쪽 줄을 고른다`.
  - `옛 core 응답(사진·바코드 없음)이면 skuCode 가 보인다`.
  - `오른쪽 입고기본존 줄을 누르면 그 칸이 열리고, 같은 코드를 찍어도 열린다`.
- [ ] **Step 3:** 둘 다 실패를 본다.
- [ ] **Step 4:** 구현. `WorkFrame` 의 `scan`=2c `ScanField`, `meta`/`sentence`=`WorkSentence`, `list`=왼쪽, `side`=오른쪽, `actions`=목록 아래 버튼. 사진은 2c `ItemPhoto`. 왼쪽은 `useLocationContents(shelf?.id)`, 오른쪽은 `useSkuWarehouseStock(skuId, warehouseId)`. 스캔은 `useScanner` 로 받아 `resolveFindCode`. 이 태스크에서는 수량을 글자로, F8~F11 은 꺼진 버튼으로 둔다.
- [ ] **Step 5:** 통과, `npx tsc -b`, 지운 `StockCard` 를 참조하던 스펙(`InventoryLookupScreen.test.tsx` 의 스테이션 갈래)을 정리하고 `InventoryLookupScreen` 스펙 통과.
- [ ] **Step 6:** 커밋 `[warehouse-app] 찾기 탭: 상품과 선반을 한 칸에서 찍고 선반의 상품과 상품이 있는 선반을 한 화면에서 본다`.

### Task 3: 수 고치기 + 사유 창

**Files:**
- Create: `native/warehouse-app/src/station/find/AdjustDialog.tsx`, `adjustRejection.ts`(거절 코드 → 문구)
- Create: `native/warehouse-app/src/station/ui/Toast.tsx`; Modify: `native/warehouse-app/src/station/inbound/PoReceiveWork.tsx`(토스트를 `useToast` 로)
- Modify: `FindWork.tsx`, `FindWork.test.tsx`, `native/warehouse-app/src/domains/inventory/useAdjustStock.ts`(`expectedQuantity` 싣기, `onSuccess` 에 `['location-contents']` 무효화), `native/warehouse-app/src/core/data/httpClient.ts`(확정 거절 목록에 `BATCH_CONTROLLED_STOCK`·`STOCK_QUANTITY_CHANGED`·`RESERVATION_PINNED`) + 그 스펙

**Interfaces:**
- Consumes: Task 2 의 `shelf`, 고른 줄(`LocationContentItem`).
- Produces: `useToast(): { toast: ReactNode; show(text: string): void }` — 아래 가운데 검정, 2.5초.
- Produces: `AdjustDialog({ name, shelfCode, from, onCancel, onSave(to: number, reason: string): void, saving, error }: …)` — 새 수 키패드와 사유를 창이 들고 있다.

- [ ] **Step 1:** 테스트:
  - `수량 20 을 누르면 창이 열리고 키 1·8 을 누르면 20 → 18 개 · 2개 줄어요`, 사유를 고르기 전과 수가 그대로일 때 `18개로 저장` 이 꺼져 있다.
  - `분실을 고르고 저장하면 delta -2, expectedQuantity 20, reason 분실, locationId 지금 선반으로 보내고 토스트 루가래쉬 실크모 A-01-01 18개로 고쳤어요` 가 뜬 뒤 다시 읽은 수가 보인다.
  - `창 안 키: 숫자는 새 수, ←→ 사유, Enter 저장, Esc 그만두기`, `처음 수 를 누르면 20 으로 돌아간다`, `↑↓ 로 고른 줄에서 Enter 를 누르면 그 줄의 창이 열린다`.
  - `STOCK_QUANTITY_CHANGED 거절이면 그사이 수가 25개로 바뀌었어요 · 다시 확인해 주세요 가 보이고 창의 처음 수가 25`; `BATCH_CONTROLLED_STOCK`·`INBOUND_ORIGIN_STOCK_PROTECTED`·`RESERVATION_PINNED` 거절은 각 문구(작업 실행기를 거친 저장된 거절로도 같은 문구).
  - `거절 뒤 다시 누르면 새 멱등 키`; `보내는 동안 두 번 눌러도 요청은 하나`.
  - `httpClient: BATCH_CONTROLLED_STOCK·STOCK_QUANTITY_CHANGED·RESERVATION_PINNED 409 는 확정 거절`.
  - `stockAdjust 권한이 없으면 수는 글자로 보이고 머리에 고칠 수 있다는 말이 없다`.
  - `조정 결과를 모르는 작업이 있으면 수량 버튼이 꺼진다`.
  - `창이 열려 있을 때 스캔은 무시한다`.
  - `999,999 를 넘는 수는 받지 않는다`.
- [ ] **Step 2:** 실패를 본다.
- [ ] **Step 3:** 구현(정한 것 5~7, 13, 14). `PoReceiveWork` 스펙이 그대로 통과해야 한다.
- [ ] **Step 4:** `FindWork`·`PoReceiveWork`·`useAdjustStock` 스펙 통과, `npx tsc -b`.
- [ ] **Step 5:** 커밋 `[warehouse-app] 찾기 탭: 선반의 상품 수를 그 자리에서 고치고 사유를 고른다`.

### Task 4: 옮기기·라벨·실사

**Files:**
- Modify: `FindWork.tsx`, `FindWork.test.tsx`

**Interfaces:**
- Consumes: Task 2 의 `FIND_ACTIONS`·`shelf`·`skuId`, Task 3 의 `useToast`, 2c `NumberKeypad`, `useMoveStock`, `fetchSkuLabels`·`fetchLocationLabels`·`usePrintLabels`.

- [ ] **Step 1:** 테스트:
  - `F8 을 누르면 키패드에 옮길 수(generallyMovableQty)가 열리고 문장이 옮길 선반을 찍으세요 · 18개` — 상한은 `generallyMovableQty`.
  - `선반 B-01-01 을 찍으면 fromLocationId A-01-01, toLocationId B-01-01, quantity, memo 재배치, screen /inventory 로 옮기고 토스트 A-01-01 → B-01-01 · 18개 옮겼어요`.
  - `보내는 동안 다시 찍어도 요청은 하나`, `거절 뒤 다시 찍으면 새 멱등 키`.
  - `서버가 이동을 지원하지 않으면(inboundWorkflowConsistency 없음) F8 이 꺼지고 그 문구가 보인다`.
  - `같은 선반을 찍으면 같은 선반이에요`, `상품을 찍으면 선반을 찍어 주세요 이고 고른 상품은 그대로`, `Esc 는 옮기기 취소`.
  - `선반이 안 열렸거나 고른 상품이 그 선반에 없거나 generallyMovableQty 0 이면 F8 이 꺼진다`.
  - `F9 는 고른 상품 라벨 1장(기기 크기)을 보내고 토스트 라벨 1장을 프린터로 보냈어요`, `프린터가 없거나 실패하면 그 안내(토스트 아님)`.
  - `F10 은 지금 선반 라벨을 보내고 토스트 선반 라벨을 프린터로 보냈어요`.
  - `F11 은 /stocktaking 으로 간다`.
  - `이동 결과를 모르는 작업이 있으면 F8 이 꺼진다`.
- [ ] **Step 2:** 실패를 본다.
- [ ] **Step 3:** 구현(정한 것 8~11).
- [ ] **Step 4:** `FindWork` 스펙 통과, `npx tsc -b`, `npx oxlint`, 앱 전체 `npx vitest run --maxWorkers=2`.
- [ ] **Step 5:** 커밋 `[warehouse-app] 찾기 탭: 다른 선반으로 옮기기, 상품·선반 라벨 출력, 실사로 가기`.
