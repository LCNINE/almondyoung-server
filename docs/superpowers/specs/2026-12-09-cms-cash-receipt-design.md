# 효성 CMS 자동이체 출금분 현금영수증 API 발급 설계

- 작성일: 2026-12-09
- 관련 이슈: #1722
- 근거 명세: 효성에프엠에스 `FMS-TE-0045` Web API 현금영수증 발급서비스(개정 7). 무단배포 금지 문서라 레포에 넣지 않는다. 필요한 필드만 이 문서와 코드에 옮긴다.

## 1. 배경

멤버십 월·연 구독료 자동이체(효성 CMS) 출금분에 현금영수증이 나가지 않는다. 회원 정보의 `receiptFlag`/`receiptNumber` 로 효성이 자동 발급하게 하려 했지만, 효성은 이 방식으로는 발급되지 않고 현금영수증 발급 API 를 직접 호출하라고 안내했다(기술지원팀 1599-3945).

## 2. 정한 것

| 번호 | 결정 |
|---|---|
| 1 | 멤버십 구독료는 과세다(이사님 확인). 부가세 = round(합계 ÷ 11), 공급가 = 합계 − 부가세, 봉사료 0. 월 4,990원 → 4,536 + 454 |
| 2 | 고객 현금영수증 번호는 `cms_members.cash_receipt_number` 에 둔다. 효성 회원 정보에는 언제나 `receiptFlag: 'N'` 을 보낸다 |
| 3 | 번호가 없는 회원의 출금분은 발급하지 않는다(자진발급번호 쓰지 않음) |
| 4 | 발급 기록은 기존 `cash_receipts` 를 같이 쓰고 발급처 칸으로 토스와 효성을 나눈다 |
| 5 | 부분 환불은 전체 취소 후 남은 금액으로 다시 발급한다 |
| 6 | 효성 결제의 수동 송금 환불(이체했어요)은 wallet 에도 환불을 기록하고 확정한다 |
| 7 | 자동 처리가 멈춘 건은 관리자 확인 화면과 메인 오늘의 할 일에 올린다 |

## 3. 효성 API (FMS-TE-0045 요약)

- 호스트: 운영 `api.hyosungcms.co.kr`, 테스트 `api-test.hyosungcms.co.kr`. 회원·출금과 같은 호스트와 인증 헤더(`Authorization: VAN {swKey}:{custKey}`)를 쓴다. 래퍼의 `add.` 호스트는 틀렸다.
- 발급 `POST /v1/custs/{custId}/cash-receipts`: `cashReceiptId`(20자, 영문·숫자·`-_()`, 모든 발급에서 유일), `receiptNumber`(20자, 숫자), `supplyAmount`, `vatAmount`, `serviceAmount`, `totalAmount`(셋의 합과 같아야 함). 용도·거래일 필드는 없다. 발급일은 호출한 날이고 용도는 응답의 `receiptPurpose` 로 돌아온다.
- 취소 `POST /v1/custs/{custId}/cash-receipts/{cashReceiptId}/cancel`: `cancelReason` 하나(`현금결제취소`·`오류발급`·`기타`). 금액이 없어 부분 취소는 안 된다.
- 단건 조회 `GET /v1/custs/{custId}/cash-receipts/{cashReceiptId}`, 기간 조회 `GET …/cash-receipts?fromReceiptDate=YYYYMMDD&toReceiptDate=YYYYMMDD`.
- 응답: `status`(발급 완료·취소 완료 등), `receiptApprovalNumber`, `receiptDate`, `receiptPurpose`, `cancel{date, approvalNumber, reason}`, `result{flag, code, message}`.
- 문서 오타 두 곳은 테스트 서버 응답으로 확정한다: 기간 조회 경로가 `/v1/cust/` 로 적힌 것, 기간 조회 응답 배열 이름이 샘플(`agreementAgents`)과 설명(`cashReceipts`)에서 다른 것.
- 테스트 서버는 효성에 등록한 공인 IP 에서만 접속된다. 운영은 IP 제한이 없다.

## 4. 발급 (멱등의 기준은 영수증 ID)

효성 API 에는 멱등 키가 없다. 대신 우리가 정하는 `cashReceiptId` 가 유일해야 하고 단건 조회가 있다. **영수증 ID 하나를 끝까지 같은 요청의 키로 쓴다.**

1. **기록**: 트랜잭션 안에서 `cash_receipts` 에 `PENDING` 행을 넣는다. 영수증 ID, 금액, 공급가·부가세, 그 시점의 고객 번호를 고정한다.
   - 결제 건(charge)당 살아 있는 영수증(`PENDING`·`ISSUED`)은 하나뿐이다(부분 유니크 인덱스).
   - `provider_receipt_id` 유니크 인덱스.
2. **보내기**: 트랜잭션 밖에서 발급을 호출한다.
3. **확정**: 행을 다시 잠그고 아직 `PENDING` 일 때만 바꾼다.
   - 201 → `ISSUED`, 승인번호·용도·발급일 저장
   - 명확한 거절(4xx, `result.flag` N) → `FAILED`, 사유 저장, 확인 필요 표시
   - 결과 모름(타임아웃·5xx·연결 끊김) → `PENDING` 유지
4. **결과 모름 해결**: 크론이 같은 ID 로 단건 조회한다. 있으면 그 응답으로 확정하고, 없다고 확인되면 같은 ID 로 다시 보낸다. 새 ID 로 다시 보내는 길은 없다.

영수증 ID = KST 날짜 8자리 + 행 UUID 의 하이픈 뺀 앞 12자리(20자). 로컬·테스트·라이브 어디서 만들어도 겹치지 않는다.

발급 대상은 번호가 있는 회원의 출금 성공분이다. 발급 시점:

- 출금 성공 트랜잭션(`cms-settlement-poller.service.ts` 의 `handleWithdrawalSuccess`)이 커밋된 직후 시도한다. 발급 실패는 정산을 되돌리지 않는다. intent 가 이미 취소·실패인 분기에서는 발급하지 않는다.
- 크론이 놓친 건(출금 성공, 영수증 행 없음, 번호 있음)을 줍는다.
- 발급 금액은 그 시점의 목표 금액(5절)이다. 환불이 먼저 성공했으면 남은 금액으로 발급하고, 0이면 발급하지 않는다.

## 5. 환불: 목표 금액에 맞춘다

- 목표 금액 = 출금액 − 그 결제분의 성공한 환불 합계.
- 살아 있는 영수증 금액이 목표와 같으면 아무것도 안 한다. 다르면 취소하고, 목표가 0보다 크면 목표 금액으로 새로 발급한다.
- 받은 환불액을 빼는 방식이 아니라 목표에 맞추는 방식이라, 몇 번 불려도 결과가 같다. 토스 영수증의 `cancelForRefund` 와 같은 원칙이다.

취소 순서:

1. **기록**: 영수증 행을 잠그고 `requestPayload` 에 취소 진행 표식을 남겨 커밋한다. 상태는 `ISSUED` 그대로다.
2. **보내기**: 잠금 밖에서 취소를 호출한다(`현금결제취소`).
3. **확정**: 표식이 그대로일 때만 바꾼다.
   - 취소 완료 → `CANCELED`, 취소 승인번호 저장
   - 명확한 거절 → 표식을 지우고 확인 필요 표시
   - 결과 모름 → 표식 유지
4. **결과 모름 해결**: 단건 조회로 `취소 완료` 면 확정, 아직 `발급 완료` 면 같은 ID 로 취소를 다시 보낸다.

다시 발급은 취소가 `CANCELED` 로 확정된 뒤에만 시작한다. 새 행은 새 영수증 ID 를 쓰고 `replaces_receipt_id` 로 앞 영수증을 가리킨다. 살아 있는 영수증 하나 규칙이 두 장이 동시에 살아 있는 상태를 DB 에서 막는다.

예: 4,990원 출금, 4,092원 환불 → 4,990원 영수증 취소 → 898원(816 + 82) 새로 발급.

겹치는 경우:

- 발급 결과를 모르는 사이 환불이 들어오면 그 발급을 먼저 확정한 뒤 목표에 맞춘다.
- 영수증 처리 실패는 환불을 막지 않는다. 돈은 이미 돌려줬으므로 영수증만 재시도하고 기록을 남긴다.
- 연결 지점은 `CashReceiptsService.cancelForRefund` 다. 발급처가 효성이면 이 흐름으로 보낸다. 환불 코드는 고치지 않는다.

## 6. 이체했어요: wallet 에도 환불을 남긴다

지금 효성 결제의 해지 환불은 관리자 화면의 이체했어요 → membership `POST subscriptions/:contractId/refund/manual-complete` 로 membership DB 에만 기록되고 wallet 은 모른다. 그대로면 영수증 취소가 절대 실행되지 않는다.

- wallet 에 API 키 라우트를 하나 둔다: 수동 송금 환불을 기록하고 같은 트랜잭션에서 확정한다(PG 호출 없음). 확정 뒤에는 기존처럼 `cancelForRefund` 가 영수증을 맞춘다.
- 멱등 키는 계약 ID 로 만든다. 같은 계약은 몇 번 불러도 wallet 에 한 번만 반영된다.
- membership `markManualRefundCompleted` 는 wallet 호출이 성공한 뒤에만 자기 완료를 기록한다. wallet 호출이 실패하면 완료를 기록하지 않고 화면에 에러를 돌려준다. 관리자가 다시 누르면 같은 멱등 키라 안전하다.
- wallet 은 결제수단이 효성 CMS 인 결제에만 기록하고, 그 밖의 결제는 기록하지 않았다고 돌려준다.
- 덤으로 membership 의 `findWalletRefundSettlement` 가 효성 건에서도 정확한 환불액을 받는다.

## 7. 실패해도 묻히지 않게

1. **자동 재시도**: 결과 모름은 크론이 10분마다 계속 해결한다. 명확한 거절은 반복해도 같으니 멈춘다.
2. **확인 필요 표시**: 재시도를 멈춘 건, 결과 모름이 3일을 넘긴 건은 `attention_reason`·`attention_at` 을 남긴다. 지우거나 건너뛰지 않는다.
3. **매일 대사**: 매일 06:00 KST 에 효성 기간 조회로 최근 발급 내역을 받아 우리 기록과 비교한다. 상태가 다른 건, 효성에만 있는 건(자동 발급이 켜진 경우 등), 살아 있는 영수증 금액이 목표와 다른 건을 확인 필요로 올린다.
4. **화면**: 관리자 결제 관리에 현금영수증 확인 화면을 두고 메인 오늘의 할 일에 칸을 더한다(8절).
5. **최후 수단**: 효성 온라인 창구에서 직접 발급·취소한다. 다음 날 대사가 효성 기록을 읽어 우리 DB 에 반영한다.

발급 스위치 환경변수를 둔다. 끄면 새 발급만 멈추고, 진행 중인 취소·결과 모름 해결·대사는 계속 돈다.

## 8. 화면

### 관리자 결제 관리 › 현금영수증 확인

- 왼쪽 메뉴에 건수와 함께 둔다. 필터: 전체 / 효성이 거절 / 결과 모름 / 효성과 다름.
- 표: 로그인 아이디, 성명, 출금일, 받은 금액(환불 내역), 우리 기록, 효성 기록, 사유, 마지막 시도, 처리.
- 처리 칸
  - 결과 모름: 버튼 없이 "자동 재시도 중 / 10분마다". 자동 재시도가 계속 돈다.
  - 그 밖: "다시 맞추기". 원인을 고친 뒤 누른다. 효성에서 다시 조회하고 목표 금액에 맞춘다.
- 다시 맞추기 확인 창은 무엇이 바뀌는지 금액까지 보여 주고, 고객 돈은 움직이지 않는다고 알린다.
- 상태는 색 배지 없이 굵은 글자와 회색 설명으로 구분한다. 기존 수동 환불 화면 값을 따른다.
- 이름은 admin-web 이 기존 `useUserNames` 로 그리므로 화면을 `PII_SCREENS` 에 등록한다. wallet 응답에는 고객 현금영수증 번호를 넣지 않아 `@PiiResponse` 는 필요 없다.

### 메인 오늘의 할 일

- 환불 신청 옆에 "현금영수증 / 확인 필요" 칸(기타 색)을 더한다. 숫자는 확인 필요 건수이고 누르면 위 화면으로 간다.
- 권한이 없으면 다른 칸처럼 "가림"으로 그린다.

### wallet-web

- 막아 둔 현금영수증 번호 입력(`components/cms-account-fields.tsx` 확인 단계, `billing-setup-form.tsx`·`billing-change-form.tsx` 의 `cashReceiptNumber` 전송)을 되살린다.
- 문구는 "지출증빙 발급"을 약속하지 않고 "현금영수증 발급"으로 쓴다. 용도는 효성이 정한다.

## 9. DB 변경 (wallet, 모두 추가 = expand 한 번)

- `cms_members.cash_receipt_number` varchar(20) null
- `cash_receipt_status` enum 에 `PENDING` 추가
- `cash_receipts`
  - `provider` (TOSS·HYOSUNG_CMS, 기존 행 TOSS)
  - `provider_receipt_id` varchar(20) null, 유니크
  - `supply_amount`, `vat_amount` integer null
  - `replaces_receipt_id` uuid null
  - `attention_reason` text null, `attention_at` timestamptz null
  - `attempt_count` integer default 0, `last_attempt_at` timestamptz null
- 살아 있는 영수증 인덱스 `uq_cash_receipts_active_charge` 를 `status = 'ISSUED'` 에서 `status IN ('PENDING','ISSUED')` 로 넓힌다. 지금 토스 행에는 `PENDING` 이 없어 기존 데이터와 충돌하지 않는다.
- 대사 결과 표 `hyosung_cash_receipt_audits`(효성 영수증 ID 기준, 우리 행이 없을 수 있다)
- `type`(소득공제·지출증빙)은 발급 전에는 번호 모양으로 넣고 응답의 `receiptPurpose` 로 덮는다.

## 10. 코드 위치

- wallet
  - `cms/cms-api.client.ts`: 발급·취소·단건 조회·기간 조회
  - 새 Manager: 발급·취소·재발급·결과 모름 해결·대사 상태 흐름
  - `cms/cms-settlement-poller.service.ts`: 출금 성공 커밋 뒤 발급 시도
  - `cash-receipts/cash-receipts.service.ts`: `cancelForRefund` 에서 발급처 분기
  - `cms/cms-receipt-fields.ts`·`cms-member.service.ts`: 효성에는 언제나 `N`, 번호는 `cms_members` 저장
  - 크론 둘(`@CronOnce`): 10분 해결, 매일 06:00 대사
  - 관리자 라우트: 확인 필요 목록·건수, 다시 맞추기. 권한은 기존 `payment.payment.read`(보기)·`payment.payment.write`(다시 맞추기)를 쓴다
  - 수동 송금 환불 기록·확정 API 키 라우트
- membership: `markManualRefundCompleted` 에서 wallet 먼저 호출
- admin-web: 현금영수증 확인 화면, 메뉴, `screen-access.ts`, 뮤테이션 훅 권한, 메인 오늘의 할 일 칸
- wallet-web: 번호 입력 되살리기

## 11. 테스트

- 단위
  - 부가세 나누기: 4,990 → 4,536 + 454, 49,900 → 45,364 + 4,536, 898 → 816 + 82
  - 영수증 ID: 20자, 허용 문자, 행마다 다름
  - 발급 결과별 처리: 성공, 거절, 모름 → 조회 있음/없음 → 확정/같은 ID 재전송
  - 환불 맞추기: 전액, 부분, 같은 호출 반복, 두 호출 겹침, 취소 결과 모름, 발급 결과 모름 중 환불
  - 대사: 상태 다름, 효성에만 있음, 금액 다름
  - 번호 없는 회원은 발급하지 않음, 스위치 꺼짐이면 새 발급 안 함
- membership: wallet 호출 실패 시 완료를 기록하지 않음, 같은 계약 두 번 눌러도 wallet 반영 한 번
- 효성 테스트 서버(IP 등록 후, 테스트 이용기관): 발급 → 단건 조회 → 취소 → 기간 조회, 같은 ID 재발급 응답, 문서 오타 두 곳 확인

## 12. 배포 순서

expand 라 migrate 가 먼저다.

1. wallet `db:migrate`
2. wallet 배포 (발급 스위치 꺼짐)
3. membership 배포
4. admin-web 배포
5. 발급 스위치 켜기, wallet-web 배포로 번호 입력 열기

번호를 넣은 회원이 없으면 아무것도 발급되지 않으므로 5단계 전까지 실제 영향이 없다. 켜기 전에 효성 테스트 서버 확인(11절)을 끝낸다.

## 13. 범위 밖

- 기존 구독자가 마이페이지에서 번호를 넣는 화면
- 토스 결제분 현금영수증 흐름 변경
