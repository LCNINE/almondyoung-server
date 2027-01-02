# 물류앱 하위 화면 새 시안 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** #1848 의 하위 화면 9개(#1849~#1857)를 시안 모양으로 바꾸고, 그중 5개는 핸디(아이폰) 화면도 맞춘다.

**Architecture:** 흐름·데이터·API 는 그대로 두고 화면 겉모양만 바꾼다. 스캔 작업 화면 넷(재고 이동·실사 세기·제조 완료·선반 복귀)이 함께 쓰는 단계 머리(`WorkSteps`)를 하나 만들고, 각 화면은 지금 상태에서 단계 번호와 지시 문장을 계산해 넘긴다. 핸디 화면은 `isStationDevice()` 가 false 일 때의 분기로 둔다.

**Tech Stack:** Tauri 2 + React 19, TanStack Router/Query, Tailwind v4, vitest + Testing Library.

**Spec:** GitHub #1848(공통 규칙) + 각 하위 이슈 본문과 시안 캡처. 시안 원본은 각 이슈 본문의 이미지.

## Global Constraints

- 작업 폴더: `native/warehouse-app`. 검증 `npx tsc -b && npx vitest run <바뀐 스펙> --maxWorkers=2`.
- 카드 `rounded-2xl border border-[#e3e6ea] bg-white`, 바탕 `#f5f6f8`, 글자 `#18181b`, 보조 `#71717a`, 선 `#eceef1`/`#f1f2f4`, 주 버튼 검정 `#18181b`, 선택·지금 단계 파랑 `#2563eb`(옅은 바탕 `#eff6ff`), 완료·더함 초록 `#16a34a`/`#15803d`(옅은 `#f0fdf4`), 줄어듦 빨강 `#dc2626`. 주황·노랑 금지.
- 기능키·명령 바코드·라우트·API·쿼리 키는 바꾸지 않는다. 기존 기능은 지우지 않는다.
- 테스트가 잡는 역할·이름(버튼 이름, region/label/dialog 이름)은 유지한다. 시안 문구로 바꾸는 경우(아래 태스크에 적힌 것만) 스펙을 같은 커밋에서 고친다.
- 주석은 달지 않는다(로직 흐름 한 줄만 예외). 이슈 번호·특수 인용부호 금지. 논리 단위 사이 빈 줄.
- 시안에 있는데 데이터가 없는 값(예: 평소 선반)은 지어내지 않고 그 줄을 뺀다.

## Review Focus

1. 단계 화면에서 스캔이 실패(없는 바코드·다른 창고 선반)했을 때 단계가 앞으로 넘어가면 안 된다 — 지시 문장은 그대로, 오류 문구가 보여야 한다.
2. 핸디 폭(390px)에서 버튼 줄·표가 넘치지 않아야 한다 — 핸디 분기는 한 칸으로 쌓고 끝내는 버튼은 화면 아래.
3. 목록이 비었을 때(배치 0개, 입고 내역 0건, 복귀 대기 0개, 고른 칸 0개) 빈 카드와 안내 문구가 나와야 한다.
4. 불러오기 실패 시 기존 `LoadFailure` 가 그대로 보여야 한다 — 새 카드 안으로 옮기면서 빠뜨리지 말 것.
5. 권한 없는 동작(재고 조정·입고 취소)은 지금처럼 막혀 있어야 한다.

각 항목은 해당 화면 태스크의 테스트 단계에 한 줄씩 들어 있다.

---

## 진행 방식 (태스크마다)

통합 브랜치 `feat/warehouse-subscreens` 에서 이슈 브랜치를 따고(`feat/wh-<이슈번호>-<짧은이름>`), 구현 → 커밋 → Codex 리뷰 서브에이전트(읽기 전용) → 메인 Claude 가 지적을 판정·반영 → PR(`Closes #N`, base 통합 브랜치, `--assignee @me`) → CI → 스쿼시 머지 → 브랜치·워크트리 정리 → 다음 태스크. 끝나면 통합 브랜치를 develop 에 스쿼시 머지하고 물류앱만 배포한다.

---

### Task 1: 간편 입고 스캔 카드 (#1849)

**Files:**
- Modify: `src/domains/inbound/QuickInboundScreen.tsx`
- Test: `src/domains/inbound/QuickInboundScreen.test.tsx`

**결정:**
- 스테이션: 왼쪽 흰 칸(제목 `바코드 스캔 · 간편 입고`, 오른쪽 위 총 수량 `N개`, 방금 더한 상품 한 줄 초록 안내, 담은 상품 목록, 아래 `닫기` / 검정 전폭 주 버튼, 그 아래 `입고하면 적치 대기로 넘어가요`) + 오른쪽 스캔 영역(갈색 그라데이션 `radial-gradient(ellipse at 50% 45%,#a78c6c 0%,#76614a 55%,#2d241c 100%)`, 마지막으로 찍은 상품 카드와 초록 수량 배지, `스캐너로 상품 바코드를 찍으세요`). `QuickCatalog`·`BarcodeInput`·`WarehousePicker` 는 오른쪽 영역 아래쪽 흰 카드로 옮긴다.
- 방금 찍은 줄: 초록 테두리 `box-shadow: inset 0 0 0 2px #16a34a` + `방금 찍음 +1`. 마지막 스캔 상품 id 를 상태로 들고 있는다.
- 주 버튼 이름은 `N개 입고하기`(N = 총 수량)로 바꾸고 기존 F10 키 표시는 그대로 붙인다. 테스트의 `/입고 등록$/` 는 `/개 입고하기$/` 로 고친다.
- 핸디: 위 290px 스캔 영역 + 아래 흰 시트(`찍은 상품 N종` · 총 수량, 목록, 전폭 주 버튼). 기존 하단 고정 줄은 이 시트로 대체한다. `담은 상품 n종 · m개` 문구가 테스트에 있으면 시트 머리에 그 문구를 그대로 쓴다.
- 평소 선반: `useSkuByBarcode` 결과에 기본 위치가 없으면 그 줄을 그리지 않는다.

- [ ] **Step 1:** 테스트 추가 — `방금 찍은 상품을 초록 테두리로 표시한다`: 같은 바코드를 두 번 스캔 → 그 줄 안에 `방금 찍음 +1` 텍스트, 주 버튼 이름 `2개 입고하기`.
- [ ] **Step 2:** 실행해서 실패 확인. `npx vitest run src/domains/inbound/QuickInboundScreen.test.tsx --maxWorkers=2` → FAIL(문구 없음).
- [ ] **Step 3:** 위 결정대로 구현. 기존 `/입고 등록$/` 단언을 `/개 입고하기$/` 로 바꾼다.
- [ ] **Step 4:** 같은 명령 + `InboundWorkflow.runtime.test.tsx staffNames.test.tsx ReliabilityReview.test.tsx` → PASS, `npx tsc -b` 0.
- [ ] **Step 5:** 커밋 `[물류앱] 간편 입고를 시안의 스캔 카드로 바꾼다`.

### Task 2: 상품 상세 (#1850)

**Files:**
- Modify: `src/domains/inventory/SkuStockCard.tsx`, `src/domains/inventory/InventoryLookupScreen.tsx`(selected 분기)
- Test: `src/domains/inventory/InventoryLookupDetail.test.tsx`, `SkuDetailScreen.test.tsx`

**결정:**
- 스테이션 selected 분기: 위 두 칸 그리드 — 왼쪽 카드(사진 130×140, SKU 배지 `#eef2ff`/`#4f5fbf`, 상품명 20px, 옵션·바코드, 숫자 4칸 `현재고·출고 예약·가용·적치 대기`, 버튼 3개 `재고 조정·재고 이동·라벨 출력`), 오른쪽 카드 `N개 위치`(선반·상태·수량 `#4f6bed`, 머리에 `합계 N개`). 아래 두 칸 — `이 상품을 기다리는 주문`(기존 `WaitingOrdersNote` 내용), `최근 변동`(기존 `StockHistoryPanel`).
- `‹ 목록으로` 버튼과 기존 label·region 이름(`현재고`, `수불 이력`, `라벨 출력`, `재고 조정`, `SKU 라벨`)은 유지한다. `재고 이동` 은 `/movement?sku=` 가 없으면 `/movement` 로 가는 Link.
- `SkuDetailScreen`(라우트 `/inventory/$sku`)이 같은 컴포넌트를 쓰므로 그쪽 단언(`실재고 40 · 예약 5 · 가용 35` 등)은 지키거나 같은 커밋에서 고친다.
- 핸디: 카드 하나에 사진 72px·이름, 숫자 4칸 한 줄, `N개 위치` 목록, `이 상품을 기다리는 주문`·`최근 변동` 은 한 줄 요약 버튼(누르면 펼침), 버튼 3개 한 줄.

- [ ] **Step 1:** 테스트 — `상세는 위치 카드에 합계를 보여 준다`: region `N개 위치` 안에 `합계 52개` 류 텍스트. 핸디 테스트 — `핸디는 최근 변동을 눌러야 펼친다`.
- [ ] **Step 2:** 실패 확인.
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** `InventoryLookupDetail.test.tsx InventoryLookupScreen.test.tsx SkuDetailScreen.test.tsx` PASS, tsc 0.
- [ ] **Step 5:** 커밋 `[물류앱] 상품 상세를 시안 모양으로 바꾼다`.

### Task 3: 재고 이동 — 단계 머리, 선반 상세 이동 칸, 단계형 재고 이동 (#1851)

**Files:**
- Create: `src/station/ui/WorkSteps.tsx`, `src/station/ui/WorkSteps.test.tsx`
- Modify: `src/station/locations/LocationsScreen.tsx`(ShelfDetail), `src/domains/movement/MovementScreen.tsx`, `src/station/outbound/__fixtures__/renderStation.tsx`(라우트 `/movement` 추가)
- Test: `src/station/locations/LocationsScreen.test.tsx`, `src/domains/movement/MovementScreen.test.tsx`

**Interfaces:**
- Produces: `WorkSteps({ steps, current, instruction, hint, compact }: { steps: { title: string; value?: string }[]; current: number; instruction: string; hint?: string; compact?: boolean }): JSX.Element` — 끝난 단계 초록 체크, 지금 단계 파랑 테두리 `inset 0 0 0 2px #2563eb` + `#eff6ff`, 아직은 회색. `instruction` 은 `h2`(스테이션 26px, compact 21px). 각 단계는 `aria-current="step"` 로 지금 단계를 표시한다. compact(핸디)는 원+제목만.

**결정:**
- ShelfDetail: 상품 줄마다 `재고 이동` 버튼(`{상품명} 재고 이동`). 누르면 오른쪽에 파랑 테두리 이동 칸: 제목 `{상품명} 옮기기`, `{선반} 에서 꺼낼 수량과 받을 선반을 고르세요`, 수량 −/+ · `/ 최대` · `전부`, 받을 선반(`useLocationSearch` 로 같은 창고 선반 8개 + 스캔하면 선택), `취소` / `{선반} 로 N개 옮기기`(선반 미선택이면 비활성 `받을 선반을 고르세요`). `useMoveStock` 사유는 `MOVE_REASONS` 의 재배치 값. 아무것도 안 눌렀을 때 오른쪽은 안내 카드 `재고 이동` / `왼쪽 상품 줄의 재고 이동을 누르면 여기서 수량과 받을 선반을 고를 수 있어요`. 최근 변동 카드는 그 아래.
- MovementScreen: 맨 위에 `WorkSteps`(꺼낼 선반 → 상품과 수량 → 받을 선반). 단계와 지시문은 기존 상태에서 계산: 출발 미선택 → 0 `꺼낼 선반 바코드를 찍으세요`, 출발 선택·상품 미선택 → 1 `옮길 상품을 고르세요`, 이동 창 열림 → 2 `옮겨 놓은 선반의 바코드를 찍으세요`. 기존 dialog(`재고 이동`, `이동 확인`)·section 이름은 유지. 오른쪽 칸 `방금 이동한 내역`.
- 핸디: Movement 는 `WorkSteps compact`, 끝내는 버튼은 하단 메뉴 위. ShelfDetail 핸디는 이동 칸을 목록 아래로 쌓는다.

- [ ] **Step 1:** `WorkSteps.test.tsx` — `지금 단계에 aria-current 를 단다`(current=1 이면 두 번째 항목만 `aria-current="step"`), `끝난 단계는 완료로 읽힌다`(첫 항목 접근 이름에 `완료`).
- [ ] **Step 2:** LocationsScreen 테스트 — `선반 상세에서 상품을 받을 선반으로 옮긴다`: `A-01 열기` → `젤 패드 재고 이동` → 수량 + → 받을 선반 `A-02` → `A-02 로 2개 옮기기` → POST `/movement/move` body 에 `quantity:2`. 받을 선반 없으면 버튼 비활성. MovementScreen 테스트 — `없는 선반 바코드면 단계가 그대로다`(Review Focus 1).
- [ ] **Step 3:** 실패 확인.
- [ ] **Step 4:** 구현.
- [ ] **Step 5:** `WorkSteps.test.tsx LocationsScreen.test.tsx MovementScreen.test.tsx router.test.tsx` PASS, tsc 0.
- [ ] **Step 6:** 커밋 `[물류앱] 재고 이동: 선반 상세 이동 칸과 단계형 재고 이동`.

### Task 4: 배치 현황 카드 (#1852)

**Files:**
- Modify: `src/station/batches/BatchStatusScreen.tsx`
- Test: `src/station/batches/BatchStatusScreen.test.tsx`

**결정:**
- 위 숫자 카드 4개(`진행 중 배치`, `검수 남은 상자`, `오늘 완료`, `보충 대기`) — 이미 불러오는 배치 목록·`useBatchProgress`·`usePendingRefills` 에서 계산.
- 목록을 3열 카드로: 시각·배치 번호, 상태 칩(`송장 출력 전` 회색 / `검수 중` `#eff6ff`·`#1d4ed8` / `완료` `#f0fdf4`·`#15803d`), `N / M 상자 검수` + 진행 막대(완료면 초록), 대표 상품 외 N종. 카드마다 주 버튼 하나: 출력 전 `송장 일괄 출력`(기존 `BatchLabelPrintButton`), 검수 중 `검수 이어하기`(F1 출고 검수로), 완료 `상자 보기`; 옆에 `상세`(기존 상세 열기, 버튼 이름은 배치 번호를 접근 이름에 포함해 기존 `B-1002` 단언 유지).
- 오른쪽 360px 칸 `보충 대기`. 빈 배치는 `빈 배치 N개 보기/접기` 유지. 배치 상세(region `배치 상세`)는 카드 아래 전폭으로 그대로.
- 핸디 없음(이 라우트는 핸디에서 `OutboundQueueScreen`).

- [ ] **Step 1:** 테스트 — `배치 카드는 상자 검수 진행을 숫자로 보여 준다`(`3 / 5 상자 검수`), `진행 중인 배치가 없으면 안내만 보인다`(Review Focus 3, 기존 문구 `진행 중인 배치가 없어요.`).
- [ ] **Step 2~4:** 실패 확인 → 구현 → `BatchStatusScreen.test.tsx` 와 `src/station/outbound` 스펙 PASS, tsc 0.
- [ ] **Step 5:** 커밋 `[물류앱] 배치 현황을 배치 카드로 바꾼다`.

### Task 5: 입고 내역 (#1853)

**Files:**
- Modify: `src/domains/inbound/InboundHistoryScreen.tsx`
- Test: `src/domains/inbound/InboundHistoryScreen.test.tsx`

**결정:**
- 위 줄: 종류 알약(`전체`·`발주 입고`·`선적 입고`·`간편 입고`, 응답의 입고 종류로 화면에서 거름) + 오른쪽 기간(`시작일`~`종료일`)과 기존 `입고 상태` 선택.
- 날짜별 카드(오늘은 `M월 D일 오늘`), 머리에 `N건 · M개`(+ 취소 있으면 `· 취소 K개`). 표 열: 시각·종류·상품(사진·이름·발주/선적 번호)·수량·상태 칩·동작. listitem 이름 `"{date} {time} 입고내역"` 은 유지.
- 입고 취소: 줄 아래 회색 확인 칸 `입고존에 있는 {상품} N개를 빼고 입고를 취소할까요?` / `재고에서 N개가 빠져요` / `아니요`·`입고 취소`. 실제 취소는 기존 `CancelReceiptDialog` 의 같은 호출을 쓴다(다이얼로그 대신 줄 안 확인). 취소 못 하는 줄은 이유를 회색 글씨로(`이미 적치해서 취소 불가` 등 기존 판정 문구). 취소된 줄은 흐리게. 핸디는 지금처럼 `스테이션에서 취소해요`.
- 핸디: 날짜 카드 안 줄을 두 줄 쌓기(상품 / 수량·상태).

- [ ] **Step 1:** 테스트 — `입고 취소는 줄 아래에서 확인한다`(`코튼셔츠 입고 취소` → 텍스트 `/빼고 입고를 취소할까요/` → `입고 취소` → 기존 취소 요청 1회), `종류 알약으로 간편 입고만 본다`, `권한이 없으면 취소 버튼이 없다`(Review Focus 5).
- [ ] **Step 2~4:** 실패 확인 → 구현 → `InboundHistoryScreen.test.tsx` PASS, tsc 0.
- [ ] **Step 5:** 커밋 `[물류앱] 입고 내역을 날짜별 카드와 줄 안 취소 확인으로 바꾼다`.

### Task 6: 실사 (#1854)

**Files:**
- Modify: `src/domains/stocktaking/SessionCountScreen.tsx`, `SessionListScreen.tsx`, `VarianceReviewScreen.tsx`
- Test: 같은 이름의 `.test.tsx` 셋

**Interfaces:** Consumes `WorkSteps` (Task 3).

**결정:**
- 세는 화면: `WorkSteps`(선반 찍기 → 상품 세기 → 이 선반 끝내기). 선반 미스캔 0 `세기 시작할 선반 바코드를 찍으세요`, 스캔 후 1 `{선반} 선반의 상품을 하나씩 찍으세요` + 힌트 `찍을 때마다 1개씩 세요. 많으면 수량을 직접 입력해도 돼요`. 상품 목록 줄: 사진·이름·SKU, `센 수량 N` 또는 `아직 세지 않음`, 센 줄에 `다시 세기`. 지금 찍은 줄 `#eff6ff`. 예상 수량은 표시하지 않는다(지금 안 보이면 그대로). 아래 `수량 직접 입력` + 검정 `이 선반 다 셌어요`. 오른쪽 340px 칸 `선반 N / M 끝` + 진행 막대 + 선반별 칩(`끝`·`세는 중`·`남음`) + `차이 확인하고 실사 마치기`(기존 `/차이 확인/` 이동).
- 목록·차이 확인 화면은 카드·칩 모양만 맞춘다.
- 클래스 단언(`w-full` 핸디, `justify-end` 스테이션, 머리 `.flex` 안 버튼)은 지킨다.
- 핸디: `WorkSteps compact`, `이 선반 다 셌어요` 는 하단 메뉴 위 고정.

- [ ] **Step 1:** 테스트 — `선반을 찍기 전에는 첫 단계다`(aria-current 가 `선반 찍기`), `선반을 찍으면 상품 세기 단계로 넘어간다`, `없는 선반이면 첫 단계에 머문다`(Review Focus 1).
- [ ] **Step 2~4:** 실패 확인 → 구현 → 실사 스펙 셋 PASS, tsc 0.
- [ ] **Step 5:** 커밋 `[물류앱] 실사 세는 화면을 단계형으로 바꾼다`.

### Task 7: 제조 완료 (#1855)

**Files:**
- Modify: `src/domains/inventory/ManufactureSelectScreen.tsx`, `src/domains/inventory/AdjustStockScreen.tsx`(mode="manufacture" 분기만)
- Test: `ManufactureSelectScreen.test.tsx`, `ManufactureJourney.test.tsx`, `AdjustStockScreen.test.tsx`

**Interfaces:** Consumes `WorkSteps` (Task 3).

**결정:**
- 선택 화면: `WorkSteps`(만든 상품 찍기 → 만든 수량 → 등록) current 0, 지시문 `만든 상품의 바코드를 찍으세요`, 스캔 칸·`SkuPicker` 는 카드 안. 오른쪽 `오늘 등록한 제조`는 데이터가 없으면 그리지 않는다.
- 수량 화면(AdjustStock manufacture): current 1, 지시문 `몇 개 만들었나요?` + 힌트 `등록하면 재고에 바로 더해져요`, 상품 카드(사진·이름·SKU·`다른 상품이면 다시 찍으세요`), 큰 −/+ 수량(기존 `NumberPad`/`QuantityInput` 유지) + `+10`·`+50`, 검정 전폭 `제조 완료 N개 등록`. 기존 확인 다이얼로그 `제조 완료를 등록할까요?` 유지. 조정 모드(`재고 조정`)는 손대지 않는다.

- [ ] **Step 1:** 테스트 — `제조 수량 화면은 두 번째 단계다`, `+10 을 누르면 수량이 10 늘어난다`.
- [ ] **Step 2~4:** 실패 확인 → 구현 → 세 스펙 PASS, tsc 0.
- [ ] **Step 5:** 커밋 `[물류앱] 제조 완료를 단계형으로 바꾼다`.

### Task 8: 선반 복귀 (#1856)

**Files:**
- Modify: `src/domains/returns/ReturnPutawayScreen.tsx`
- Test: `src/domains/returns/ReturnPutawayScreen.test.tsx`

**Interfaces:** Consumes `WorkSteps` (Task 3).

**결정:**
- 스테이션: 왼쪽 340px `복귀 대기 N개` 목록(사진·이름·`넣을 곳 {선반}`·수량, 지금 줄 `#eff6ff`), 오른쪽 `WorkSteps`(상품 찍기 → 선반 찍기). 상품 미스캔 0 `복귀할 상품을 찍으세요`, 스캔 후 1 `선반에 놓고 선반 바코드를 찍으세요`. 상품 카드 → 화살표 → `여기에 놓으세요` + 선반 코드 44px 800. 스캔 칸, `다른 상품 찍기`, `다른 선반에 놓았어요`. 기존 region(`넣을 곳`, `선반 복귀 완료`, `완료 내역`), list `대기 상품`, label(`복귀 상품 바코드`) 유지.
- 핸디: `WorkSteps compact`, 상품 카드 안에 선반 코드 크게, 아래 `복귀 대기 N개 남음`.
- 대기 0개면 기존 `복귀 대기 0개` 안내 카드(Review Focus 3).

- [ ] **Step 1:** 테스트 — `상품을 찍으면 넣을 선반을 크게 보여 준다`(텍스트 `여기에 놓으세요` + 선반 코드), `대기가 없으면 단계 머리 대신 안내만 보인다`.
- [ ] **Step 2~4:** 실패 확인 → 구현 → PASS, tsc 0.
- [ ] **Step 5:** 커밋 `[물류앱] 선반 복귀를 단계형으로 바꾼다`.

### Task 9: 로케이션 라벨 출력 (#1857)

**Files:**
- Modify: `src/domains/labels/LocationLabelScreen.tsx`
- Test: `src/domains/labels/LocationLabelScreen.test.tsx`

**결정:**
- 세 칸 그리드 `220px / 1fr / 340px`: 왼쪽 `랙 고르기`(랙 버튼, 칸 수, 고른 랙 검정), 가운데 `{랙} 랙 · 뽑을 칸을 누르세요` + `전부 고르기`·`고른 것 비우기` + 칸 격자 4열(고른 칸 파랑, 버튼 이름 `{code} 고르기`/`{code} 빼기` 유지), 오른쪽 region `출력 미리보기` + `라벨 프린터 · {이름}` + 검정 전폭 `라벨 N장 출력`. 기존 `랙 전체 출력`·`고른 칸 출력`·위치 코드 검색은 이 틀 안(가운데 머리 줄)에 둔다. 출력 방식 토글(`칸 선택`/`랙 전체`)이 있으면 주 버튼 문구가 그것을 따른다.
- 고른 칸 0개면 주 버튼 비활성 + `찍을 라벨이 없어요`(Review Focus 3).

- [ ] **Step 1:** 테스트 — `고른 칸 수만큼 출력 버튼에 장 수가 붙는다`(`라벨 2장 출력`), `고른 칸이 없으면 출력 버튼이 꺼진다`.
- [ ] **Step 2~4:** 실패 확인 → 구현 → PASS, tsc 0.
- [ ] **Step 5:** 커밋 `[물류앱] 로케이션 라벨 출력을 랙·칸 격자로 바꾼다`.

---

## 마무리

- 통합 브랜치에서 `npx tsc -b && npx vitest run --maxWorkers=2` 전체(알려진 localStorage 8~9건 제외 0 실패).
- 통합 PR → develop 스쿼시 머지(`Closes #1848`) → 물류앱 live 빌드 + `release-live.sh` → `latest.json` 버전 확인.
