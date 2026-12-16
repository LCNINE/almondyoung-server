# 물류앱 작업대 로그인·창고 고르기 (계획 3a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 스테이션의 로그인과 창고 고르기를 작업 화면과 같은 틀(아래 검은 띠)로 바꾼다. 로그인 전에도 아래 띠와 설정이 있고, 지난번 작업자를 반겨 한 번에 다시 들어온다. 창고를 아직 안 골랐으면 작업 화면 대신 창고 고르기가 뜨고, 창고마다 남은 일을 한 줄로 보인다.

**Architecture:** 새 아래 띠 `station/IdleBar.tsx`(다섯 일 자리는 점선으로 비워 둠, 앱 버전, 설정)를 로그인 화면과 창고 고르기 화면이 같이 쓴다. 지난번 작업자는 기기 저장소(`devicePrefs`)의 `almondwms.lastWorker` 한 칸(`{ name, at }`)에 둔다. 창고 고르기의 줄은 `useWorkCounts(창고 id)` 를 창고마다 불러 그린다. core 변경 없음.

**Tech Stack:** Tauri 2 + React 19, TanStack Query, Tailwind v4, vitest + Testing Library.

**Spec:** 캔버스 시안 `물류앱 새 구조 시안`(저장소에 링크 없음)의 보드 `Login`, `Warehouse`, 이슈 #1883 의 「로그인·창고 고르기」.
- 위 왼쪽 `LCNINE WMS`. 가운데 560px 칸.
- 로그인: 큰 제목 `{이름} 님,\n이어서 할까요`, 그 아래 `{창고} · {언제}까지 썼어요`, 파란 큰 버튼 `로그인`, 흰 버튼 `다른 사람으로 로그인`, 안내 `브라우저가 열리고, 로그인하면 이 창으로 돌아와요`.
- 창고 고르기: 제목 `어느 창고에서\n일하나요`, 창고마다 큰 버튼(이름, 아래 줄 `지난번에 쓴 창고 · 출고 9 · 입고 4 · 적치 50 · 반품 5`), 지난번 창고는 파란 3px 테두리. 아래 `나중에 아래 띠의 설정에서 바꿀 수 있어요`.
- 아래 띠: 점선 테두리 `출고` `입고` `적치` `반품` `찾기`, 오른쪽 `앱 0.1.N` 과 `설정`.

**시안에 없어 정한 것:**
1. **지난번 작업자가 없으면**(처음 쓰는 PC, 다른 사람으로 로그인을 누른 뒤) 제목은 `로그인하고 시작할까요`, 둘째 줄과 `다른 사람으로 로그인` 은 없다.
2. **언제**: 오늘이면 `오늘 18:02`, 어제면 `어제 18:02`, 그 전이면 `12월 14일`. 서울 시각. 로그인해 있는 동안 1분마다 지금 시각을 적는다(이름은 작업자 정보를 받았을 때). 로그아웃 때 따로 적지 않는다 — 많아야 1분 어긋난다.
3. **다른 사람으로 로그인**: 기기에 남은 지난번 작업자를 지우고 `prompt=login` 으로 로그인한다. 인증 화면이 브라우저에 남은 계정을 쓰지 않고 로그인을 새로 받는다(작업 오류 화면의 다시 로그인은 앱 토큰만 지워 브라우저 계정이 남는다). 지난번 작업자 기록은 이번 작업자 이름을 받은 뒤에만 적는다.
4. **로그인 진행·오류**: 누르면 버튼이 `브라우저에서 로그인하는 중…` 으로 꺼진다. 실패하면 빨간 글 `로그인하지 못했어요 · 다시 눌러 주세요`. 단계 문구(`1/6 discovering…`)는 보이지 않는다.
5. **로그인 전 설정**: 아래 띠의 설정을 누르면 지금 패널(`BarPanel`) 자리에 기기 설정만 연다 — 송장·라벨 프린터, 상품 라벨 크기, 소리. 창고 고르기 화면의 설정에는 `로그아웃` 줄을 더한다.
6. **창고 고르기를 띄우는 때**: 스테이션에 로그인했고 기기에 고른 창고가 없을 때 작업 화면(`StationShell`) 대신 뜬다. 고르면 어느 경로에서 왔든 출고 탭으로 간다. 이미 고른 PC 는 지금처럼 바로 작업 화면이다. 설정의 `창고 바꾸기` 창도 같은 줄 모양으로 바꾸고, 지금 창고가 `지난번에 쓴 창고`(파란 테두리)다.
7. **남은 일 줄**: 넷 중 하나라도 모르면 `불러오는 중…`, 0 인 일은 빼고, 다 0 이면 `남은 일 없음`. 줄은 먼저 볼 것(송장 상태·보충)을 불러오지 않는다(`useWorkCounts(id, { attention: false })`). 지난번 창고면 맨 앞에 `지난번에 쓴 창고`.
8. **실제 창고만**: 창고 목록 API 에는 가상 창고를 가르는 칸이 없어 목록 전부를 보인다. 라이브에는 쓰지 않는 창고 둘(재고·기록 0)이 있지만 그대로 두기로 했다(2026-12-16 사용자 결정).
9. **핸디**: 로그인 화면 가운데 칸은 같이 쓰되 아래 띠는 없다. 핸디의 창고 고르기는 지금 그대로(모바일 계획에서 바꾼다).
10. **앱 버전**: `@tauri-apps/api/app` 의 `getVersion()`. 못 읽으면 버전 글을 빼고 설정만 둔다. 서버 연결 상태는 이번에 넣지 않는다.

---

### Task 1: 아래 띠(로그인 전)·지난번 작업자·로그인 화면

**Files:**
- Create: `src/station/IdleBar.tsx`, `src/station/IdleBar.test.tsx`
- Create: `src/app/lastWorker.ts`, `src/app/lastWorker.test.ts`
- Modify: `src/app/routes/LoginScreen.tsx`, `src/app/routes/LoginScreen.test.tsx`
- Modify: `src/app/routes/RootLayout.tsx` (스테이션의 로그인 화면은 `App` 머리 줄 없이 창 전체)
- Modify: `src/station/StationShell.tsx` (로그인해 있는 동안 지난번 작업자 기록)

- [ ] 실패하는 테스트: `lastWorker` 읽기·쓰기·지우기, `언제` 문구(오늘·어제·그 전, 서울 시각)
- [ ] 실패하는 테스트: 지난번 작업자가 있으면 제목·둘째 줄·두 버튼, 없으면 `로그인하고 시작할까요` 와 버튼 하나, `다른 사람으로 로그인` 은 기록을 지우고 `login` 을 부른다, 실패 문구
- [ ] 실패하는 테스트: `IdleBar` 의 점선 일 자리 다섯, 버전, 설정을 누르면 기기 설정 패널
- [ ] 구현, 물류앱 `npx tsc -b`·바뀐 스펙 통과
- [ ] 커밋

### Task 2: 창고 고르기

**Files:**
- Create: `src/station/warehouse/WarehouseChoices.tsx`, `src/station/warehouse/WarehouseChoices.test.tsx`
- Create: `src/station/warehouse/WarehouseGate.tsx`(창고 고르기 화면 = 제목 + 줄 + 안내 + `IdleBar`)
- Modify: `src/app/routes/AuthedLayout.tsx` (스테이션인데 창고가 없으면 `WarehouseGate`)
- Modify: `src/domains/warehouse/WarehouseDialog.tsx` 또는 `src/station/panels/SettingsPanel.tsx` (스테이션의 창고 바꾸기 창이 `WarehouseChoices` 를 쓴다; 핸디 설정의 `WarehousePicker` 는 그대로)

- [ ] 실패하는 테스트: 창고마다 이름과 남은 일 줄(0 빼기·`남은 일 없음`·`불러오는 중…`), 지난번 창고 표시, 누르면 `setWarehouse` 후 출고 탭
- [ ] 실패하는 테스트: 로그인한 스테이션에 창고가 없으면 고르기 화면, 있으면 작업 화면
- [ ] 구현, `npx tsc -b`·바뀐 스펙 통과
- [ ] 커밋
