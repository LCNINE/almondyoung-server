# 선택 옵션(추가 상품) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 다른 상품의 품목을 본품의 선택 옵션으로 연결해, 쇼핑몰에서 본품과 별도 줄로 함께 담고 주문·반품까지 묶음으로 다룬다.

**Architecture:** 연결은 core 상품 버전의 jsonb 칸(`addons`)과 boolean(`is_addon_only`)에 두고, 게시 스냅샷 → channel-adapter → Medusa `product.metadata` 로 나간다. 쇼핑몰은 연결 상품을 handle(= masterId)로 불러 가격·재고를 바로 읽고, 담을 때 줄 metadata `addon_group`/`addon_of` 로 묶음을 표시한다. 그 키는 Medusa 주문 → channel-adapter → core `sales_order_lines` 까지 간다.

**Tech Stack:** NestJS + Drizzle(core), zod 이벤트 계약, Medusa v2, OpenSearch, Next.js 15(admin-web·storefront), vitest(storefront), jest(나머지)

**Spec:** `docs/superpowers/specs/2026-12-10-addon-products-design.md`

## Global Constraints

- 모든 경로는 워크트리 루트 `.claude/worktrees/feat+addon-products` 기준.
- 줄 metadata 키 이름: 본품 `addon_group`, 선택 옵션 `addon_of`. 값은 `crypto.randomUUID()`.
- Medusa metadata 키: `addons`, `isAddonOnly`. 스냅샷 필드: `addons?: ProductAddonSnapshot[]`, `isAddonOnly?: boolean` (옛 이벤트 호환, 없으면 `[]`/`false`).
- 주문 계약 필드: `addonGroupKey?`, `addonOfKey?` (uuid). core 컬럼: `addon_group_key`, `addon_of_key` (uuid, nullable).
- 화면 문구: 어드민 섹션 제목 "선택 옵션 (추가 상품)", 버튼 "+ 추가 상품 연결", 스위치 "추가 상품 전용". 쇼핑몰 영역 제목 "선택 옵션", 줄 표시 "선택 옵션", 품절 "품절". 쇼핑몰 문구는 i18n ko/en/ja 세 파일에 넣는다.
- 특수 인용부호(«» 「」 『』) 금지, 설명 주석 금지(로직 흐름 한 줄만), 주석에 이슈 번호 금지.
- core 에러는 `@app/shared` 의 `BadRequestError`. 컨트롤러는 try/catch 하지 않는다.
- 새 HTTP 라우트는 `@RequirePermission`. 새 admin 뮤테이션 훅은 `permission` 선언.
- jest/vitest 는 `--maxWorkers=2`, 바뀐 파일 스펙만 돌린다. 태스크 끝에 `npm run type-check` (core 쪽 태스크) 0 에러.
- 커밋에 Claude 공동저자·셀메이트 이름 금지. 태스크마다 커밋, push 는 지시 후.

## Review Focus

1. 연결한 추가 상품이 나중에 보관·삭제·미게시가 됨 → 쇼핑몰 상세는 그 선택 옵션을 조용히 빼고 나머지를 보여 준다(Task 7 `resolveAddonChoices` 테스트).
2. 본품 수량을 0으로 바꿔 줄이 사라지는 경로 → X 삭제와 똑같이 딸린 선택 옵션도 지운다(Task 9 테스트).
3. 묶음에 본품 줄이 둘인데 하나만 지움 → 선택 옵션은 남는다(Task 7 `linesRemovedWith` 테스트).
4. 연결 저장 뒤 상대 상품이 선택 옵션을 갖게 되어 두 단계가 된 상태에서 게시 → 게시가 400 으로 막힌다(Task 2 테스트).
5. 필드가 없는 옛 상품 이벤트 → 계약 검증 통과, metadata `addons: []`, `isAddonOnly: false`(Task 3 테스트).

---

### Task 1: core 스키마와 마이그레이션

**Files:**
- Modify: `apps/core/src/modules/catalog/schema/catalog.schema.ts` (`productMasterVersions`, `isOverseas` 다음)
- Modify: `apps/core/src/modules/catalog/catalog.types.ts` (타입 재수출)
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts` (`salesOrderLines`, `printFileId` 다음)
- Create: `apps/core/drizzle/<timestamp>_add-product-addons.sql` (생성물)

**Interfaces:**
- Produces: `type ProductAddon = { masterId: string; variantId: string; label: string | null; sortOrder: number }` (catalog.schema.ts 에 export, catalog.types.ts 에서 재수출). 칸 `addons: jsonb('addons').$type<ProductAddon[]>().default([]).notNull()`, `isAddonOnly: boolean('is_addon_only').default(false).notNull()`. 주문 줄 `addonGroupKey: uuid('addon_group_key')`, `addonOfKey: uuid('addon_of_key')`.

- [ ] **Step 1:** 위 네 칸을 스키마에 더한다.
- [ ] **Step 2:** `npm run db:generate:core -- --name add-product-addons` 실행. 생성 SQL 이 `ALTER TABLE ... ADD COLUMN` 넷만인지 확인(DROP 없음).
- [ ] **Step 3:** `compareVersions` (`apps/core/src/modules/catalog/core/products/services/product-versions.service.ts` 의 `fieldsToCompare`)에 `'addons'`, `'isAddonOnly'` 추가.
- [ ] **Step 4:** `npm run type-check` → 0 에러.
- [ ] **Step 5:** 커밋 (schema + drizzle sql + meta 한 커밋) `[core] 선택 옵션: 상품 버전에 연결·추가 상품 전용 칸, 주문 줄에 묶음 키 칸을 더한다`

### Task 2: core 연결 저장·검사 API, 추가 상품 전용 DTO

**Files:**
- Create: `apps/core/src/modules/catalog/core/addons/product-addon.manager.ts`
- Create: `apps/core/src/modules/catalog/core/addons/product-addon.reader.ts`
- Create: `apps/core/src/modules/catalog/core/addons/product-addon.service.ts`
- Create: `apps/core/src/modules/catalog/core/addons/product-addon.controller.ts`
- Create: `apps/core/src/modules/catalog/core/addons/product-addon.dto.ts`
- Test: `apps/core/src/modules/catalog/core/addons/product-addon.manager.spec.ts`
- Modify: 수량할인 컨트롤러·매니저가 등록된 catalog 모듈 파일(같은 자리에 등록)
- Modify: `product-versions.service.ts` 게시 검사(수량할인 publish 검사 옆, ~L340)
- Modify: isAddonOnly 를 isOverseas 와 같은 경로로: `dto/masters/create-master.dto.ts`, `update-master.dto.ts`, `dto/products/product-response.dto.ts`, `mappers/product-master.mapper.ts`, `product-version.mapper.ts`, `product.mapper.ts`, 그리고 `updateMasterVersion` 이 version 칸을 쓰는 곳

**Interfaces:**
- Consumes: Task 1 `ProductAddon`, 칸 `addons`/`isAddonOnly`.
- Produces:
  - `PUT /masters/:masterId/versions/:versionId/addons` body `{ addons: { masterId: string; variantId: string; label: string | null }[] }` (배열 순서가 sortOrder 0..n), `@RequirePermission('catalog.product.write')`, 초안 아니면 400.
  - `GET` 같은 경로, `@RequirePermission('catalog.product.read')`, 응답 `ProductAddonView[]`:
    `{ masterId; variantId; label: string | null; sortOrder; productName: string; optionText: string; price: number | null; sellableQuantity: number | null }` (price 는 연결 품목의 판매가, sellableQuantity 는 기존 판매 가능 수량 계산을 재사용).
  - `type ProductAddonInput = { masterId: string; variantId: string; label: string | null }` (product-addon.dto.ts)
  - `ProductAddonManager.replaceForDraft(masterId: string, versionId: string, addons: ProductAddonInput[], tx?: DbTransaction): Promise<void>`
  - `ProductAddonManager.assertValid(masterId: string, addons: ProductAddon[], tx: DbTransaction): Promise<void>` — 게시 검사와 엑셀(Task 11)이 같이 쓴다.
  - 마스터 응답 DTO 에 `isAddonOnly: boolean`.

- [ ] **Step 1: 실패 테스트** `product-addon.manager.spec.ts` (reader 를 목으로):
  - `rejects a variant that is not in the linked master's active version` → `BadRequestError`
  - `rejects linking the product to itself`
  - `rejects linking a product that has its own addons` (두 단계)
  - `rejects adding addons when this product is another product's addon` — 단 addons 가 빈 배열이면 통과
  - `rejects duplicate variantId`
  - `replaceForDraft stores sortOrder by array index and trims empty label to null`
  - `replaceForDraft rejects a non-draft version`
- [ ] **Step 2:** `npx jest apps/core/src/modules/catalog/core/addons --maxWorkers=2` → FAIL
- [ ] **Step 3:** 구현. reader 에 `findActiveVariant(masterId, variantId, tx)`, `activeAddonsOf(masterIds: string[], tx): Map<string, ProductAddon[]>`, `isAddonOfAnother(masterId, tx): boolean` (활성 버전 `addons @> '[{"masterId":"…"}]'::jsonb`, `sql` 템플릿에 파라미터로 JSON 문자열 바인딩). 초안 판정은 `quantity-discount.manager.ts` 의 `assertDraftVersion` 방식을 따른다.
- [ ] **Step 4:** 게시 경로에 `assertValid(masterId, version.addons, tx)` 호출을 추가하고, 게시 테스트 하나: `publish fails when a linked product gained addons after linking` (Review Focus 4).
- [ ] **Step 5:** isAddonOnly DTO·매퍼 경로 추가(isOverseas 를 grep 해서 같은 자리마다).
- [ ] **Step 6:** jest PASS, `npm run type-check` 0, `npx jest libs/authorization --maxWorkers=2` (route-classification) PASS.
- [ ] **Step 7:** 커밋 `[core] 선택 옵션: 연결 저장·검사 API 와 추가 상품 전용 칸`

### Task 3: 스냅샷·계약·Medusa metadata

**Files:**
- Modify: `packages/event-contracts/streams/product.stream.ts` (인터페이스 `ProductSnapshot` ~L205, zod ~L426)
- Modify: `apps/core/src/modules/catalog/core/products/assemblers/projection-snapshot.assembler.ts` (~L91 근처)
- Modify: `apps/channel-adapter/src/types.ts` (~L669, ~L757 스냅샷 타입)
- Modify: `apps/channel-adapter/src/adapters/medusa/transformers/pim-to-medusa.transformer.ts` (metadata ~L104)
- Modify: `apps/medusa/src/scripts/lib/transformer.ts` (같은 metadata)
- Test: 각 파일의 기존 spec 에 케이스 추가 (transformer spec, assembler spec, 계약 spec)

**Interfaces:**
- Produces: `interface ProductAddonSnapshot { masterId: string; variantId: string; label: string | null; sortOrder: number }`, 스냅샷 `addons?: ProductAddonSnapshot[]`, `isAddonOnly?: boolean`. Medusa `product.metadata.addons: ProductAddonSnapshot[]` (sortOrder 오름차순), `product.metadata.isAddonOnly: boolean`.

- [ ] **Step 1: 실패 테스트**
  - 계약: `accepts a snapshot without addons and isAddonOnly` / `accepts addons with null label`
  - assembler: `snapshot carries version addons sorted by sortOrder and isAddonOnly`
  - transformer: `writes addons and isAddonOnly to metadata` / `defaults to [] and false when absent` (Review Focus 5)
- [ ] **Step 2:** 해당 spec 들 실행 → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS, `npm run type-check` 0
- [ ] **Step 5:** 커밋 `[core·channel-adapter] 선택 옵션: 게시 스냅샷과 Medusa metadata 에 연결을 싣는다`

### Task 4: 목록·검색에서 추가 상품 전용 숨기기

**Files:**
- Modify: `apps/medusa/src/modules/product-sorting/service.ts` (~L118, 항상 적용)
- Modify: `apps/medusa/src/utils/membership-hall.ts` (~L257, 항상 적용)
- Modify: `apps/medusa/src/utils/membership-filter.ts` (`transformStoreProductsPayload` 에 필터 추가) 와 `apps/medusa/src/api/store/products/middlewares/membership-price-visibility.ts`
- Modify: `apps/search/src/product-events.consumer.ts` (~L96), `apps/search/src/types/product-document.type.ts` (두 매핑 + 문서 타입), `apps/search/src/product-index.service.ts` (putMapping 블록 하나 추가 ~L658, 질의 필터 ~L840)
- Test: 각 기존 spec 에 케이스

**Interfaces:**
- Produces: `isAddonOnlyProduct(product: { metadata?: unknown }): boolean` (membership-filter.ts, `=== true || === 'true'`). 검색 문서 `is_addon_only: boolean`.

- [ ] **Step 1: 실패 테스트**
  - membership-filter: `drops addon-only products from a list payload` / `keeps them when the request names id or handle` / `keeps a single product payload`
  - search consumer: `indexes is_addon_only`; index service: `query always excludes is_addon_only true` (멤버 포함 질의여도)
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현. 미들웨어는 `req.query.id`·`req.query.handle` 이 있으면 거르지 않는다. SQL 은 `(p.metadata->>'isAddonOnly') IS DISTINCT FROM 'true'`. 사후 필터라 페이지 개수가 모자랄 수 있음: `// ponytail: 사후 필터라 한 페이지가 덜 찰 수 있다. 거슬리면 Medusa 질의 단계로 내린다` 한 줄.
- [ ] **Step 4:** PASS (`apps/medusa` 단위 스펙은 `cd apps/medusa && npx jest <file> --maxWorkers=2`)
- [ ] **Step 5:** 커밋 `[medusa·search] 추가 상품 전용 상품을 목록·카테고리·검색에서 뺀다`

### Task 5: 주문 줄 묶음 키를 core 까지

**Files:**
- Modify: `packages/event-contracts/streams/orders.stream.ts` (~L40 인터페이스, ~L349 zod)
- Modify: `apps/channel-adapter/src/services/order-collection/medusa-order.source.ts` (`buildLine` ~L124)
- Modify: `apps/core/src/modules/sales-order/services/sales-orders.service.ts` (~L393 values)
- Test: `medusa-order.source` spec, sales-orders service spec

**Interfaces:**
- Consumes: Task 1 컬럼.
- Produces: 계약 `addonGroupKey?: string`, `addonOfKey?: string` (`z.string().uuid().optional()`). `buildLine` 은 `this.uuidMetadata(item.metadata?.addon_group)` / `addon_of` 로 읽는다(uuid 아니면 버림).

- [ ] **Step 1: 실패 테스트** `buildLine maps addon_group and addon_of to addonGroupKey/addonOfKey` / `drops non-uuid values`; sales-orders: `persists addon keys on lines`
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS, `npm run type-check` 0
- [ ] **Step 5:** 커밋 `[channel-adapter·core] 주문 줄에 선택 옵션 묶음 키를 남긴다`

### Task 6: 어드민 상품 상세

**Files:**
- Create: `apps/admin-web/src/features/mall/products-detail/components/addons/index.tsx`
- Modify: `apps/admin-web/src/features/mall/products-detail/template/index.tsx` (`ProductDetailVariants` 다음)
- Modify: `apps/admin-web/src/features/mall/products-detail/components/general/index.tsx` (편집 폼 해외직구 Switch 다음 ~L476, 읽기 표 ~L618)
- Modify: `apps/admin-web/src/lib/api/domains/products/` (addons client, `pricing.client.ts` 형식), `lib/services/products/queries.ts`, `mutations.ts`, `lib/types/dto/products` (`ProductAddonView`, 마스터 `isAddonOnly`)
- Reuse: `apps/admin-web/src/features/order/input/add-window/product-picker.tsx` (`multi`, `onPick(picks: AddItemPick[])`) — `AddItemPick` 에 masterId 가 없으면 picker 가 넘기는 값에 `masterId` 를 더한다(주문입력 호출부는 무시).

**Interfaces:**
- Consumes: Task 2 GET/PUT, 응답 `ProductAddonView`, 마스터 `isAddonOnly`.
- Produces: `useVersionAddons(masterId, versionId)`, `useSaveVersionAddons()` with `useSaveVersionAddons.permission = 'catalog.product.write'`.

- [ ] **Step 1:** 클라이언트·훅·타입 추가.
- [ ] **Step 2:** 섹션 구현: 초안일 때만 편집(다른 섹션의 초안 판정 재사용), 줄 = 끌기 손잡이 / 상품명·옵션 / 표시명 input(placeholder 는 상품명) / 판매가 / 판매 가능 수량 / 삭제. [+ 추가 상품 연결] → ProductPicker(multi). 저장 버튼, 400 메시지는 토스트로 그대로. 드래그는 같은 앱에 이미 쓰는 정렬 방식을 grep 해서 재사용.
- [ ] **Step 3:** general 폼에 "추가 상품 전용" Switch (설명: "켜면 상품 목록·검색에서 숨기고, 다른 상품의 선택 옵션으로만 팝니다.").
- [ ] **Step 4:** `npm run test:admin-web -- --maxWorkers=2` 의 게이트(mutation-guard, screen-access) PASS, admin-web 타입 체크 0.
- [ ] **Step 5:** 로컬 admin 빌드 모드로 띄워 초안 상품에 연결 → 저장 → 새로고침 후 유지 확인(사용자 크롬 기존 탭 사용).
- [ ] **Step 6:** 커밋 `[admin-web] 상품 상세: 선택 옵션(추가 상품) 연결과 추가 상품 전용 스위치`

### Task 7: 쇼핑몰 묶음 순수 함수

**Files:**
- Create: `web/almondyoung-storefront/src/lib/utils/addon-lines.ts`
- Test: `web/almondyoung-storefront/src/lib/utils/addon-lines.test.ts`

**Interfaces:**
- Produces:
  - `type AddonLink = { masterId: string; variantId: string; label: string | null; sortOrder: number }`
  - `readAddonLinks(metadata: unknown): AddonLink[]` — 형식이 틀린 항목은 버린다, sortOrder 정렬
  - `type AddonChoice = { variantId: string; label: string; variant: HttpTypes.StoreProductVariant; soldOut: boolean }` (variantId 는 Medusa variant id)
  - `resolveAddonChoices(links: AddonLink[], products: HttpTypes.StoreProduct[]): AddonChoice[]` — products 를 handle 로, variant 를 `metadata.pimVariantId` 로 찾고 못 찾으면 뺀다. label 이 null 이면 `상품명 / 옵션제목`. soldOut 은 기존 `cart-availability` 의 품절 판정 함수를 재사용.
  - `buildCartLines(mains: {variantId: string; quantity: number}[], addons: {variantId: string; quantity: number}[], baseMetadata: Record<string, unknown> | undefined, newKey: () => string): {variantId: string; quantity: number; metadata?: Record<string, unknown>}[]` — addons 가 비면 기존 그대로(main 에 baseMetadata), 아니면 main 에 `{...baseMetadata, addon_group: key}`, addon 에 `{addon_of: key}`.
  - `groupAddonLines<T extends { id: string; metadata?: Record<string, unknown> | null }>(lines: T[]): { line: T; addons: T[] }[]` — 원래 순서 유지, 선택 옵션은 같은 키 마지막 본품 아래, 본품이 없으면 일반 줄.
  - `linesRemovedWith<T …>(lines: T[], removedIds: string[]): string[]` — removedIds + 본품이 하나도 안 남는 묶음의 선택 옵션 id.
  - `addonIdsOf<T …>(lines: T[], mainId: string): string[]` — 반품 자동 체크용.

- [ ] **Step 1: 실패 테스트** (각 함수당 핵심 케이스, Review Focus 1·3 포함):
  - `resolveAddonChoices drops links whose product or variant is missing`
  - `buildCartLines leaves lines untouched when no addon is chosen`
  - `buildCartLines tags mains with addon_group and addons with addon_of using one key`
  - `groupAddonLines puts addons under the last main of their group`
  - `linesRemovedWith keeps addons while another main of the group remains`
  - `linesRemovedWith removes addons when the last main goes`
- [ ] **Step 2:** `cd web/almondyoung-storefront && npx vitest run src/lib/utils/addon-lines.test.ts --maxWorkers=2` → FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `[storefront] 선택 옵션 묶음 계산 함수`

### Task 8: 쇼핑몰 상품 상세 PC·모바일

**Files:**
- Create: `web/almondyoung-storefront/src/domains/products/product-details/components/product-actions/addon-select.tsx`
- Modify: `.../product-actions/index.tsx` (`OptionSelect` 아래 ~L686, `handleAddToCart` ~L584, `handleBuyNow` ~L644, 선택 목록 ~L704)
- Modify: `.../product-actions/mobile-actions.tsx` (`OptionSelect` 아래 ~L271, 선택 목록 ~L314)
- Modify: `.../product-actions/selected-item-row.tsx` ("선택 옵션" 표시)
- Modify: `.../templates/product-actions-wrappers/product-actions-wrapper/index.tsx` (연결 상품 조회: `listProducts({ queryParams: { handle: links.map(l => l.masterId) } })`, 결과를 `resolveAddonChoices` 로 넘김)
- Modify: `src/i18n/messages/{ko,en,ja}/productDetail.json`

**Interfaces:**
- Consumes: Task 7 전부.
- Produces: `ProductActions` prop `addonChoices: AddonChoice[]`. 선택 옵션 상태는 `selectedItems` 와 분리된 `selectedAddons: SelectedItem[]` (가격은 variant 의 calculated_price, 본품 수량할인 적용 안 함).

- [ ] **Step 1:** wrapper 에서 연결 상품 조회 → `addonChoices` 전달. 링크가 없으면 조회하지 않는다.
- [ ] **Step 2:** `AddonSelect`: 제목 "선택 옵션", 체크박스 줄(표시명 + 가격), soldOut 이면 "품절"·disabled. choices 가 비면 렌더하지 않는다.
- [ ] **Step 3:** 선택 목록에 선택 옵션 줄(별도 수량, X), 총액에 합산.
- [ ] **Step 4:** 담기·바로구매가 `buildCartLines(selectedItems, selectedAddons, lineMetadata, () => crypto.randomUUID())` 결과를 순서대로 담는다(본품 먼저). 본품이 없으면 두 버튼 disabled(기존 조건 유지).
- [ ] **Step 5:** 모바일 시트 같은 구성.
- [ ] **Step 6:** `npx tsc --noEmit -p web/almondyoung-storefront` 0, 로컬에서 연결된 상품 상세로 PC·모바일(창 폭 줄여) 담기 → 장바구니 줄 metadata 확인.
- [ ] **Step 7:** 커밋 `[storefront] 상품 상세: 선택 옵션 고르고 함께 담기`

### Task 9: 쇼핑몰 장바구니 묶음 보기·묶음 삭제

**Files:**
- Modify: `web/almondyoung-storefront/src/domains/cart/templates/items.tsx` (모바일 ~L113, 데스크톱 ~L154)
- Modify: `web/almondyoung-storefront/src/domains/cart/components/item/index.tsx` (`deleteLineItem` ~L179, 수량 0 경로)
- Modify: cart i18n 세 파일

**Interfaces:**
- Consumes: `groupAddonLines`, `linesRemovedWith`, 기존 `deleteLineItems(ids)`.

- [ ] **Step 1:** items 를 `groupAddonLines` 로 그려 선택 옵션 줄을 본품 아래 들여서 "선택 옵션" 표시와 함께.
- [ ] **Step 2:** 본품 삭제(X·선택 삭제·수량 0)는 `linesRemovedWith(cart.items, [id])` 결과를 `deleteLineItems` 한 번으로. 선택 옵션 X 는 그 줄만. 이 판정을 Task 7 테스트에 `quantity zero on the last main removes its addons` 로 한 줄 더한다(Review Focus 2).
- [ ] **Step 3:** 로컬 장바구니에서 시안 5 흐름 확인(첫 본품 삭제 시 딸린 줄 빠짐).
- [ ] **Step 4:** 커밋 `[storefront] 장바구니: 선택 옵션을 본품 아래 붙이고 본품과 함께 지운다`

### Task 10: 구매함·반품·리뷰 버튼

**Files:**
- Modify: `web/almondyoung-storefront/src/domains/order/list/order-list.tsx` (`mapOrderSummaryItems` ~L178)
- Modify: `web/almondyoung-storefront/src/components/orders/order-card/order-summary-items.ts`, `order-summary-card.tsx`, `order-card.tsx` (묶음 보기, 모바일 ⋯ 버튼을 상태 줄 오른쪽 끝, 버튼 줄은 주요 버튼 둘, 선택 옵션 줄엔 리뷰 버튼 없음)
- Modify: `web/almondyoung-storefront/src/domains/order/return-request/return-request-form.ts` (`toggleLine` ~L62) + 그 spec
- Modify: 관련 i18n 세 파일

**Interfaces:**
- Consumes: `groupAddonLines`, `addonIdsOf`.

- [ ] **Step 1: 실패 테스트** return-request-form: `checking a main also checks its addons` / `unchecking an addon alone keeps the main checked` / `an addon can be returned alone`
- [ ] **Step 2:** FAIL → 구현 → PASS
- [ ] **Step 3:** 구매함 카드 묶음 보기·⋯ 버튼 이동·리뷰 버튼 숨김. 시안 6 과 비교(로컬, 모바일 폭).
- [ ] **Step 4:** 커밋 `[storefront] 구매함·반품: 선택 옵션을 본품과 묶어 보이고 함께 체크한다`

### Task 11: 엑셀 대량 업로드

**Files:**
- Create: `apps/core/src/modules/catalog/operations/bulk-session/services/bulk-addons.ts` + `bulk-addons.spec.ts` (`bulk-quantity-discount.ts` 와 같은 모양)
- Modify: `form-export.sheets.ts` (`SHEET_NAMES.addons: '선택옵션'`, `ADDON_COLUMNS`, 상품 시트 `추가상품전용`, `ALL_COLUMN_SETS`), `bulk-session.types.ts` (`PresentColumns.addons`, 시트 union), `bulk-upload.parser.ts`, `bulk-upload.assembler.ts` (`attach('선택옵션', …)`), `bulk-session.validator.ts`, `bulk-session.fields.ts` (`ADDONS_FIELD = 'addons'`, 라벨 "선택 옵션"), `bulk-draft.applier.ts`, `form-export.snapshot.reader.ts` (미리 채움), `form-export.columns-doc.ts`, `bulk-session.reader.ts` (표시)

**Interfaces:**
- Consumes: `ProductAddonManager.assertValid`, `replaceForDraft` (Task 2).
- Produces (bulk-addons.ts):
  - `readAddonRows(rows, ctx): { links: { masterRef: string; combination: string | null; label: string | null; sortOrder: number }[] } | { clear: true } | { errors: string[] }` — `연결상품` 이 "없음" 인 행 하나면 `{ clear: true }`, "없음" 과 다른 행이 섞이면 에러.
  - `canonicalAddons(rows): string`, `parseCanonicalAddons(canonical: string)`, `formatAddons(canonical)`, `addonPrefillRows(addons, resolveRef)`.

- [ ] **Step 1: 실패 테스트** bulk-addons.spec:
  - `parses rows into links ordered by 정렬`
  - `a single 없음 row clears links`
  - `없음 mixed with links is an error with row numbers`
  - `unknown 연결상품 or 연결조합 is an error with row numbers`
  - `canonical form is stable regardless of row order`
  - 기존 `bulk-session.fields.spec`: `addons field is compared only when the sheet is present`
  - 기존 `bulk-draft.applier.spec`: `applies addons and isAddonOnly to the draft` / `untouched when the product has no rows`
- [ ] **Step 2:** FAIL
- [ ] **Step 3:** 구현. `연결상품` 은 같은 파일의 상품키를 먼저, 없으면 등록된 상품코드로 찾는다. `연결조합` 해석은 조합 시트 표기 해석(`bulk-session.combos.ts`)을 재사용. 적용 시 `assertValid` 실패는 그 상품 행 에러로 보고.
- [ ] **Step 4:** PASS, `npx jest apps/core/src/modules/catalog/operations/bulk-session --maxWorkers=2` 전체 PASS, `npm run type-check` 0
- [ ] **Step 5:** 커밋 `[core] 엑셀 대량 업로드: 선택옵션 시트와 추가상품전용 열`

### Task 12: 마무리 검증

- [ ] `npm run type-check` 0, `npx jest --maxWorkers=4` 실패 0 (워크트리 + 기호 함정 확인), storefront `npm test -- --maxWorkers=2`, admin-web 테스트.
- [ ] 로컬 E2E: 어드민에서 연결·게시 → 쇼핑몰 상세 → 담기 → 주문 → core `sales_order_lines` 에 키 두 칸이 채워졌는지 조회.
- [ ] PR 본문에 배포 순서(core 마이그 → Core → channel-adapter·search·Medusa → 어드민·스토어프론트)를 적는다.
