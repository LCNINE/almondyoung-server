# 주문·출고 메뉴 STEP 1~4 (조각 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** 주문/출고관리 메뉴를 셀메이트 작업 순서(STEP 1~4)로 다시 짜고, 개발용 화면을 메뉴에서 숨긴다.

**Architecture:** 메뉴 정본은 `apps/admin-web/src/lib/utils/menu.ts` 하나다. 항목에 `step`·`no`·`must`·`alsoActiveOn` 을 더하고 사이드바·모바일 시트·헤더 검색·역할 미리보기가 같은 값을 읽는다. 화면은 이름과 들어가는 길만 바꾸고 동작은 그대로 둔다.

**Tech Stack:** Next.js(app router), TypeScript, Tailwind, jest

**Spec:** GitHub 이슈 #1626 (`gh issue view 1626`), #1392. 시안 https://claude.ai/artifact/EYkHH3BfHMLMrJyuDNrqec

## Global Constraints

- 범위는 #1626 작업 순서 1번이다. 남은 수·완료 표시·단계 띠·화면 개편(2번 이후), 헤더(9번), 상품·재고관리 묶음(8번)은 하지 않는다.
- 화면이 아직 없는 1-4 재고할당, 2-1 배송메시지 확인(STEP 2 전체), 4-1 취소 확인은 메뉴에 넣지 않는다. 번호는 이슈의 번호를 그대로 쓴다(4-2 가 STEP 4 의 첫 항목이어도 된다).
- 숨기는 화면(피킹리스트, 검수발송, 지역별 출고, 위치 최적화)은 메뉴에서만 뺀다. 라우트와 `screen-access.ts` 의 경로 권한은 그대로 둔다.
- 라우트 주소는 하나도 바꾸지 않는다.
- 있는 배지(`hasOutboundPreparationBadge`, `hasConsolidationBadge`, `hasPrintOrderBadge`)는 옮겨 간 항목에 그대로 둔다.
- 특수 인용부호(겹화살괄호, 낫표)를 새로 쓰지 않는다. 배경 설명 주석·CSS 설명 주석·이슈 번호 주석을 달지 않는다. 논리 단위 사이와 `return` 앞은 빈 줄로 나눈다. 한 줄짜리 for·if 를 쓰지 않는다.
- 글자에 주황색을 쓰지 않는다.
- `any`·`as` 캐스팅 금지. 새 의존성 금지.
- jest 는 바뀐 파일의 스펙만 `--maxWorkers=2` 로 돌린다. 개발 서버를 띄우지 않는다.
- 커밋에 Claude 공동저자 줄을 넣지 않는다. push 하지 않는다.

## Review Focus

- `/order/stall-board?stage=track` 은 쿼리가 붙은 메뉴 주소다. 권한 판정이 쿼리를 못 벗기면 4-4 가 아무에게도 안 보인다.
- 역할 첫 화면(`landingPath`)은 서버가 `/^\/[a-z0-9\-/]*$/` 로 막는다. 쿼리가 붙은 주소를 후보에 내면 저장이 400 이 난다.
- `/order/stall-board` 와 `/order/stall-board?stage=reserve` 에서는 정체 보드가, `?stage=track` 에서는 발송 확인이 켜져야 한다.
- `/order/manual-bulk` 에서 1-1 주문입력이 켜져야 한다.
- 사용자가 접은 묶음 안의 화면으로 이동하면 그 묶음이 다시 펼쳐져야 한다.

---

### Task 1: 메뉴 데이터와 판정

**Files:**
- Modify: `apps/admin-web/src/lib/utils/menu.ts`, `apps/admin-web/src/lib/auth/screen-access.ts`, `apps/admin-web/src/lib/auth/role-editor.ts`, `apps/admin-web/src/components/layout/admin-shell.tsx`, `apps/admin-web/src/components/layout/header-search.tsx`, `apps/admin-web/src/features/iam/roles/menu-preview.tsx`
- Test: `apps/admin-web/src/lib/utils/menu.spec.ts`, `apps/admin-web/src/lib/auth/screen-access.spec.ts`, role-editor 스펙(있으면 거기, 없으면 `apps/admin-web/src/lib/auth/role-editor.spec.ts`)

**Interfaces — Produces:**
- `MenuItem` 에 `step?: number`, `no?: string`, `must?: boolean`, `alsoActiveOn?: string[]`
- `menuLabel(item: MenuItem): string` — step 이 있으면 `STEP 1. 주문접수 단계`, no 가 있으면 `1-1. 주문입력`, 둘 다 없으면 title
- `getActiveMenuAndItem(currentPath: string, search?: string)` — `search` 는 `stage=track` 꼴(앞의 `?` 는 있어도 없어도 된다)

메뉴(id 는 기존 항목이면 기존 것을 그대로):

| 묶음 (id) | 항목 |
|---|---|
| (묶음 없음) | `order-history` 주문내역 목록 |
| `step-1` step 1, 주문접수 단계 | `order-input` 1-1 주문입력 `/order/manual-single`, alsoActiveOn `/order/manual-bulk` · `matching` 1-2 자동매칭 `/order/matching` · `consolidation` 1-3 묶음정리 `/order/consolidation` |
| `step-3` step 3, 송장생성 단계 | `waybill-issue` 3-1 송장 출력 `/order/waybill-issue` |
| `step-4` step 4, 상품발송 단계 | `outbound-batches` 4-2 출고 진행 · `direct-ship` 4-3 직배 발송 · `delivery-check` 4-4 발송 확인 `/order/stall-board?stage=track`, must |
| `order-lookup` 조회 | `fulfillments` 상자 찾기 · `stall-board` 정체 보드 · `print-orders` 와우프레스 발주 · `event-failures` 이벤트 실패 |

- [ ] **Step 1:** 실패하는 테스트를 쓴다.
  - `menu.spec.ts`: 주문/출고관리 전체 트리(`[menuLabel, path]`)를 위 표와 통째로 비교한다. 활성 판정 네 가지(`/order/manual-bulk`→`order-input`, `/order/stall-board`+`stage=track`→`delivery-check`, `/order/stall-board`→`stall-board`, `/order/stall-board`+`stage=reserve`→`stall-board`). `/order/fulfillments/abc`→`fulfillments`. 숨긴 네 경로(`/order/picking-list`, `/order/inspection`, `/order/regional-invoice`, `/order/location-optimization`)는 메뉴 어디에도 없다.
  - `screen-access.spec.ts`: 숨긴 네 경로가 `resolveScreenAccess` 로 여전히 풀린다. `fulfillment.order.read` 를 가진 사람에게 `/order/stall-board?stage=track` 항목이 보이고, 없는 사람에게는 안 보인다.
  - role-editor: `landingCandidates(new Set(['fulfillment.order.read']))` 에 `?` 가 든 path 가 없고 `/order/stall-board` 는 있다.
- [ ] **Step 2:** `npx jest --roots ./apps/admin-web --transform '{"^.+\\.(t|j)sx?$":["ts-jest",{"tsconfig":"apps/admin-web/tsconfig.jest.json"}]}' --maxWorkers=2 menu.spec screen-access.spec role-editor` 로 실패를 본다(저장소 루트에서).
- [ ] **Step 3:** 구현. 쿼리는 `resolveScreenAccess` 가 첫머리에서 벗긴다. 활성 판정은 쿼리가 붙은 메뉴의 모든 쿼리 값이 현재 search 와 같을 때만 일치로 보고, 쿼리 있는 일치를 쿼리 없는 일치보다 먼저 고른다. `admin-shell.tsx` 는 `useSearchParams` 를 셸 본체에서 부르지 말고 `<Suspense fallback={null}>` 안의 작은 컴포넌트에서 불러 활성 메뉴를 맞춘다(셸 전체가 CSR 로 떨어지지 않게). 헤더 검색과 역할 미리보기는 `menuLabel` 로 그린다.
- [ ] **Step 4:** 같은 명령이 통과하고 `cd apps/admin-web && npx tsc --noEmit` 이 0 이다.
- [ ] **Step 5:** 커밋 `[admin-web] 주문·출고 메뉴를 STEP 1~4 순서로 다시 짜고 개발용 화면을 숨긴다 (#1626)`

### Task 2: 사이드바와 모바일 시트

**Files:**
- Modify: `apps/admin-web/src/components/layout/sidebar-menu-item.tsx`, `app-sidebar.tsx`, `mobile-nav.tsx`
- Create: `apps/admin-web/src/components/layout/menu-item-title.tsx`
- Test: `apps/admin-web/src/components/layout/sidebar-menu-item.render.spec.tsx`

**Interfaces:**
- Consumes: Task 1 의 `step`·`no`·`must`
- Produces: `MenuItemTitle({ item, tone }: { item: MenuItem; tone: 'sidebar' | 'sheet' })` — STEP 배지, 번호, 제목, 필수 표시를 한 줄로 그린다. 사이드바·플라이아웃(tone 은 밝은 배경이라 `sheet`)·모바일 시트가 같이 쓴다.

시안 값(PC 사이드바, 모든 큰 메뉴에 같이 적용):
- 묶음 머리와 최상위 항목: 높이 38px, 좌우 14px, 모서리 0, 배경 `hsl(217 33% 21%)`, 활성·hover 배경 `sidebar-accent`, 굵기 600
- 하위 항목: 높이 36px, 왼쪽 22px 오른쪽 14px, 모서리 0, 아래 테두리 1px `hsl(217 33% 21%)`, 활성 배경 `primary` 에 흰 글자
- 하위 묶음 `ul`: margin·padding·왼쪽 테두리 0, 간격 0. 바깥 그룹도 좌우 padding 0, 간격 0. 3단 하위가 있는 메뉴는 들여쓰기만 더한다.
- 묶음 아이콘: step 이 있으면 폴더 대신 `STEP n` 배지(11px, 굵기 700, 자간 .04em, 흰 글자, 배경 `hsl(217 33% 34%)`, 모서리 4px, padding 1px 6px). 없으면 지금처럼 폴더
- 번호: `1-1.` 꼴, tabular-nums, 최소 폭 30px
- 필수: 11px, 글자 `hsl(215 20% 80%)`, 테두리 1px `hsl(217 25% 45%)`, 모서리 4px, padding 0 4px, 줄높이 15px
- 시트(밝은 배경): STEP 배지 배경 `#e5e7eb` 글자 `#374151`, 필수 글자 `#4b5563` 테두리 `#d1d5db`, 하위 항목 최소 높이 40px
- 사이드바를 접은 상태(`data-collapsible=icon`)와 펼쳐 보이기(peek)는 지금 동작을 유지한다.

펼침: 사이드바와 모바일 시트의 묶음은 기본이 모두 펼침이다. `expandedItems` 를 `collapsedItems` 로 뒤집고, 활성 항목이 바뀌면 그 부모를 접힘 목록에서 뺀다. 시트 `NavSection` 의 처음 값은 펼침. 큰 메뉴(`TopMenuSection`)는 지금처럼 현재 메뉴만 펼친다.

- [ ] **Step 1:** 실패하는 렌더 테스트. 기존 `*.render.spec.tsx` 의 관례를 따른다. (a) `step: 3` 묶음이 `STEP 3` 과 제목을 그린다 (b) `no: '4-4', must: true` 항목이 링크로 나오고 이름에 `4-4.`, 제목, `필수` 가 있다 (c) step 없는 묶음은 STEP 을 그리지 않는다 (d) 아무것도 접지 않으면 하위 링크가 바로 보인다.
- [ ] **Step 2:** `npx jest --roots ./apps/admin-web --transform '{"^.+\\.(t|j)sx?$":["ts-jest",{"tsconfig":"apps/admin-web/tsconfig.jest.json"}]}' --maxWorkers=2 sidebar-menu-item` 실패 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** 통과, `cd apps/admin-web && npx tsc --noEmit` 0
- [ ] **Step 5:** 커밋 `[admin-web] 사이드바와 모바일 메뉴에 단계·번호·필수를 그리고 기본으로 펼친다 (#1626)`

### Task 3: 화면 이름과 주문입력 탭, 발송 확인

**Files:**
- Create: `apps/admin-web/src/features/order/input/order-input-tabs.tsx`
- Modify: `features/order/input/manual-single/components/index.tsx`, `features/order/input/manual-bulk/components/index.tsx`, `features/order/stall-board/template/index.tsx`, `features/order/{matching,consolidation,outbound-batches,direct-ship,fulfillments}/template/index.tsx`, `features/order/outbound-preparation/template/OutboundPreparationTemplate.tsx`, `components/layout/shipment-menu-badges.tsx` 와 아래 문구가 든 파일(모두 `apps/admin-web/src` 아래)
- Test: 문구가 바뀐 파일의 기존 스펙, `features/order/input/order-input-tabs.render.spec.tsx`

화면 제목: 1-1 주문입력(건별·대량 둘 다) / 1-2 자동매칭 / 1-3 묶음정리 / 3-1 송장 출력 / 4-2 출고 진행 / 4-3 직배 발송 / 상자 찾기 / 정체 보드(그대로). 번호와 이름은 띄어쓰기 하나로 잇는다(`3-1 송장 출력`). 출고 진행 부제의 영어(shipment, claim, custody)는 `현장이 배치마다 어디까지 했는지 봐요.` 로 바꾼다.

주문입력 탭: 제목 아래에 건별(`/order/manual-single`)·대량(`/order/manual-bulk`) 링크 두 개. 높이 32px, 지금 화면은 `aria-current="page"` 와 채운 버튼, 다른 쪽은 테두리 버튼. `Button asChild size="sm"` 을 쓴다.

발송 확인: 주소의 `stage` 가 `track` 이면 제목을 `4-4 발송 확인` 으로 하고 `StageBand` 를 그리지 않는다. 목록은 `track` 단계다. 그 외에는 지금과 같다.

문구 규칙: 문장이 **갈 화면의 이름**으로 옛 메뉴 이름을 부르면 새 이름으로 바꾼다. 누르는 버튼 이름이나 하는 일(출고 준비가 시작된 주문, 출고 준비할까요, 이어서 출고 준비, 이 상자 출고 준비)은 2번 조각이 버튼을 바꿀 때까지 그대로 둔다. 물류앱 화면 이름(물류앱 출고 배치)과 개체 이름(출고 배치를 만들다, 출고주문 생성)도 그대로 둔다. 바꿀 곳:

| 파일 | 지금 | 바꿈 |
|---|---|---|
| `features/order/fulfillments/detail/shipment-actions.tsx` `recall-notice.ts` `shipment-tab.tsx` 148·738, `features/order/stock-priority/stock-priority-copy.ts` 17 | 출고 준비에서 / 출고 준비로 돌아가요 | 송장 출력에서 / 송장 출력으로 돌아가요 |
| `features/order/fulfillments/detail/stuck-waybill.ts` | 출고 준비 화면에서 | 송장 출력 화면에서 |
| `features/order/fulfillments/detail/shipment-tab.tsx` 144 | 다음: 출고 준비 — | 다음: 송장 출력 — |
| `features/order/fulfillments/detail/consolidation-progress-panel.tsx` | 출고 배치 화면에서 | 출고 진행 화면에서 |
| `features/order/input/manual-single/components/index.tsx` | 바로 출고 준비로 넘어가고, 출고 창고는 출고 준비에서 정해집니다 / 출고 준비로 넘어갑니다 | 바로 송장 출력으로 넘어가고, 출고 창고는 송장 출력에서 정해집니다 / 송장 출력으로 넘어갑니다 |
| `features/order/one-order-direct/direct-delivery-copy.ts` | 직배 운영 화면 | 직배 발송 화면 |
| `features/order/one-order-direct/direct-delivery-dialog.tsx` | 출고 준비 직배송 송장 기다림 | 송장 출력 직배송 송장 기다림(기존 부호 유지) |
| `features/order/outbound-preparation/components/prepare-dialog.tsx` 426·454 | 출고 배치 열기 | 출고 진행 열기 |
| 같은 파일 550 | 남은 상자는 출고 준비에서 | 남은 상자는 송장 출력에서 |
| `features/order/outbound-preparation/preparation-model.ts` 371 앞부분, `OutboundPreparationTemplate.tsx` 545·557 | 출고 준비 목록 / 출고 준비 내역 | 송장 출력 목록 / 송장 출력 내역 |
| `features/inventory/stocktaking/reservation-impact.ts` | 출고 준비에서 그 주문을 | 송장 출력에서 그 주문을 |
| `features/order/fulfillments/components/detail/index.tsx` | 출고주문 상세(제목) | 상자 찾기 상세 로 바꾸지 말고 그대로 둔다 |
| `features/order/outbound-batches/components/batch-detail-drawer/index.tsx` 423 | 출고주문에서 | 상자 찾기에서 |
| `components/layout/shipment-menu-badges.tsx` | 출고 준비 대기 / 합칠 수 있는 주문 | 송장 출력 대기 / 묶음정리 대기 |

- [ ] **Step 1:** 실패하는 테스트: `order-input-tabs.render.spec.tsx`(현재 화면만 `aria-current`, 링크 주소 둘)와 stall-board 템플릿이 `stage=track` 이면 StageBand 없이 제목 `4-4 발송 확인`, 없으면 StageBand 와 `정체 보드`(기존 템플릿 스펙이 있으면 거기, 없으면 하위 컴포넌트를 mock 한 새 렌더 스펙)
- [ ] **Step 2:** 실패 확인
- [ ] **Step 3:** 구현과 문구 교체, 기존 스펙 기대값 갱신
- [ ] **Step 4:** 바뀐 파일의 스펙 통과, `cd apps/admin-web && npx tsc --noEmit` 0
- [ ] **Step 5:** 커밋 `[admin-web] 주문·출고 화면 이름을 메뉴와 맞추고 주문입력 탭과 발송 확인을 연다 (#1626)`
