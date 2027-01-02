# 발송 화면 발송취소·송장삭제 탭 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 물류앱 1. 발송 화면 위쪽 [발송하기][발송취소][송장삭제] 를 탭으로 바꾸고, 현장 작업자가 송장을 찍기만 하면 발송취소·송장삭제가 바로 처리되게 한다.

**Architecture:** core 에 송장번호를 받는 현장용 라우트 두 개를 만든다. 둘 다 새 reader 메서드 하나로 송장 → 상자·송장·발송 시도를 찾고, 이미 있는 `WaybillService.voidByOperator` / `ShipmentRecallService.report` 를 그대로 부른다. 권한은 현장용 키 두 개를 새로 둔다. 앱은 `ShipScreen` 에 모드 상태를 두고 발송취소·송장삭제 탭에서는 송장 입력칸 하나짜리 패널을 그린다.

**Tech Stack:** NestJS + Drizzle(core), React + TanStack Query + vitest(warehouse-app)

**Spec:** `docs/superpowers/specs/2026-12-18-ship-station-recall-void-design.md`

## Global Constraints

- 새 권한 키: `fulfillment.dispatch.station_recall`(스테이션 발송취소), `fulfillment.waybill.station_void`(스테이션 송장삭제). 둘 다 `grant: ADMIN_LOGISTICS`, `requires: ['fulfillment.shipment.read']`.
- 새 라우트: `POST /shipments/by-waybill/void`, `POST /shipments/by-waybill/recall`. 본문 `{ trackingNo: string, warehouseId: string(uuid) }`, 헤더 `Idempotency-Key` 필수. 응답 `{ trackingNo: string, recipientMasked: string }`.
- 송장삭제 사유: `reasonCode: 'other'`, `reason: '발송 화면 송장삭제'`, `requestChannel: 'station'`.
- 발송취소 사유: `reason: 'dispatch_mistake'`, `physicalRecoveryConfirmed: true`.
- 화면 문구: 탭 `발송하기`·`발송취소`·`송장삭제`, 라벨 `송장번호 :`·`삭제할 송장번호 :`(빨강), 대기 `대기중`(빨강), 성공 `발송취소 처리됨`·`송장삭제 처리됨`(빨강) 다음 줄 `수령자: {recipientMasked} / 송장번호: {trackingNo}`(송장번호 파랑).
- 기존 매니저 라우트(`/waybills/:id/void`, `/shipments/:id/recalls`)와 그 권한은 바꾸지 않는다.
- 커밋 메시지는 `[core]`·`[warehouse-app]` 접두, 한국어. Claude 공동저자 줄을 넣지 않는다. 주석에 이슈 번호를 달지 않는다.
- jest·vitest 는 `--maxWorkers=2`.

## Review Focus

1. 같은 송장을 연달아 두 번 찍음 → 두 번째는 서버가 거절(송장삭제: 이미 무효라 404, 발송취소: 발송 상태 아님 409)하고 화면은 그 사유를 보인다. 처리 중엔 앱이 다음 스캔을 받지 않는다. → Task 5 테스트.
2. 다른 창고의 송장 → 409 `LOCATION_OUTBOUND_WAREHOUSE_MISMATCH` 로 거절, 아무것도 바뀌지 않는다. → Task 2 테스트.
3. 발송하기 탭에서 상자를 열어 둔 채 다른 탭으로 감 → 스캔이 없으면 상자를 닫고, 스캔이 서버로 가는 중이면 막힘 안내. → Task 5 테스트.
4. 발송취소·송장삭제 탭에서 찍은 바코드가 발송하기 탭의 스캔 처리로 새지 않는다. → Task 5 테스트.
5. 현장 역할만 가진 계정이 발송취소를 해도 회수 서비스 안의 권한 판정에 막히지 않는다. → Task 1 테스트.

---

### Task 1: 현장용 권한 두 개 + 회수 서비스 내부 판정 확장

**Files:**
- Modify: `libs/authorization/src/permissions/permission-catalog.ts` (`fulfillment.dispatch.station_force` 바로 아래)
- Modify: `apps/core/src/platform/auth/fulfillment-permissions.ts` (`FULFILLMENT_PERMISSION` 에 `DISPATCH_STATION_RECALL`, `WAYBILL_STATION_VOID`)
- Modify: `apps/core/src/modules/fulfillment/services/shipment-recall.service.ts:820` (`requirePermission`)
- Test: `apps/core/src/modules/fulfillment/services/shipment-recall.service.spec.ts`

**Interfaces:**
- Produces: `FULFILLMENT_PERMISSION.DISPATCH_STATION_RECALL = 'fulfillment.dispatch.station_recall'`, `FULFILLMENT_PERMISSION.WAYBILL_STATION_VOID = 'fulfillment.waybill.station_void'`.

- [ ] **Step 1: 실패하는 테스트** — `shipment-recall.service.spec.ts` 의 기존 권한 테스트 옆에 `it('스테이션 발송취소 권한만 있어도 회수 판정을 통과한다')`: 역할이 `fulfillment.dispatch.station_recall` 만 가진 actor 로 `report` 를 부르면 `ForbiddenException` 이 아니다(기존 거부 테스트와 같은 준비 방식, 기대 `checkpointEvaluations('fulfillment.dispatch_recall', 'allow')` 1).
- [ ] **Step 2: 실패 확인** — `npx jest apps/core/src/modules/fulfillment/services/shipment-recall.service.spec.ts --maxWorkers=2` → 새 테스트 FAIL.
- [ ] **Step 3: 구현** — 카탈로그에 두 키 추가(이름·설명은 Global Constraints), 상수 추가, `requirePermission` 의 anyOf 를 `[DISPATCH_RECALL, DISPATCH_STATION_RECALL]` 로.
- [ ] **Step 4: 통과 확인** — 위 명령 PASS, 그리고 `npx jest libs/authorization --maxWorkers=2` PASS(카탈로그·의존 스펙).
- [ ] **Step 5: 커밋** — `[core] 현장 발송취소·송장삭제 권한을 더하고 회수 판정이 현장 권한도 받게 한다`

### Task 2: 송장번호로 처리 대상을 찾는 reader 메서드

**Files:**
- Modify: `apps/core/src/modules/fulfillment/reader/shipment-waybill.reader.ts`
- Test: `apps/core/src/modules/fulfillment/reader/station-waybill-target.integration.spec.ts` (Create, `describeIfDb` 가드 — 같은 폴더 `by-waybill.station.integration.spec.ts` 의 준비 방식을 따른다)

**Interfaces:**
- Produces:
  ```ts
  export interface StationWaybillTarget {
    trackingNo: string;
    shipmentId: string;
    shipmentStatus: string;
    waybillId: string;
    manifestVersion: number;
    /** 상자의 dispatched 상태 발송 시도 중 attempt_no 가 가장 큰 것. 없으면 null */
    dispatchAttemptId: string | null;
    recipientMasked: string;
  }
  ShipmentWaybillReader.stationTargetOf(trackingNo: string, warehouseId: string): Promise<StationWaybillTarget>
  ```

- [ ] **Step 1: 실패하는 테스트** — 세 개:
  - `등록된 송장이면 상자·송장·계획 버전과 가린 수령자를 준다` (dispatchAttemptId null)
  - `발송된 상자면 마지막 dispatched 발송 시도 id 를 준다`
  - `다른 창고 송장은 LOCATION_OUTBOUND_WAREHOUSE_MISMATCH, 무효 송장·없는 번호는 NotFound`
- [ ] **Step 2: 실패 확인** — `REQUIRE_CORE_DB=1 npx dotenv -e apps/core/.env -- npx jest apps/core/src/modules/fulfillment/reader/station-waybill-target.integration.spec.ts --runInBand` → FAIL(메서드 없음). 로컬 DB 가 없으면 이 단계는 type-check 실패로 대신 확인한다.
- [ ] **Step 3: 구현** — `byTrackingNo` 와 같은 정규화(trim)·종결 상태 제외·창고 불일치 예외를 쓴다. 가린 수령자는 `byTrackingNo` 가 쓰는 마스킹 함수를 그대로 쓴다. 발송 시도는 `dispatchAttempts` 에서 `shipmentId` 일치·`status = 'dispatched'`·`attemptNo desc limit 1`.
- [ ] **Step 4: 통과 확인** — Step 2 명령 PASS, `npm run type-check` 에러 0.
- [ ] **Step 5: 커밋** — `[core] 송장번호로 발송취소·송장삭제 대상을 찾는 조회를 더한다`

### Task 3: 현장용 라우트 두 개

**Files:**
- Create: `apps/core/src/modules/fulfillment/services/station-waybill-commands.service.ts`
- Create: `apps/core/src/modules/fulfillment/dto/station-waybill-command.dto.ts`
- Modify: `apps/core/src/modules/fulfillment/controllers/simple-outbound.controller.ts` (by-waybill GET 바로 아래 두 라우트)
- Modify: `apps/core/src/modules/fulfillment/fulfillment.module.ts` (provider 등록)
- Test: `apps/core/src/modules/fulfillment/services/station-waybill-commands.service.spec.ts` (Create), `controllers/simple-outbound.route-order.spec.ts` (두 경로 추가)

**Interfaces:**
- Consumes: Task 2 `stationTargetOf`, Task 1 상수, `WaybillService.voidByOperator(waybillId, dto, idemKey, actor)`, `ShipmentRecallService.report(shipmentId, dispatchAttemptId, dto, idemKey, actor)`.
- Produces:
  ```ts
  class StationWaybillCommandDto { trackingNo: string /* IsString, IsNotEmpty */; warehouseId: string /* IsUUID */ }
  class StationWaybillCommandResultDto { trackingNo: string; recipientMasked: string }
  StationWaybillCommandsService.void(dto, idempotencyKey, actor): Promise<StationWaybillCommandResultDto>
  StationWaybillCommandsService.recall(dto, idempotencyKey, actor): Promise<StationWaybillCommandResultDto>
  ```
  라우트: `@RequirePermission('fulfillment.waybill.station_void') @Post('by-waybill/void')`, `@RequirePermission('fulfillment.dispatch.station_recall') @Post('by-waybill/recall')`, 둘 다 `@HttpCode(200)`, `@ApiHeader Idempotency-Key`, 컨트롤러의 기존 `actor()`·`idempotencyKey()` 재사용.

- [ ] **Step 1: 실패하는 테스트** — 서비스 스펙(reader·waybill·recall 을 jest mock):
  - `void 는 찾은 waybillId 로 사유 other·발송 화면 송장삭제·station 을 넘기고 수령자·송장번호를 돌려준다`
  - `recall 은 찾은 상자·발송 시도·계획 버전으로 dispatch_mistake·physicalRecoveryConfirmed true 를 넘긴다`
  - `recall 대상에 dispatched 발송 시도가 없으면 ConflictError(발송되지 않은 송장이에요) 이고 회수를 부르지 않는다`
  - route-order 스펙: `POST /shipments/by-waybill/void`·`/recall` 이 `:id` 라우트에 가려지지 않는다.
- [ ] **Step 2: 실패 확인** — `npx jest apps/core/src/modules/fulfillment/services/station-waybill-commands.service.spec.ts apps/core/src/modules/fulfillment/controllers/simple-outbound.route-order.spec.ts --maxWorkers=2` → FAIL.
- [ ] **Step 3: 구현** — Interfaces 대로. 도메인 예외는 `@app/shared` 의 `ConflictError`. 회수 응답은 버리고 결과 DTO 만 만든다.
- [ ] **Step 4: 통과 확인** — Step 2 명령 PASS, `npx jest libs/authorization apps/core/src/modules/fulfillment/controllers --maxWorkers=2` PASS(`route-classification` 포함), `npm run type-check` 0.
- [ ] **Step 5: 커밋** — `[core] 발송 화면에서 송장번호로 발송취소·송장삭제하는 라우트를 더한다`

### Task 4: 앱 요청 훅 + 가짜 서버

**Files:**
- Modify: `native/warehouse-app/src/domains/outbound/mutations.ts`
- Modify: `native/warehouse-app/src/domains/outbound/types.ts`
- Modify: `native/warehouse-app/src/station/outbound/__fixtures__/outboundServer.ts`

**Interfaces:**
- Produces:
  ```ts
  type StationWaybillCommand = 'void' | 'recall';
  interface StationWaybillResult { trackingNo: string; recipientMasked: string }
  useStationWaybillCommand(command: StationWaybillCommand): UseMutationResult<StationWaybillResult, unknown, { trackingNo: string; warehouseId: string; idempotencyKey: string }>
  ```
  `POST /shipments/by-waybill/${command}`, `body: { trackingNo, warehouseId }`, `idempotencyKey`. 기존 `useResetSimpleOutbound` 와 같은 모양. 성공 시 `outbound-batches`·`batch-work-items` 무효화.
  가짜 서버: `FakeBox` 상태로 판정 — void 는 출고 전 상자만(이후 같은 번호 404), recall 은 출고된 상자만(이후 `shipped=false`). 처리 기록 배열 `voids`·`recalls` 를 노출. 응답 `{ trackingNo, recipientMasked }`.

- [ ] **Step 1: 구현** — 위 Interfaces 대로. 이 태스크의 동작 테스트는 Task 5 가 화면으로 한다.
- [ ] **Step 2: 확인** — `cd native/warehouse-app && npx tsc -b` 0, `npx vitest run src/domains/outbound src/station/outbound --maxWorkers=2` PASS.
- [ ] **Step 3: 커밋** — `[warehouse-app] 송장번호로 발송취소·송장삭제를 부르는 요청을 더한다`

### Task 5: 발송 화면 탭 + 발송취소·송장삭제 패널

**Files:**
- Create: `native/warehouse-app/src/ship/WaybillCommandPanel.tsx`
- Modify: `native/warehouse-app/src/ship/ShipScreen.tsx` (`<Unsupported>` 세 개 → 탭, `mode` 상태, 스캔 분기)
- Test: `native/warehouse-app/src/ship/ShipScreen.test.tsx`

**Interfaces:**
- Consumes: Task 4 `useStationWaybillCommand`, `voice.ts` 의 `speak`.
- Produces:
  ```ts
  type ShipMode = 'ship' | 'recall' | 'void';
  WaybillCommandPanel({ command: 'recall' | 'void', warehouseId: string, onSay: (word: VoiceWord, tone: 'success' | 'error') => void }): JSX.Element
  ```
  패널은 입력칸 하나 + [확인] + 결과 줄. 스캔 이벤트(`useScanner`)는 `mode` 가 `ship` 일 때만 기존 `onCode` 로 가고, 아니면 패널이 받는다(패널에 `ref` 로 `submit(code)` 노출 또는 `mode` 별 분기 — 구현자가 하나 고른다). 처리 중엔 다음 스캔을 무시한다. 404 → `잘못된 송장` 음성, 그 밖 실패 → `오류` 음성, 결과 줄에 `errorMessage(error, 'outbound')`.

- [ ] **Step 1: 실패하는 테스트** — `ShipScreen.test.tsx` 에:
  - `발송하기 탭은 언제든 눌리고 지금 화면을 유지한다`
  - `송장삭제 탭에서 송장을 찍으면 바로 지우고 송장삭제 처리됨과 수령자·송장번호를 보인다` (가짜 서버 `voids` 에 1건, 입력칸 비워짐)
  - `발송취소 탭에서 출고된 송장을 찍으면 바로 되돌리고 발송취소 처리됨을 보인다`
  - `같은 송장을 다시 찍으면 서버 거절 사유를 보이고 잘못된 송장 또는 오류라고 말한다`
  - `발송취소 탭에서 찍은 상품 바코드는 발송 화면 스캔으로 가지 않는다`
  - `상자를 열어 둔 채 송장삭제 탭으로 가면 상자가 닫힌다` (스캔 0 일 때)
- [ ] **Step 2: 실패 확인** — `cd native/warehouse-app && npx vitest run src/ship --maxWorkers=2` → 새 테스트 FAIL.
- [ ] **Step 3: 구현** — 선택된 탭은 검정 배경·흰 글씨(`ship-btn` 계열에 선택 클래스), 라벨·문구는 Global Constraints 그대로. `Unsupported` 컴포넌트와 `UNSUPPORTED` 상수는 쓰는 곳이 없어지면 지운다.
- [ ] **Step 4: 통과 확인** — `npx tsc -b` 0, `npx vitest run src/ship src/station/outbound --maxWorkers=2` PASS.
- [ ] **Step 5: 커밋** — `[warehouse-app] 발송 화면 위쪽을 발송하기·발송취소·송장삭제 탭으로 바꾼다`

### Task 6: 전체 게이트

- [ ] `npm run type-check` 0, `npx jest --maxWorkers=2` 실패 0(루트), `cd native/warehouse-app && npx tsc -b && npx vitest run --maxWorkers=2` 실패 0.
- [ ] 로컬 스택에서 송장 하나를 송장삭제, 출고된 송장 하나를 발송취소 해 보고 화면 문구를 캡처해 보고한다.
