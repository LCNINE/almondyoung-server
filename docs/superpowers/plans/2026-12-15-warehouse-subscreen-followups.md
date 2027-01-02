# 물류앱 하위 화면 후속 정리 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. 구현은 메인이 직접, 태스크마다 Codex 리뷰(읽기 전용) → 메인 판정·반영, 태스크마다 커밋.

**Goal:** #1872 의 빠진 안내·어긋난 단계 표시 6건을 고친다.

**Architecture:** 각 화면 파일 안에서만 고친다. 새 공용 컴포넌트·API 없음.

**Tech Stack:** native/warehouse-app — React 19, TanStack Query, vitest + Testing Library.

**Spec:** GitHub 이슈 #1872 본문.

## Global Constraints

- 경로는 `native/warehouse-app/` 기준. 검증 `npx tsc -b && npx vitest run <스펙> --maxWorkers=2`.
- 설명 주석 금지, 논리 단위 사이 빈 줄, return 앞 빈 줄. 특수 인용부호 금지.
- 화면 문구는 한 문장 한 메시지.

## Review Focus

1. 안내 문구가 성공 뒤에도 남아 있지 않아야 한다(다음 성공 입력에서 지워진다).
2. 막는 조건이 기존 성공 흐름을 막지 않아야 한다(권한 있음·세션 정상·랙 있음).
3. 좁은 화면 문구가 넓은 화면에서도 틀리지 않아야 한다.

---

### Task 1: 선반 상세 이동 — 맞는 선반 없는 스캔 안내

**Files:** Modify `src/station/locations/LocationsScreen.tsx`(MovePanel), Test `src/station/locations/LocationsScreen.test.tsx`

**결정:** 코드 비교는 재고 이동 화면과 같게 정확히 일치(대소문자 구분)로 바꾼다. 찍은 코드가 출발 선반이면 `출발 위치와 다른 로케이션을 선택하세요.`, 검색이 끝났는데 맞는 선반이 없으면 `등록된 도착 로케이션을 선택하세요.` 를 `role=alert` 로 패널 안에 보인다. 선반을 고르거나 검색어를 바꾸면 지운다.

- [ ] 테스트 `출발 선반을 찍으면 다른 선반을 고르라고 안내한다`, `없는 선반 코드를 찍으면 등록된 선반을 고르라고 안내한다` → 실패 확인 → 구현 → PASS → 커밋.

### Task 2: 로케이션 라벨 — 랙 목록 비었을 때·불러오는 중 안내

**Files:** Modify `src/domains/labels/LocationLabelScreen.tsx`, Test `LocationLabelScreen.test.tsx`

**결정:** 랙 고르기 칸에 불러오는 중 `랙을 불러오고 있어요`, 0개면 `등록된 랙이 없어요`. 가운데 안내는 `왼쪽에서 랙을 고르세요` → `랙을 고르세요`.

- [ ] 테스트 `랙이 없으면 랙 고르기 칸에 없다고 알린다` → 실패 → 구현 → PASS → 커밋.

### Task 3: 제조 완료 — 권한 없으면 빠른 더하기도 끈다

**Files:** Modify `src/domains/inventory/AdjustStockScreen.tsx`, Test `AdjustStockScreen.test.tsx`

**결정:** `+10`·`+50` 의 disabled 에 `permissionDenied` 를 더한다.

- [ ] 테스트 `재고 조정 권한이 없으면 빠른 더하기를 누를 수 없다` → 실패 → 구현 → PASS → 커밋.

### Task 4: 재고 이동 — 단계 이름과 수량 입력 맞추기

**Files:** Modify `src/domains/movement/MovementScreen.tsx`, Test `MovementScreen.test.tsx`

**결정:** 단계 동작은 그대로 두고 이름을 맞춘다. 2단계 `상품과 수량` → `옮길 상품`, 3단계 `받을 선반` → `수량과 받을 선반`, 3단계 지시문 `수량을 맞추고 옮겨 놓은 선반의 바코드를 찍으세요`.

- [ ] 기존 단계 머리 테스트를 새 이름으로 고쳐 실패 확인 → 구현 → PASS → 커밋.

### Task 5: 실사 — 세션을 불러온 뒤에만 단계 머리

**Files:** Modify `src/domains/stocktaking/SessionCountScreen.tsx`, Test `SessionCountScreen.test.tsx`

**결정:** `detail.data` 가 있을 때만 `WorkSteps` 를 그린다.

- [ ] 테스트 `세션을 못 불러오면 선반을 찍으라는 안내를 보이지 않는다` → 실패 → 구현 → PASS → 커밋.

### Task 6: 제조 완료 단계 상수 위치

**Files:** Modify `src/domains/inventory/ManufactureSelectScreen.tsx`

**결정:** `MANUFACTURE_STEPS` 를 import 블록 아래로 옮긴다. 동작 변화 없음 — 기존 inventory 스펙 PASS 로 확인(새 테스트 없음).

- [ ] 옮기기 → inventory 스펙 PASS → 커밋.
