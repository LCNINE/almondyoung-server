# 상품정보 채우기·AI 노출 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 상품마다 상품정보(맨 위 표)를 빠짐없이 채우고, 그 값을 JSON-LD 로 내보내 다른 AI 가 우리 상품을 정확히 읽고 추천하게 한다.

**Architecture:** 상품정보의 정본은 Core 버전의 `productInfo` jsonb + `brand` 하나다. 스토어프론트의 표와 JSON-LD 는 둘 다 이 값(channel-adapter 가 Medusa `product.metadata` 로 펼친 것)에서 만든다. 상세설명 본문에는 스펙 표를 두지 않는다 — 같은 정보가 두 군데 있으면 한쪽만 고쳐져 어긋난다.

**Tech Stack:** NestJS(core) · Next.js(admin-web, storefront) · `@packages/product-description`(AI 프롬프트·추출 스키마) · `@packages/event-contracts`(zod) · jest / vitest

**Spec:** 이 문서의 "결정 사항" 절 (대화로 확정, 시안 https://claude.ai/artifact/KVaRB3WmeAy6CXKpJZhCbg)

## 결정 사항

- A. 스토어프론트 JSON-LD 에 브랜드·상품번호(sku)·제조사·원산지·소재·카테고리 경로·배송비·배송 소요일, 그리고 무게·규격·용량·구성·유효일자·사용방법(`additionalProperty`, 표의 항목 이름 그대로)을 싣는다. 빈 값은 싣지 않는다. 반품 정책·옵션별 가격은 싣지 않는다.
- B. 상품정보에 "구성"(`composition`, 예: 1EA) 칸을 추가한다. 순서는 "용량" 바로 뒤.
- C. 어드민 "상품 상세설명 편집" 창 위쪽에 상품정보 칸 전부(브랜드 + 상품정보 11칸)를 입력칸으로 항상 보인다. 편집창의 "저장" 한 번에 상세설명·브랜드·상품정보를 같이 저장한다.
- D. AI 초안을 만들면 AI 가 뽑은 값을 **빈 칸에만** 넣고 칸 이름 옆에 회색 테두리 "AI" 표시를 단다. 이미 입력된 칸은 바꾸지 않는다. 상품번호는 AI 가 채우지 않는다. AI 초안은 본문에 "상세 스펙" 섹션을 쓰지 않는다(편집 불가 고정 규칙). 스펙표 이미지는 "제품 특징" 아래에 둔다.
- E. 기존 상품: 본문 "상세 스펙" 표의 값을 상품정보 빈 칸으로 옮기고 본문의 그 표를 지운다. 기본은 확인 모드(건수·예시 보고), 라이브 적용은 배포 때 따로 확인받는다.

## Global Constraints

- 주황·노랑 강조 금지. 강조는 짙은 회색과 굵기로만.
- 코드 주석에 이슈 번호·특수 인용부호("" 「」) 금지. 설명 주석은 로직 흐름 한 줄만.
- 스토어프론트 사용자 노출 문구는 `src/i18n/messages/{ko,en,ja}/productDetail.json` 세 파일에 같이 추가.
- jest·vitest 는 `--maxWorkers=2`, 바뀐 파일의 스펙만 돌린다. 마지막에 `npm run type-check` 0.
- 커밋은 태스크마다 하되 사용자 지시 전에는 push·PR 하지 않는다. 커밋·PR 에 Claude 공동저자 줄을 넣지 않는다.
- 라이브 데이터는 이 브랜치에서 바꾸지 않는다(E 의 적용은 배포 때).

## Review Focus

1. 상품정보 칸을 지운(빈 문자열) 채로 저장 — 기본 정보 탭과 같게 키가 빠져야 하고 `null → {}` 같은 무의미한 버전 차이가 나면 안 된다 (`toProductInfoDto` 재사용으로 보장, Task 4 테스트).
2. AI 가 `-`·공백·"별도 문의" 같은 빈 값 표기를 돌려줌 — 빈 칸 취급해 넣지 않는다 (Task 3 테스트).
3. 본문 "상세 스펙" 섹션 안에 이미지 지시자(`::product-image{...}`)가 있음 — 표만 지우고 지시자 줄은 남긴다 (Task 5 테스트).
4. "상세 스펙" 이 본문 마지막 섹션이거나 뒤에 해시태그 줄만 있음 — 해시태그 줄은 남는다 (Task 5 테스트).
5. 상품명·상품정보 값에 `</script>` — JSON-LD 가 script 를 닫지 않는다 (Task 1 테스트, 작성 완료).

## 배포 순서

core + channel-adapter(이벤트 계약에 `composition` 추가, 둘이 같이) → ai·admin-web → storefront → (확인 뒤) E 라이브 적용. channel-adapter 가 옛 계약이면 `composition` 이 zod 에서 떨어져 Medusa 로 안 넘어갈 뿐 오류는 없다.

---

### Task 1: 스토어프론트 JSON-LD 보강 (작성 완료, 구성 추가만 남음)

**Files:**
- Create: `web/almondyoung-storefront/src/lib/seo/product-schema.ts` (작성됨)
- Create: `web/almondyoung-storefront/src/lib/seo/product-schema.test.ts` (작성됨)
- Modify: `web/almondyoung-storefront/src/app/[countryCode]/(main)/products/[handle]/page.tsx` (작성됨)

**Interfaces:**
- Produces: `buildProductSchema(input: ProductSchemaInput)`, `serializeJsonLd(schema: unknown): string`. `PROPERTY_KEYS` 에 `composition` 이 들어가면 `propertyLabels.composition` 이 필수가 된다.

- [x] **Step 1:** `product-schema.test.ts` 의 "채워진 상품정보" 테스트 입력에 `composition: "1EA"` 를 넣고 기대값 `additionalProperty` 를 `[용량 1매, 구성 1EA, 사용방법 ...]` 순서로 바꾼다. `propertyLabels` 에 `composition: "구성"`.
- [x] **Step 2:** `npx vitest run src/lib/seo/product-schema.test.ts --maxWorkers=2` → FAIL
- [x] **Step 3:** `PROPERTY_KEYS` 를 `["weight","dimensions","capacity","composition","expirationDate","usage"]` 로. `page.tsx` 의 `propertyLabels` 에 `composition: tInfo("fieldComposition")` (키는 Task 2 가 만든다).
- [x] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5:** Task 2 와 함께 커밋 (i18n 키가 Task 2 에 있으므로)

### Task 2: 상품정보 "구성" 칸 추가

**Files:**
- Modify: `apps/core/src/modules/catalog/core/products/dto/masters/product-info.dto.ts` — `composition?: string` (`@MaxLength(200)`, 설명 "구성"), `capacity` 다음
- Modify: `apps/core/src/modules/catalog/schema/catalog.schema.ts` — `ProductInfoJson` 타입에 `composition?: string` (마이그레이션 없음, jsonb)
- Modify: `packages/event-contracts/streams/product.stream.ts` — `ProductInfo` 인터페이스와 `ProductInfoSchema` 에 `composition`
- Test: `packages/event-contracts/streams/__tests__/product-stream-product-info.spec.ts`
- Modify: `apps/channel-adapter/src/types.ts` — `PimProductInfo` 에 `composition`
- Modify: `apps/admin-web/src/features/mall/products-detail/components/general/basic-information-model.ts` — `ProductInfoValues.composition`, `PRODUCT_INFO_FIELDS` 에 `{ key: 'composition', label: '구성', placeholder: '예: 1EA' }` (용량 뒤)
- Modify: `apps/admin-web/src/lib/services/products/products-detail.types.ts` — 같은 키
- Modify: 스토어프론트 `product-detail-info/index.tsx` 의 `ProductInfo` 타입·`infoFields`(용량 뒤 `{ key: "composition", label: t("fieldComposition") }`), `product-detail-info-wrapper/index.tsx` 의 `ProductInfo` 타입
- Modify: `web/almondyoung-storefront/src/i18n/messages/{ko,en,ja}/productDetail.json` — `info.fieldComposition`: `구성` / `Contents` / `構成`

- [x] **Step 1:** 이벤트 계약 스펙에 `composition: '1EA'` 가 파싱 뒤에도 남는다는 테스트 추가.
- [x] **Step 2:** `npx jest packages/event-contracts/streams/__tests__/product-stream-product-info.spec.ts --maxWorkers=2` → FAIL (zod 가 모르는 키를 떨어뜨림)
- [x] **Step 3:** 위 파일들에 키 추가.
- [x] **Step 4:** 같은 jest → PASS. `grep -rn "expirationDate" --include=*.ts --include=*.tsx apps libs packages web/almondyoung-storefront/src | grep -v node_modules` 로 키 목록을 가진 곳이 더 없는지 확인 (`scripts/night-maintenance/src/policy.ts` 는 지난 작업 전용이라 그대로 둔다).
- [ ] **Step 5:** Task 1 과 함께 커밋 `[core·admin-web·storefront] 상품정보에 구성 칸을 더하고 JSON-LD 에 상품정보를 싣는다`

### Task 3: AI 추출 항목 확장 + 상품정보 제안값 만들기 + 본문 스펙 표 금지

**Files:**
- Modify: `packages/product-description/draft.ts` — `ExtractedFacts` 에 `manufacturer`, `material`, `weight`, `dimensions` 추가(`EXTRACT_SCHEMA.facts` required·`EMPTY_FACTS` 같이)
- Create: `packages/product-description/product-info-suggestion.ts` (+ `index.ts` export)
- Test: `packages/product-description/product-info-suggestion.spec.ts`
- Modify: `packages/product-description/prompt.ts` — `DEFAULT_PRODUCT_DESCRIPTION_PROMPT` 에서 "## 상세 스펙" 섹션 삭제, `IMAGE_DIRECTIVE_RULES` 의 배치 예시를 "스펙·용량 표는 "제품 특징" 아래" 로, 고정 규칙 한 줄 추가: "본문에 상세 스펙·스펙 표 섹션을 만들지 않습니다. 브랜드·용량·원산지 같은 스펙은 상품정보 칸으로 따로 들어갑니다."
- Test: `packages/product-description/prompt.spec.ts` — `buildSystemPrompt('아무 양식')` 에 그 고정 규칙 문장이 들어 있다.
- Modify: `apps/admin-web/.../description/generate-ai-draft.ts` — 반환에 `suggestion: ProductInfoSuggestion` 추가 (병합한 추출 결과로 만든다)

**Interfaces:**
- Produces:
  ```ts
  export type SuggestedInfoKey =
    'weight' | 'dimensions' | 'origin' | 'capacity' | 'composition'
    | 'expirationDate' | 'manufacturer' | 'material' | 'usage';
  export type ProductInfoSuggestion = { brand?: string; productInfo: Partial<Record<SuggestedInfoKey, string>> };
  export function toProductInfoSuggestion(result: ExtractResult): ProductInfoSuggestion;
  ```
  매핑: brand→brand, capacity→capacity, origin→origin, composition→composition, expiry→expirationDate, manufacturer/material/weight/dimensions 같은 이름, `usageSteps` → `① …\n② …` (최대 20개, ⑳까지). 빈 값 표기(`''`, `-`, `—`, `없음`, `확인 필요`, 공백만)는 버린다. `productNumber` 는 만들지 않는다.

- [x] **Step 1:** 테스트 — `toProductInfoSuggestion` 이 (a) 위 매핑대로 옮기고, (b) `'-'`·`'  '` 를 버리고, (c) usageSteps 두 개를 `'① 젤 경화\n② 탑젤 마감'` 으로 만들고, (d) 결과에 `productNumber` 키가 없다. 프롬프트 테스트 — 고정 규칙 문장 포함, 기본 양식에 `## 상세 스펙` 미포함.
- [x] **Step 2:** `npx jest packages/product-description --maxWorkers=2` → FAIL
- [x] **Step 3:** 구현. `apps/ai` 쪽 추출 서비스는 스키마를 패키지에서 가져오므로 코드 변경 없음(확인만).
- [x] **Step 4:** 같은 jest → PASS, `npx jest apps/ai --maxWorkers=2` PASS
- [ ] **Step 5:** 커밋 `[ai·admin-web] AI 초안이 상품정보 제안값을 만들고 본문에 스펙 표를 쓰지 않는다`

### Task 4: 상세설명 편집창에서 상품정보 같이 입력·저장

**Files:**
- Create: `apps/admin-web/src/features/mall/products-detail/components/description/product-info-fill.ts` + `product-info-fill.spec.ts`
- Create: `apps/admin-web/src/features/mall/products-detail/components/description/product-info-fields.tsx` (편집창 위쪽 섹션)
- Modify: `.../description/product-description-focus-editor.tsx` — 섹션 배치, 상태, AI 적용, dirty 판정, `onSave`
- Modify: `.../description/ai-draft-button.tsx` — `onGenerated(markdown, suggestion)`
- Modify: `.../description/index.tsx` — `handleSave` 가 `dto: { description, brand, productInfo }` 로 저장, 토스트 "상세설명과 상품정보를 저장했습니다."

**Interfaces:**
- Consumes: `ProductInfoSuggestion`, `PRODUCT_INFO_FIELDS`, `ProductInfoValues`, `toProductInfoDto(values: ProductInfoValues)` (basic-information-model.ts, 빈 칸 정리 규칙의 정본 — 다시 만들지 않는다)
- Produces:
  ```ts
  export type ProductInfoDraft = { brand: string; productInfo: ProductInfoValues };
  export function fillEmptyProductInfo(current: ProductInfoDraft, suggestion: ProductInfoSuggestion):
    { next: ProductInfoDraft; filled: Array<'brand' | keyof ProductInfoValues> };
  // focus editor onSave: (value: string, info: ProductInfoDraft) => void
  ```

화면(시안 ① 그대로): 제목 "상품정보", 설명 "기본 정보의 상품정보와 같은 칸입니다. 저장하면 상세설명과 같이 저장되고, 스토어프론트 상품정보 표에 나갑니다." 4열 그리드, 브랜드가 첫 칸, 사용방법은 3칸 폭 `Textarea`. AI 로 채운 칸은 라벨 옆 회색 테두리 "AI" 배지, 오른쪽 위에 "AI 초안이 빈 칸 N개를 채웠습니다. 확인하고 고쳐 주세요." (N=0 이면 문구 없음). 칸을 고쳐도 배지는 유지(어디서 왔는지 표시).

- [x] **Step 1:** 테스트 — `fillEmptyProductInfo` 가 (a) 빈 칸만 채우고 `filled` 에 그 키만, (b) 이미 값이 있는 `capacity` 는 그대로, (c) 공백만 있는 칸은 빈 칸으로 보고 채운다. 저장 dto 테스트 — 모든 칸을 지운 `ProductInfoDraft` 를 `toProductInfoDto` 에 넣으면 기본 정보 탭과 같은 결과(현재 규칙 그대로)가 나온다.
- [x] **Step 2:** `cd apps/admin-web && npx jest src/features/mall/products-detail/components/description --maxWorkers=2` → FAIL
- [x] **Step 3:** 구현. 편집창이 열릴 때 `data.brand`·`data.productInfo` 로 seed(본문 draft 와 같은 시점). 닫을 때 미저장 경고는 상품정보 변경도 포함. 저장 권한은 기존 `useUpdateMasterVersion` 그대로.
- [ ] **Step 4:** 같은 jest PASS, `npm run type-check` 0. 로컬 admin-web(빌드 모드, 8002)에서 편집창을 열어 칸 입력 → 저장 → 기본 정보 탭에 같은 값이 보이는지 눌러 본다.
- [ ] **Step 5:** 커밋 `[admin-web] 상품 상세설명 편집: 상품정보를 같이 입력하고 AI 초안이 빈 칸을 채운다`

### Task 5: 기존 상품 "상세 스펙" 표 → 상품정보 옮기기 (스크립트, 확인 모드)

**Files:**
- Create: `scripts/ops/product-spec-to-info/spec-section.ts` + `spec-section.spec.ts`
- Create: `scripts/ops/product-spec-to-info/run.ts`
- Create: `scripts/ops/product-spec-to-info/README.md` (로컬·라이브 실행 명령 한 줄씩)

**Interfaces:**
- Produces:
  ```ts
  export type SpecExtraction = { brand?: string; productInfo: Partial<Record<SuggestedInfoKey, string>>; stripped: string };
  export function extractSpecSection(markdown: string): SpecExtraction | null; // 섹션 없으면 null
  ```
  섹션: `## 상세 스펙` 줄부터 다음 `## ` 줄(또는 끝) 전까지. 표 행 라벨 매핑: 브랜드→brand, 용량/사이즈·용량·사이즈→capacity, 원산지→origin, 구성→composition, 유통기한·유효일자→expirationDate, 제조사→manufacturer, 소재→material, 무게·상품 무게→weight, 규격·상품 규격→dimensions. 값 정리는 Task 3 의 빈 값 규칙과 같다(그 함수를 패키지에서 export 해 재사용). `stripped` 는 섹션의 제목·표·빈 줄을 지우되 섹션 안의 이미지 지시자 줄은 그 자리에 남긴다.
- `run.ts`: `--stage <local|live> [--tenant <slug>] [--apply] [--limit N]`. 기본은 확인 모드: core DB 에서 active 버전의 `description` 을 읽어(`createServiceConnection`, `migrate-constant-specs.ts` 방식) 대상 건수, 칸별 채움 건수, 예시 5건(before/after 일부)을 출력하고 JSON 제안 목록을 스크래치 경로에 쓴다. 이미 값이 있는 칸은 제안에서 뺀다. `--apply` 는 core API 로 상품마다 초안 생성 → `PUT {description: stripped, brand?, productInfo: 기존+제안}` → `publish {origin:'bulk_import', expectedActiveVersionId}`, 상품 사이 5초, 실패 시 그 상품에서 멈춘다(재시도 없음). 관리자 토큰은 환경변수 `CORE_ADMIN_TOKEN` 으로만 받는다.

- [x] **Step 1:** 테스트 — (a) 시안 상품 본문(브랜드 백억언니, 용량/사이즈 1매 / 7.5x10cm, 원산지 빈칸, 구성 1EA, 유통기한 별도표기)에서 `{brand:'백억언니', productInfo:{capacity, composition, expirationDate}}` 를 뽑고 origin 은 없다, (b) `stripped` 에 `## 상세 스펙`·표 줄이 없고 앞뒤 섹션은 그대로, (c) 섹션 안 `::product-image{fileId="x"}` 줄은 남는다, (d) 섹션이 마지막이고 뒤에 해시태그 줄만 있으면 해시태그 줄이 남는다, (e) 섹션이 없으면 `null`.
- [x] **Step 2:** `npx jest scripts/ops/product-spec-to-info --maxWorkers=2` → FAIL
- [x] **Step 3:** 구현.
- [x] **Step 4:** 같은 jest PASS. 로컬 core DB 로 확인 모드 한 번 실행해 출력 형태 확인.
- [ ] **Step 5:** 커밋 `[ops] 상세설명의 상세 스펙 표를 상품정보로 옮기는 스크립트 (기본은 확인 모드)`

### Task 6: 마무리 검증

- [x] `npm run type-check` 0, 바뀐 패키지의 jest·vitest 통과
- [ ] 스토어프론트 로컬에서 상품 하나를 열어 페이지 소스의 `ld+json` 에 brand·category·shippingDetails 가 실리는지 확인
- [x] 시안의 상세설명 편집창에 구성 칸 반영(시안 갱신)
- [ ] 사용자에게 보고: 바뀐 것, 확인 모드 결과(로컬), 라이브 적용 절차
