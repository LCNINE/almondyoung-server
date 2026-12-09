# 인테리어 매장 3D 를 투어 사이트(zip)로 바꾼다

## 왜

디자이너가 매장마다 3D 투어 사이트를 만든다. 사이트는 GLB 3개, 미리 구운 조명 데이터(`assets/illumination/*`), 전용 셰이더 js 로 그린다. GLB 하나로 내보내면 조명과 질감이 빠져 원본처럼 나오지 않는다. 그래서 GLB 방식은 버리고 사이트 묶음을 통째로 올려 그대로 띄운다.

사이트는 정적 파일 묶음이고 바깥으로 나가는 요청이 없다. 로컬에 복사해 우리 서버로만 띄워도 실내, 미니어처, 평면도가 원본과 똑같이 동작하는 것을 확인했다. 목록 사이트는 가져오지 않는다. `/kr/interior` 목록이 그 역할을 한다.

테스트용 묶음: `~/Downloads/honey-oak-site.zip` (25MB, 풀면 29MB, 35개 파일, 루트에 `index.html`)

## 흐름

```
어드민 등록 창
  zip 고름 → presign → S3 PUT → confirm   (기존 업로드 경로 그대로, 새 파일 종류 interior-tour-site)
          → POST file-service /files/interior-sites/{fileId}/extract
                → zip 을 받아 풀고 interior/sites/{fileId}/… 에 공개로 올림
                → { siteUrl, fileName, sizeBytes } 응답
  저장 → core PATCH/POST interior-tours { siteUrl, siteFileName, siteSizeBytes }
스토어프론트 매장 화면
  siteUrl 있으면 사진 먼저 → iframe 이 load 되면 전환
```

## 1. file-service

### 파일 종류

| 항목 | 값 |
|---|---|
| id | `interior-tour-site` |
| 형식 | `application/zip` (브라우저가 `application/x-zip-compressed` 로 보내는 경우도 받는다) |
| 상한 | 100MB |
| 공개 | 공개만 |
| 경로 | `interior/site-archives` (zip 원본) |

`default-file-contexts.ts` 에 한 줄, 라이브 행은 마이그레이션 SQL 로 넣는다(앞선 `add-interior-tour-contexts` 와 같은 방식).

### 압축 풀기 `POST /files/interior-sites/{fileId}/extract`

- 권한: `@RequirePermission('marketing.interior.write')`. 파일이 `interior-tour-site` 종류이고 활성이며 요청 테넌트의 파일이어야 한다. 아니면 404.
- zip 원본을 스토리지에서 받는다. 스토리지 포트에 읽기(`getObject` → Buffer)를 더한다. S3 는 `GetObjectCommand`, LOCAL 은 파일 읽기.
- 푸는 규칙
  - 디렉터리 항목과 `__MACOSX/`, `.DS_Store` 는 건너뛴다.
  - 최상위 폴더가 하나뿐이면 그 폴더를 벗긴다.
  - 벗긴 뒤 루트에 `index.html` 이 없으면 400.
  - 경로에 `..` 조각이 있거나 `/`·`\`·드라이브 문자로 시작하면 400.
  - 압축 해제 합계 300MB, 파일 2,000개를 넘으면 400 (zip 폭탄 방지).
- 바깥 의존 검사: 아래 중 하나라도 걸리면 400 으로 거절하고 걸린 파일과 주소를 응답에 담는다.
  - `.html`: `<script|link|img|iframe|source|video|audio>` 의 `src`·`href` 가 `http(s)://` 나 `//` 로 시작. importmap 값이 `http(s)://` 로 시작.
  - `.js`/`.mjs`: `import … from "http(s)://…"`, `import("http(s)://…")`, `import "http(s)://…"`, `fetch("http(s)://…")`.
  - 주석 속 맨 주소(three.js 등 vendor 파일의 라이선스·문서 링크)는 위 형태가 아니라 걸리지 않는다. 테스트 zip 의 vendor 파일에 그런 주소가 10개 넘게 있고, 이것들이 통과하는 것을 테스트로 고정한다.
- 정리: `index.html` 에서 Cloudflare 봇 확인 스크립트(`/cdn-cgi/challenge-platform/` 를 담은 `<script>` 블록)를 지운다. ChatGPT 호스팅이 넣은 것이라 우리 S3 에서는 404 요청 하나만 만든다. 테스트 zip 의 `index.html` 끝에 실제로 들어 있다.
- 올리기: 파일마다 `interior/sites/{fileId}/{상대경로}` 에 공개로 올린다. 원래 폴더 구조를 유지해야 상대 경로(`./tour.js`, `./assets/…`)가 산다. 한 번에 한 파일씩 순서대로 올린다(메모리 때문).
- Content-Type 은 확장자로 정한다. 지금 `LocalFileController` 에 있는 확장자 표를 꺼내 공용으로 쓰고 `.html`·`.js`·`.mjs`·`.css`·`.json`·`.wasm`·`.bin`·`.gz`·`.ktx2`·`.hdr`·`.woff2`·`.mp4`·`.webm` 을 더한다. 모르는 확장자는 `application/octet-stream`. 그래야 로컬에서도 ES 모듈이 뜬다(모듈 스크립트는 MIME 이 틀리면 브라우저가 거부한다). `.gz` 는 사이트 js 가 직접 푸는 파일이라 `Content-Encoding` 을 붙이지 않는다.
- 같은 fileId 로 다시 부르면 같은 키에 덮어쓴다.
- 응답: `{ siteUrl, fileName, sizeBytes }`. `siteUrl` 은 `interior/sites/{fileId}/index.html` 의 공개 주소, `sizeBytes` 는 zip 크기.

### 메모리

FileService 는 0.5GB 다. zip 전체(최대 100MB)를 메모리에 올리고 파일을 하나씩 풀어 올리면 최고점은 zip + 가장 큰 파일 + 기본 사용량이다. 100MB zip 에 100MB 짜리 파일이 들어 있으면 0.5GB 에 바짝 붙는다. **FileService 를 1GB 로 올리는 것을 제안한다**(`deployments/lcnine/services/infra/services.ts`, Core 가 같은 이유로 올린 선례가 있다).

### 라이브러리

`jszip` 이 이미 루트 의존성에 있다. 새로 추가하지 않는다.

## 2. core

- `interior_tours` 에 `site_url text`, `site_file_name varchar(255)`, `site_size_bytes integer` 를 더한다. 모두 nullable. expand 마이그라 **migrate → deploy** 순서다.
- `model_file_*` 칸은 이번 PR 에서 그대로 둔다. 코드에서 쓰지 않게만 하고 drop 은 다음 PR(expand-contract).
- DTO
  - 생성·수정에 `siteUrl`, `siteFileName`, `siteSizeBytes` (nullable, 수정에서 `null` 이면 지움). `modelFile*` 는 DTO·응답에서 뺀다.
  - `siteUrl` 검증: URL 로 읽히고, 경로가 `…/interior/sites/{uuid}/index.html` 로 끝나고, 호스트가 아래 중 하나.
    - `https://{요청 테넌트의 publicBucket}.s3.ap-northeast-2.amazonaws.com`
    - `http://localhost:{port}` 또는 `http://127.0.0.1:{port}` (로컬 file-service 의 LOCAL 스토리지 주소. 라이브에서 받아도 관리자만 넣을 수 있고 고객 브라우저의 자기 localhost 를 가리킬 뿐이라 해가 없다)
  - `siteSizeBytes` 상한 100MB.
- 응답 DTO 에 `siteUrl`, `siteFileName`, `siteSizeBytes`.

## 3. 어드민 (`/mall/interior-tours` 등록 창)

- "3D 모델 (GLB)" 칸을 "투어 사이트 (zip, 최대 100MB)" 칸으로 바꾼다. 화면 모양(빈 칸 → 파일 이름·용량·다시 올리기·지우기)은 지금 GLB 칸을 그대로 쓴다.
- 고르면: 100MB 와 확장자(.zip) 확인 → `uploadFileToFileService(contextId: interior-tour-site, isPublic: true, compress: false)` → extract 호출. 진행 문구는 "올리는 중…" → "푸는 중…".
- extract 가 400 이면 서버 메시지를 그대로 보여 준다(바깥 주소, index.html 없음 등).
- 목록 표의 3D 표시는 `siteUrl` 기준으로 바꾼다.
- 지우는 것: `glb-inspect.ts`·스펙, GLB 칸, `INTERIOR_TOUR_MODEL_CONTEXT_ID` 의 어드민 쪽 사용.

## 4. 스토어프론트 (`src/domains/interior`)

- `InteriorTour.modelUrl` → `siteUrl`.
- 매장 화면
  - `siteUrl` 이 있으면 대표 사진을 먼저 깔고, 사진이 그려진 다음 iframe 을 붙여 `load` 되면 사진을 걷는다. 지금의 "가벼운 기기면 시작 버튼" 단계(`canAutoLoad3d`)와 8초 느림 안내는 그대로 둔다. 진행률(%)은 iframe 에서 알 수 없으니 뺀다.
  - iframe: `sandbox="allow-scripts allow-same-origin"`, `allow="fullscreen"`. 팝업, 상단 이동, 폼은 막힌다. 사이트는 S3 출처라 almondyoung.com 쿠키에 닿지 못한다.
  - 우리 버튼은 위쪽 가운데 바 하나로 모은다: 뒤로, 매장 이름, 상담 연락처(전화 걸기). 사이트가 네 귀퉁이를 다 쓰므로 3D/사진 전환, 아래쪽 전화 버튼, PC 오른쪽 아래 연락처 카드, 사진 넘김 버튼은 사이트를 보는 동안 숨긴다.
  - `siteUrl` 이 없는 매장은 지금의 사진 보기 그대로다(전환 탭 없음).
- 카드: 3D 표시와 미리 받기는 `siteUrl` 기준. 미리 받기는 `preconnect(siteUrl 의 origin)` 만 남긴다.
- 지우는 것: `mount-interior-viewer.ts`, 뷰어의 GLB 분기, 쓰지 않게 된 번역 키.

## 5. 배포 순서

1. core 마이그 (`site_*` 칸 추가) — migrate 먼저
2. core, file-service 배포 (file-service 파일 종류 마이그 포함, 메모리 1GB)
3. 어드민, 스토어프론트 배포

## 6. 테스트

| 대상 | 내용 |
|---|---|
| file-service 압축 풀기 (순수 함수) | 최상위 폴더 벗기기, `__MACOSX` 건너뛰기, index.html 없음 400, `..`·절대 경로 400, 파일 수·합계 상한 400, 바깥 주소 검사(html·js 각 형태 거절, vendor 주석 주소 통과), Cloudflare 스크립트 제거, 확장자별 Content-Type |
| file-service 엔드포인트 | 다른 종류 파일·다른 테넌트 파일 404, 올린 키가 `interior/sites/{fileId}/…` |
| core DTO | siteUrl 호스트·경로 검증, 수정에서 null 로 지우기 |
| 어드민 | zip 칸 분기(빈 칸·올리는 중·푸는 중·완료·서버 거절 메시지) |
| 스토어프론트 | siteUrl 유무에 따른 화면 분기, iframe sandbox 속성 |
| 로컬 처음부터 끝까지 | honey-oak-site.zip 을 어드민에서 올려 저장 → 스토어프론트 매장 화면에서 실내·미니어처·평면도 확인 |

## 하지 않는 것

- 교체하거나 지운 매장의 옛 사이트 파일(`interior/sites/{옛 fileId}/…`) 정리. 남아도 아무도 가리키지 않는다. 쌓이는 양이 문제가 되면 그때 지운다.
- `model_file_*` 칸 drop (다음 PR).
- 사이트 안의 내용 검사(악성 코드 판별). 올리는 사람은 `marketing.interior.write` 를 가진 직원이고, sandbox 와 다른 출처가 우리 쪽 쿠키·화면을 지킨다.

## 작업이 끝나면

- 로컬 core DB 의 테스트 업종 `019e0000-0000-7000-8000-00000000c001`, 매장 `019e0000-0000-7000-8000-00000000a001` 을 지운다.
- 스토어프론트 8000 을 원래 `NEXT_PUBLIC_FS_BASE_URL` 로 다시 띄운다.
