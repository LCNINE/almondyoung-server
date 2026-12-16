# 물류앱 모바일 작업 화면 틀 (계획 3b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 모바일(핸디 프로필)이 작업대와 같은 작업 화면(출고·입고·적치·반품·찾기)을 세로로 쓴다. 아래에 다섯 일 탭과 남은 수, 기능키 바 대신 큰 버튼. 카메라 스캔은 이번에 넣지 않는다 — 스캐너(키 입력)로 찍는다.

**Architecture:** 핸디도 `StationShell` 안에 그린다. 셸 크롬 컨텍스트(`ShellChromeContext`)에 `mobile` 을 더하고, 모바일이면 셸이 기능키 바·검은 아래 띠 대신 `station/MobileTabBar.tsx`(다섯 칸, 남은 수)와 위 한 줄(창고 이름, 먼저 볼 것·더 보기·설정)을 그린다. 작업 라우트의 핸디 갈래(`isStationDevice() ? 새 화면 : 옛 핸디 화면`)를 걷어 둘 다 새 화면을 쓴다. 작업 화면의 로직은 그대로다 — `WorkFrame` 은 이미 700px 아래에서 세로로 쌓이고, 모바일에서는 버튼 줄을 아래에 붙이고 키 글자를 감춘다.

**Tech Stack:** Tauri 2 + React 19, TanStack Router/Query, Tailwind v4, vitest + Testing Library.

**Spec:** 이슈 #1883 「모바일 작업 화면」「모바일 찾기」, 캔버스 시안 `물류앱 새 구조 시안`(저장소에 링크 없음)의 보드 `MScanOut`·`MFindProduct`. 이번에 가져오는 것: 아래 다섯 탭(검정 바탕, 고른 탭은 흰 바탕 검은 굵은 글, 이름 옆 남은 수), 버튼은 높이 54px 둥근 14px, 주 버튼 파랑.

**시안에 없어 정한 것:**
1. **모바일 = 핸디 프로필**(`resolveProfile` 이 android·ios 를 핸디로 본다). 지금은 모바일 앱이 아직 나가지 않았으므로(`src-tauri/gen` 에 모바일 프로젝트 없음) 바꿔도 현장 사용자가 없다. 데스크톱에서 `VITE_PROFILE=handheld` 로 띄워 본다.
2. **카메라는 다음에**: 시안의 전체 화면 카메라·찍은 상품 카드·아래에서 올라온 창은 카메라가 붙을 때 만든다. 이번 화면은 작업대 화면을 세로로 쌓은 모양이다.
3. **위 한 줄**: 왼쪽 창고 이름, 오른쪽 `먼저 볼 것 N`·`더 보기`·`설정`. 누르면 작업대와 같은 패널이 아래 탭 위에 뜬다.
4. **버튼**: 모바일은 화면 안에 버튼을 그리지 않는다. 그 화면에서 켜진 동작을 모두 탭 위 한 줄(`작업 버튼`)에 키 글자 없이 높이 54px 로 모은다 — 화면이 버튼을 그리지 않는 작업(선적 상자 입고 확정 등)도 누를 수 있고, 스크롤해도 늘 보인다. `확인할 일`은 위 한 줄에 둔다. 간편입고는 원래 핸디 갈래(아래 고정 등록 바)를 그대로 쓴다.
5. **걷는 핸디 갈래**: 출고(`OutboundRoute`·`OutboundBatchesRoute`), 입고(`InboundRoute`·`PurchaseOrderReceiveRoute`·`QuickInboundRoute` 는 제외), 적치(`PutawayRoute`), 반품(`CustomerReturnsRoute`), 찾기(`InventoryLookupRoute`), 첫 화면(`ProfileHome` → 출고). 실사·이동·라벨 같은 더 보기 화면의 `station`/`compact` 갈래는 그대로다.
6. **지우는 것**: 핸디 홈(`profiles/handheld/HandheldHome.tsx`)과 아래 메뉴(`BottomNav.tsx`)는 쓰는 곳이 없어지면 지운다.
7. **인쇄**: 프린터는 Windows 에서만 잡힌다. 모바일에서 인쇄 버튼은 지금처럼 `프린터를 설정해 주세요` 로 끝난다.

---

### Task 1: 모바일 셸 — 아래 다섯 탭, 위 한 줄, 키 글자 없는 버튼

**Files:**
- Modify: `src/core/design/shellChrome.ts` (`mobile` 더하기)
- Create: `src/station/MobileTabBar.tsx`, `src/station/MobileTabBar.test.tsx`
- Modify: `src/station/StationShell.tsx` (`mobile` 이면 기능키 바·아래 띠 대신 위 한 줄 + 다섯 탭, 패널 위치)
- Modify: `src/station/ScreenActions.tsx`·`src/station/FunctionKeyBar.tsx` (모바일이면 화면 버튼 대신 탭 위 작업 버튼 줄)
- Modify: `src/app/routes/AuthedLayout.tsx` (핸디도 창고 고르기·`StationShell mobile`)

- [ ] 실패하는 테스트: 다섯 탭과 남은 수, 지금 탭 표시; 모바일 버튼에 키 글자 없음
- [ ] 구현, `npx tsc -b`·바뀐 스펙 통과
- [ ] 커밋

### Task 2: 작업 라우트의 핸디 갈래 걷기

**Files:**
- Modify: 위 5번의 라우트들, `src/app/routes/ProfileHome.tsx`
- Delete: `src/profiles/handheld/HandheldHome.tsx`, `src/profiles/handheld/BottomNav.tsx` (쓰는 곳이 없으면)
- Modify: `src/app/router.handheld.test.tsx` 와 핸디 갈래를 기대하던 스펙

- [ ] 실패하는 테스트: 핸디에서 `/` 는 출고 검수, 다섯 탭이 새 화면을 연다
- [ ] 구현, `npx tsc -b`·바뀐 스펙 통과
- [ ] 커밋
