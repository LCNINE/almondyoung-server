# 물류앱 스테이션 뼈대 개편 (계획 1/3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 스테이션(PC 작업대) 화면에서 상단 헤더와 하위 탭을 없애고, 아래 검은 띠 하나로 다섯 가지 일을 오가며 먼저 볼 것·더 보기·설정을 그 띠에서 여는 뼈대로 바꾼다.

**Architecture:** `StationShell` 의 머리(헤더 + 하위 탭 줄)를 지우고 `BottomBar` 를 기능키 바 아래에 둔다. 띠의 숫자와 먼저 볼 것 목록은 지금 홈(`StationHome`)이 쓰는 조회를 `useWorkCounts` 하나로 모아 함께 쓴다. 띠의 세 버튼은 띠 바로 위에 뜨는 작은 창(`BarPanel`)을 연다. 스테이션의 `/` 는 출고로 보낸다.

**Tech Stack:** Tauri 2 + React 19, TanStack Router/Query, Tailwind v4, vitest + Testing Library.

**Spec:** 사용자와 함께 확정한 캔버스 시안(채팅에서만 공유, 저장소에 링크를 남기지 않는다). 이 계획에 쓰이는 확정 사항:
- 모든 작업 화면 맨 아래에 검은 띠 하나. 왼쪽에 출고·입고·적치·반품·찾기 다섯 버튼과 남은 수, 오른쪽에 먼저 볼 것(빨간 점과 건수)·더 보기·설정(창고·작업자 이름).
- 상단 헤더, 하위 탭 알약, 홈 현황판은 없다.
- 먼저 볼 것: 급한 일 순서. 취소된 상자에서 상품 빼기 → 결품 상자에서 상품 빼기 → 모자란 상품 채우기. 줄마다 설명 한 줄과 버튼 하나(빼러 가기·채우러 가기).
- 더 보기: 실사, 선반 복귀, 제조 완료 등록, 라벨 출력, 배치 현황, 입고 내역.
- 설정: 작업 창고 바꾸기, 프린터, 로그아웃, 서버 연결 상태와 앱 버전.
- 빼는 중인 상자에서 다른 사람이 먼저 뺀 상품을 찍으면 "다른 사람이 이미 뺐어요. 남은 상품만 빼 주세요.", 상자가 이미 다 빠졌으면 "다른 사람이 이 상자를 이미 다 뺐어요. 이 상품은 바구니에 넣지 마세요."

**이 계획 밖(계획 2·3):** 각 작업 화면 본문(출고 검수의 찍은 수/담을 수와 큰 사진, 입고, 적치, 반품의 찍으면 양품·불량으로 바꾸기·검수 끝내기, 찾기 통합과 수량 직접 입력 + 사유), 로그인·창고 고르기 화면, 모바일(핸디) 화면.

## Global Constraints

- 작업 경로: `native/warehouse-app` (워크트리 `.claude/worktrees/feat+warehouse-station-redesign`).
- 검증: `npx tsc -b && npx vitest run <바뀐 스펙> --maxWorkers=2`. 로컬 전체 스위트는 Node 24(`PATH=~/.nvm/versions/node/v24.14.0/bin:$PATH`)로 돌린다.
- 핸디(`isStationDevice()` 가 false) 화면은 이 계획에서 바꾸지 않는다.
- 기능키(F1~F12) 동작, 명령 바코드, 오류·완료 테두리는 그대로 둔다. 화면에서 지우는 것은 기능키 바(`FunctionKeyBar`)와 상태바(`StatusBar`)라는 표시 줄뿐이다.
- 기능키 표시는 계획 2에서 각 화면의 버튼 안으로 옮긴다(예: `찍지 않고 강제 출고 F10`). 그래서 계획 1만으로는 배포하지 않고 계획 2와 함께 내보낸다.
- 색: 지금 누를 버튼 파랑 `#1d4ed8`, 띠 바탕 `#18181b`, 띠 안 켜진 버튼 흰 바탕·검정 글씨, 급한 점 `#f87171`. 주황·노랑으로 강조하지 않는다.
- 화면 문구에 «» 「」 『』 를 쓰지 않는다. 코드에 설명 주석·이슈 번호를 달지 않는다(로직 흐름 한 줄만 허용). 논리 단위 사이와 return 앞에 빈 줄.
- 커밋 메시지에 셀메이트 이름·Claude 공동저자를 넣지 않는다.

## Review Focus

- 창고를 아직 고르지 않은 스테이션: 띠 숫자는 비우고, 다섯 버튼과 설정은 눌린다(설정에서 창고를 고를 수 있어야 한다).
- 숫자 조회가 실패하거나 느린 동안: 숫자 자리를 비우고 버튼은 그대로 동작한다. 먼저 볼 것은 "확인하지 못했어요"를 보인다.
- 창이 열린 채 바코드를 찍으면: 창을 닫고 스캔은 지금 작업 화면이 받는다.
- 확인창(`ConfirmDialog`)이 열려 있을 때 Esc: 확인창만 닫고 띠의 창은 건드리지 않는다.
- 인쇄 중: 띠와 창이 종이에 나오지 않는다(`print:hidden`).
- 기능키 바를 지운 뒤에도: 지금 화면이 등록한 F키는 눌러서 그대로 돈다.

---

### Task 1: 다른 사람이 먼저 뺀 상품 안내

**Files:**
- Modify: `native/warehouse-app/src/domains/outbound/withdraw.ts`
- Modify: `native/warehouse-app/src/station/outbound/WithdrawWork.tsx`
- Modify: `native/warehouse-app/src/domains/outbound/WithdrawBoxScreen.tsx`
- Test (이미 추가됨): `src/station/outbound/Withdraw.test.tsx`, `src/domains/outbound/WithdrawBoxScreen.test.tsx`, `src/station/outbound/__fixtures__/outboundServer.ts`(빠진 상자면 `SHIPMENT_NOT_WITHDRAWING`)

**Interfaces:**
- Produces: `withdraw.ts` 에
  - `export const TAKEN_BY_OTHER_MESSAGE = '다른 사람이 이미 뺐어요. 남은 상품만 빼 주세요.'`
  - `export const DRAINED_BY_OTHER_MESSAGE = '다른 사람이 이 상자를 이미 다 뺐어요. 이 상품은 바구니에 넣지 마세요.'`
  - `export async function explainRemovalConflict(api: ApiClient, input: { trackingNo: string; warehouseId: string; before: WithdrawalRemoval[]; error: unknown }): Promise<{ kind: 'drained' | 'taken'; message: string; removals: WithdrawalRemoval[] } | null>`

- [x] **Step 1: 실패하는 테스트** — 두 파일에 세 건씩(먼저 뺌, 다 뺌, 상자에 없는 상품) 이미 넣었다.
- [x] **Step 2: 실패 확인** — 4건 실패, 30건 통과 확인함.
- [ ] **Step 3: `explainRemovalConflict` 구현**
  - `ApiError` 이고 code 가 `REMOVAL_NOT_PENDING` 또는 `SHIPMENT_NOT_WITHDRAWING` 일 때만 `/shipments/by-waybill?trackingNo&warehouseId` 를 다시 읽는다. 그 밖이거나 다시 읽기가 실패하면 `null`.
  - 다시 읽은 상자의 `labelState !== 'withdrawing'` 이면 `drained`.
  - 아니면 `boxQty` 합이 `before` 보다 작을 때 `taken`, 같거나 크면 `null`.
- [ ] **Step 4: 두 화면의 catch 에서 부른다** — 결과가 있으면 그 문구를 안내로 쓰고 줄을 `removals` 로 바꾼다. `drained` 면 이후 스캔을 받지 않게 끝난 표시를 켠다. `null` 이면 지금처럼 `errorMessage`. 창고 id 는 `useWarehouse()`.
- [ ] **Step 5: 통과 확인** — `npx vitest run src/station/outbound/Withdraw.test.tsx src/domains/outbound/WithdrawBoxScreen.test.tsx --maxWorkers=2` 전부 PASS.
- [ ] **Step 6: 커밋** — `[물류앱] 빼는 상자에서 다른 사람이 먼저 뺀 상품을 찍으면 그렇다고 알린다`

### Task 2: 일 숫자와 먼저 볼 것 계산

**Files:**
- Create: `native/warehouse-app/src/station/work/workCounts.ts`
- Create: `native/warehouse-app/src/station/work/useWorkCounts.ts`
- Test: `native/warehouse-app/src/station/work/workCounts.test.ts`

**Interfaces:**
- Consumes: `homeStats.ts` 의 `batchRowOf`, `outboundTotals`, `putawayTotals`, `returnTotals`; `BatchLabelState`; `usePendingRefills` 의 줄 타입.
- Produces:
  - `export type AttentionItem = { kind: 'cancel' | 'short'; shipmentId: string; trackingNo: string } | { kind: 'refill'; count: number }`
  - `export function attentionItems(states: readonly BatchLabelState[], refillCount: number): AttentionItem[]` — 취소 대기(`cancelPending === true`)를 먼저, 그다음 빼는 중(`state === 'withdrawing'` 이고 취소 대기가 아님), 마지막에 채우기 한 줄(`refillCount > 0` 일 때). 같은 종류 안에서는 송장 번호 순.
  - `export interface WorkCounts { outbound: number | null; inbound: number | null; putaway: number | null; returns: number | null; attention: AttentionItem[] | null }`
  - `export function useWorkCounts(warehouseId: string | null): WorkCounts` — 창고가 없거나 조회 전·실패면 그 값만 `null`. `outbound` 는 오늘 배치의 남은 상자(`planned - shipped`), `inbound` 는 도착 예정 발주 건수, `putaway` 는 적치 대기 수량, `returns` 는 도착 대기 건수.

- [ ] **Step 1: 실패하는 테스트**

```ts
it('취소 대기를 먼저, 그다음 빼는 중, 마지막에 채우기', () => {
  const states = [
    labelState({ shipmentId: 's-2', trackingNo: '2', state: 'withdrawing', cancelPending: false }),
    labelState({ shipmentId: 's-1', trackingNo: '1', state: 'withdrawing', cancelPending: true }),
    labelState({ shipmentId: 's-3', trackingNo: '3', state: 'external', cancelPending: false }),
  ];
  expect(attentionItems(states, 2)).toEqual([
    { kind: 'cancel', shipmentId: 's-1', trackingNo: '1' },
    { kind: 'short', shipmentId: 's-2', trackingNo: '2' },
    { kind: 'refill', count: 2 },
  ]);
});
it('급한 일이 없으면 빈 목록', () => {
  expect(attentionItems([], 0)).toEqual([]);
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run src/station/work/workCounts.test.ts --maxWorkers=2` → `attentionItems` 없음으로 FAIL.
- [ ] **Step 3: `attentionItems` 와 `useWorkCounts` 구현** — `useWorkCounts` 의 조회는 `StationHome` 의 것을 그대로 옮기고(같은 queryKey 를 써서 캐시를 나눈다), `StationHome` 은 이 계획에서 고치지 않는다.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, `npx tsc -b` 0.
- [ ] **Step 5: 커밋** — `[물류앱] 아래 띠에 쓸 일 숫자와 먼저 볼 것 목록을 계산한다`

### Task 3: 아래 띠

**Files:**
- Create: `native/warehouse-app/src/station/workTabs.ts`
- Create: `native/warehouse-app/src/station/BottomBar.tsx`
- Test: `native/warehouse-app/src/station/workTabs.test.ts`, `native/warehouse-app/src/station/BottomBar.test.tsx`

**Interfaces:**
- Consumes: `WorkCounts`, `AttentionItem` (Task 2).
- Produces:
  - `export type WorkTabKey = 'out' | 'in' | 'put' | 'ret' | 'find'`
  - `export const WORK_TABS: readonly { key: WorkTabKey; label: string; to: StationPath; owns: readonly string[] }[]` — 출고 `/outbound`(owns `/outbound`, `/picking`, `/packing`, `/shipments`), 입고 `/inbound/quick`(owns `/inbound`), 적치 `/putaway`(owns `/putaway`), 반품 `/customer-returns`(owns `/customer-returns`), 찾기 `/inventory`(owns `/inventory`, `/locations`, `/movement`).
  - `export function activeWorkTab(pathname: string): WorkTabKey | null` — 가장 긴 접두어가 이긴다(`/putaway/location-labels` 는 null, 더 보기의 일이다).
  - `export type BarPanelKey = 'attention' | 'more' | 'settings'`
  - `export function BottomBar(props: { counts: WorkCounts; open: BarPanelKey | null; onToggle(panel: BarPanelKey): void; warehouseName: string | null; workerName: string | null }): JSX.Element`

- [ ] **Step 1: 실패하는 테스트**

```ts
// workTabs.test.ts
it.each([
  ['/outbound/batches', 'out'], ['/inbound/history', 'in'], ['/putaway', 'put'],
  ['/customer-returns', 'ret'], ['/locations', 'find'], ['/movement', 'find'],
  ['/putaway/location-labels', null], ['/stocktaking', null], ['/settings', null],
])('%s 는 %s', (path, key) => expect(activeWorkTab(path)).toBe(key));

// BottomBar.test.tsx
it('다섯 일과 남은 수, 켜진 일을 보인다', () => {
  renderBar({ path: '/putaway', counts: { outbound: 9, inbound: 4, putaway: 50, returns: 5, attention: [] } });
  const nav = screen.getByRole('navigation', { name: '작업' });
  expect(within(nav).getByRole('link', { name: '출고 9' })).toHaveAttribute('href', '/outbound');
  expect(within(nav).getByRole('link', { name: '적치 50' })).toHaveAttribute('aria-current', 'page');
  expect(within(nav).getByRole('link', { name: '찾기' })).toBeInTheDocument();
});
it('숫자를 모르면 이름만 보인다', () => {
  renderBar({ path: '/outbound', counts: { outbound: null, inbound: null, putaway: null, returns: null, attention: null } });
  expect(screen.getByRole('link', { name: '출고' })).toBeInTheDocument();
});
it('먼저 볼 것은 건수와 함께, 없으면 0', () => {
  renderBar({ path: '/outbound', counts: { ...EMPTY, attention: [{ kind: 'refill', count: 2 }] } });
  expect(screen.getByRole('button', { name: '먼저 볼 것 1' })).toBeInTheDocument();
});
it('세 버튼은 onToggle 로 창을 연다', async () => {
  const onToggle = vi.fn();
  const { user } = renderBar({ path: '/outbound', counts: EMPTY, onToggle, warehouseName: '부천 물류창고', workerName: '정중식' });
  await user.click(screen.getByRole('button', { name: '설정 · 부천 물류창고 · 정중식' }));
  expect(onToggle).toHaveBeenCalledWith('settings');
});
```

- [ ] **Step 2: 실패 확인** — 두 스펙 FAIL(모듈 없음).
- [ ] **Step 3: 구현** — 띠 높이 64px, `print:hidden`. 켜진 일 링크는 `aria-current="page"`, 열린 창의 버튼은 `aria-expanded="true"`. 창고가 없으면 설정 버튼 이름은 `설정 · 창고를 고르세요`.
- [ ] **Step 4: 통과 확인** — 두 스펙 PASS, `npx tsc -b` 0.
- [ ] **Step 5: 커밋** — `[물류앱] 다섯 일과 먼저 볼 것·더 보기·설정을 담은 아래 띠를 만든다`

### Task 4: 띠 위의 세 창

**Files:**
- Create: `native/warehouse-app/src/station/panels/BarPanel.tsx`
- Create: `native/warehouse-app/src/station/panels/AttentionPanel.tsx`
- Create: `native/warehouse-app/src/station/panels/MorePanel.tsx`
- Create: `native/warehouse-app/src/station/panels/SettingsPanel.tsx`
- Test: `native/warehouse-app/src/station/panels/panels.test.tsx`

**Interfaces:**
- Consumes: `AttentionItem` (Task 2), `BarPanelKey` (Task 3), `WarehouseDialog`, `useSession().logout`, `currentServerReach`, 앱 버전(`getVersion` from `@tauri-apps/api/app`, 실패 시 표시 생략).
- Produces:
  - `export function BarPanel(props: { label: string; onClose(): void; children: ReactNode }): JSX.Element` — `role="dialog"`, 띠 오른쪽 위에 붙고 너비 460px, 닫기 버튼. Esc 와 바깥 클릭으로 닫는다. 단 `modalOpen()` 이 참이면 Esc 를 무시한다.
  - `export function AttentionPanel(props: { items: AttentionItem[] | null; onGo(): void })` — 줄 문구: 취소 `취소된 상자에서 상품 빼기` / `송장 {trackingNo} · 담아 둔 상품을 빼야 해요` / 버튼 `빼러 가기` → `/outbound/withdraw/$shipmentId`; 결품 `결품 상자에서 상품 빼기` / 같은 설명 / `빼러 가기`; 채우기 `모자란 상품 채우기 {count}건` / `다른 선반에서 가져와 채워요` / `채우러 가기` → `/outbound`. 첫 줄 버튼만 파랑. `items === null` 이면 `급한 일을 확인하지 못했어요`, 빈 목록이면 `먼저 볼 일이 없어요`.
  - `export function MorePanel(props: { onGo(): void })` — 실사 `/stocktaking`, 선반 복귀 `/returns/putaway`, 제조 완료 등록 `/inventory/manufacture`, 라벨 출력 `/putaway/location-labels`, 배치 현황 `/outbound/batches`, 입고 내역 `/inbound/history`.
  - `export function SettingsPanel(props: { onGo(): void })` — 작업 창고(바꾸기 → `WarehouseDialog`), 프린터와 기기 설정(→ `/settings`), 로그인한 사람과 로그아웃, 지금 상태바가 보여 주는 것(프린터, 서버 연결, 아직 안 보낸 작업 수) 한 줄씩, 맨 아래 앱 버전. 새로고침·새 배치 알림·개발자 진단도 여기 둔다.
  - `export function useStationTrouble(): boolean` — 상태바가 경고(bad·warn)로 칠할 일이 하나라도 있으면 참. 상태바의 판정 함수를 그대로 쓴다. 띠의 설정 버튼은 참일 때 빨간 점을 붙이고 이름 끝에 ` · 확인할 것 있음` 을 단다.

- [ ] **Step 1: 실패하는 테스트**

```ts
it('먼저 볼 것: 급한 순서로 줄과 버튼, 누르면 그 상자로 가고 창을 닫는다', async () => {
  const onGo = vi.fn();
  const { user, router } = renderPanel(<AttentionPanel items={[
    { kind: 'cancel', shipmentId: 's-1', trackingNo: '910026121591' },
    { kind: 'refill', count: 2 },
  ]} onGo={onGo} />);
  const rows = screen.getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('취소된 상자에서 상품 빼기');
  expect(rows[0]).toHaveTextContent('송장 910026121591');
  expect(rows[1]).toHaveTextContent('모자란 상품 채우기 2건');
  await user.click(within(rows[0]).getByRole('link', { name: '빼러 가기' }));
  expect(router.state.location.pathname).toBe('/outbound/withdraw/s-1');
  expect(onGo).toHaveBeenCalled();
});
it('먼저 볼 것을 확인하지 못하면 그렇게 말한다', () => {
  renderPanel(<AttentionPanel items={null} onGo={vi.fn()} />);
  expect(screen.getByText('급한 일을 확인하지 못했어요')).toBeInTheDocument();
});
it('더 보기: 여섯 가지 일로 간다', () => {
  renderPanel(<MorePanel onGo={vi.fn()} />);
  expect(screen.getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual([
    '/stocktaking', '/returns/putaway', '/inventory/manufacture',
    '/putaway/location-labels', '/outbound/batches', '/inbound/history',
  ]);
});
it('설정: 창고 바꾸기는 창고 고르기를 연다', async () => {
  const { user } = renderPanel(<SettingsPanel onGo={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: '창고 바꾸기' }));
  expect(screen.getByRole('dialog', { name: /작업 창고 선택/ })).toBeInTheDocument();
});
it('확인창이 열려 있으면 Esc 로 띠 창을 닫지 않는다', async () => { /* modalOpen() 참으로 두고 Esc → onClose 미호출 */ });
```

- [ ] **Step 2: 실패 확인** — FAIL(모듈 없음).
- [ ] **Step 3: 구현** — 기존 `WarehouseDialog` 의 실제 접근 이름을 테스트에 맞춘다(다르면 테스트의 이름을 그 다이얼로그에 맞추고 ledger 에 Ruling 으로 남긴다).
- [ ] **Step 4: 통과 확인** — PASS, `npx tsc -b` 0.
- [ ] **Step 5: 커밋** — `[물류앱] 아래 띠에서 여는 먼저 볼 것·더 보기·설정 창`

### Task 5: 셸 교체

**Files:**
- Modify: `native/warehouse-app/src/station/StationShell.tsx`
- Modify: `native/warehouse-app/src/app/routes/ProfileHome.tsx`
- Delete: `native/warehouse-app/src/station/menu.ts`, `native/warehouse-app/src/station/menu.test.ts`
- Test: `native/warehouse-app/src/station/StationShell.test.tsx`, `native/warehouse-app/src/app/router.test.tsx`

**Interfaces:**
- Consumes: `BottomBar`, `BarPanelKey` (Task 3), 세 창 (Task 4), `useWorkCounts` (Task 2).

- [ ] **Step 1: 실패하는 테스트**

```ts
it('머리 메뉴와 하위 탭 없이 아래 띠 하나', async () => {
  await renderShellAt('/outbound/batches');
  expect(screen.queryByRole('navigation', { name: '메뉴' })).toBeNull();
  expect(screen.queryByRole('navigation', { name: '하위 탭' })).toBeNull();
  expect(screen.getByRole('navigation', { name: '작업' })).toBeInTheDocument();
});
it('띠 버튼으로 창을 열고, 다른 버튼은 그 창으로 바꾸고, 다시 누르면 닫는다', async () => { /* attention → more → more */ });
it('창이 열린 채 스캔하면 창을 닫는다', async () => { /* 스캔 이벤트 → dialog 사라짐 */ });
it('일을 옮기면 열린 창을 닫는다', async () => { /* 출고 → 적치 클릭 → dialog 없음 */ });
it('기능키 바가 없어도 화면이 등록한 F키는 돈다', async () => { /* 액션 등록 → F10 → run 호출, 기능키 바 role 없음 */ });
it('프린터를 고르지 않았으면 설정 버튼에 확인할 것 있음', async () => { /* prefs 에 프린터 없음 → 설정 버튼 이름 끝 */ });
// router.test.tsx
it('스테이션의 / 는 출고로 간다', async () => { /* 스테이션 프로필, / → /outbound */ });
it('핸디의 / 는 지금 홈 그대로', async () => { /* 기존 핸디 홈 단언 유지 */ });
```

- [ ] **Step 2: 실패 확인** — FAIL.
- [ ] **Step 3: 구현** — `<header>`, 하위 탭 줄, `FunctionKeyBar`·`StatusBar` 렌더를 지운다. 순서는 `<main>` → `BottomBar`. 기능키 처리(`useStationKeyCapture`, 액션 등록)는 남긴다. 열린 창 상태는 `ShellFrame` 의 `useState<BarPanelKey | null>`, 경로가 바뀌거나 `useScanner` 로 스캔이 오면 `null`. `NewBatchNotice`·개발자 진단 링크·새로고침은 설정 창 안으로 옮긴다. `ProfileHome` 은 스테이션이면 `<Navigate to="/outbound" replace />`. 지금 머리를 찾는 다른 스펙(`aria-label="메뉴"`, `하위 탭`)은 새 띠 기준으로 고친다.
- [ ] **Step 4: 통과 확인** — `npx tsc -b` 0, Node 24 로 전체 `npx vitest run --maxWorkers=2` 실패 0.
- [ ] **Step 5: 커밋** — `[물류앱] 스테이션 머리 메뉴를 걷고 아래 띠 하나로 일을 오간다`
