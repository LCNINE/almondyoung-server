# 재고 숫자 노출 + 옵션 사진 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 쇼핑몰에 재고를 실제 숫자로 보여 주고(5개 이하 빨강 유지, 직배송은 "재고 많이 남아있어요"), 옵션을 한 줄 목록(B)으로 바꾸며, 어드민에서 옵션 값마다 사진을 넣어 쇼핑몰 옵션 줄·크게 보기 창에 띄운다.

**Architecture:** 직배송 판별은 Core 가 한다 — 재고 계산 결과에 `unlimitedStock` 을 더해 기존 `discontinuing` 과 같은 길(투영 테이블 → `ProductSellableQuantityChanged` → channel-adapter → Medusa variant metadata)로 내보낸다. 옵션 사진은 이미 있는 `product_option_value_displays.image_url`(파일 id 를 담는다)을 읽기 쪽에 열고, 상품 스냅샷 → Medusa product metadata `optionValueImages` 로 내보낸다. 스토어프론트는 그 두 값과 기존 재고 필드만 읽는다.

**Tech Stack:** NestJS + Drizzle(core), channel-adapter, Next.js 15 admin-web(jest), Next.js 15 storefront(vitest, next-intl, embla-carousel, shadcn Dialog)

**Spec:** 시안 https://claude.ai/artifact/7w9FivxXNJgBP2jnA4PX63 (Main 의 시안 A 카드·직배송 문구, MobileOptions 의 B·C, OptionImages, OptionImageModal) + 이 대화의 결정.

## Global Constraints

- 카드 문구: 5개 이하 `{n}개 남음`(빨강 `text-red-500`, 지금 그대로) · 6개 이상 `재고 {n}개`(회색) · 직배송 `재고 많이 남아있어요`(회색) · 재고를 세지 않는 그 밖의 상품(선판매·항상판매·매칭 없음·void)은 표시 없음.
- 옵션 줄 문구: `재고 {n}`(회색) · `{n}개 남음`(빨강, 5개 이하) · 품절 · 직배송은 옵션 줄에 숫자 없음.
- 담은 줄: `남은 재고 {n}개` · 직배송은 `재고 많이 남아있어요`.
- 기준값 `LOW_STOCK_THRESHOLD = 5` 한 곳만 쓴다.
- 숫자는 `toLocaleString()` 천 단위 쉼표.
- 직배송 = 그 variant 의 매칭이 `matched`+`variant` 이고 SKU 링크가 1개 이상이며 모든 SKU 의 `stockType` 이 `drop_shipped` 또는 `infinite`. 출시예정·수동품절이면 false.
- 옵션 칩: 주황 채움 알약을 없애고 한 줄 목록. 선택 = `1.5px solid #000` 테두리 + 굵게. 품절 = 회색 바탕·흐린 사진·누를 수 없음. 9개 이상은 드롭다운 유지, 재고는 줄 오른쪽 끝.
- 옵션 사진: 그룹에 사진이 하나라도 있으면 사진 없는 값은 빈 회색 칸(44px), 전부 없으면 사진 칸 자체가 없다. 사진(돋보기 표시)을 누르면 크게 보기, 줄 나머지를 누르면 선택.
- 크게 보기: PC = 가운데 Dialog + ‹ › + 키보드 ←→ + `n / N`. 모바일 = 전체 화면 어두운 덮개 + 스와이프 + 점. 끝에서 처음으로 돌아간다(loop). 사진 없는 옵션은 건너뛴다. 사진 1장이면 좌우·점 숨김. 품절 옵션은 사진은 보이고 버튼이 `품절`(disabled). `이 옵션 고르기` = 선택 + 닫기.
- 스토어프론트 사용자 문구는 전부 next-intl 키(ko/en/ja 세 파일 같이). 지금 하드코딩된 `개 남음` 도 이번에 키로 옮긴다.
- 이미지 값은 파일 id 로 저장하고(`uploadFileToFileService` 의 `upload.id`), 화면은 `resolvePublicFileUrl`(admin)·`getThumbnailUrl`(storefront)로 그린다.
- jest·vitest 는 `--maxWorkers=2`, 바꾼 파일의 스펙만 경로로 돌린다.
- 주석: 설명 주석 금지(로직 흐름 한 줄만), 이슈 번호 금지, 특수 인용부호(«» 「」) 금지.

## Review Focus

1. 옵션이 두 그룹(색상 × 사이즈)인 상품 — 한 값이 여러 variant 에 걸치면 줄에 재고 숫자를 띄우지 않는다(값 1개 = variant 1개일 때만). Task 7 에 테스트.
2. 선판매·항상판매(재고 0, `allow_backorder`/`manage_inventory=false`)인데 직배송이 아닌 상품 — "재고 많이 남아있어요"가 뜨면 안 된다. Task 6 에 테스트.
3. 옵션 사진 metadata 가 옛 상품(키 없음)·빈 문자열·옵션 이름이 바뀐 경우 — 크래시 없이 사진 칸 없음. Task 5·7 에 테스트.
4. 크게 보기에서 사진 있는 옵션이 1개 — 좌우·점이 없고 loop 로 같은 장이 반복되지 않는다. Task 9 에 테스트.
5. 어드민에서 사진만 바꾸고(이름·정렬 그대로) 저장 — modifyDisplay 에 실려야 한다. 사진 빼기는 `imageUrl: null`. Task 4 에 테스트.

---

### Task 1: Core — 직배송 판별 `unlimitedStock`

**Files:**
- Modify: `apps/core/src/modules/inventory/product-sellable-quantity/services/product-sellable-quantity.calculator.ts`
- Modify: `apps/core/src/modules/inventory/product-sellable-quantity/services/product-sellable-quantity.service.ts` (SKU 링크 쿼리 ~130-140 에 `skus` innerJoin, 컴포넌트 조립 ~280, upsert ~440, `toProductSellableQuantityChangedPayload` ~706, `hasProductSellableQuantityProjectionChanged`)
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts` (`productSellableQuantityProjections` 에 `unlimitedStock: boolean('unlimited_stock').notNull().default(false)`, `discontinuing` 옆, 같은 이유 한 줄)
- Create: `npm run db:generate:core -- --name add-sellable-unlimited-stock`
- Modify: `packages/event-contracts/streams/inventory.stream.ts` (payload 인터페이스·zod 에 `unlimitedStock?: boolean`, 주석은 discontinuing 과 같은 결: 필드 생략은 이전 생산자 호환)
- Test: `.../product-sellable-quantity.calculator.spec.ts`, `.../product-sellable-quantity.service.spec.ts`

**Interfaces:**
- Produces: `ProductSellableQuantityComponentInput.stockType: 'physical' | 'infinite' | 'drop_shipped' | 'consignment'`; `ProductSellableQuantityResult.unlimitedStock: boolean`; payload `unlimitedStock: boolean`.

- [x] **Step 1:** calculator spec 에 테스트 추가 — `unlimitedStock is true when every component is drop_shipped or infinite` (alwaysSellableZeroStock 매칭 + 두 컴포넌트 drop_shipped/infinite → `true`), `false when any component is physical`, `false for void matching`, `false when coming_soon`, `false when manual_out_of_stock`. 기존 테스트 fixture 의 컴포넌트에는 `stockType: 'physical'` 을 채운다.
- [x] **Step 2:** `npx jest --maxWorkers=2 apps/core/src/modules/inventory/product-sellable-quantity/services/product-sellable-quantity.calculator.spec.ts` → 새 테스트 FAIL.
- [x] **Step 3:** calculator 의 모든 return 에 `unlimitedStock` 을 싣는다(`base` 기본 false, 판정 함수 하나 `isUnlimitedStock(input)` 로 Global Constraints 정의 그대로).
- [x] **Step 4:** service 에서 SKU 링크 쿼리에 `skus.stockType` 을 붙여 컴포넌트에 넣고, upsert·변경 감지·payload 에 `unlimitedStock` 을 싣는다. service spec 에 `payload carries unlimitedStock` 과 `flag change alone counts as projection change` 두 테스트.
- [x] **Step 5:** 스키마 컬럼 추가 → `npm run db:generate:core -- --name add-sellable-unlimited-stock` → 생성 SQL 이 `ADD COLUMN "unlimited_stock" boolean DEFAULT false NOT NULL` 한 줄인지 확인.
- [x] **Step 6:** 두 스펙 PASS, `npm run type-check` 0.
- [x] **Step 7:** 커밋 `[core] 직배송 옵션을 재고 제한 없음으로 내보낸다` (스키마 + 마이그 + meta 한 커밋).

### Task 2: channel-adapter — Medusa variant metadata `unlimitedStock`

**Files:**
- Modify: `apps/channel-adapter/src/adapters/medusa/medusa.client.ts` (`PROJECTION_OWNED_VARIANT_METADATA_KEYS` ~175, metadata 블록 ~1755-1790, 입력 타입)
- Test: `apps/channel-adapter/src/adapters/medusa/medusa.client.spec.ts` (`describe('MedusaClient product sellable inventory projection')` ~393)

**Interfaces:**
- Consumes: payload `unlimitedStock?: boolean` (Task 1).
- Produces: Medusa variant `metadata.unlimitedStock === true` (false 면 키 삭제).

- [x] **Step 1:** 스펙 3개 — `sets metadata.unlimitedStock when payload says true`, `deletes the key when payload says false`, `leaves existing key when the field is omitted`(discontinuing 테스트 ~1227 과 같은 모양).
- [x] **Step 2:** FAIL 확인 → `discontinuing` 과 같은 방식으로 구현(키 목록에 추가, hasOwnProperty 로 생략 구분, 바뀌면 `soldOutChanged` 가 서도록 기존 비교에 포함).
- [x] **Step 3:** `npx jest --maxWorkers=2 apps/channel-adapter/src/adapters/medusa/medusa.client.spec.ts` PASS, type-check 0.
- [x] **Step 4:** 커밋 `[channel-adapter] 직배송 표시를 쇼핑몰 옵션에 싣는다`.

### Task 3: Core + channel-adapter — 옵션 사진을 읽기·스냅샷·Medusa 까지

**Files:**
- Modify: `apps/core/src/modules/catalog/core/products/loaders/option-read.loader.ts` (`getOptionGroups` ~53-60, `getVariantOptionValues` ~95-103 select 에 `imageUrl`)
- Modify: `apps/core/src/modules/catalog/catalog.types.ts` (`OptionValueReadModel` ~283 에 `imageUrl: string | null`) + 응답 DTO/매퍼가 값을 나르도록(`product-version.mapper.ts`)
- Modify: `apps/channel-adapter/src/adapters/medusa/transformers/pim-to-medusa.transformer.ts` (product metadata ~85-113)
- Test: `apps/core/.../mappers/product-version.mapper.spec.ts`, `apps/channel-adapter/src/adapters/medusa/transformers/pim-to-medusa.transformer.spec.ts`

**Interfaces:**
- Produces: 버전 상세 응답 `optionGroups[].values[].imageUrl: string | null`(파일 id); Medusa product `metadata.optionValueImages: Record<optionTitle, Record<valueName, fileId>> | ''`.

- [x] **Step 1:** transformer 스펙 — `maps option value imageUrl into metadata.optionValueImages keyed by option title and value name`, `writes empty string when no value has an image`(Medusa metadata 는 병합이라 빈 문자열로만 지워진다, `model3dFileId` 와 같은 이유).
- [x] **Step 2:** mapper 스펙 — `version detail carries option value imageUrl`.
- [x] **Step 3:** FAIL 확인 → loader select·read model·mapper·transformer 구현. 키는 Medusa 옵션 title/value 와 같은 문자열(`buildOptionSchema` 가 쓰는 이름)로 만든다.
- [x] **Step 4:** 두 스펙 PASS, type-check 0.
- [x] **Step 5:** 커밋 `[core·channel-adapter] 옵션 값 사진을 쇼핑몰 상품 정보로 넘긴다`.

### Task 4: admin-web — 옵션 수정 창에 사진 칸

**Files:**
- Modify: `apps/admin-web/src/features/mall/products-detail/components/options/product-options-model.ts` (`ProductOptionValueFormRow` 에 `imageFileId: string | null`, `toProductOptionsFormValues`, `toProductOptionsUpdateDto` 의 modifyDisplay 판정·addValues·add)
- Modify: `apps/admin-web/src/lib/services/products/products-detail.types.ts` (`ProductOptionValue` 에 `imageUrl?: string | null`, modifyDisplay 값 `imageUrl?: string | null`)
- Create: `apps/admin-web/src/features/mall/products-detail/components/options/option-value-image-slot.tsx`
- Modify: `apps/admin-web/src/features/mall/products-detail/components/options/index.tsx` (값 줄 grid 를 `56px minmax(0,1fr) 8rem auto` 로, 첫 칸에 슬롯; "옵션 값" 아래 안내 `사진을 넣으면 쇼핑몰 옵션 목록에 작게 보여요. 비워 두면 글자만 나와요.`; 읽기 화면 Badge 앞에 20px 썸네일)
- Test: `apps/admin-web/src/features/mall/products-detail/components/options/product-options-model.spec.ts`

**Interfaces:**
- Consumes: 응답 `values[].imageUrl` (Task 3).
- Produces: `OptionValueImageSlot({ value: string | null, onChange: (fileId: string | null) => void, disabled?: boolean, label: string })`.

- [x] **Step 1:** 모델 스펙 — `loads existing imageUrl into the form row`, `image-only change goes to modifyDisplay with imageUrl`, `removing an image sends imageUrl: null`, `new value with image carries imageUrl in addValues`.
- [x] **Step 2:** FAIL → 모델·타입 구현 → PASS (`npx jest --maxWorkers=2 apps/admin-web/src/features/mall/products-detail/components/options/product-options-model.spec.ts`).
- [x] **Step 3:** 슬롯 컴포넌트: 비었으면 56px 점선 `+ 사진` 버튼(숨은 `<input type=file accept="image/*">`), 차 있으면 `resolvePublicFileUrl` 썸네일 + 오른쪽 위 `×`(aria-label `사진 빼기`). 업로드는 `uploadFileToFileService(file, { contextId: PRODUCT_IMAGE_CONTEXT_ID, isPublic: true })`, 진행 중 disabled, 실패 시 기존 toast 패턴.
- [x] **Step 4:** 창에 배치, `npm run type-check` 0.
- [x] **Step 5:** 커밋 `[admin-web] 상품 상세 옵션 수정: 옵션 값마다 사진을 넣는다`.

### Task 5: storefront — 재고·사진 판독 유틸

**Files:**
- Create: `web/almondyoung-storefront/src/domains/products/product-details/components/product-actions/option-stock.ts`
- Create: `.../product-actions/option-images.ts`
- Test: `.../product-actions/option-stock.test.ts`, `.../product-actions/option-images.test.ts`

**Interfaces:**
- Produces:
  - `type StockLabel = { kind: "count"; n: number } | { kind: "low"; n: number } | { kind: "plenty" } | { kind: "soldOut" } | { kind: "none" }`
  - `variantStockLabel(variant: VariantStock): StockLabel` — 품절 → soldOut, `metadata.unlimitedStock === true` → plenty, `getAvailableQuantity` null → none, ≤5 → low, 그 외 count.
  - `isUnlimitedStockVariant(variant): boolean`
  - `readOptionValueImages(metadata: unknown): (optionTitle: string, value: string) => string | null`
- [x] **Step 1:** 테스트 — 위 각 분기 + `pre-stock backorder variant without unlimitedStock is none`, `coming soon is soldOut`, readOptionValueImages 의 `missing key`·`empty string`·`non-object`·`unknown option title` 은 null.
- [x] **Step 2:** FAIL → 구현 → `npx vitest run --maxWorkers=2 <두 파일>` PASS.
- [x] **Step 3:** 커밋 `[storefront] 옵션 재고 문구와 옵션 사진을 읽는 함수를 둔다`.

### Task 6: storefront — 상품 카드 재고 문구

**Files:**
- Modify: `web/almondyoung-storefront/src/domains/products/components/product-card/quantity/stock-status.ts` (kind 추가: `{ kind: "inStock"; total: number }`, `{ kind: "plenty" }`)
- Modify: `.../product-card/quantity/index.tsx`, `.../partial-sold-out-dialog.tsx` (하드코딩 `개 남음` → 키)
- Modify: `src/i18n/messages/{ko,en,ja}/productCard.json` (`stock.low`: `{count}개 남음`, `stock.count`: `재고 {count}개`, `stock.plenty`: `재고 많이 남아있어요`)
- Test: `.../product-card/quantity/stock-status.test.ts`

- [x] **Step 1:** 테스트 — `inStock carries total`, `all variants unlimitedStock → plenty`, `backorder variants without flag → untracked`, `mixed tracked + unlimited → inStock with tracked total`.
- [x] **Step 2:** FAIL → 구현(plenty 판정은 Task 5 `isUnlimitedStockVariant`) → PASS.
- [x] **Step 3:** 카드 렌더: low 지금 모양 그대로, inStock `text-[12px] font-medium text-gray-600`, plenty 같은 회색. `npx tsc --noEmit -p web/almondyoung-storefront` 0.
- [x] **Step 4:** 커밋 `[storefront] 상품 카드에 재고 숫자와 직배송 문구를 보여 준다`.

### Task 7: storefront — 옵션 한 줄 목록(B) + 사진 칸 + 재고

**Files:**
- Modify: `web/almondyoung-storefront/src/domains/products/product-details/components/product-actions/option-select.tsx` (알약 → 줄; 드롭다운 항목 오른쪽 재고; 새 prop `optionImages` 와 `onPreview(value)`)
- Modify: `.../product-actions/index.tsx`, `.../mobile-actions.tsx` (prop 전달)
- Modify: `src/i18n/messages/{ko,en,ja}/productDetail.json` (`options.stockCount` `재고 {count}`, `options.stockLow` `{count}개 남음`, `options.previewImage` `{value} 사진 크게 보기`)
- Create test: `.../product-actions/option-select.test.tsx` (jsdom, createRoot+act, NextIntlClientProvider — mobile-actions.test.tsx 방식)

**Interfaces:**
- Consumes: Task 5 함수들.
- Produces: `OptionSelect` 추가 props `optionImages?: (optionTitle: string, value: string) => string | null`, `onPreview?: (optionId: string, value: string) => void`.

- [x] **Step 1:** 테스트 — `row shows 재고 23 for single-variant value`, `low stock row shows red 3개 남음`, `value spanning two variants shows no count`, `unlimited value shows no count`, `group with one image renders blank slot for imageless values`, `group without images renders no slot`, `clicking the thumbnail calls onPreview and does not select`, `selected row has data-selected`.
- [x] **Step 2:** FAIL → 구현. 줄: `h-[60px] rounded-lg border` (선택 `border-[1.5px] border-black font-bold`), 사진 44px `rounded-md` + 오른쪽 아래 돋보기 원(18px), 이름 왼쪽, 재고 오른쪽 12px. 기존 단종 배지·출시예정 배지·입고일·추가금 표시는 줄 안에 그대로 유지.
- [x] **Step 3:** PASS, tsc 0.
- [x] **Step 4:** 커밋 `[storefront] 상품 옵션을 한 줄 목록으로 바꾸고 재고·사진을 붙인다`.

### Task 8: storefront — 담은 줄·선택 옵션 재고

**Files:**
- Modify: `.../product-actions/selected-item-row.tsx` (가격 아래 `남은 재고 {count}개` / `재고 많이 남아있어요`, Task 5 `variantStockLabel`; low 는 빨강)
- Modify: `.../product-actions/addon-select.tsx` (가격 아래 같은 규칙의 한 줄, 품절은 지금 사진 띠 그대로)
- Modify: `src/i18n/messages/{ko,en,ja}/productDetail.json` (`selected.stockRemaining`, `selected.stockPlenty`)
- Test: `.../product-actions/addon-select.test.tsx` (기존 파일에 추가)

- [x] **Step 1:** 테스트 — `addon row shows 재고 23`, `addon row shows red 3개 남음`, `unlimited addon shows 재고 많이 남아있어요`.
- [x] **Step 2:** FAIL → 구현 → PASS, tsc 0.
- [x] **Step 3:** 커밋 `[storefront] 담은 옵션과 선택 옵션에 남은 재고를 보여 준다`.

### Task 9: storefront — 옵션 사진 크게 보기 창

**Files:**
- Create: `.../product-actions/option-image-viewer.tsx`
- Modify: `.../product-actions/index.tsx`, `.../mobile-actions.tsx` (`onPreview` 로 열기, `이 옵션 고르기` 로 `updateOption` + 닫기)
- Modify: `src/i18n/messages/{ko,en,ja}/productDetail.json` (`viewer.choose` `이 옵션 고르기`, `viewer.soldOut` `품절`, `viewer.prev`, `viewer.next`, `viewer.close`, `viewer.counter` `{current} / {total}`)
- Test: `.../product-actions/option-image-viewer.test.tsx`

**Interfaces:**
- Produces: `OptionImageViewer({ open: boolean, onOpenChange, slides: { value: string; imageFileId: string; stock: StockLabel }[], startValue: string, onChoose: (value: string) => void, variant: "dialog" | "fullscreen" })`.

- [x] **Step 1:** 테스트 — `starts at the clicked value`, `next from last goes to first`, `prev from first goes to last`, `ArrowRight key moves next`, `single slide hides prev/next and dots`, `sold-out slide disables choose button with 품절`, `choose calls onChoose with value`. (넘김은 상태 index 로 판정해 embla 없이도 테스트되게 한다.)
- [x] **Step 2:** FAIL → 구현: shadcn `Dialog`(PC 560px 카드, 양옆 원형 ‹ ›, 사진 위 `n / N`) / `full-screen-dialog`(모바일, `bg-black/85`, 스와이프는 embla `loop: true` 와 index 상태 동기화, 아래 점). slides 는 사진 있는 값만.
- [x] **Step 3:** PASS, tsc 0.
- [x] **Step 4:** 커밋 `[storefront] 옵션 사진을 크게 보고 넘기며 고를 수 있게 한다`.

### Task 10: storefront — 상품 JSON-LD 에 재고 수

**Files:**
- Modify: `web/almondyoung-storefront/src/app/[countryCode]/(main)/products/[handle]/page.tsx` (~152-200 `offers`)
- Create/Test: 판정을 `src/lib/seo/product-offer.ts` 의 `toOfferInventory(variants)` 로 빼고 `product-offer.test.ts`

**Interfaces:**
- Produces: `toOfferInventory(variants): { availability: "https://schema.org/InStock" | "https://schema.org/OutOfStock"; inventoryLevel?: { "@type": "QuantitativeValue"; value: number } }`.

- [x] **Step 1:** 테스트 — `counted variants sum into inventoryLevel`, `unlimited variants give InStock without inventoryLevel`, `untracked backorder gives InStock without inventoryLevel`, `all sold out gives OutOfStock`.
- [x] **Step 2:** FAIL → 구현 → page 에 연결 → PASS, tsc 0.
- [x] **Step 3:** 커밋 `[storefront] 상품 구조화 데이터에 재고 수를 싣는다`.

### Task 11: 마무리 검증

- [x] `npm run type-check` 0, 바꾼 스펙 전부 `--maxWorkers=2` 로 PASS, storefront `npx tsc --noEmit`.
- [x] 배포 메모(PR 본문): 순서는 core 마이그(expand) → channel-adapter 롤아웃 완료 → core → 재계산 스크립트 → storefront·admin-web. Medusa 는 바뀌지 않는다.
  - channel-adapter 가 core 보다 먼저여야 한다. 옛 어댑터가 새 이벤트의 `unlimitedStock` 을 버리면 core 투영에는 이미 값이 들어가 있어, 재계산을 돌려도 변경 없음으로 보고 다시 발행하지 않는다.
  - 재계산: `DATABASE_URL=<테넌트 core DB> DRY_RUN=1 npx tsx scripts/ops/recalc-unlimited-stock.ts` 로 대상을 본 뒤 `DRY_RUN` 없이 돌린다. 테넌트마다 한 번.
