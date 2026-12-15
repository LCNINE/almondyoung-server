# 물류앱 출고 검수 화면 개편 (계획 2a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 계획 1에서 미룬 작은 지적 다섯 건을 고치고, 화면이 자기 동작을 버튼으로 그리는 공용 부품을 만든 뒤, 스테이션 출고 검수 화면을 시안(위 스캔 칸과 할 일 한 문장, 왼쪽 찍은 수 / 담을 수 목록, 오른쪽 지금 찍을 상품 큰 사진)으로 바꾼다.

**Architecture:** `ActionRegistry` 에 "화면이 직접 그린 동작" 표시를 더하고, `ScreenActions` 가 등록된 동작을 버튼(`라벨 F10`)으로 그리며 그 id 를 표시한다. `FunctionKeyBar` 는 표시된 동작을 빼고, 남은 게 없으면 그리지 않는다. 출고 검수(`InspectWork`)는 새 틀 `WorkFrame`(위 문장 · 왼쪽 목록 · 오른쪽 지금 할 것 · 아래 동작 버튼) 안에 기존 데이터(`inspectionRows`, 진행, 결품·빼기 흐름)를 그대로 그린다.

**Tech Stack:** Tauri 2 + React 19, TanStack Router/Query, Tailwind v4, vitest + Testing Library.

**Spec:** 채팅에서 확정한 캔버스 시안(저장소에 링크 없음) — 출고 검수 보드. 확정 사항:
- 위: 큰 스캔 칸, 옆에 `출고 · 송장 … · 9상자 중 4번째` 한 줄과 `상품을 찍으세요` 큰 문장.
- 왼쪽: `이 상자에 담을 상품 · 찍은 수 / 담을 수`, 머리에 상자 전체 `1 / 3` 큰 숫자. 줄마다 사진·선반(파랑)·상품명·바코드·`0 / 1`. 지금 찍을 줄은 굵은 테두리, 다 찍은 줄은 흐리게 `다 찍음`.
- 오른쪽: 지금 찍을 상품의 큰 사진, 선반 코드 크게, 상품명, `N개만 찍으면 돼요`.
- 목록 아래 버튼: 상품이 없어요(결품) · 이 상자 내려놓기 · 그 밖의 동작, 오른쪽 끝에 빨간 `찍지 않고 강제 출고 F10`. 버튼마다 키 표시.
- 계획 1 미룬 지적 시안 다섯 장(좁은 창, 포커스, 엉뚱한 상품, 적치 0, 주소 검사)의 "고치면" 쪽.

## Global Constraints

- 작업 경로 `native/warehouse-app`, 워크트리 `.claude/worktrees/feat+warehouse-station-screens`, 브랜치 `feat/warehouse-station-screens` → PR 은 `feat/warehouse-station-integration` 으로.
- 검증: `npx tsc -b && npx vitest run <바뀐 스펙> --maxWorkers=2`, 전체는 Node 24.
- 기능키(F1~F12)·명령 바코드 동작은 그대로. 버튼은 같은 동작을 부른다(같은 `run`).
- 핸디 화면은 바꾸지 않는다(공용 훅을 고칠 때 핸디 스펙도 통과해야 한다).
- 색: 지금 누를 것 파랑 `#1d4ed8`, 위험 동작(강제 출고) 빨강 테두리 `#b91c1c`, 주황·노랑 강조 금지. «» 「」 『』 금지, 설명 주석·이슈 번호 금지, 논리 단위 사이와 return 앞 빈 줄.

## Review Focus

- 같은 동작이 화면 버튼과 기능키 바에 동시에 보이는 순간(이중 클릭·이름 중복).
- 꺼진 동작(enabled=false)의 화면 버튼: 보이되 눌리지 않아야 하고, 기능키 바와 달리 사라지지 않는다.
- 두 번 눌러야 하는 동작(전량·강제출고·상자 빼기의 armed 상태): 버튼 라벨도 `… 확정` 으로 바뀌어야 한다.
- 사진이 없거나 못 불러온 상품: 큰 사진 자리에 회색 상자, 깨진 그림 없음.
- 상자 전부를 찍은 직후(자동 출고): 오른쪽 "지금 찍을 상품"이 비거나 엉뚱한 상품을 가리키지 않는다.

---

### Task 1: 계획 1에서 미룬 작은 지적 다섯 건

**Files:** `src/station/panels/BarPanel.tsx`, `src/station/BottomBar.tsx`, `src/station/StationShell.tsx`, `src/station/panels/rows.tsx`, `src/station/panels/MorePanel.tsx`, `src/domains/outbound/withdraw.ts`, `src/station/outbound/WithdrawWork.tsx`, `src/domains/outbound/WithdrawBoxScreen.tsx`, `src/domains/inbound/queries.ts` · 테스트: `StationShell.test.tsx`, `panels.test.tsx`, `BottomBar.test.tsx`, `Withdraw.test.tsx`, `WithdrawBoxScreen.test.tsx`, `domains/inbound` 적치 대기 스펙.

- [ ] 좁은 창: `BarPanel` 의 bottom 을 고정 76px 가 아니라 띠 높이 + 12px 로(셸이 띠 `ref` 높이를 `ResizeObserver` 로 재서 넘김). 설정 버튼 글자는 `max-w-[280px] truncate`, 전체 이름은 `title`. 테스트: 띠 높이가 120 이면 창 `style.bottom` 이 `132px`.
- [ ] 포커스: 창이 열리면 창 안 첫 버튼·링크로 포커스, 닫히면 연 버튼으로 돌려놓기. 테스트: 더 보기 → 포커스가 첫 `열기`, Esc → 포커스가 `더 보기`.
- [ ] 엉뚱한 상품: `explainRemovalConflict` 에 `skuId: string | null`(찍은 바코드를 그 상자 줄의 `barcodes` 로 찾은 SKU)을 넘겨, 그 SKU 의 `boxQty` 가 줄었을 때만 `taken`. SKU 를 모르면 `null`(원래 안내). 테스트: A 를 남이 뺀 사이 상자에 없는 C 를 찍으면 `이 상품은 이 상자에서 뺄 게 없어요.`
- [ ] 적치 0: `usePutawayPending` 의 queryFn 이 `items` 가 배열이 아니면 던진다(조회 실패로 처리 → 띠는 빈칸). 테스트: 응답 `{}` → 띠 링크 이름이 `적치`.
- [ ] 주소 검사: `PanelLink` 의 `to`·`params` 를 TanStack `LinkProps` 의 타입으로. `MorePanel` 목록도 그 타입. 검증은 `npx tsc -b`(잘못된 경로면 실패) — 런타임 테스트 없음.
- [ ] 커밋: `[물류앱] 띠 창 위치·포커스, 빼는 상자 안내, 적치 숫자, 창 링크 주소 검사를 고친다`

### Task 2: 화면이 직접 그리는 동작 버튼

**Files:** Create `src/station/ScreenActions.tsx`; Modify `src/station/ActionRegistry.tsx`, `src/station/FunctionKeyBar.tsx`, `src/station/actions.ts`; Test `src/station/ScreenActions.test.tsx`, `src/station/StationShell.test.tsx`.

**Interfaces — Produces:**
- `export function ScreenActions(props: { ids: readonly string[]; danger?: readonly string[] }): JSX.Element` — 지금 등록된 동작 중 `ids` 순서대로 버튼. 이름은 `${label} ${keyLabel}`(Esc 는 `Esc`). 꺼진 동작은 `disabled`. `danger` 에 든 id 는 빨간 테두리로 오른쪽 끝. 그리는 동안 그 id 들을 레지스트리에 "화면에 있음"으로 표시하고, 사라지면 해제.
- `functionBarItems(resolved, shown: ReadonlySet<string>)` — `shown` 에 든 id 는 뺀다. 남은 게 없고 키 안내도 없으면 `FunctionKeyBar` 는 아무것도 그리지 않는다.

- [ ] 테스트: 화면이 F7·F8 동작을 등록하고 `<ScreenActions ids={['probe-qty']} />` → 버튼 `수량 F7` 이 화면에 있고 기능키 바에는 없음, F8 은 바에 남음. 버튼 클릭 = `run` 1회. 꺼진 동작 버튼은 disabled. 화면 버튼만 남고 바가 비면 toolbar `기능키` 없음.
- [ ] 구현 → 통과 → 커밋 `[물류앱] 화면이 자기 동작을 버튼으로 그리고, 기능키 바는 그 동작을 뺀다`

### Task 3: 출고 검수 화면 본문

**Files:** Create `src/station/ui/WorkFrame.tsx`, `src/station/outbound/InspectLines.tsx`, `src/station/outbound/CurrentItem.tsx`; Modify `src/station/outbound/InspectWork.tsx`, `src/station/outbound/panels.tsx`(쓰지 않게 된 것만 정리); Test `src/station/outbound/InspectLines.test.tsx`, 기존 `InspectionScreen.test.tsx`·`InspectKeys.test.tsx`·`ShortPick.test.tsx`·`CancelWaiting.test.tsx`·`panels.test.tsx`.

**Interfaces — Produces:**
- `export function WorkFrame(props: { meta: ReactNode; sentence: ReactNode; scan: ReactNode; list: ReactNode; side: ReactNode; actions: ReactNode }): JSX.Element` — 위 줄(스캔 칸 + 메타·문장), 가운데 좌우(왼쪽 넓게 `list`, 오른쪽 `side`), 목록 아래 `actions`. 입고·적치·반품(계획 2b·2c)이 그대로 쓴다.
- `export function InspectLines(props: { rows: InspectionRow[]; total: { scanned: number; ordered: number } }): JSX.Element` — `<ol aria-label="이 상자에 담을 상품">`, 줄마다 사진(72px)·선반 코드·이름·`scanned / ordered`, 지금 줄 `aria-current="true"`, 다 찍은 줄 `다 찍음`.
- `export function CurrentItem(props: { row: InspectionRow | null }): JSX.Element` — region `지금 찍을 상품`: 큰 사진(없으면 회색), 선반 코드, 이름, `N개만 찍으면 돼요`. `row` 가 없으면 `모두 찍었어요`.
- 지금 줄 = 다 찍지 않은 첫 줄(`inspectionRows` 정렬 순).

- [ ] 테스트(InspectLines·CurrentItem): 세 줄(0/1, 0/1, 1/1) → 첫 줄 aria-current, 셋째 줄 `다 찍음`, 머리 `1 / 3`. CurrentItem 은 첫 줄 선반·이름, 사진 없으면 testid `current-photo-empty`. 모두 찍었으면 `모두 찍었어요`.
- [ ] `InspectWork` 를 `WorkFrame` 으로: meta `출고 · 송장 {포맷} · {받는 분} · {배치 N상자 중 M번째}`(배치 정보 없으면 생략), sentence 는 지금 상태(진행 중 `상품을 찍으세요`, 수량 입력 중 `수량을 넣고 상품을 찍으세요`, armed `한 번 더 누르면 확정돼요`, 취소 대기 `주문이 취소됐어요 · 상자를 빼 주세요`). actions = `<ScreenActions ids={[결품, 내려놓기, 전량, 상자 빼기, 재출력]} danger={[강제출고]} />`. 경고·결과(`SummaryFoot`·`QueueTrouble`·`ScanChecking`)는 문장 아래에 그대로.
- [ ] 기존 스펙이 찾는 이름(heading = 송장번호, status `진행`/`수량`/`취소 대기`, list `최근 스캔`, role alert)은 유지하거나 새 이름으로 함께 고친다. 표(`getByRole('table')`)를 찾던 스펙은 목록 이름으로 바꾼다.
- [ ] 통과(전체 스위트 포함) → 커밋 `[물류앱] 출고 검수 화면을 찍은 수 / 담을 수 목록과 지금 찍을 상품 사진으로 바꾼다`

### Task 4: 출고의 나머지 상태도 같은 틀로

**Files:** Modify `src/station/outbound/InspectionScreen.tsx`, `src/station/outbound/WithdrawWork.tsx`, `src/station/outbound/AfterWithdrawal.tsx`; Test 기존 `InspectionScreen.test.tsx`, `Withdraw.test.tsx`.

- [ ] 빼기(`WithdrawWork`): `WorkFrame` — 문장 `담은 상품을 빼세요`, 왼쪽 `<ul aria-label="뺄 상품">` 을 `뺀 수 / 뺄 수` 줄로, 오른쪽 지금 뺄 상품(선반·이름). actions `<ScreenActions ids={[내려놓기]} />`.
- [ ] 빠진 상자·재출력: `WorkFrame` 으로 감싸고 F4 되돌림 적치·F12 다시 출력을 `ScreenActions` 로.
- [ ] 대기 화면: 문장 `송장을 찍으세요`, 메타에 지금 배치 `남은 상자 N / M`, 아래 배치 카드는 그대로. 확인할 일 F8·재출력 F12 는 `ScreenActions`.
- [ ] 통과(전체) → 커밋 `[물류앱] 출고의 빼기·빠진 상자·재출력·대기 화면도 같은 틀로 그린다`
