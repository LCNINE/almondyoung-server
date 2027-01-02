# 개인정보 유출 피해제보 접수 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 결제 대행사 유출 안내 문자를 받은 고객이 로그인 없이 캡처·피해 내용을 제보하고, 직원이 관리자 화면에서 목록·상세·캡처·엑셀로 본다.

**Architecture:** ugc-service 에 새 모듈 `privacy-incident-reports`. 공개 접수 경로 하나가 multipart 로 캡처까지 받아 ugc-service 의 서비스 토큰으로 file-service 비공개 컨텍스트에 올리고, 제보·이미지 행을 한 트랜잭션으로 저장한다. 직원 경로는 새 권한으로 판정하고 캡처는 5분짜리 열람 링크로 연다. 스토어프론트는 공개 페이지 + 서버 액션 하나, admin-web 은 목록·상세 화면.

**Tech Stack:** NestJS + Drizzle(ugc-service), Next.js App Router(스토어프론트·admin-web), `@app/authorization` 권한·개인정보 선언, jest(백엔드)·vitest(스토어프론트).

**Spec:** `docs/superpowers/specs/2026-12-14-privacy-incident-report-design.md` — 실행자는 계획과 함께 읽는다.

## Global Constraints

- 층: Controller → Service(흐름만) → Reader/Manager → DB. 서비스는 `@app/shared` 도메인 예외만 던진다. 컨트롤러에 try/catch 없음.
- 트랜잭션은 `this.db.run(async (trx) => …, tx)` 만 쓴다. 타입은 `UgcTx`(`apps/ugc-service/src/db/schema.ts`).
- 새 라우트는 `@OptionalAuth`·`@RequirePermission` 중 하나를 단다(`route-classification.spec.ts`).
- 마이그레이션은 추가만. `npm run db:generate:ugc-service -- --name <이름>` 으로 만들고 손으로 고치지 않는다. `schema.ts` + SQL + `meta/` 를 한 커밋에.
- 스펙 안에서 `dotenv.config()` 금지. DB 가 필요한 스펙은 `describeIfDb` 가드.
- 공개 레포: 사고 관련 내부 수치·키·테넌트 값을 코드·문서·커밋·PR 에 적지 않는다.
- 한도 값(스펙 그대로): 이미지 1~3장, 장당 4MB, 합계 4MB, jpeg/png/webp. 이름 1~50자, 피해 내용 2,000자. 같은 번호 24시간 5건, 전체 1시간 1,000건. 열람 링크 5분.
- 메뉴·화면 이름은 **「개인정보 유출 피해제보」**. 고객 화면은 이름·휴대폰 번호 외의 식별 정보를 묻지 않는다.
- 검증 게이트: 루트 `npm run type-check` 0, `npx jest --maxWorkers=2` 실패 0. 스토어프론트 `npx vitest run`, admin-web `npm run type-check`.
- 커밋 메시지는 이 저장소 모양(`[영역] 무엇을 왜`)을 따른다.

## Review Focus

1. **아이폰 HEIC·기타 형식** — 캡처 대신 사진을 올리면 HEIC 일 수 있다. 브라우저가 못 줄이면 보내지 않고 안내하고, 서버는 머리 바이트가 jpeg/png/webp 가 아니면 400. (Task 3 스펙, Task 5 스펙)
2. **휴대폰 번호 표기** — `010-1234-5678`, `010 1234 5678`, `+82 10-1234-5678` 이 모두 `01012345678` 한 값으로 저장돼야 번호별 묶음·횟수 제한이 맞는다. (Task 3 스펙)
3. **업로드 중간 실패** — 3장 중 한 장이 file-service 에서 실패하면 이미 올라간 파일을 지우고 오류를 낸다. 행은 남지 않는다. (Task 3 스펙)
4. **횟수 제한 경계** — 같은 번호 다섯 번째는 접수, 여섯 번째는 429. 전체 상한에 걸리면 429 와 함께 오류 로그. (Task 3 스펙)
5. **남의 제보 파일 열람** — 열람 링크 경로에 다른 제보의 `fileId` 를 넣으면 404. (Task 4 스펙)

---

### Task 1: 권한·대상 종류·파일 컨텍스트·429 예외

**Files:**
- Modify: `libs/authorization/src/permissions/permission-catalog.ts` (`cs.inquiry.write` 뒤)
- Modify: `libs/authorization/src/decorators/pii-response.decorator.ts` (`PiiSubjectType`)
- Modify: `libs/shared/src/filters/domain-exceptions.ts`, `libs/shared/src/filters/http-exception.filter.ts`
- Modify: `apps/file-service/src/database/default-file-contexts.ts`
- Test: `libs/shared/src/filters/` 의 기존 필터 스펙에 한 건 추가

**Interfaces:**
- Produces: 권한 키 `'cs.privacy_report.read'`; `PiiSubjectType` 값 `'privacy_incident_report'`; `TooManyRequestsError`(`@app/shared`, HTTP 429); 상수 `PRIVACY_INCIDENT_REPORT_CONTEXT_ID = 'privacy-incident-report'`(`default-file-contexts.ts` export).

- [ ] **Step 1:** 필터 스펙에 `TooManyRequestsError('x')` 가 429 로 매핑되는 테스트를 쓰고 실패를 확인한다. Run: `npx jest libs/shared/src/filters`
- [ ] **Step 2:** `TooManyRequestsError` 를 `ConflictError` 와 같은 모양으로 더하고(상태 429), 필터가 `ApplicationException` 의 상태를 그대로 쓰는지 확인해 필요하면 매핑을 더한다. 테스트 통과.
- [ ] **Step 3:** 권한을 더한다.

```ts
permission('cs.privacy_report.read', '유출 피해제보 조회', '개인정보 유출 피해제보와 첨부 캡처를 보고 내려받는다', {
  owners: ['ugc-service'],
  grant: ADMIN,
}),
```

- [ ] **Step 4:** `PiiSubjectType` 에 `'privacy_incident_report'` 를 더한다.
- [ ] **Step 5:** 파일 컨텍스트를 더한다 — `id: 'privacy-incident-report'`, `name: 'privacy incident report'`, `description: '개인정보 유출 피해제보 캡처'`, `allowPublic: false`, `allowPrivate: true`, `allowedMimeTypes: ['image/*']`, `maxFileSize: 10485760`, `pathPrefix: 'cs/privacy-incident-reports'`, `isActive: true`. `CUSTOMER_UPLOAD_CONTEXT_IDS` 에는 넣지 않는다.
- [ ] **Step 6:** Run: `npx jest libs/authorization libs/shared apps/file-service scripts/security --maxWorkers=2` → 실패 0. 권한 목록을 세는 스냅샷·가드 스펙이 빨가면 그 스펙이 요구하는 등록(예: 역할 편집 화면의 묶음)을 더한다.
- [ ] **Step 7:** Commit `[권한·file-service] 유출 피해제보 조회 권한과 비공개 캡처 컨텍스트`

### Task 2: ugc-service 테이블과 마이그레이션

**Files:**
- Modify: `apps/ugc-service/src/db/schema.ts` (테이블 둘 + `ugcServiceSchema` 등록)
- Create: `apps/ugc-service/src/db/<timestamp>_add-privacy-incident-reports.sql` + `meta/` (생성기 산출)

**Interfaces:**
- Produces: `privacyIncidentReports`, `privacyIncidentReportImages` (drizzle 테이블 export).

- [ ] **Step 1:** 테이블을 정의한다. `id` 는 기존처럼 `uuidv7()` 기본값.
  - `privacy_incident_reports`: `user_id uuid NULL`, `name varchar(50) NOT NULL`, `phone_number varchar(20) NOT NULL`, `damage_description text NULL`, `consented_at timestamp NOT NULL`, `...timestampColumns`. 인덱스 `phone_number`, `created_at`.
  - `privacy_incident_report_images`: `report_id uuid NOT NULL → privacy_incident_reports.id ON DELETE CASCADE`, `file_id uuid NOT NULL`, `sort_order smallint NOT NULL`, `created_at`. `(report_id, sort_order)` unique, `file_id` unique.
  - 테넌트 열은 두지 않는다(ugc-service 의 다른 테이블과 같다 — 섬기는 테넌트 하나의 DB).
- [ ] **Step 2:** Run: `npm run db:generate:ugc-service -- --name add-privacy-incident-reports`. 생성된 SQL 이 `CREATE TABLE` 둘·인덱스·FK 뿐인지(기존 테이블에 대한 ALTER·DROP 0) 읽어 확인한다.
- [ ] **Step 3:** 로컬 ugc DB 가 떠 있으면 SQL 을 스크래치 DB 에 한 번 돌려 본다. 없으면 건너뛰고 PR 본문에 «미실행»을 적는다.
- [ ] **Step 4:** Run: `npm run type-check` → 0. Commit `[ugc-service] 유출 피해제보 테이블` (schema + SQL + meta 한 커밋).

### Task 3: 접수 — 검증·횟수 제한·업로드·저장 (공개 경로)

**Files:**
- Create: `apps/ugc-service/src/privacy-incident-reports/` 아래
  - `privacy-incident-reports.constants.ts`, `types.ts`
  - `report-input.ts` (순수 함수), `__tests__/report-input.spec.ts`
  - `clients/report-file.client.ts`
  - `privacy-incident-reports.manager.ts`, `__tests__/privacy-incident-reports.manager.spec.ts`
  - `privacy-incident-reports.service.ts`, `privacy-incident-reports.module.ts`
  - `controllers/privacy-incident-reports.controller.ts`, `dto/submit-privacy-incident-report.dto.ts`
- Modify: `apps/ugc-service/src/almond-template/clients/service-token.ts` (`mintServiceToken(secret, tenant, subject = ALMOND_PRINT_SERVICE_SUBJECT)`)
- Modify: `apps/ugc-service/src/ugc-service.module.ts` (모듈 등록)

**Interfaces:**
- Consumes: Task 1 의 `TooManyRequestsError`·컨텍스트 id, Task 2 의 테이블.
- Produces:

```ts
// constants
export const PRIVACY_INCIDENT_REPORT_FILE_CONTEXT_ID = 'privacy-incident-report';
export const PRIVACY_INCIDENT_REPORT_SERVICE_SUBJECT = '00000000-0000-4000-8000-000000a1d002';
export const MAX_IMAGES = 3;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 4 * 1024 * 1024;
export const NAME_MAX = 50;
export const DAMAGE_MAX = 2000;
export const PER_PHONE_DAILY_LIMIT = 5;
export const GLOBAL_HOURLY_LIMIT = 1000;
export const IMAGE_LINK_EXPIRES_SEC = 300;

// report-input.ts
export type ReportImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
export function sniffImageMime(head: Buffer): ReportImageMime | null;
export function normalizeKoreanMobile(input: string): string | null; // '01012345678' 꼴, 아니면 null

// types.ts
export interface ReportImageInput { buffer: Buffer; originalName: string }
export interface SubmitReportInput {
  userId: string | null; name: string; phoneNumber: string;
  damageDescription?: string; consent: boolean; images: ReportImageInput[];
}

// clients/report-file.client.ts
class ReportFileClient {
  upload(body: Buffer, fileName: string, contentType: ReportImageMime): Promise<string>; // fileId
  downloadUrl(fileId: string): Promise<{ url: string; expiresAt: string } | null>;       // 5분
  remove(fileId: string): Promise<void>;                                                 // DELETE /files/:fileId
}

// manager
class PrivacyIncidentReportsManager { submit(input: SubmitReportInput, tx?: UgcTx): Promise<{ id: string }> }
// service
class PrivacyIncidentReportsService { submit(input: SubmitReportInput): Promise<{ received: true }> }
```

- [ ] **Step 1: 순수 함수 스펙** — `report-input.spec.ts`:
  - `normalizeKoreanMobile`: `'010-1234-5678'`, `'010 1234 5678'`, `'+82 10-1234-5678'`, `'821012345678'` → `'01012345678'`; `'02-123-4567'`, `'0101234'`, `''`, `'abc'` → `null`.
  - `sniffImageMime`: JPEG(`FF D8 FF`), PNG(`89 50 4E 47 0D 0A 1A 0A`), WebP(`RIFF????WEBP`) 머리 → 각 타입; HEIC(`ftypheic`)·PDF(`%PDF`)·빈 버퍼 → `null`.
  - Run: `npx jest apps/ugc-service/src/privacy-incident-reports` → FAIL(모듈 없음).
- [ ] **Step 2:** `report-input.ts` 구현 → PASS.
- [ ] **Step 3: Manager 스펙** — `ReportFileClient` 와 `DbService` 를 가짜로 세운다(가짜 DB 방식은 `purchase-satisfaction/__tests__/purchase-satisfaction.manager.spec.ts` 를 따른다). 테스트:
  - 정상: 이미지 2장 → `upload` 2회, 제보 1행·이미지 2행(`sort_order` 0,1), `phone_number='01012345678'`, `consented_at` 채워짐, 결과 `{ id }`.
  - `damageDescription: '   '` → `damage_description` 은 `null`. 앞뒤 공백 이름은 잘라 저장.
  - 거절(`BadRequestError`, `upload` 0회): `consent: false` / 이름 빈 값·51자 / 번호 `null` 로 정규화됨 / 피해 내용 2,001자 / 이미지 0장·4장 / 한 장이 4MB+1 / 합계 4MB 초과 / 머리 바이트가 HEIC.
  - 횟수: 같은 번호 24시간 내 4건이면 접수, 5건이면 `TooManyRequestsError`(`upload` 0회). 최근 1시간 전체 1,000건이면 `TooManyRequestsError` + `logger.error` 1회.
  - 업로드 중간 실패: 2번째 `upload` 가 reject → 1번째 fileId 로 `remove` 1회, 행 0, 오류 전파.
  - 저장 실패: insert 가 throw → 올린 fileId 전부 `remove`, 오류 전파. `remove` 가 throw 해도 원래 오류가 나간다.
  - Run → FAIL.
- [ ] **Step 4:** `ReportFileClient` 구현 — `almond-template/clients/print-file.client.ts` 와 같은 방식(`FILE_SERVICE_URL`), 토큰은 호출마다 `mintServiceToken(AUTH_SECRET, outboundTenant.tenantId(), PRIVACY_INCIDENT_REPORT_SERVICE_SUBJECT)`. 업로드는 `contextId` 위 상수·`isPublic=false`. `downloadUrl` 은 `expiresIn=IMAGE_LINK_EXPIRES_SEC`, `download` 쿼리 없이(화면에 그린다).
- [ ] **Step 5:** Manager 구현. 순서: 입력 정리·검증 → 횟수 확인(select count) → `Promise.all` 업로드(실패 시 성공분 `remove`) → `db.run` 한 트랜잭션으로 두 테이블 insert → 실패 시 `remove`. 파일 이름은 원본 이름을 쓰지 않고 `capture-<n>.<확장자>`. Run → PASS.
- [ ] **Step 6: 컨트롤러** — `@Controller('privacy-incident-reports')`, `@OptionalAuth() @Post() @HttpCode(200)`, `FilesInterceptor('images', MAX_IMAGES, { storage: memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_IMAGES } })`. 본문 필드 `name`·`phoneNumber`·`damageDescription`·`consent`(문자열 `'true'`). `@User()` 가 있으면 `userId` 를 넘긴다. 응답 `{ received: true }` 뿐. ugc-service 의 첫 multipart 경로다 — `@nestjs/platform-express` 의 multer 타입이 루트 의존성에 있는지 확인한다(file-service 가 쓴다).
- [ ] **Step 7:** 모듈을 만들어 `UgcServiceModule` 에 등록. Run: `npx jest apps/ugc-service scripts/security --maxWorkers=2` 와 `npm run type-check` → 0.
- [ ] **Step 8:** Commit `[ugc-service] 유출 피해제보 접수 — 로그인 없이 캡처까지 한 요청으로 받는다`

### Task 4: 직원 경로 — 목록·상세·열람 링크·엑셀 행

**Files:**
- Create: `apps/ugc-service/src/privacy-incident-reports/privacy-incident-reports.reader.ts`, `__tests__/privacy-incident-reports.reader.spec.ts`
- Create: `controllers/admin-privacy-incident-reports.controller.ts`, `dto/admin-privacy-incident-report.dto.ts`, `dto/admin-privacy-incident-report-query.dto.ts`
- Modify: `privacy-incident-reports.service.ts`, `privacy-incident-reports.module.ts`
- Modify: `scripts/security/pii-routes.ts`

**Interfaces:**
- Consumes: Task 3 의 `ReportFileClient.downloadUrl`, 테이블, 권한 키.
- Produces (admin-web 이 쓰는 모양):

```ts
// GET /privacy-incident-reports/admin?page&limit&search&hasDamage
interface AdminReportListResponse {
  data: { id: string; name: string; phoneNumber: string; hasDamage: boolean;
          imageCount: number; samePhoneCount: number; createdAt: string }[];
  total: number; page: number; limit: number;
}
// GET /privacy-incident-reports/admin/:id
interface AdminReportDetail {
  id: string; userId: string | null; name: string; phoneNumber: string;
  damageDescription: string | null; consentedAt: string; createdAt: string;
  images: { fileId: string; sortOrder: number }[];
  samePhoneReports: { id: string; createdAt: string; hasDamage: boolean }[]; // 자기 자신 제외
}
// GET /privacy-incident-reports/admin/:id/images/:fileId/url
interface AdminReportImageLink { url: string; expiresAt: string }
// GET /privacy-incident-reports/admin/export
type AdminReportExportRow = { id: string; name: string; phoneNumber: string; createdAt: string;
                             damageDescription: string | null; imageCount: number };
```

- [ ] **Step 1: Reader 스펙** — DB 가 필요한 조회는 `describeIfDb` 통합 스펙(`purchase-satisfaction.reader.integration.spec.ts` 방식)으로:
  - 목록은 `created_at` 최신순, `limit` 기본 50·최대 200, `search` 는 이름 부분일치 또는 번호(숫자만 추려) 부분일치, `hasDamage=true` 는 피해 내용 있는 것만.
  - `samePhoneCount` 는 그 번호의 전체 제보 수(자기 포함).
  - 상세: 없는 id → `NotFoundError`. `samePhoneReports` 는 자기 제외·최신순.
  - `assertImageOf(reportId, fileId)`: 그 제보의 파일이 아니면 `NotFoundError`(다른 제보의 fileId 포함).
- [ ] **Step 2:** Reader 구현(`select().from().innerJoin()…` 만, `db.query.*` 금지). 열람 링크는 서비스가 `assertImageOf` → `ReportFileClient.downloadUrl`(null 이면 `NotFoundError`).
- [ ] **Step 3: 컨트롤러** — `@Controller('privacy-incident-reports/admin')`, 네 경로 모두 `@RequirePermission('cs.privacy_report.read')`. `export` 는 `:id` 보다 먼저 선언한다. 개인정보 선언:
  - 목록: `@PiiResponse({ fields: { 'data[].name': 'name', 'data[].phoneNumber': 'phone' }, subjects: [{ path: 'data[].id', type: 'privacy_incident_report' }], rawWith: ['cs.privacy_report.read'] })`
  - 상세: `fields: { name: 'name', phoneNumber: 'phone', damageDescription: 'text' }`, `subjects: [{ param: 'id', type: 'privacy_incident_report' }]`, `rawWith` 같음.
  - 열람 링크: `fields: { url: 'secret' }`, `subjects: [{ param: 'id', … }]`, `rawWith` 같음 — 발급마다 접속기록이 남는다.
  - 엑셀: `@PiiExport()` + `fields: { '[].name': 'name', '[].phoneNumber': 'phone', '[].damageDescription': 'text' }`, `subjects: [{ path: '[].id', … }]`, `rawWith` 같음. 사유 헤더 처리는 `apps/analytics/src/features/customer-purchases/api/customer-purchases.controller.ts` 의 export 경로를 따른다.
- [ ] **Step 4:** `scripts/security/pii-routes.ts` 의 `PII_ROUTES` 에 네 줄(`ugc-service GET /privacy-incident-reports/admin`, `…/admin/:id`, `…/admin/:id/images/:fileId/url`, `…/admin/export`)을 더한다. 다른 목록(`PII_REVEAL_ROUTES` 등)은 스펙이 요구할 때만.
- [ ] **Step 5:** Run: `npx jest apps/ugc-service scripts/security libs/authorization --maxWorkers=2`, `npm run type-check` → 0. `pii-declared-shapes.spec.ts` 가 DTO 모양을 요구하면 DTO 를 선언에 맞춘다.
- [ ] **Step 6:** Commit `[ugc-service] 유출 피해제보 직원 조회 — 목록·상세·캡처 열람 링크·엑셀 행`

### Task 5: 스토어프론트 — 제보 화면

먼저 `web/almondyoung-storefront/CLAUDE.md` 와 `DESIGN.md` 를 읽는다.

**Files:** (`web/almondyoung-storefront/src/` 기준)
- Create: `domains/privacy-incident-report/image-budget.ts`, `image-budget.test.ts`
- Create: `domains/privacy-incident-report/shrink-image.ts` (브라우저 canvas)
- Create: `domains/privacy-incident-report/components/report-form.tsx`, `report-done.tsx`, `consent-details.tsx`
- Create: `lib/api/ugc/privacy-incident-report.ts` (서버 액션)
- Create: `app/[countryCode]/(main)/privacy-incident-report/page.tsx`
- Modify: `components/layout/header/main-header/index.tsx`(모바일·데스크톱 고객센터 링크 옆), `components/layout/footer/index.tsx`(nav), `app/[countryCode]/(main)/cs/page.tsx` 또는 `domains/cs/components/cs-header`(링크 한 줄), 번역 메시지 파일(헤더·푸터가 쓰는 네임스페이스에 키 추가)

**Interfaces:**
- Consumes: `POST ugc /privacy-incident-reports` (multipart: `name`, `phoneNumber`, `damageDescription`, `consent`, `images`×1~3) → `{ received: true }`, 400·429.
- Produces:

```ts
// image-budget.ts
export const MAX_EDGE = 2000;
export const MAX_IMAGES = 3;
export const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
export const JPEG_QUALITIES = [0.85, 0.7, 0.55] as const;
export function fitWithin(width: number, height: number, maxEdge?: number): { width: number; height: number };
export function withinBudget(sizes: readonly number[]): boolean;

// shrink-image.ts
export function shrinkImage(file: File, quality: number): Promise<Blob | null>; // 못 읽는 형식이면 null

// lib/api/ugc/privacy-incident-report.ts ("use server")
export type SubmitReportResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'rate_limited' | 'unavailable'; message?: string };
export function submitPrivacyIncidentReport(formData: FormData): Promise<SubmitReportResult>;
```

- [ ] **Step 1: 스펙** `image-budget.test.ts` — `fitWithin(1170, 2532)` → `{ width: 924, height: 2000 }`; `fitWithin(800, 600)` 은 그대로(키우지 않는다); `fitWithin(4000, 3000)` → `{ 2000, 1500 }`; `withinBudget([2MB, 2MB])` true, `withinBudget([2MB, 2MB, 1])` false. Run: `npx vitest run src/domains/privacy-incident-report` → FAIL.
- [ ] **Step 2:** `image-budget.ts` 구현 → PASS. `shrink-image.ts` 는 `createImageBitmap` → canvas → `toBlob('image/jpeg', quality)`; 디코드에 실패하면 `null`.
- [ ] **Step 3: 서버 액션** — 새 `FormData` 를 명시적으로 다시 구성해 보낸다(`lib/api/file/upload.ts` 의 주석 참고). `getAccessToken()` 이 있으면 `withAuth: true`, 없으면 `false`. `timeout: 20000`. 400 → `invalid`(서버 메시지 전달), 429 → `rate_limited`, 그 밖·시간 초과 → `unavailable`. 예외를 던지지 않고 결과로 돌려준다.
- [ ] **Step 4: 폼** (`"use client"`) —
  - 칸: 이름, 휴대폰 번호(`inputMode="tel"`), 캡처(필수, `accept="image/*"`, 최대 3장, 미리보기·삭제), 피해 내용(선택, 2,000자), 동의 체크(필수, [내용 보기] 로 `consent-details` 펼침).
  - 로그인 상태면 `useUser()` 의 `username`·`profile.phoneNumber` 로 이름·번호를 미리 채운다(고칠 수 있다).
  - 고른 이미지는 `JPEG_QUALITIES` 순서로 줄여 합계가 `withinBudget` 이 될 때까지 낮춘다. 끝까지 넘거나 `shrinkImage` 가 `null` 이면 그 이미지를 받지 않고 «이 이미지는 올릴 수 없어요. 문자 화면을 캡처한 이미지를 골라 주세요.» 를 보인다.
  - 제출 중에는 버튼을 잠근다. 실패하면 입력값을 유지하고 이유를 보인다 — `rate_limited`·`unavailable` 문구에는 고객센터 번호 1877-7184 를 넣는다.
  - 성공하면 `report-done` 으로 바꾼다(「접수되었습니다」, 다시 제보하기·홈으로).
  - 기존 문의 폼(`domains/cs/components/inquiry/`)의 입력·버튼 컴포넌트를 쓴다. 문구는 스펙 §4 의 스케치와 동의 초안을 그대로 쓴다.
- [ ] **Step 5: 페이지** — 서버 컴포넌트. 제목 「개인정보 유출 피해제보」, 안내 몇 줄(대행사 문자를 받은 분 대상, 카드번호·비밀번호·인증번호는 묻지 않는다는 사칭 주의, 고객센터 1877-7184), 폼. `metadata.title` 설정. 미들웨어 보호 경로는 건드리지 않는다.
- [ ] **Step 6: 링크** — 헤더(모바일 줄·데스크톱 줄 모두 고객센터 링크 옆), 푸터 nav, 고객센터 화면에 `/privacy-incident-report` 링크. 번역 키는 지원하는 모든 언어 파일에 넣는다(한국어 값 「개인정보 유출 피해제보」, 다른 언어는 그 뜻의 번역).
- [ ] **Step 7:** Run: `npx vitest run`, `npx tsc --noEmit`, `npm run lint`(스토어프론트 폴더에서) → 0. 로컬 스택이 있으면 로그인 없이 한 건 제출해 본다. 없으면 PR 본문에 «화면 미실행»을 적는다.
- [ ] **Step 8:** Commit `[storefront] 개인정보 유출 피해제보 화면 — 로그인 없이 캡처와 피해 내용을 받는다`

### Task 6: admin-web — 제보 목록·상세

**Files:** (`apps/admin-web/src/` 기준. 본보기: `features/cs/qna/`, `lib/api/domains/qna`, `lib/services/qna`, 비공개 이미지는 `features/cs/business-licenses/components/detail/`)
- Create: `lib/api/domains/privacy-incident-reports/index.ts`
- Create: `lib/services/privacy-incident-reports/{index,queries,query-keys}.ts`
- Create: `features/cs/privacy-incident-reports/template/{list,detail}.tsx`, `components/{table,report-detail,capture-image,export-button}/index.tsx`
- Create: `app/(admin)/cs/privacy-incident-reports/page.tsx`, `[id]/page.tsx`
- Modify: `lib/utils/menu.ts`(CS 묶음, `business-license-management` 뒤: `id: 'privacy-incident-reports'`, `title: '유출 피해제보'`, `path: '/cs/privacy-incident-reports'`)
- Modify: `lib/auth/screen-access.ts` (`'/cs/privacy-incident-reports'` 와 `'/cs/privacy-incident-reports/[id]'`: `any('cs.privacy_report.read')`)
- Modify: `lib/pii/pii-screens.ts` (두 경로 — 목록·상세 표시는 게이트 스펙이 요구하는 모양으로)

**Interfaces:**
- Consumes: Task 4 의 네 경로와 응답 모양.

- [ ] **Step 1:** API 함수 넷(`listReports(query)`, `getReport(id)`, `getReportImageLink(id, fileId)`, `exportReports(reason)`)과 쿼리 훅. 쿼리 키에 `undefined` 를 넣지 않는다(무효화가 조용히 안 걸린다). `exportReports` 는 `X-Pii-Export-Reason` 헤더를 싣는다 — 사유 입력·검증은 `features/order/history/utils/export-reason.ts` 와 그걸 쓰는 화면의 방식을 따른다.
- [ ] **Step 2: 목록** — 열: 접수 시각, 이름, 휴대폰 번호, 피해 내용(있음만 표시), 캡처 수, 같은 번호 제보(2건 이상일 때만 숫자). 이름·번호 검색, «피해 내용 있음» 거르기, 쪽 나눔, [엑셀 내려받기]. 줄을 누르면 상세.
- [ ] **Step 3: 상세** — 입력값, 캡처(`capture-image` 가 열람 링크를 받아 그린다. 링크가 만료돼 이미지가 깨지면 다시 받는다. 누르면 새 탭으로 크게), 같은 번호의 다른 제보 링크. 두 페이지 모두 `RouteGuard screen="…"`.
- [ ] **Step 4: 엑셀** — 사유를 받은 뒤 행을 받아 admin-web 의 기존 엑셀 생성 방식으로 파일을 만든다. 열: 접수 시각, 이름, 휴대폰 번호, 피해 내용, 캡처 수. 파일 이름 `유출-피해제보-<YYYYMMDD>.xlsx`.
- [ ] **Step 5:** Run(`apps/admin-web` 에서): `npm run type-check`, `npm run lint` → 0. 루트에서 `npm run test:admin-web` → 화면 권한·개인정보 화면·뮤테이션 게이트 스펙 초록.
- [ ] **Step 6:** Commit `[admin-web] 유출 피해제보 목록·상세·엑셀`

### Task 7: 전체 게이트와 PR

- [ ] **Step 1:** 루트에서 `npm run type-check` → 0, `npx jest --maxWorkers=2` → 실패 0(E2E 스택이 떠 있으면 내린 뒤 돌린다). 스토어프론트 `npx vitest run`, admin-web `npm run type-check`.
- [ ] **Step 2:** `superpowers:verification-before-completion` 으로 스펙의 목표·«실패다» 항목을 하나씩 대조한다.
- [ ] **Step 3:** PR 을 연다(`develop` 대상). 본문에 넣을 것:
  - 배포 순서(스펙 §6)와 라이브 확인 목록.
  - file-service DB 에 넣을 컨텍스트 INSERT 문 — 열 이름은 `file_contexts` 스키마에서, 값은 Task 1 Step 5 와 같게. `ON CONFLICT (id) DO NOTHING`.
  - 실행하지 못한 확인(스크래치 DB 마이그, 화면 실행)이 있으면 그대로 적는다.
  - 동의 문구는 회사 확인 전 초안이라는 점.
