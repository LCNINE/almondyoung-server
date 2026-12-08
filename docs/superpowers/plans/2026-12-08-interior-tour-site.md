# 인테리어 투어 사이트(zip) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 어드민에서 매장별 3D 투어 사이트 zip 을 올리면 file-service 가 S3 에 폴더 구조 그대로 풀고, 스토어프론트 매장 화면이 그 사이트를 iframe 으로 띄운다. GLB 경로는 걷는다.

**Architecture:** zip 은 기존 presign → PUT → confirm 으로 올리고, file-service 의 새 엔드포인트가 원본을 읽어 검사·정리한 뒤 `interior/sites/{fileId}/…` 에 파일마다 공개로 올린다. core 는 그 `index.html` 주소를 `interior_tours.site_url` 에 저장하고(호스트 검증), 스토어프론트는 사진 → iframe 순으로 보여 준다.

**Tech Stack:** NestJS(file-service·core), Drizzle, jszip(루트 의존성에 이미 있음), Next.js(admin-web·storefront), jest / vitest

**Spec:** `docs/superpowers/specs/2026-12-08-interior-tour-site-design.md`

## Global Constraints

- 새 파일 종류 id `interior-tour-site`, 상한 100MB(`104857600`), 공개만, `path_prefix` `interior/site-archives`, 형식 `application/zip`·`application/x-zip-compressed`.
- 푼 파일 키: `interior/sites/{fileId}/{상대경로}`. 응답 `{ siteUrl, fileName, sizeBytes }`.
- 풀기 상한: 압축 해제 합계 300MB(`314572800`), 파일 2,000개.
- 권한 키: 엔드포인트·core 쓰기 모두 `marketing.interior.write`.
- core `model_file_*` 칸은 남기고 코드에서만 뺀다(drop 은 다음 PR). 새 칸은 nullable expand.
- 새 의존성 추가 금지.
- 주석: 설명 주석 금지(번역·로직 흐름 한 줄만), 이슈 번호 꼬리표 금지, 특수 인용부호(«» 「」 『』) 금지.
- 커밋·푸시는 사용자가 말할 때만. 각 태스크 끝은 "검증 통과 → 보고" 이고 커밋 단계는 없다.
- jest·vitest 는 `--maxWorkers=2`, 바뀐 파일의 스펙만.
- 마지막 게이트: `npm run type-check` 에러 0, 바뀐 범위 jest 실패 0.

## Review Focus

1. 윈도우에서 만든 zip(경로 구분자 `\`) — 정상 경로로 읽혀야 한다. Task 1 에 테스트.
2. 최상위 폴더 + `__MACOSX/` 가 같이 든 맥 zip — `__MACOSX` 를 빼고 나면 폴더 하나이므로 벗겨져야 한다. Task 1 에 테스트.
3. 대소문자 다른 `Index.html` — 루트 index 로 치지 않고 400 (S3 키는 대소문자를 가린다). Task 1 에 테스트.
4. 같은 매장에서 zip 을 지우고 저장 — core 에 `siteUrl: null` 이 가서 세 칸이 모두 비어야 한다. Task 3 에 테스트.
5. 다른 테넌트 버킷 주소를 siteUrl 로 보냄 — core 가 400. Task 3 에 테스트.

---

### Task 1: file-service 사이트 묶음 읽기 (순수 로직)

**Files:**
- Create: `apps/file-service/src/interior-site/site-archive.ts`
- Create: `apps/file-service/src/interior-site/site-archive.spec.ts`
- Create: `apps/file-service/src/storage/content-types.ts`
- Modify: `apps/file-service/src/download/local-file.controller.ts` (`CONTENT_TYPES` 를 `content-types.ts` 에서 가져온다)

**Interfaces:**
- Produces:
  - `content-types.ts`: `export function contentTypeOf(path: string): string` — 확장자(소문자) 표 조회, 없으면 `'application/octet-stream'`. 표는 기존 `LocalFileController` 의 항목 + `.html: text/html; charset=utf-8`, `.js`/`.mjs: text/javascript; charset=utf-8`, `.css: text/css; charset=utf-8`, `.json: application/json`, `.wasm: application/wasm`, `.bin: application/octet-stream`, `.gz: application/gzip`, `.ktx2: image/ktx2`, `.hdr: image/vnd.radiance`, `.woff2: font/woff2`, `.mp4: video/mp4`, `.webm: video/webm`. `LocalFileController` 는 이 함수로 바꾼다.
  - `site-archive.ts`:
    - `export interface SiteFile { path: string; body: Buffer; contentType: string }`
    - `export const SITE_MAX_TOTAL_BYTES = 314572800; export const SITE_MAX_FILES = 2000;`
    - `export async function readSiteArchive(zip: Buffer): Promise<SiteFile[]>` — 실패는 `BadRequestError`(`@app/shared`)로 던진다. 바깥 주소 거절 메시지는 `바깥 주소를 불러오는 코드가 있습니다: {파일} → {주소}` 꼴로 걸린 것을 모두 담는다.

규칙(스펙 1절 그대로): `\` 는 `/` 로 바꿔 읽는다 → 디렉터리·`__MACOSX/`·`.DS_Store` 건너뜀 → `..` 조각·`/`·드라이브 문자(`/^[A-Za-z]:/`) 시작 거절 → 남은 파일이 모두 같은 최상위 폴더 아래면 벗김 → 정확히 `index.html` 없으면 거절 → 개수·합계 상한(합계는 압축 해제한 바이트로 센다, 넘는 순간 중단) → 바깥 주소 검사 → `index.html` 에서 `/cdn-cgi/challenge-platform/` 를 담은 `<script>…</script>` 블록 제거.

바깥 주소 패턴(`URL` = `(?:https?:)?//`, html 은 `URL` 그대로, js 는 `https?://` 만):
- html: `<(script|link|img|iframe|source|video|audio)\b[^>]*\b(src|href)\s*=\s*["']?URL…`, 그리고 `<script type="importmap">` 의 JSON 값 중 `https?://` 로 시작하는 것.
- js/mjs: `\bfrom\s*["']https?://`, `\bimport\s*\(\s*["'`]https?://`, `\bimport\s*["']https?://`, `\bfetch\s*\(\s*["'`]https?://`.

- [ ] **Step 1: 실패하는 테스트 작성** — fixture 는 테스트 안에서 `new JSZip()` 으로 만든다(`zipOf(files: Record<string, string>)` 헬퍼). 테스트:
  - `벗길 폴더가 하나면 벗긴다`: `{'site/index.html','site/a.js'}` → paths `['a.js','index.html']`(정렬해 비교)
  - `__MACOSX 와 .DS_Store 는 버리고 폴더를 벗긴다`: `{'site/index.html','__MACOSX/site/._index.html','site/.DS_Store'}` → `['index.html']`
  - `윈도우 구분자를 읽는다`: `{'site\\index.html','site\\assets\\x.png'}` → `['assets/x.png','index.html']`
  - `루트에 index.html 이 없으면 400`: `{'a/index.html','b/x.js'}` → `BadRequestError`
  - `Index.html 은 index 로 치지 않는다` → `BadRequestError`
  - `.. 경로를 거절한다`: `{'index.html','../evil.js'}` → `BadRequestError`; `절대 경로를 거절한다`: `'/etc/x'`, `'C:/x'` 각각
  - `파일 수 상한`: 2001개 → `BadRequestError`; `합계 상한`: 한 파일 300MB+1 바이트(`'a'.repeat`) → `BadRequestError`
  - `html 의 바깥 script 를 거절하고 주소를 알려 준다`: `<script src="https://cdn.x/a.js">` → 메시지에 `index.html` 과 `https://cdn.x/a.js`
  - `protocol-relative link 를 거절한다`: `<link rel="stylesheet" href="//cdn.x/a.css">`
  - `importmap 의 바깥 주소를 거절한다`: `{"imports":{"three":"https://cdn.x/three.js"}}`
  - `js 의 import from / import() / fetch 바깥 주소를 거절한다` (세 경우 each)
  - `주석의 맨 주소와 a href 는 통과한다`: js `// see https://github.com/x` + `/* https://my-cnd-server.com/ */`, html `<a href="https://x.com">` → 통과
  - `Cloudflare 스크립트를 지운다`: index.html 에 `<script>(function(){…'/cdn-cgi/challenge-platform/scripts/jsd/main.js'…})();</script>` → 결과 html 에 `cdn-cgi` 없음, 앞의 `<script type="module" src="./tour.js"></script>` 는 남음
  - `확장자로 Content-Type 을 정한다`: `index.html`→`text/html; charset=utf-8`, `a.js`→`text/javascript; charset=utf-8`, `s.glb.gz`→`application/gzip`, `x.unknown`→`application/octet-stream`

- [ ] **Step 2: 실패 확인** — `npx jest apps/file-service/src/interior-site --maxWorkers=2` → FAIL (모듈 없음)
- [ ] **Step 3: `content-types.ts`, `readSiteArchive` 구현, `LocalFileController` 를 `contentTypeOf` 로 교체**
- [ ] **Step 4: 통과 확인** — `npx jest apps/file-service/src/interior-site apps/file-service/src/download --maxWorkers=2` → PASS
- [ ] **Step 5: 실물 확인** — 스크래치 스크립트로 `~/Downloads/honey-oak-site.zip` 을 `readSiteArchive` 에 넣어 거절 없이 파일 34개 안팎, `index.html` 에 `cdn-cgi` 없음을 본다. 스크립트는 끝나면 지운다.

---

### Task 2: file-service 파일 종류·압축 풀기 엔드포인트·메모리

**Files:**
- Modify: `apps/file-service/src/database/default-file-contexts.ts` (상수 `INTERIOR_TOUR_SITE_CONTEXT_ID`, `INTERIOR_TOUR_SITE_MAX_SIZE_BYTES` + 항목)
- Create: `apps/file-service/drizzle/<ts>_add-interior-tour-site-context.sql` (`npm run db:generate:file-service -- --custom --name add-interior-tour-site-context` 로 만들고 내용은 `20261204044043_add-interior-tour-contexts.sql` 과 같은 `INSERT … ON CONFLICT DO UPDATE` 꼴)
- Modify: `apps/file-service/src/database/__tests__/interior-tour-file-contexts.spec.ts` (SITE 항목 추가)
- Modify: `apps/file-service/src/storage/storage-provider.interface.ts`, `providers/s3-storage.provider.ts`, `providers/local-storage.provider.ts`, `storage-provider.registry.ts`, `storage.service.ts` (읽기 포트)
- Create: `apps/file-service/src/interior-site/interior-site.controller.ts`, `interior-site.service.ts`, `interior-site.module.ts`, `interior-site.service.spec.ts`
- Modify: `apps/file-service/src/file-service.module.ts` (모듈 import)
- Modify: `deployments/lcnine/services/infra/services.ts` (`createService('FileService', …)` 에 `memory: '1 GB'`, cpu 는 다른 1GB 서비스처럼 `'0.25 vCPU'`. 근거 한 줄 주석: 투어 사이트 zip 을 메모리에 올려 푼다)

**Interfaces:**
- Consumes: `readSiteArchive`, `SiteFile` (Task 1)
- Produces:
  - 포트: `export interface StorageReadPort { read(request: { bucket: string | undefined; key: string; isPublic?: boolean }): Promise<Buffer> }`, `StorageProviderHandle.read: StorageReadPort`. S3 는 `GetObjectCommand` → `Body.transformToByteArray()`, LOCAL 은 `fs.readFile`. `StorageService.read(tenant, { key, isPublic })`.
  - `POST /files/interior-sites/:fileId/extract` (`@RequirePermission('marketing.interior.write')`, `@HttpCode(200)`) → `{ siteUrl: string; fileName: string; sizeBytes: number }`.
  - `InteriorSiteService.extract(fileId: string, tenant: RequestTenantId): Promise<ExtractSiteResult>`: `FileRepository.findById` → 없거나 `status !== 'active'` 거나 `contextId !== INTERIOR_TOUR_SITE_CONTEXT_ID` 거나 `!fileBelongsTo(file, tenant)` 면 `NotFoundError`. 원본은 `storage.read(tenant, { key: file.filePath, isPublic: true })` 로 읽는다. 파일마다 순서대로 `storage.upload(tenant, { key: \`interior/sites/${fileId}/${path}\`, buffer, contentType, isPublic: true })`. `siteUrl` 은 `index.html` 업로드 결과의 `url`. `fileName` = `file.originalName`, `sizeBytes` = `file.size`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - 컨텍스트 스펙: `interior-tour-site` 가 `FILE_CONTEXTS` 에 `allowPublic true / allowPrivate false / allowedMimeTypes ['application/zip','application/x-zip-compressed'] / maxFileSize 104857600 / pathPrefix 'interior/site-archives'` 로 있고, 마이그 SQL 이 같은 값을 담는다(기존 PHOTO/MODEL 검사와 같은 꼴).
  - `interior-site.service.spec.ts` (repo·storage 는 jest mock):
    - `다른 종류 파일은 404` (`contextId: 'interior-tour-photo'`)
    - `다른 테넌트 파일은 404`
    - `비활성 파일은 404`
    - `푼 파일을 fileId 폴더 아래 공개로 올리고 index.html 주소를 돌려준다`: zip `{'site/index.html','site/assets/a.png'}` → upload 호출 키 `interior/sites/{id}/index.html`, `interior/sites/{id}/assets/a.png`, 모두 `isPublic: true`, 응답 `siteUrl` = index 업로드 url
    - `index.html 이 없으면 아무것도 올리지 않는다` → `BadRequestError`, upload 0회
- [ ] **Step 2: 실패 확인** — `npx jest apps/file-service/src/interior-site apps/file-service/src/database --maxWorkers=2` → FAIL
- [ ] **Step 3: 컨텍스트·마이그·읽기 포트·서비스·컨트롤러·모듈·메모리 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npx jest libs/authorization apps/file-service --maxWorkers=2` (라우트 분류·권한 배선 스펙 포함) → PASS
- [ ] **Step 5: 로컬 적용** — `npm run db:migrate:local` 후 로컬 도커 `file_service` DB 의 `file_contexts` 에 `interior-tour-site` 행이 생긴 것을 psql 로 확인.

---

### Task 3: core `site_*` 칸과 검증

**Files:**
- Modify: `apps/core/src/modules/catalog/schema/catalog.schema.ts` (`interiorTours` 에 `siteUrl: text('site_url')`, `siteFileName: varchar('site_file_name', { length: 255 })`, `siteSizeBytes: integer('site_size_bytes')`)
- Create: `apps/core/drizzle/<ts>_add-interior-tour-site.sql` + meta (`npm run db:generate:core -- --name add-interior-tour-site`)
- Modify: `apps/core/src/modules/catalog/core/interior-tours/interior-tour.constants.ts` (`INTERIOR_TOUR_MODEL_MAX_BYTES` → `INTERIOR_TOUR_SITE_MAX_BYTES = 104857600`, `INTERIOR_TOUR_SITE_URL_MAX = 2048`)
- Create: `apps/core/src/modules/catalog/core/interior-tours/interior-site-url.ts`, `interior-site-url.spec.ts`
- Modify: `dto/create-interior-tour.dto.ts`, `dto/update-interior-tour.dto.ts`, `dto/interior-tour-response.dto.ts`, `mappers/interior-tour.mapper.ts`, `interior-tour.manager.ts`, `dto/interior-tour-dto.spec.ts`, 매니저 스펙(있으면)

**Interfaces:**
- Produces:
  - `export function isInteriorSiteUrl(value: string, publicBucket: string): boolean` — `new URL` 실패면 false. 경로가 `/^(?:\/files\/local\/[^/]+)?\/interior\/sites\/[0-9a-f-]{36}\/index\.html$/i` 이고, (`https:` + host `${publicBucket}.s3.ap-northeast-2.amazonaws.com`) 또는 (`http:` + hostname `localhost`|`127.0.0.1`). 쿼리·해시가 있으면 false.
  - DTO: `siteUrl?: string | null` (`@IsString @MaxLength(2048)`), `siteFileName?: string | null` (`@MaxLength(255)`), `siteSizeBytes?: number | null` (`@IsInt @Min(1) @Max(INTERIOR_TOUR_SITE_MAX_BYTES)`). `modelFile*` 는 DTO·응답·매퍼·매니저에서 뺀다.
  - 응답: `siteUrl: string | null; siteFileName: string | null; siteSizeBytes: number | null`.
  - 매니저: `OutboundTenant.tenantId()` → `TenancyConfig.tenants.find(id)?.publicBucket` 으로 버킷을 얻어(`sku-3d-workshop.manager.ts` 의 주입 방식을 따른다, 테넌트가 없으면 `TenantContextMissingError`) `siteUrl` 이 오면 `isInteriorSiteUrl` 로 검사, 틀리면 `BadRequestError('투어 사이트 주소가 올바르지 않습니다.')`. `modelPatch` 를 `sitePatch` 로 바꾸고 `siteUrl === null` 이면 세 칸 모두 null.

- [ ] **Step 1: 실패하는 테스트 작성**
  - `interior-site-url.spec.ts` (버킷 `acme-public`, id `019e0000-0000-7000-8000-00000000a001`):
    - 통과: `https://acme-public.s3.ap-northeast-2.amazonaws.com/interior/sites/{id}/index.html`, `http://localhost:3005/files/local/acme-public/interior/sites/{id}/index.html`, `http://127.0.0.1:3005/interior/sites/{id}/index.html`
    - 거절: 다른 버킷 `other-public…`, `http://acme-public.s3…`(https 아님), `https://evil.com/interior/sites/{id}/index.html`, 경로 `…/{id}/tour.js`, `…/index.html?x=1`, `not a url`
  - `interior-tour-dto.spec.ts`: `siteSizeBytes: 104857601` 거절, `siteUrl` 2049자 거절, 수정 DTO 에 `siteUrl: null` 통과
  - 매니저 스펙(기존 패턴, 없으면 `sitePatch` 를 export 해 단위 테스트): `siteUrl: null` → `{ siteUrl: null, siteFileName: null, siteSizeBytes: null }`; 다른 테넌트 버킷 주소 → `BadRequestError`
- [ ] **Step 2: 실패 확인** — `npx jest apps/core/src/modules/catalog/core/interior-tours --maxWorkers=2` → FAIL
- [ ] **Step 3: 스키마·마이그 생성(생성된 SQL 이 `ADD COLUMN` 셋뿐인지 확인)·상수·검증 함수·DTO·매퍼·매니저 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS, `npm run type-check` 에서 core 쪽 에러 0
- [ ] **Step 5: `npm run db:migrate:local`** 후 로컬 core DB `\d interior_tours` 에 세 칸 확인

---

### Task 4: 어드민 등록 창 zip 칸

**Files:**
- Modify: `apps/admin-web/src/lib/api/domains/files/upload.client.ts` (`INTERIOR_TOUR_MODEL_CONTEXT_ID` → `INTERIOR_TOUR_SITE_CONTEXT_ID = 'interior-tour-site'`)
- Modify: `apps/admin-web/src/lib/api/domains/products/interior-tours.client.ts` (`extractInteriorSite`)
- Modify: `apps/admin-web/src/lib/types/dto/products.ts` (`modelFile*` → `site*`)
- Create: `apps/admin-web/src/features/mall/interior-tours/components/site-field/index.tsx`, `site-field.spec.tsx`
- Modify: `components/tour-form-dialog/index.tsx` (GLB 칸 자리에 `SiteField`), `components/tours-table/index.tsx` (3D 표시·필터를 `siteUrl` 기준, 문구 "투어 사이트")
- Delete: `apps/admin-web/src/features/mall/interior-tours/glb-inspect.ts`, `glb-inspect.spec.ts` (`asGlbFile` import 도 제거)

**Interfaces:**
- Consumes: `POST /files/interior-sites/:fileId/extract` (Task 2), core 응답·요청 `siteUrl/siteFileName/siteSizeBytes` (Task 3)
- Produces:
  - `extractInteriorSite(fileId: string): Promise<{ siteUrl: string; fileName: string; sizeBytes: number }>` — `fetchWithRefresh('/api/proxy/file/files/interior-sites/${fileId}/extract', { method: 'POST' })`, 실패면 응답 본문 `message` 로 `Error`.
  - `type SiteValue = { url: string; fileName: string; sizeBytes: number }`
  - `<SiteField value={SiteValue | null} onChange={(v: SiteValue | null) => void} onBusyChange={(busy: boolean) => void} />` — 고르면 `.zip` 확장자·100MB 확인(틀리면 `'zip 파일만 올릴 수 있습니다.'` / `'100MB 이하만 올릴 수 있습니다.'`) → `uploadFileToFileService(file, { contextId: INTERIOR_TOUR_SITE_CONTEXT_ID, isPublic: true, compress: false })` (상태 문구 `올리는 중…`) → `extractInteriorSite` (`푸는 중…`) → `onChange`. 실패는 서버 메시지 그대로 빨간 글씨. 칸 제목 `투어 사이트 (zip, 최대 100MB)`, 빈 칸 문구 `zip 파일을 눌러서 고르세요`, 완료 행은 기존 GLB 칸처럼 이름·용량·`다시 올리기`·지우기.
  - 저장 시 생성은 `siteUrl: site?.url ?? null` 등, 수정은 지웠으면 `siteUrl: null`.

- [ ] **Step 1: 실패하는 테스트 작성** — `site-field.spec.tsx` (RTL, `upload.client`·`interior-tours.client` jest mock):
  - `빈 칸이면 고르라는 문구를 보여 준다`
  - `zip 이 아니면 올리지 않고 안내한다` (upload mock 0회)
  - `100MB 넘으면 올리지 않고 안내한다` (`Object.defineProperty(file, 'size', { value: 104857601 })`)
  - `올린 뒤 풀어서 값을 넘긴다` (onChange 가 `{ url, fileName, sizeBytes }` 로 1회, 중간에 `푸는 중…` 보임)
  - `풀기가 거절되면 서버 메시지를 보여 준다` (`바깥 주소를 불러오는 코드가 있습니다: …`)
  - `지우면 null 을 넘긴다`
- [ ] **Step 2: 실패 확인** — `npm run test:admin-web -- apps/admin-web/src/features/mall/interior-tours --maxWorkers=2` → FAIL
- [ ] **Step 3: 구현·GLB 코드 삭제**
- [ ] **Step 4: 통과 확인** — `npm run test:admin-web -- apps/admin-web/src/features/mall/interior-tours apps/admin-web/src/lib --maxWorkers=2` (화면·뮤테이션 게이트 스펙 포함) → PASS, `cd apps/admin-web && npx tsc --noEmit` 에러 0

---

### Task 5: 스토어프론트 매장 화면 iframe

**Files:**
- Modify: `web/almondyoung-storefront/src/lib/types/dto/interior-tour.ts` (`modelFile*` → `siteUrl: string | null; siteFileName…; siteSizeBytes…`)
- Modify: `web/almondyoung-storefront/src/domains/interior/tours.ts` (`modelUrl` → `siteUrl?: string`, `dto.siteUrl ?? undefined`), `tours.test.ts`
- Modify: `components/interior-tour-viewer.tsx`, `components/interior-tour-card.tsx`
- Delete: `components/mount-interior-viewer.ts`
- Modify: `src/i18n/messages/{ko,en,ja}/interior.json` (안 쓰게 된 `viewer.tabs`·`photoTab`·`viewLabel` 등 키 제거, 남는 키만)

**Interfaces:**
- Consumes: core 응답 `siteUrl` (Task 3)
- Produces: 화면 동작(스펙 4절)
  - `siteUrl` 있으면: 대표 사진 깔기 → (`canAutoLoad3d` 아니면 시작 버튼) → 사진 그려진 다음 프레임에 `<iframe src={siteUrl} title={tour.name} sandbox="allow-scripts allow-same-origin" allow="fullscreen" />` 마운트 → `onLoad` 로 `ready`, 사진 걷기. 8초 느림 안내 유지, 진행률 % 제거.
  - 사이트를 보는 동안 위쪽 가운데 바 하나: 뒤로 + 매장 이름 + (연락처 있으면) `tel:` 링크 버튼. 전환 탭·아래 전화 버튼·PC 연락처 카드·사진 넘김은 렌더하지 않는다.
  - `siteUrl` 없으면 지금의 사진 보기 그대로(전환 탭 없음).
  - 카드: `tour.siteUrl` 이 있을 때 3D 표시, 누르기 직전 `preconnect(new URL(tour.siteUrl).origin)` 만.

- [ ] **Step 1: 실패하는 테스트 작성** — `tours.test.ts`: `toInteriorTour` 가 `siteUrl` 을 그대로 옮기고 `null` 이면 `undefined`.
- [ ] **Step 2: 실패 확인** — `cd web/almondyoung-storefront && npx vitest run src/domains/interior --maxWorkers=2` → FAIL
- [ ] **Step 3: 구현·GLB 뷰어 삭제** (`stash@{0}` 의 시연 diff 는 iframe 방향 참고만, 적용하지 않는다)
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, `npx tsc --noEmit` 에러 0, `grep -rn "mount-interior-viewer\|modelUrl\|modelFileId" src` 0건

---

### Task 6: 로컬 처음부터 끝까지 + 정리

- [ ] **Step 1:** core(3100)·file-service·admin-web·storefront 를 새 코드로 다시 띄운다(내가 띄운 프로세스만 끈다). storefront 는 원래 `NEXT_PUBLIC_FS_BASE_URL` 로.
- [ ] **Step 2:** 어드민 `/mall/interior-tours` 에서 테스트 매장 `019e0000-0000-7000-8000-00000000a001` 수정 → `~/Downloads/honey-oak-site.zip` 올림 → `푸는 중…` → 완료 → 저장.
- [ ] **Step 3:** 스토어프론트 매장 화면에서 사진 → 사이트 전환, 실내·미니어처·평면도 동작, 위쪽 바(뒤로·이름·연락처), 콘솔 에러·404 0건(특히 `cdn-cgi` 없음), iframe `sandbox` 속성 확인. 캡처를 남긴다.
- [ ] **Step 4:** 바깥 주소가 든 zip(스크래치로 `index.html` 에 `<script src="https://cdn.x/a.js">` 를 넣어 다시 묶음)을 올려 거절 메시지 확인, 지우고 저장하면 사진 보기로 돌아가는지 확인.
- [ ] **Step 5:** 전체 게이트 — `npm run type-check` 0, `npx jest apps/file-service apps/core/src/modules/catalog/core/interior-tours libs/authorization --maxWorkers=2` 실패 0.
- [ ] **Step 6:** 정리 — 로컬 core DB 테스트 매장·업종 삭제, 스크래치 파일 삭제. `stash@{0}` 은 사용자에게 버릴지 물어본다.
