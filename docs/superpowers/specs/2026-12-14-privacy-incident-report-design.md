# 개인정보 유출 피해제보 접수 — 설계

2026-12-14

## 왜 만드나

결제 대행사(효성FMS)에서 개인정보 유출 사고가 났고, 대행사가 고객에게 보낸 안내 문자에 우리 법인명이 적혀 있다.
회사는 고객에게 경위를 설명하는 문자를 보내면서, 대행사 문자를 받은 고객에게 «홈페이지의 [개인정보 유출 피해제보]
메뉴에서 캡처를 올려 달라»고 안내한다. 모인 제보로 피해 규모를 파악하고 대행사에 보상을 요구한다.

문자는 **2026-12-15 에 나간다.** 그 전에 고객 제보 화면과 직원이 제보를 보는 화면이 라이브에 있어야 한다.

## 목표

- 대행사 문자를 받은 고객이 **로그인 없이** 이름·휴대폰 번호·문자 캡처(필수)·피해 내용(선택)을 낸다.
- 직원이 관리자 화면에서 제보 목록·상세·캡처를 보고, 취합 자료를 엑셀로 내려받는다.
- 캡처(이름·가려진 계좌번호가 찍힌다)와 입력값은 비공개로 저장하고, 권한이 있는 직원만 연다.

## 하지 않는 것

- 휴대폰 본인 확인(문자 인증). 단계가 늘면 제보가 준다. 허위 제보는 직원이 번호를 대행사 명단과 대조해 거른다.
- 대행사 명단과의 자동 대조, 처리 상태(확인 중·완료) 관리, 제보자에게 접수 확인 문자.
- 제보자가 자기 제보를 다시 보거나 고치거나 지우는 기능. 고칠 게 있으면 다시 낸다.
- 상단 공지 띠·팝업·배너 — 관리자 화면에서 운영자가 올린다(개발 없음).

## 이렇게 되면 실패다

- 캡처가 로그인 없이, 또는 권한 없는 직원에게 열린다.
- 제보가 «접수되었습니다»까지 갔는데 저장되지 않았다(조용한 유실).
- 화면이 피싱처럼 보인다 — 카드번호·비밀번호·인증번호 같은 것을 묻지 않는다. 묻는 것은 이름·휴대폰 번호뿐이다.
- 로그인 없는 문이 다른 고객 파일이나 다른 기능의 공격면을 넓힌다.

## 제약

- 고객 이미지 업로드는 지금 전부 로그인이 필요하다(file-service 의 업로드 경로는 모두 `@StoreRoute`, `uploads.uploaded_by` 는 NOT NULL).
- 스토어프론트 → 백엔드 호출은 브라우저가 아니라 스토어프론트 서버가 한다. 그래서 백엔드에 도착하는 IP 는 고객 IP 가 아니고,
  IP 기준 횟수 제한은 뜻이 없다(`apps/user-service/src/api/phone-verification/services/send-verification-code.service.ts` 머리 주석).
- 스토어프론트는 Lambda 위에서 돈다. 서버 액션이 받을 수 있는 요청은 설정값 12MB 가 아니라 Lambda 한계(6MB, multipart 는 실질 약 4.5MB)다
  (`web/almondyoung-storefront/src/lib/api/print/customer-print-file.ts` 주석). 실행 시간도 기본값이라 짧다.
- 공개 레포다. 사고 관련 내부 수치(명단 규모 등)·키·테넌트 값을 코드·문서·PR 에 적지 않는다.
- 라이브에서 `db:seed:ref` 를 돌리지 않는다. 파일 컨텍스트는 한 줄만 직접 넣는다.

## 방법 — 검토한 세 가지

**가. file-service 에 제보 전용 공개 업로드 경로.** 화면이 캡처를 먼저 올려 파일 번호를 받고, 그 번호로 제보를 낸다.
공개 경로가 둘(업로드·접수)이 되고, `uploaded_by` 를 비울 수 있게 하는 마이그레이션과 file-service 의 «올린 사람만 읽기» 규칙에
직원 열람 예외가 필요하다. 제출 안 된 파일이 남는다.

**나. ugc-service 의 접수 경로가 캡처까지 한 요청으로 받아, 자기 서비스 토큰으로 file-service 에 올린다. ← 고른 것**
ugc-service 는 이미 인쇄 파일을 이렇게 올리고 열람 링크를 받는다(`apps/ugc-service/src/almond-template/clients/print-file.client.ts`,
`service-token.ts`). 공개 경로는 하나, file-service 는 코드 변경·배포가 없다(컨텍스트 한 줄만). 직원 열람은 ugc-service 가 권한을 확인하고
짧은 열람 링크를 발급한다. 제출 안 된 파일이 생기지 않는다.

**다. 1:1 문의에 분류 추가 / 외부 설문 폼.** 문의 첨부는 공개 파일로 저장돼 이 캡처에 쓸 수 없고 일반 문의함과 섞인다.
외부 폼은 유출 피해자에게 다른 회사 폼에 캡처를 올리라는 꼴이고 문자의 «공식 홈페이지» 안내와 어긋난다.

나를 고른 이유: 내일 발송 일정에서 가장 작고, 로그인 없는 문이 하나이며, 다른 고객 파일이 든 file-service 의 접근 규칙을 건드리지 않는다.

## 설계

### 1. 저장 (ugc-service)

새 모듈 `apps/ugc-service/src/privacy-incident-reports/`. 층은 Controller → Service → Reader/Manager → Repository.
크기가 비슷한 본보기는 `apps/ugc-service/src/purchase-satisfaction/`.

테이블 둘(`apps/ugc-service/src/db/schema.ts`, 추가만 하는 마이그레이션):

- `privacy_incident_reports` — `id`, `user_id`(로그인한 경우만, nullable, FK 없음), `name`, `phone_number`(숫자만으로 정규화),
  `damage_description`(nullable), `consented_at`, `created_at`. `phone_number`·`created_at` 에 인덱스.
- `privacy_incident_report_images` — `report_id`(FK, cascade), `file_id`, `sort_order`.

같은 번호의 중복 제보는 막지 않는다(나중에 피해가 생겨 다시 내는 경우). 관리자 화면에서 번호로 묶어 본다.

### 2. 접수 경로 (ugc-service, 로그인 없이)

`POST /privacy-incident-reports` — `@OptionalAuth`(로그인했으면 `user_id` 를 남긴다), multipart.

- 본문: `name`, `phoneNumber`, `damageDescription?`, `consent`(true 여야 한다), `images`(1~3장).
- 검증(Manager): 이름 1~50자, 국내 휴대폰 번호, 피해 내용 2,000자 이하, 이미지는 jpeg/png/webp·장당 4MB 이하·합쳐 4MB 이하.
  이미지는 확장자·선언 타입이 아니라 파일 머리 바이트로 판정한다.
- 순서: 검증 → 횟수 제한 확인 → 캡처를 서비스 토큰으로 file-service 에 올림(새 컨텍스트, 비공개, 여러 장은 동시에) → 한 트랜잭션으로 제보·이미지 행 저장.
  저장이 실패하면 방금 올린 파일을 지운다(최선 노력, 실패는 로그).
- 업로드든 저장이든 실패하면 오류로 응답한다. 성공 응답은 행이 커밋된 뒤에만 나간다.
- 횟수 제한(IP 가 아니라 DB 건수 기준): 같은 번호 24시간 5건, 전체 1시간 1,000건. 넘으면 429 와 «잠시 뒤 다시» 안내.
  전체 상한은 쏟아붓기 차단용이다 — 값은 상수 한 곳에 둔다.
  이 경로는 스토어프론트를 거치지 않고도 부를 수 있어서, 누군가 전체 상한을 일부러 채우면 그 시간 동안 진짜 제보가 429 를 받는다.
  이 위험은 받아들인다 — 스토어프론트 서버만 아는 키를 요구해도 서버 액션 자체가 공개라 막지 못한다. 전체 상한에 걸리면 오류 로그를 남겨
  직원이 알 수 있게 하고, 화면은 고객센터 번호를 안내한다.
- 응답은 접수 여부만 돌려준다. 저장된 값·파일 번호를 돌려주지 않는다.
- 이 경로가 `@PiiWrite` 선언 대상인지는 `pii-write-routes.spec.ts` 의 규칙을 보고 맞춘다.

새 파일 컨텍스트 `privacy-incident-report`: 비공개만 허용, `image/*`, 10MB, 경로 접두어 `cs/privacy-incident-reports`.
`apps/file-service/src/database/default-file-contexts.ts` 에 더한다. `CUSTOMER_UPLOAD_CONTEXT_IDS` 에는 **넣지 않는다** — 고객 토큰으로는
이 컨텍스트에 올릴 수 없고 ugc-service 의 서비스 위임으로만 올린다. 업로드 주체 id 는 인쇄 파일용과 구분되는 새 고정 uuid 를 쓴다.

### 3. 직원 경로 (ugc-service)

새 권한 `cs.privacy_report.read`(«유출 피해제보 조회», owner `ugc-service`, 첫 부여 `admin` 만).
기존 `cs.inquiry.read` 는 인턴에게도 있어 같이 쓰지 않는다.

- `GET /privacy-incident-reports/admin` — 목록. 쪽 나눔, 이름·번호 검색, «피해 내용 있음» 거르기, 접수 시각 최신순.
  줄마다 같은 번호의 제보 건수를 함께 준다.
- `GET /privacy-incident-reports/admin/:id` — 상세(입력값, 이미지 목록, 같은 번호의 다른 제보).
- `GET /privacy-incident-reports/admin/:id/images/:fileId/url` — 그 제보에 딸린 파일일 때만 5분짜리 열람 링크. 서비스 토큰으로 file-service 에서 받는다.
- `GET /privacy-incident-reports/admin/export` — 엑셀용 전체 행(이름·번호·접수 시각·피해 내용·이미지 수). 캡처 파일은 싣지 않는다.

이름·번호를 응답하는 경로는 `@PiiResponse` 를 달고 `scripts/security/pii-routes.ts` 에 적는다. 대상 종류는 `PiiSubjectType` 에
`privacy_incident_report` 를 더한다. ugc-service 루트 모듈에는 `piiMaskingProviders` 가 이미 펼쳐져 있다.

- 원문(이름·번호)은 `cs.privacy_report.read` 만으로 본다(`rawWith`). 이 권한은 이 제보를 보라고 주는 것이고, 번호가 가려지면
  명단과 대조할 수 없다. `customer.pii.read` 를 따로 요구하지 않는다.
- 엑셀 경로는 `@PiiExport` 로 선언한다 — 내려받는 사유를 받는다(`X-Pii-Export-Reason`). 권한은 같은 `cs.privacy_report.read`.
- 캡처 열람 링크는 원문이 나가는 경로다. 링크를 발급할 때마다 접속기록이 남게, 선언 방식은 `pii-response.decorator.ts` 의 규칙에 맞춘다.

### 4. 고객 화면 (스토어프론트)

경로 `/[countryCode]/(main)/privacy-incident-report`. 미들웨어의 보호 경로에 넣지 않는다(로그인 없이 열린다).

```
개인정보 유출 피해제보
────────────────────────────────
효성FMS에서 개인정보 유출 안내 문자를 받으셨다면 제보해 주세요.
(경위 요약 몇 줄 · 사칭 주의 · 고객센터 번호)

이름         [            ]   ← 로그인한 분은 미리 채움(고칠 수 있다)
휴대폰 번호   [            ]   ← 효성FMS 문자를 받은 번호
효성FMS 안내 문자 캡처  [+ 이미지]  (필수, 최대 3장)
피해 내용 (선택)
[                              ]
☐ 개인정보 수집·이용 동의 (필수)   [내용 보기]
              [ 제보하기 ]
────────────────────────────────
→ 「접수되었습니다」 화면 (다시 제보하기 · 홈으로)
```

- 메뉴 이름은 문자 문구 그대로 **「개인정보 유출 피해제보」**. 헤더(고객센터 링크 옆), 푸터, 모바일에서 닿는 메뉴, 고객센터(`/cs`) 화면에 건다.
- 캡처는 브라우저에서 긴 변 2,000px 이하 JPEG 로 줄여서 보낸다. **이미지 합계 4MB 이하**를 브라우저에서 지킨다 —
  넘으면 화질을 더 낮추고, 그래도 넘거나 줄일 수 없는 파일이면 보내지 않고 «다른 캡처를 골라 달라»고 안내한다.
  업로드는 서버 액션을 우회하지 않는다(로그인 없는 문은 하나).
- 제출은 서버 액션 하나가 multipart 로 ugc-service 에 보낸다. 로그인했으면 토큰을 함께 보낸다.
- 실패하면 입력값을 지우지 않고 이유를 보여 준다(형식 오류·횟수 제한·일시 오류). 두 번 눌러도 한 번만 나간다.
- 화면 문구는 필요한 것만 둔다. 기존 스토어프론트의 폼·버튼 모양을 쓴다.

동의 문구(초안 — **발송 전 회사 확인 필요**):

- 수집 항목: 이름, 휴대폰 번호, 안내 문자 캡처, 피해 내용
- 목적: 유출 피해 규모 파악, 결제 대행사와의 보상 협의·분쟁 대응
- 보유 기간: 보상 협의와 분쟁이 끝날 때까지, 끝나면 지체 없이 파기
- 제공: 보상 협의를 위해 취합한 제보가 결제 대행사(효성FMS)에 전달될 수 있다

### 5. 직원 화면 (admin-web)

경로 `/cs/privacy-incident-reports`(목록)와 `/cs/privacy-incident-reports/[id]`(상세). 본보기는 `apps/admin-web/src/app/(admin)/cs/qna/` 와
`src/features/cs/qna/`.

- 목록: 접수 시각, 이름, 휴대폰 번호, 피해 내용 유무, 캡처 수, 같은 번호 제보 건수. 검색·거르기·엑셀 내려받기.
- 상세: 입력값, 캡처(열람 링크를 받아 그린다 — 공개 파일 주소 조립은 쓰지 않는다. 비공개 이미지 선례는
  `src/features/cs/business-licenses/components/detail/`), 같은 번호의 다른 제보.
- 엑셀 내려받기는 admin-web 의 기존 개인정보 내려받기 방식(사유 입력)을 따른다.
- 등록: 메뉴(`src/lib/utils/menu.ts`), 화면 권한(`src/lib/auth/screen-access.ts`), 개인정보 화면 표시(`src/lib/pii/pii-screens.ts`).

### 6. 배포 (2026-12-15 문자 발송 전)

마이그레이션은 추가만 하므로 `migrate → deploy` 순서다. 배포 전 `npm run deploy:preflight -- --stage live`.

1. file-service DB 에 컨텍스트 한 줄을 직접 넣는다(file-service 배포 없음 — 컨텍스트는 요청마다 DB 에서 읽는다).
   넣을 값은 `default-file-contexts.ts` 에 더한 것과 같아야 하고, INSERT 문을 PR 본문에 적는다.
2. lcnine-auth 배포 — 새 권한이 등록되고 `admin` 역할에 붙는다. 라이브에서 제보를 볼 직원의 역할에 이 권한이 실제로 붙었는지 확인한다.
3. ugc-service: `db:migrate` → 배포.
4. admin-web, 스토어프론트 배포.
5. 라이브 확인: 로그인 없이 제보 한 건 → 관리자 화면에서 목록·상세·캡처·엑셀 → 권한 없는 계정으로 403 → 시험 제보 행·파일 삭제.

## 만드는 사람이 정할 것

- 파일·클래스·DTO 이름, Reader/Manager 나눔, 테넌트 관련 열과 맥락 처리(ugc-service 의 기존 테이블·모듈 관례를 따른다).
- multipart 수신 방식(ugc-service 에 첫 multipart 경로다)과 메모리 상한.
- 이미지 줄이기 구현, 화면 문구의 번역 키 배치, 모바일 메뉴에서 링크를 두는 정확한 자리.
- 엑셀 생성 위치(브라우저·서버)는 admin-web 의 기존 방식에 맞춘다.
- 테스트: Manager 의 검증·횟수 제한·저장 실패 시 파일 정리, 열람 링크의 «그 제보의 파일만» 판정은 스펙으로 지킨다.
  라우트 선언·개인정보 경로·화면 권한 게이트 스펙이 초록이어야 하고, `npm run type-check` 와 `npx jest` 가 0 이어야 한다.
