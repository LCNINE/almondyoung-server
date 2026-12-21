# 물류앱 재고관리 화면 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 시안 캔버스 하단(2-① 재고 현황 목록 ~ 2-⑤ 입출고 목록)을 물류앱 `/stock` 화면으로 옮긴다. 서버 API 가 있는 기능은 동작시키고, 없는 기능은 시안 자리 그대로 두되 비활성화한다.

**Architecture:** `native/warehouse-app/src/stock/` 한 폴더. 화면 틀(왼쪽 메뉴·경로)은 `StockLayout`, 목록·창은 파일 하나씩. 서버 호출은 `stock/api.ts` 한 곳에 모은다(react-query). 스타일은 시안 CSS 를 `stock.css` 로 옮기고 `.stock-app` 아래로 가둔다.

**Tech Stack:** React 19, TanStack Router/Query, vitest + Testing Library, Tauri.

**Spec:** 시안 캔버스 "물류앱 출고 화면 시안 (발송기 구조)"의 StockEmpty·StockList·StockIn·StockAdjust·StockLog 화면 (2026-12-17 판).

## Global Constraints

- 시안의 버튼·메뉴·칸은 하나도 빼지 않는다. 서버 API 가 없으면 `disabled` + `title="아직 지원하지 않아요"`.
- 화면 문구는 시안 그대로. 특수 인용부호(« » 「 」 『 』) 금지, 설명 주석 금지(번역·로직 흐름 한 줄만).
- 기존 화면(`src/ship`, `src/station`, `src/domains`)의 동작을 바꾸지 않는다. 재사용만 한다.
- 커밋 메시지·PR 에 다른 회사 제품 이름을 쓰지 않는다("다른 주문 화면과 맞춘다").
- `skus.safety_stock` 은 지울 칸이다. 안전재고는 `replenishment_sku_overrides`(by-group 의 `safetyStock`, 쓰기는 `PUT /replenishment/rules/skus/:skuId`).
- 테스트는 `npx vitest run --maxWorkers=2 <바뀐 파일>` 만, 끝에 `npx tsc -b`.
- 셀렉터는 모든 화면에서 `core/design/Select` 하나로만 만든다. 기본 `<select>` 는 쓰지 않는다(Task 6, 가드 테스트가 막는다).

## 서버 API 연결표

| 시안 | API | 상태 |
|---|---|---|
| 목록(상품→옵션), 통합검색·상품명 검색, 페이지 | `GET /inventory/stocks/summary/by-group?warehouseId&search&queue&page&limit` | 사용 |
| 표기 방식: 재고없는·안정재고미만·미발송있는 | 같은 API `queue=out_of_stock,below_safety_stock,unshipped` (AND) | 사용 |
| 표기 방식: 재고있는·안정재고있는·마이너스·미발송없는 | 없음 | 비활성 |
| 검색 기준: 바코드번호·위치(포함)·공급처, 키워드 추가, 옵션 검색, 확장필터 전 항목 | 없음 | 비활성 |
| 도움말 | 정적 | 사용 |
| 검색조건저장·저장된 조건 | 기기 저장(`DevicePrefs`) | 사용 |
| 합계수량·합계금액, 정렬 두 개, 엑셀 다운로드 | 없음 | 비활성 |
| 바코드 인쇄 > 선택항목옵션 바코드인쇄 | `POST /inventory/labels/skus` + 라벨 프린터(`usePrintLabels`) | 사용 |
| 바코드인쇄 환경설정, 인쇄 창의 템플릿·시작위치·창고·설정 칸 | 없음 | 비활성 |
| 선택된 상품 설정·선택된 옵션 설정 (위·아래) 전 항목 | 없음 | 비활성 |
| 행: 위치·재고·안정재고·미발송·사진·상품코드 | by-group | 사용 |
| 행: 등록일자·공급처·대표판매가·상태·입고예정·비고·등급·판매단가·원가·재고금액 | 없음 | `-` 표시 |
| 옵션 수정 | 없음(옵션정보 일괄 수정 API 없음) | 비활성 |
| 옵션 내역 창 | `GET /inventory/stocks/history`, `GET /inventory/stocks/sku/:id/warehouse/:wid/unshipped-orders` | 사용 (창 안 옵션 수정은 비활성) |
| 조정 창: 현재재고변경 | `POST /inventory/stocks/adjust` (delta = 새값 − 현재) | 사용 |
| 조정 창: 안정재고변경 | `PUT /replenishment/rules/skus/:skuId` `{ safetyStock }` | 사용 |
| 입고 창 (개별·바코드) | `POST /inbound/simple`, `GET /inventory/skus?barcode=` | 사용 |
| 출고 창 (개별·바코드) | `POST /inventory/stocks/adjust` 음수 delta, reason `출고` | 사용 |
| 입고·출고 창: 작업구분·차수·바코드 인쇄대기 추가·작업처리여부 | 없음 | 비활성 |
| 입출고 목록 화면 (창고 전체, 기간) | 없음 (`/stocks/history` 는 skuId 필수) | 화면은 그대로, 검색·취소 비활성 + 빈 목록 안내 |

조정·출고의 위치: `useSkuWarehouseStock(skuId, warehouseId)` 의 `details` 에서 ON_HAND 행이 하나면 그 위치, 없으면 시스템 입고기본존(`useSystemLocations` 의 `INBOUND_DEFAULT`), 둘 이상이면 저장하지 않고 "위치가 여러 곳이라 여기서 바꿀 수 없어요" 를 띄운다.

## 선택된 상품 설정 메뉴에서 뺀 항목 (2026-12-21)

남긴 항목은 입고예정일 설정·상품위치변경·상품 삭제 세 개다. 나머지는 물류앱에서 다룰 일이 아니라서 뺐다.

- 이월: 시즌이 지난 상품을 지난 시즌 재고로 표시하는 상태다. 의류처럼 시즌이 있는 업종에서 쓰는데, 우리 상품은 시즌 단위로 나뉘지 않아 붙일 대상이 없다.
- 반송: 공급처로 돌려보낸 상품에 붙이는 표시일 뿐이고 재고 수량은 바뀌지 않는다. 실물을 돌려보내면 재고는 출고나 조정으로 빼고, 공급처 반품 자체는 core 의 공급처 반품 흐름이, 더는 팔지 않는 것은 어드민의 판매 상태가 맡는다. 물류앱에 표시만 하나 더 두면 실제 재고와 표시가 어긋날 자리만 늘어난다.
- 품절처리·일시품절처리·미품절·소진시품절·공장소진품절·판매·미판매·상품게시일 설정·상품설명 수정: 판매 상태와 상품 정보라 어드민이 정본이다. 물류앱은 창고 재고만 다룬다.

선택된 옵션 설정은 옵션위치수정·재고연동사용·재고연동미사용·옵션삭제 네 개만 남겼다. 품절·미품절을 포함한 나머지 판매 상태와 관리등급설정·미진열출고여부 설정·입고예정일 설정은 위와 같은 이유로 뺐다. 품절은 재고 수량에서 정해지므로 창고에서 재고를 고치면 따라오고, 손으로 거는 품절은 어드민에서 한다.

## Review Focus

- 검색어 없이 [검색] → 전체 목록 첫 쪽이 나와야 한다(빈 search 는 보내지 않는다).
- 쪽을 넘긴 뒤 표기 방식을 바꾸면 1쪽으로 돌아가야 한다.
- 조정 창에서 아무것도 안 바꾸고 [변경하기] → 서버를 부르지 않고 닫혀야 한다.
- 입고·출고 수량칸에 바코드가 찍혀 8자리 이상이 들어오면 저장하지 않고 "수량칸에 바코드가 찍혔어요. 수량을 다시 넣어 주세요".
- 출고 수량이 현재재고보다 많으면 "<옵션> 재고가 N개뿐이에요" 로 막는다.

---

### Task 1: 데이터 계층 `stock/api.ts`

**Files:**
- Create: `native/warehouse-app/src/stock/api.ts`, `native/warehouse-app/src/stock/types.ts`
- Test: `native/warehouse-app/src/stock/api.test.tsx`

**Interfaces — Produces:**
- `type StockFilter = 'out_of_stock' | 'below_safety_stock' | 'unshipped'`
- `interface StockGroupsQuery { warehouseId: string; search?: string; queue: StockFilter[]; page: number; limit: number }`
- `useStockGroups(q: StockGroupsQuery | null)` → `UseQueryResult<StockGroupsPage>` (`StockGroupsPage` = by-group 응답 그대로: `data, total, page, limit, summary`). `null` 이면 호출하지 않는다(검색 전).
- `stockGroupsPath(q): string` — 빈 `search`·빈 `queue` 는 쿼리스트링에서 뺀다.
- `useSetSafetyStock()` → mutation `{ skuId, safetyStock }` → `PUT /replenishment/rules/skus/:skuId` body `{ safetyStock }`, 성공하면 `['stock-groups']` 무효화.
- `useUnshippedOrders(skuId, warehouseId)` → `GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId/unshipped-orders`.
- `pickAdjustLocation(details: StockDetailRow[], systemDefaultId?: string): { locationId: string } | { error: string }`

- [ ] **Step 1: 실패하는 테스트** — `stockGroupsPath({warehouseId:'w', search:'', queue:[], page:1, limit:20})` 가 `/inventory/stocks/summary/by-group?warehouseId=w&page=1&limit=20`; `queue:['unshipped','below_safety_stock']`, `search:'펜슬'` 이면 `queue=unshipped,below_safety_stock` 와 `search=%ED%8E%9C...` 포함. `pickAdjustLocation` 세 경우(한 곳 → 그 id, 없음 → 기본존 id, 둘 → error 문구 `위치가 여러 곳이라 여기서 바꿀 수 없어요`). `useSetSafetyStock` 가 PUT 경로·body 를 보낸다.
- [ ] **Step 2:** `npx vitest run --maxWorkers=2 src/stock/api.test.tsx` → FAIL
- [ ] **Step 3:** 구현 (`useApiClient().request`, `useAdjustStock` 와 같은 형식)
- [ ] **Step 4:** 같은 명령 → PASS, `npx tsc -b` → 0
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고관리 화면이 쓸 재고 목록·안전재고 API 를 묶는다`

### Task 2: 화면 틀 + 재고 현황 목록

**Files:**
- Create: `src/stock/stock.css`, `src/stock/StockLayout.tsx`, `src/stock/StockListPage.tsx`, `src/stock/StockMenus.tsx`, `src/stock/StockRows.tsx`, `src/stock/pager.ts`
- Modify: `src/app/routeTree.tsx` (`/stock`, `/stock/log` 라우트), `src/ship/ShipHome.tsx` (2번 메뉴를 `재고관리` → `/stock` 로 켠다)
- Test: `src/stock/StockListPage.test.tsx`, `src/stock/pager.test.ts`

**Interfaces:**
- Consumes: Task 1 `useStockGroups`, `StockFilter`
- Produces: `StockLayout({ page: 'list' | 'log', children })` — 왼쪽 메뉴(재고 현황 목록 / 입출고 목록 / 상품 입고 / 상품 출고), 경로, Esc 로 `/` 이동. 상품 입고·출고 메뉴는 `onOpenIo('in' | 'out')` 로 목록 위 창을 연다. `pageButtons(current: number, last: number): Array<{ name: string; page: number; on: boolean }>` — 시안 규칙: 30쪽씩, 처음·이전은 31쪽부터, 다음·마지막은 마지막 묶음 전까지.

- [ ] **Step 1: 실패하는 테스트** — `pageButtons(1, 368)` 첫 항목이 `'1'`, `'다음'`·`'마지막'` 포함, `'처음'` 없음; `pageButtons(35, 368)` 에 `'처음'`,`'이전'` 포함. 화면 테스트: 진입하면 목록 없이 검색 영역만, [검색] 누르면 by-group 을 `search` 없이 부르고 그룹 이름·옵션 이름·위치·`3 개` 가 보인다. [안정재고미만만표시] 누르면 `queue=below_safety_stock` 로 1쪽 재요청. [재고있는상품만표시] 는 disabled. `belowSafetyStock` 옵션 줄에 `low` 클래스. 선택된 옵션 설정 메뉴를 열면 항목이 모두 disabled. 쪽 번호 2 를 누르면 `page=2`.
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현. 시안 CSS 를 `.stock-app` 아래로 옮긴다(hover·low·hit 색 포함). 사진은 `publicFileUrl(imageFileId)`. 검색조건저장은 `localStoragePrefs` 키 `stock.savedSearches` 에 `{ name, search, filters }[]`.
- [ ] **Step 4:** PASS + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고관리 첫 화면에 재고 현황 목록을 만든다`

### Task 3: 조정 창 + 옵션 내역 창

**Files:**
- Create: `src/stock/AdjustDialog.tsx`, `src/stock/OptionHistoryDialog.tsx`
- Modify: `src/stock/StockListPage.tsx` (조정·내역 버튼 연결)
- Test: `src/stock/AdjustDialog.test.tsx`, `src/stock/OptionHistoryDialog.test.tsx`

**Interfaces:**
- Consumes: `useAdjustStock`, `useSkuWarehouseStock`, `useSystemLocations`, `useSkuStockHistory`, Task 1 `useSetSafetyStock`, `useUnshippedOrders`, `pickAdjustLocation`
- Produces: `AdjustDialog({ group, warehouseId, onClose, onDone(msg: string) })`, `OptionHistoryDialog({ group, sku, warehouseId, onClose })`

- [ ] **Step 1: 실패하는 테스트** — 조정: 현재 3 → 5 입력 후 [변경하기] → adjust body `delta: 2`, `reason: '재고조정'`(작업메모가 있으면 `재고조정 · <메모>`); 안정재고 1 → 4 → PUT `{ safetyStock: 4 }`; 아무것도 안 바꾸면 요청 0건으로 닫힘; 위치 둘이면 에러 문구, 요청 0건. 완료 문구 `재고를 <옵션> 5개로 바꿨어요`. 내역: 입출고 내역 표에 history 행(구분 입고/출고, 수량), 미발송 없으면 `해당옵션이 매칭된 미발송 주문이 없습니다.`, [옵션 수정] disabled.
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고관리 목록에서 재고·안전재고를 고치고 옵션 내역을 본다`

### Task 4: 입고·출고 창

**Files:**
- Create: `src/stock/IoDialog.tsx`
- Modify: `src/stock/StockListPage.tsx` (행 입고·출고 버튼, 상품명, 왼쪽 메뉴 상품 입고·출고)
- Test: `src/stock/IoDialog.test.tsx`

**Interfaces:**
- Consumes: `useSimpleInbound`, `useAdjustStock`, `useSkuByBarcode`, `useWarehouses`, Task 1 `useStockGroups`, `pickAdjustLocation`
- Produces: `IoDialog({ mode: 'in' | 'out', group?: StockGroup, onClose, onGoLog })`

- [ ] **Step 1: 실패하는 테스트** — 입고 개별: 옵션 두 개에 2·0 입력 후 [입고하기] → `/inbound/simple` items 하나(`quantity: 2`, 작업메모가 있으면 `memo`), 문구 `<옵션> 2개 입고했어요`. 수량 `88012345` → 저장 안 함, 바코드 문구. 출고: 재고 3 에 5 → `<옵션> 재고가 3개뿐이에요`, 2 → adjust `delta: -2`, `reason: '출고'`. 바코드 탭: 수량 1, 바코드 찍기 → `GET /inventory/skus?barcode=` 후 저장; 모르는 바코드면 `등록되지 않은 바코드예요 <바코드>`. 작업구분·차수·바코드 인쇄대기 추가·작업처리여부 disabled. Esc 로 닫힘.
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** 구현 (↑↓ 옵션 이동, Enter 저장은 시안대로)
- [ ] **Step 4:** PASS + `npx tsc -b`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고관리 목록 위 창에서 입고·출고한다`

### Task 5: 바코드 인쇄 창 + 입출고 목록 화면

**Files:**
- Create: `src/stock/PrintDialog.tsx`, `src/stock/StockLogPage.tsx`
- Modify: `src/stock/StockListPage.tsx`, `src/app/routeTree.tsx`
- Test: `src/stock/PrintDialog.test.tsx`, `src/stock/StockLogPage.test.tsx`

**Interfaces:**
- Consumes: `fetchSkuLabels`, `usePrintLabels`, `readSkuLabelSize`
- Produces: `PrintDialog({ picked: Array<{ group, sku }>, onClose, onDone(msg) })`, `StockLogPage()`

- [ ] **Step 1: 실패하는 테스트** — 옵션 두 개 선택, 매수 2·1 → `fetchSkuLabels` items `[{skuId, copies:2},{skuId, copies:1}]`, 완료 문구 `바코드 3장을 인쇄했어요`; [전체적용] 이 매수를 모두 바꾼다; 템플릿·시작위치·창고·설정 칸 disabled. 선택 없이 메뉴 → `먼저 인쇄할 상품을 선택해 주세요`. 입출고 목록: 표 머리줄 10칸이 있고, 검색·기간 칸 disabled, 빈 목록 문구 `창고 전체 입출고 목록은 아직 볼 수 없어요. 재고 현황 목록의 내역에서 옵션별로 볼 수 있어요`.
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS + `npx tsc -b` + `npx vitest run --maxWorkers=2 src/stock src/ship src/app`
- [ ] **Step 5:** 커밋 `[warehouse-app] 재고관리에 바코드 인쇄 창과 입출고 목록 화면을 붙인다`
- [ ] **Step 6:** push, `feat/warehouse-shipper` 로 PR. 본문: 개선해야 할 API 목록 + 비활성화한 목록(위 연결표 기준).

### Task 6: 공용 셀렉터 `core/design/Select` 로 모든 화면 통일

발송 화면 창고 선택(`ship/WarehouseMenu.tsx`) 모양을 물류앱 전체 셀렉터의 기준으로 삼는다. 시안: 캔버스 2-②+ 입고 검색·확장필터 보강안의 셀렉터 전부.

**Files:**
- Create: `src/core/design/Select.tsx`, `src/core/design/select.gate.test.ts`
- Modify: `src/ship/WarehouseMenu.tsx`(Select 로 다시 짠다), 기본 `<select>` 를 쓰는 곳 전부 — `stock/StockListPage.tsx`, `stock/StockLogPage.tsx`, `stock/AdjustDialog.tsx`, `stock/IoDialog.tsx`, `stock/PrintDialog.tsx`, `ship/ShipScreen.tsx`, `domains/inbound/InboundHistoryScreen.tsx`, `core/hardware/print/PrinterSettings.tsx` (목록은 `grep -rn "<select" src --include=*.tsx` 로 다시 뽑는다)
- Test: `src/core/design/Select.test.tsx`

**Interfaces:**
- Produces: `Select<T extends string>({ label, value, options: Array<{ value: T, name: string }> | T[], onChange(v: T), disabled?, title?, align?: 'left' | 'right', size?: 'sm' | 'lg' })`

**모양·동작 (WarehouseMenu 와 같게):**
- 버튼: 흰 바탕, 지금 값 + 오른쪽 위아래 화살표(`m7 9 5-5 5 5M7 15l5 5 5-5`, `#86868b`). 열려 있으면 파란 테두리.
- 목록: 버튼 아래 6px, 흰 카드 radius 10, `shadow-[0_0_0_0.5px_rgb(0_0_0/0.1),0_10px_30px_rgb(0_0_0/0.15)]`, 최대 높이 280 넘으면 스크롤, 너비는 버튼 이상.
- 항목: 앞에 ✓ 자리(지금 값만 ✓), 마우스를 올리면 `#007aff` 바탕 흰 글자.
- 바깥 누르기·Esc 로 닫힘, 고르면 닫힘. 화면 오른쪽 끝 셀렉터(정렬)는 `align='right'` 로 오른쪽에 맞춰 연다.
- 창(Dialog)·카드 안에서도 잘리지 않는다(부모 `overflow:hidden` 에 갇히면 안 된다).
- 접근성: 버튼 `aria-haspopup="listbox"`·`aria-expanded`, 목록 `role="listbox"`, 항목 `role="option"`·`aria-selected`, ↑↓·Enter 로 고른다.
- `disabled` 면 회색 + `title`(지원 안 하는 칸은 지금처럼 `아직 지원하지 않아요`).

- [x] **Step 1: 실패하는 테스트** — 누르면 목록이 열리고 지금 값에 ✓; 항목을 누르면 `onChange` 한 번 + 닫힘; 바깥 mousedown·Esc 로 닫힘; ↓↓ Enter 로 세 번째 고름; `disabled` 면 안 열림. 가드: `<select` 를 `core/design/Select.tsx` 밖에서 쓰면 실패(`pager.gate.test.ts` 와 같은 방식).
- [x] **Step 2:** FAIL
- [x] **Step 3:** `Select` 구현, `WarehouseMenu` 를 Select 로 바꾸고 기존 `<select>` 를 전부 Select 로 바꾼다. 기존 화면 동작(고른 값·저장값)은 그대로.
- [x] **Step 4:** PASS + `npx tsc -b` + `npx vitest run --maxWorkers=2 src/core/design src/stock src/ship src/domains/inbound src/core/hardware`
- [x] **Step 5:** 커밋 `[warehouse-app] 셀렉터를 공용 컴포넌트로 묶어 모든 화면을 발송 화면 창고 선택 모양으로 맞추고, 기본 셀렉트를 쓰면 검사가 막는다`
