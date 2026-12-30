# Waybill (운송장) 모듈

`shipments` 에 대한 운송장(택배 송장) 발급·조회·취소·재발급을 담당한다. 굿스플로(구 invoice 레이어)를
대체하는 재설계 결과물이며, 현재 유일한 캐리어 연동은 한진(HANJIN)이다. 새 캐리어를 추가하려면
`carrier/carrier-gateway.interface.ts` 의 `CarrierGateway` 를 구현하고 `carrier-gateway.registry.ts` 에
등록한다.

## 레이어

```
Controller → Service → Manager → Reader / Repository
                          │
                          ├─ WaybillIssueMachine  (pending → allocated → registered 상태 전이 담당)
                          │        │
                          │        └─ CarrierGatewayRegistry → HanjinCarrierGateway → HanjinApiClient
                          │                                         (HanjinHmacSigner 로 서명)
                          └─ FulfillmentCommandService  (idempotency-key 기반 커맨드 실행, 플랜 2 방향:
                                                          WaybillModule → FulfillmentModule)
```

- **`waybill.controller.ts`** — HTTP 라우트 6개(§9.2), `RequirePermission`, `idempotency-key` 헤더 전달.
  try/catch 없음 — 도메인 예외는 `GlobalExceptionFilter` 가 상태코드로 변환.
- **`waybill.service.ts`** (`WaybillService`, Port) — 얇은 위임 계층. `WaybillRow` → `WaybillView` 변환(`toView`)만
  수행하고 검증 로직은 갖지 않는다.
- **`waybill.manager.ts`** (`WaybillManager`) — 모든 검증·비즈니스 로직·상태 전이 트리거. `issueForShipment`,
  `registerManual`, `void`, `reissue`, `assertDispatchable`, `markUsed`, `getActiveWaybill`, `issueBatch`
  seam(§9.1) 을 구현한다. carrier I/O 를 포함하는 메서드(`issueForShipment`/`issueBatch`/`reissue`)는 `tx?` 를
  받지 않는다 — 외부 HTTP 호출을 호출자 트랜잭션에 묶을 수 없기 때문. `registerManual`/`void`/`assertDispatchable`/
  `markUsed`/`getActiveWaybill` 는 외부 I/O 가 없어 `tx?: DbTx` 를 받아 호출자 트랜잭션에 합류할 수 있다.
- **`waybill.reader.ts`** / **`waybill.repository.ts`** — DB 조회/쓰기. `db.query.*`/`with`/`any` 캐스팅 금지,
  `select().from().where()` 명시적 쿼리만 사용(Inventory Query Rules).
- **`waybill-issue.machine.ts`** (`WaybillIssueMachine`) — 아래 상태머신 참고.
- **`carrier/hanjin/*`** — 한진 어댑터. `hanjin.config.ts`(env 로더+`isHanjinConfigured`) →
  `hanjin-hmac.signer.ts`(HMAC-SHA256 서명) → `hanjin-api.client.ts`(fetch 래퍼, order/print 호스트 분기) →
  `hanjin-carrier.gateway.ts`(`CarrierGateway` 구현: `allocate`=print-wbl, `register`=insert-order,
  `track`=tracking-wbl).

## 상태머신 (`WaybillIssueMachine`)

```
pending ──allocate(print-wbl) 성공──▶ allocated ──register(insert-order) 성공──▶ registered ──markUsed──▶ used
   │                                      │                                          │
   │ unknown_outcome × 5 시도             │ unknown_outcome(무제한, 자동포기 금지 —  │ void(발송 전만)
   ▼                                      │ drive 재호출로 계속 재시도)              ▼
abandoned (종료, pending 전용)            ▼                                     voided (종료)
                                    (allocated 유지 — 종료 아님)

pending ──definitive_rejection(즉시)──▶ failed (종료)
allocated ──definitive_rejection(즉시)──▶ failed (종료)

pending ──transient_rejection──▶ pending 유지 (nextAttemptAt 기록) ──전용 CAP 초과──▶ failed (종료)
pending/allocated ──운영자 abandon──▶ abandoned (종료)
```

`failed`와 `abandoned`는 서로 독립된 종료 상태다 — `abandoned`(pending 전용, CAP 초과 자동포기)에서 `failed`로
가는 전이는 없다. `failed`는 `pending`/`allocated` 각각에서 `definitive_rejection` 이 발생했을 때 직접
도달한다.

- `drive(waybillId, req, tx?)` 는 저장된 행을 최종 상태(`registered`/`failed`/`abandoned`/정지된 `pending`)까지
  진행시킨다. 캐리어 HTTP 호출은 트랜잭션 밖에서, 각 상태 전이는 짧은 CAS 트랜잭션(`casToAllocated`/
  `casToRegistered`/`casToFailed`/`casToAbandoned`)으로 이루어진다 — 재구동해도 안전(멱등).
- **`pending` 단계 CAP**: `unknown_outcome`(타임아웃/5xx 등 결과 불명) 이 `WAYBILL.PENDING_ATTEMPTS_CAP`(5회) 를
  넘기면 자동으로 `abandoned` 처리한다.
- **`allocated` 단계는 CAP 없음**: 이미 캐리어에 채번된 `wblNo` 를 가진 상태이므로 자동 포기하지 않는다 —
  같은 `wblNo` 로 재구동하면 한진 `ERROR-09`(이미 등록됨) 가 멱등 성공으로 처리된다(§8). 이 비대칭(pending
  은 자동 abandon, allocated 는 금지)은 의도된 설계다.
- `definitive_rejection` 은 즉시 `failed` — 재시도하지 않는다.
- **`transient_rejection`(#914)**: 시간이 지나면 저절로 풀리는 캐리어 사유(한진 `ERROR-05` 일일 출력한도 /
  `ERROR-06` 지역 통제). `failed` 로 종료하지 않고 `pending` 을 유지하면서 `last_error` 와
  `next_attempt_at` 을 적는다. **`attempts` 가 아니라 `transient_attempts` 를 쓴다** — pending CAP 은
  「채번이 됐는지 모른다」(`unknown_outcome`) 전용이고 이쪽은 「확실히 안 됐다」로 의미가 반대다.
  `WAYBILL.TRANSIENT_ATTEMPTS_CAP` 을 넘기면 사유를 명시해 `failed` 로 **종료한다** — 탈출구 없는 무한
  `pending` 은 활성 슬롯을 영구히 붙들어 재발급·수기등록을 전부 막는다.
  어느 코드가 일시적인지는 게이트웨이가 정하고(`TRANSIENT_PRINT_WBL_CODES`), 얼마나 기다릴지는
  `CarrierError.details.retryAfter` 힌트로 싣는다 — 상태머신은 코드별 분기를 갖지 않는다.
- **재구동은 발급 배치가 한다.** `issueForShipment` 는 활성 행이 «일시적 거절로 멈춘 pending»이면
  `WAYBILL_ACTIVE_EXISTS` 대신 그 행을 재사용해 `drive` 를 다시 태운다(`isRetryableTransientRow`).
  `next_attempt_at` 이 아직 미래면 캐리어를 부르지 않고 현 상태를 그대로 반환한다.
  무인 폴러(`@CronOnce`)는 셀메이트 폐기 후 운영이 무인화될 때 같은 컬럼 위에 얹는다.
- **운영자 abandon 은 이제 있다** — `POST /waybills/:waybillId/abandon`(`WAREHOUSE_OPERATE`, 사유 필수).
  교착된 `pending`/`allocated` 를 종료시켜 활성 슬롯을 푼다. 슬롯이 풀려야 `reissue` 와 수기 등록이
  열린다. 스코프가 `void`(`SHIPMENT_REOPEN`)보다 넓은 것은 의도다 — 현장에서 막혔을 때 관리자를
  기다리지 않고 풀 수 있어야 한다.
  ⚠️ `allocated` 는 등록 응답만 잃었을 수 있다. 출고(S)는 한진이 주문번호 중복을 보지 않고 API 로 취소할
  수도 없어(`docs/hanjin-api-integration-reference.md` §4.3), 버리고 새로 받으면 같은 상자의 주문이 한진에 둘 남는다.
  그래서 **이어 갈 수 있는 `allocated`(택배사 연동 켜짐·상자 `planned`·내용과 받는 분 그대로)는 abandon 을
  거절한다** — 같은 번호로 다시 몰면(`resumeActive`, 상자 상세 «같은 번호로 이어서 발급»·출고 준비 «이어서 처리»)
  한진이 `ERROR-09`(기등록)를 주고 그 번호로 `registered` 가 된다. 이어 갈 수 없을 때만 버리며, 사유가 필수다.

## Seam (소비자 진입점, §9.1)

`WaybillService` 가 노출하는 다음 메서드는 플랜 3 rewire 완료로 실제 소비자들이 호출한다 —
`assertDispatchable` 은 dispatch(`shipment-dispatch.service.ts`)·피킹 전략 3종·batch orchestrator 가,
`markUsed` 는 dispatch 트랜잭션이, `getActiveWaybill` 은 recall/short-pick 이 사용한다:

- `assertDispatchable(shipmentId, tx?)` — 발송 가능 여부 검증(`registered`/`used` + carrier/trackingNo +
  manifestVersion/recipientHash 일치). 불일치 시 `WAYBILL_NOT_DISPATCHABLE`/`WAYBILL_STALE`.
- `markUsed(shipmentId, tx?)` — `registered`/`used` → `used`. `used`→`used` 재호출도 멱등 성공(카운트 1개
  매칭), 매칭 0행이면 엄격하게 예외. **dispatch 는 `assertDispatchable → markUsed` 를 한 tx 안에서 순서대로
  호출해야 한다**(`markUsed` 자체는 staleness 를 재검증하지 않는다).
- `getActiveWaybill(shipmentId, tx?)` — 활성(비종료) 운송장 1건 조회.
- `resumeActive(shipmentId, opts)` — 원래 멱등 키를 잃은 호출자(출고 준비 화면을 다른 PC 에서 이어 할 때)가 멈춘 활성
  `pending`/`allocated` 행을 그 행 그대로 `drive` 한다. 같은 키 replay 와 같은 일이다. 행의 manifestVersion·수하인이 지금
  상자와 다르면 `WAYBILL_NEEDS_REVIEW` — 이어 가면 옛 내용으로 등록되므로 운영자가 abandon 후 재발급한다. 활성 행이 없으면 `null`.
- `issueBatch(shipmentIds, opts, idemKey, actor)` — bounded 병렬(§10, `WAYBILL.BATCH_CONCURRENCY`=8) +
  시간예산(`WAYBILL.BATCH_TIME_BUDGET_MS`=45s) 조기반환. 입력 shipmentId 전부가 출력에 나타난다(silent
  truncation 금지) — 시간 초과로 미착수된 건은 `status:'pending', reason:'time-budget-exceeded'`.

이들은 `tx?: DbTx` 를 받으므로(배치/발급 계열 제외) 호출자가 자기 트랜잭션 안에서 합류시킬 수 있다.

## 송장 = 피킹 지시서 (#987)

- **조립은 `WaybillLabelContentAssembler` 한 곳.** 렌더러·재출력 게이트·출력 확인·`labelState` 가 모두 같은 «현재 내용 조립» 을
  부른다. 그리는 입력과 비교하는 입력이 같은 객체에서 나오므로 어긋나지 않는다.
- **지문:** `labelFingerprint(HanjinLabelContent)` — 정규화 JSON 의 SHA-256. 출력 날짜·판차는 내용 타입 밖이라 섞일 수 없다.
- **출력 기록:** `waybill_label_prints` (`shipment_id`+`fingerprint` 유니크, `shipment_id`+`revision` 유니크).
  앱이 프린터 전송에 성공한 뒤에만 `POST shipments/:shipmentId/waybill/label-prints` 로 확인한다.
  판차 2 이상이면 FS 종이의 쪽 표시 줄 앞에 `N판` 이 찍힌다.
- **재출력 게이트(I5):** `LabelCurrencyGuard.assertCurrent(workItemId, trx)` 가 현재 지문과 마지막 출력 기록을 비교해
  다르거나 없으면 `409 LABEL_REPRINT_REQUIRED`. 진입점 = 전략 7곳(`lockAndAssertPickerClaim`) + `ShipmentDispatchService.lockAggregate`.
  `bulkCartScan`·`claimPacker`·되돌림 명령은 밖이다(스펙 §10.4).
- **`labelState`**(by-waybill 응답): `current` / `never_printed` / `reprint_required` / `not_started` / `external` /
  `unavailable` (`withdrawing` / `withdrawn` 은 PR 3 에서 더한다). **수기·한진 외 송장은 `external`** — 출력 기록 비교를 면제한다(렌더는 여전히
  `WAYBILL_LABEL_UNAVAILABLE`). 단 게이트는 모든 송장에 `assertDispatchable` 을 돌리므로 무효·낡은 수기 송장은 여전히 막힌다.
- **출고된 박스의 재출력:** 활성 작업 항목(`completed`·`excluded` 가 아닌 것)이 없으면 렌더·출력 확인은 출고 완료
  (`completed`)된 마지막 작업 항목의 배정으로 그린다(`WaybillReader.loadLabelAllocation`). 배정 행은 불변이라 출력 때와 같은
  내용·지문이 나온다. `excluded` 만 남은 박스는 여전히 `WAYBILL_LABEL_NOT_ALLOCATED`. 게이트·송장 스캔 상태가 보는 활성
  박스의 동작은 바뀌지 않는다.
- **출력 확인의 잠금 순서:** 박스 `FOR KEY SHARE` → 활성 작업 항목 `FOR UPDATE` — 발송(`lockAggregate`)의 박스 → 작업 항목과
  같다. 출력 기록 INSERT 의 FK 검사가 잡는 암묵 KEY SHARE 가 작업 항목 잠금 뒤에 오지 않게 먼저 잡는다.
- **출력 요청:** CS 가 `POST shipments/:shipmentId/waybill/print-requests` 로 창고에 «같은 번호로 다시 뽑아 달라»고 남긴다
  (`waybill_print_requests`). 번호를 발급하지 않고 종이도 자동으로 나오지 않는다 — 창고 담당자가 자기 PC 에서 누를 때 나온다.
  상자마다 열린 요청은 하나이고, 응답을 못 받았으면 같은 `requestKey` 로 다시 보낸다 — 그사이 닫혔어도 처음 요청을 받는다. 라벨을 그릴 수 없는 상자는 라벨 조회와 같은 코드로 거절한다.
  - 창고: `GET waybill-print-requests/open` → `:id/start`(프린터로 보내기 직전) → 라벨 출력·`label-prints` → `:id/finish`.
    `start`·`finish` 는 화면이 본 `attempts` 를 싣는다. 다른 사람이 먼저 눌렀으면 `409 WAYBILL_PRINT_REQUEST_CHANGED`.
  - `finish` 의 `printed` 는 담당자가 종이를 눈으로 본 뒤에만 보낸다. `label-prints` 는 프린터로 보냈다는 기록이라 대신할 수 없다.
  - 요청을 남긴 CS 도 결과를 보게 `GET waybill-print-requests/latest` 는 `order.order.read` 로도 읽는다(송장번호는 주문 작업 조회가 이미 준다). 창고 목록(`open`)은 `fulfillment.shipment.read` 만 읽는다.
  - CS 는 창고가 누르기 전에만 `:id/cancel` 로 거둔다. 누른 뒤에는 종이가 나왔을 수 있어 창고가 닫는다.
- **배치 시작 거절:** `409 BATCH_START_BLOCKED`, 사유 목록은 `errors: StartBlockerView[]` 에 싣는다(`details` 가 아니다 — 전역 필터가 `details` 를 준비 막힘에만 통과시킨다).
- 운영 라벨 형은 FS(`HANJIN_LABEL_TYPE=FS`)여야 품목 줄·로케이션·판차가 종이에 나온다.

## 스테이징 스모크 실행법

```bash
npx tsx scripts/smoke/hanjin-staging-smoke.ts
```

CI 아님 — 사람이 dev key 를 손에 쥐고 직접 실행하는 스크립트다(`scripts/smoke/hanjin-staging-smoke.ts`).

- **env 미설정** (`isHanjinConfigured` false): `SKIP: HANJIN_* env not configured. Missing/invalid: …` 로
  **어떤 키가 비었는지 이름을 찍고** `exit 2`. 이것이 기본/기대 동작이다 — 대부분의 개발 환경엔 이 키가
  없다. 무엇이 필수인지는 `missingHanjinConfig` 가 정본이며, 그 목록을 여기 복제하지 않는다.
- **env 설정됨**: `loadHanjinConfig` → `HanjinHmacSigner` → `HanjinApiClient` → `HanjinCarrierGateway` 를
  조립하고 `assembleWaybillRequest` 로 샘플 `WaybillRequest` 를 만든 뒤,
  1. `allocate`(print-wbl) 시도 — 방화벽에 발신 IP 가 등록되어 있지 않으면 실패한다. 이 실패는 **크래시가
     아니라 경고 로그**로 처리된다(§3.1-4, silent 금지).
  2. `waybillNo` 를 받았으면 `register`(insert-order) + `track`(tracking-wbl) 을 순서대로 실사격 — order
     호스트는 dev key 로 접근 가능하므로 여기까지가 이 스크립트의 실질적 검증 범위다.
  3. `waybillNo` 를 못 받았으면(print-wbl 미가용) register/track 을 스킵하고 경고만 남긴다.
- sender 정보와 `HANJIN_BOX_TYPE`/`HANJIN_PAY_TYPE` 은 **선택이 아니다.** insert-order 의 필수 항목이라
  (정본 §4.2) 게이트가 함께 본다 — 예전에는 이들이 비어도 게이트를 통과해, 설정 누락이 복구 가능한
  409 가 아니라 한진 `ERROR-01` → waybill `failed`(종료상태)로 기록됐다(#912).

## 반품 회수(R)는 이 상태머신을 타지 않는다

고객 반품 회수 예약(K8 PR9)은 `CarrierGateway` 와 `HanjinApiClient` 만 같이 쓴다(`reservePickup`·`cancelPickup`).
`waybills`·`WaybillIssueMachine` 은 거치지 않고 자기 테이블 `customer_return_pickups` 와 리스 CAS 워커가 상태를
들고 있다. 회수 운송장번호는 `insert-order` 응답으로 오며(`560…`), 출고와 달리 취소할 수 있다.
설계는 `docs/superpowers/specs/2026-10-26-k8-returns-on-medusa-design.md` §4.7.

## 미해결 리스크 (UNRESOLVED RISKS)

1. **print-wbl 방화벽 IP whitelist (§3.1-4)** — `allocate`(print-wbl, print 호스트)는 발신 IP 가 한진 측
   방화벽에 등록되어 있어야 성공한다. 이 작업(IP 등록 요청·확인)은 아직 착수되지 않았다. 미커버 상태에서는
   스모크가 `allocate FAILED` 경고를 내고 `register`/`track` 을 스킵한다 — order 호스트(insert-order/
   tracking-wbl) 바디 매핑만 별도로 검증하려면 이미 알고 있는 `waybillNo` 를 스크립트에 임시로 하드코딩해
   손으로 우회해야 한다.
2. **라이브 자격증명은 개발 완료 후 별건** — 이 플랜에서 다루는 `HANJIN_*` 은 dev/staging key 다. 운영
   트래픽에 쓸 라이브 자격증명 발급·전환은 명시적으로 범위 밖이며 개발 완료 후 후속 작업이다.
3. ~~플랜 3 소비자 rewire 미완~~ — **해소됨.** Seam 메서드들은 dispatch/피킹 전략/recall/short-pick/batch
   orchestrator 에 rewire 완료, 구 `invoice_id` 컬럼 DROP(`dispatch_attempts.waybill_id` 대체) 및
   `FulfillmentCommandService` 추출도 완료. 단 이벤트 페이로드의 `invoice` 필드명과
   `SHIPMENT_INVOICE_NOT_READY` 에러코드는 와이어 계약 호환을 위해 잔존한다.
4. **Task 12 의 live-DI-in-sandbox residual** — `WaybillModule` 의 런타임 DI(`Test.createTestingModule({
   imports: [WaybillModule] }).compile()` 후 `moduleRef.get(WaybillService)`)는 이 개발 샌드박스에서 끝까지
   검증되지 않았다. 원인은 두 가지 모두 `WaybillModule` 자체와 무관한 선행 이슈: (a) `FulfillmentModule` →
   `SalesOrderModule` 이 `@packages/event-contracts` 를 bare specifier 로 import 하는데 루트 jest
   `moduleNameMapper` 는 subpath 폼(`^@packages/event-contracts/(.*)$`)만 매핑해 bare import 가 Jest 아래서
   해석되지 않는다. (b) 그 매핑을 임시로 고쳐도 `SalesOrderModule` 의 `EventsModule.forApp(...)`
   정적 Kafka 부트스트랩이 `KAFKA_BROKERS` 없이는 크래시하고, 더미 브로커를 주면 연결을 무한 재시도하며
   행(hang)한다. 대신 `nest build core` 전체 그래프 컴파일 성공 + 수동 의존성 감사(Task 12 리포트 참고)로
   간접 검증했다. `WaybillModule` 배선 자체를 의심할 근거는 없지만, 실제 `moduleRef.get()` 해석을 목격한 적은
   없다는 점을 정직하게 남겨둔다.
