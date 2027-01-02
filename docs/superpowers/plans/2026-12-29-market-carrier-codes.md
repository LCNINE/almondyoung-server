# 외부 마켓 택배사 코드 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 모르는 택배사 코드를 다른 회사로 바꿔 보내지 않고 수동 처리로 보낸다.

**Architecture:** 두 마켓의 변환표를 빠짐없는 `Record` 한 파일로 모으고, 발송 워커와 두 어댑터가 그 표만 본다.

**Tech Stack:** NestJS, zod, jest

**Spec:** `docs/superpowers/specs/2026-12-29-market-carrier-codes-design.md`

## Global Constraints

- 마이그레이션·이벤트 계약 변경 없음. channel-adapter 만 바뀐다.
- 쿠팡 `LOTTE`·`LOGEN` 과 두 마켓의 `EPOST` 는 수동.

## Review Focus

- 표가 모르는 코드로 네이버 재시도 확인 → «반영됨»이 아니다 (Task 1)
- 쿠팡 회수 송장·교환 송장에 모르는 택배사 → 마켓을 부르지 않는다 (Task 1)
- `toString` 같은 객체 기본 속성 이름이 코드로 들어옴 → 모르는 코드로 본다 (Task 1)

### Task 1: 표와 어댑터

**Files:** Create `apps/channel-adapter/src/adapters/market-carrier-codes.ts`·`.spec.ts`; Modify 네이버·쿠팡 어댑터, `services/shipment-dispatch-translations.spec.ts`

**Produces:** `naverCarrierCode(code: string): DeliveryCompanyCode | null`, `coupangCarrierCode(code: string): CoupangDeliveryCompanyCode | null`, `marketCarrierCode(adapter: LegacyAdapterChannelType, code: string): string | null`

- [x] 실패하는 테스트: 표 전체 값, 마켓 코드표 소속, 어댑터의 전송값, 모르는 코드면 마켓 호출 0회 + `retryable: false`
- [x] 구현 후 통과

### Task 2: 발송 워커

**Files:** Modify `apps/channel-adapter/src/services/shipment-dispatch-inbox.worker.ts`·`.spec.ts`

- [x] 실패하는 테스트: 쿠팡 `LOTTE`·`LOGEN` 은 manual, 쿠팡 `CJGLS`·네이버 `KDEXP` 는 어댑터로 간다
- [x] `EXTERNAL_DISPATCH_CARRIERS` 를 지우고 `marketCarrierCode(capabilities.route.adapter, carrier)` 로 판정
