# 물류앱 1. 발송 — 발송취소·송장삭제 탭

날짜: 2026-12-18
대상: `native/warehouse-app/src/ship/`, `apps/core/src/modules/fulfillment/`, `libs/authorization`

## 목적

현장 발송 PC 는 지금 다른 발송 처리 프로그램을 쓴다. 그 프로그램의 위쪽 [발송하기][발송취소][송장삭제] 는
화면을 바꾸는 탭이고, 현장 작업자가 송장을 찍기만 하면 묻지 않고 바로 처리된다. 물류앱 1. 발송 화면이 이
세 탭을 그대로 갖춰 현장 작업자가 같은 손동작으로 발송을 되돌리고 송장을 지울 수 있게 한다.

성공 기준

- 현장 역할 계정으로 발송취소·송장삭제를 할 수 있다 (매니저 권한 없이).
- 송장을 찍거나 [확인] 을 누르면 확인 창 없이 바로 처리되고, 결과 한 줄이 화면에 남는다.
- [발송하기] 는 언제든 눌리고, 누르면 지금의 발송 화면으로 돌아온다.

## 이미 있는 것

| 동작 | 기존 core 기능 | 권한 |
|---|---|---|
| 송장삭제 | `POST /waybills/:waybillId/void` — registered 송장을 voided 로. 발송된 상자·used 송장은 거절 | `fulfillment.shipment.reopen` (매니저, DANGEROUS) |
| 발송취소 | `POST /shipments/:shipmentId/recalls` — 송장 used→voided, 재고 원장 역전, 상자 재배정. 사유 `dispatch_mistake` 가 있다 | `fulfillment.dispatch.recall` (매니저, DANGEROUS) |

막히는 곳

1. 앱이 아는 건 송장번호뿐인데, 두 기능은 `waybillId` / `shipmentId` + `dispatchAttemptId` + `expectedManifestVersion` 을 받는다.
   송장 조회(`GET /shipments/by-waybill`) 응답에는 이 값들이 없다.
2. 두 권한이 매니저 전용이다.

## 설계

### 1. core — 송장번호로 처리하는 현장용 라우트 두 개

`SimpleOutboundController` 옆(같은 `shipments` 경로)에 둔다. 본문은 `{ trackingNo, warehouseId }`, 헤더 `Idempotency-Key` 필수.

**`POST /shipments/by-waybill/void`** — 송장삭제

- 송장번호로 활성 송장을 찾는다(`ShipmentWaybillReader` 의 정규화 규칙 그대로).
- 기존 무효화(`voidByOperator`)를 그 `waybillId` 로 부른다. 화면에 사유를 고르는 칸이 없으므로
  `reasonCode: 'other'`, `reason: '발송 화면 송장삭제'`, `requestChannel: 'station'` 을 서버가 채운다.
- 거절: 없는 송장(404), 이미 발송됨(409 ALREADY_DISPATCHED), 무효화할 수 없는 상태(409).

**`POST /shipments/by-waybill/recall`** — 발송취소

- 송장번호로 상자와 그 상자의 마지막 발송 시도를 찾는다. 같은 트랜잭션에서 현재 `manifest_version` 을 읽는다.
- 기존 회수 서비스(`ShipmentRecallService.report`)를 `reason: 'dispatch_mistake'`, `physicalRecoveryConfirmed: true` 로 부른다.
  현장에서 송장을 찍었다는 것 자체가 상자가 창고에 있다는 증거다.
- 거절: 없는 송장(404), 발송되지 않은 상자(409), 회수 서비스의 기존 거절 그대로.

두 라우트의 응답: `{ trackingNo, recipientMasked }`. 화면이 결과 줄을 그리는 데 필요한 것만 싣는다.

앱이 id 를 받아 기존 라우트를 직접 부르지 않는 이유: 조회와 처리 사이에 상자가 바뀌는 틈이 생기고 왕복이 두 번이 된다.
찍으면 바로 처리하는 화면에는 서버가 한 번에 찾아 처리하는 편이 맞다. 기존 라우트·권한은 그대로 둔다(어드민이 쓴다).

라우트 순서 주의: `by-waybill/*` 가 `ShipmentController` 의 `:id` 라우트에 가려지지 않게 기존 `by-waybill` GET 과 같은 컨트롤러에 둔다.

### 2. 권한 — 현장용 두 개

`libs/authorization/src/permissions/permission-catalog.ts` 에 추가한다. `fulfillment.dispatch.station_force` 와 같은 모양.

| 키 | 이름 | 부여 |
|---|---|---|
| `fulfillment.dispatch.station_recall` | 스테이션 발송취소 | `ADMIN_LOGISTICS` |
| `fulfillment.waybill.station_void` | 스테이션 송장삭제 | `ADMIN_LOGISTICS` |

둘 다 `requires: ['fulfillment.shipment.read']`. 누가 처리했는지는 기존 Manager 가 남기는 작업 기록(`shipment_operations`)에 남는다.

### 3. 물류앱 — 위쪽 버튼 세 개를 탭으로

지금 `ShipScreen.tsx` 의 `<Unsupported>` 세 개를 탭으로 바꾼다. 화면 상태 `mode: 'ship' | 'recall' | 'void'`.

| 탭 | 화면 |
|---|---|
| 발송하기 | 지금 발송 화면. 언제든 눌리고, 누르면 이 화면으로 돌아온다(이미 이 화면이면 그대로) |
| 발송취소 | `송장번호 :` 입력칸 + [확인] + 결과 줄(처음엔 빨간 `대기중`) |
| 송장삭제 | 빨간 `삭제할 송장번호 :` 입력칸 + [확인] + 결과 줄(처음엔 빨간 `대기중`) |

- 선택된 탭은 검정 배경으로 칠한다(사진과 같다).
- 발송취소·송장삭제 탭에서는 스캐너 입력이 그 탭의 입력칸으로 간다. 찍거나 [확인] 을 누르면 바로 처리한다. 처리 중에 들어온 스캔은 받지 않는다.
- 성공: 빨간 `발송취소 처리됨` / `송장삭제 처리됨`, 그 아래 `수령자: 김*영 / 송장번호: 538067006680`(송장번호는 파란 글씨). 입력칸은 비우고 다음 스캔을 받는다.
- 실패: 결과 줄에 사유. 없는 송장은 `잘못된 송장` 음성, 그 밖은 `오류` 음성.
- 권한이 없는 계정: 탭은 눌리고, 처리 시 서버 403 을 사유로 보여 준다.
- 발송하기 탭에서 상자를 열어 둔 채 다른 탭으로 가면 열린 상자는 닫는다(스캔 중인 상자면 스캔목록 삭제와 같은 막힘 안내).

### 4. 테스트

- core: 두 라우트마다 정상 처리·발송 상태가 맞지 않을 때 거절·없는 송장. 라우트 권한 선언(`route-classification.spec.ts`)·권한 카탈로그 스펙이 초록.
- 앱: 탭 전환, 발송하기는 언제든 눌림, 찍으면 바로 처리, 성공 결과 줄, 실패 사유와 음성.

## 범위 밖

- 명령 바코드(`A999999` 등) — 현장 사용 여부 확인 뒤 따로.
- 송장 재발급 — 지운 상자의 새 송장은 기존 송장 출력 메뉴가 한다.
- 일괄 발송.
