# 선택 옵션 표시 개선 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 쇼핑몰 상품 상세의 선택 옵션을 사진·가격·멤버십 표시가 있는 줄로 바꾸고, 어드민 연결 화면에 사진·상품 종류 표시와 함께 주문 기반 추천을 더한다.

**Architecture:** core 는 선택 옵션 조회 응답에 대표 이미지와 추가 상품 전용 여부를 싣고, 추천 조회 API 를 새로 둔다(주문 줄과 상품 버전을 함께 읽는 교차 BC 조회). 어드민은 공용 상품 고르기 창에 선택적 추천 목록을 받는 prop 을 더한다. 스토어프론트는 `AddonChoice` 에 사진·링크·가격·멤버십 정보를 싣고 `AddonSelect` 를 새 모양으로 다시 그린다.

**Tech Stack:** NestJS + Drizzle(core), Next.js + TanStack Query(admin-web), Next.js + next-intl + vitest(storefront)

**Spec:** 확정 시안 https://claude.ai/artifact/9PVpm7QAsfD4CVMLBh8HxT 의 "개선안"·"개선안 (모바일 폭)"·"어드민: 선택 옵션 연결" 아트보드. 이 계획의 Global Constraints 가 시안의 결정을 글로 옮긴 것이다.

## Global Constraints

- 브랜치 `feat/addon-display`(워크트리 `.claude/worktrees/feat+addon-display`). 태스크마다 커밋, push 는 지시 후.
- 커밋·PR 에 Claude 공동저자 줄을 넣지 않는다. 주석에 이슈 번호를 달지 않는다. 설명 주석은 쓰지 않는다(번역·로직 흐름 한 줄만 예외). 화면·문서 문구에 «» 「」 『』 를 쓰지 않는다.
- 논리 단위 사이 빈 줄, `return` 앞 빈 줄, 한 줄 for-if 금지.
- jest·vitest 는 `--maxWorkers=2`, 바뀐 파일 스펙만 돌린다.
- 쇼핑몰 문구(ko): 머리 "선택 옵션", 보조 "추가로 구매를 원하시면 선택하세요."(모바일 폭에서 숨김), 품절 "품절", 멤버십가 라벨 "멤버십할인가", 가격 비공개 "멤버십 회원 공개", 구매 제한 라벨 "멤버십 전용", 더 보기 "선택 옵션 {count}개 더 보기", 사진 링크 aria-label "{name} 상세 새 탭에서 보기". en/ja 파일에도 같은 키를 넣는다.
- 쇼핑몰 색: 멤버십 라벨과 배지는 기존 `ProductMembershipBadge`(글자 `#e08f00`), 멤버십 가격 글자는 `text-purple-deep`(`#ffa500`). 새 색을 만들지 않는다.
- 쇼핑몰 동작: 체크박스·이름·가격을 누르면 체크만 된다. 사진을 누르면 `target="_blank" rel="noopener noreferrer"` 로 그 상품 상세가 열린다. 추가 상품 전용(`metadata.isAddonOnly === true` 또는 `'true'`)은 사진이 링크가 아니다. 품절·멤버십 전용(비회원)은 체크 불가, 글자 회색. 품절은 사진 아래쪽 띠로만 표시하고 줄 오른쪽 라벨은 없다. 처음 5줄만 보이고 나머지는 더 보기 버튼으로 연다. 머리를 누르면 상자가 접힌다(기본 펼침).
- 멤버십 줄은 비회원에게만 보인다(회원은 판매가가 이미 멤버십가다). 세 경우: 가격 공개 상품에서 멤버십가가 판매가보다 쌀 때 "멤버십할인가 {가격}원", 가격 비공개 상품(`getIsMembershipOnly`) "멤버십할인가 멤버십 회원 공개", 구매 제한 상품(`getRequiresMembershipToPurchase`) "멤버십 전용"(가격 없이). 할인율·절약 문구는 넣지 않는다.
- 어드민 추천: 검색어가 비어 있을 때만, 최대 10개, 0개면 추천 영역 자체를 숨긴다. 순서는 함께 주문된 주문 수 내림차순, 모자라면 같은 주 카테고리 상품으로 채운다. 연결은 자동이 아니고 운영자가 고른다. 영역 안내 "추천 · {본품명}과 함께 주문된 적이 많은 순서입니다. 검색하면 전체 상품에서 찾습니다.", 이유 표시 "함께 주문 {n}건" / "같은 카테고리".
- 어드민 선택 옵션 줄: 사진 칸, 상품 종류 표시 "일반 상품" / "추가 상품 전용". core 에 정가(취소 전 가격) 칸이 없으므로 어드민에는 취소선을 넣지 않는다.
- 새 HTTP 라우트는 `@RequirePermission('catalog.product.read')`.

## Review Focus

1. 연결된 상품이 Medusa 에서 사진이 없을 때(`thumbnail` null) 쇼핑몰 줄이 깨지지 않고 빈 회색 칸을 보인다 — Task 4 테스트.
2. 선택 옵션이 정확히 5개면 더 보기 버튼이 없고, 6개면 "1개 더 보기"가 나온다 — Task 5 테스트.
3. 멤버십가가 판매가와 같거나 비쌀 때(타임세일 등) 멤버십 줄을 숨긴다 — Task 4 테스트.
4. 추천 대상 본품이 주문 이력이 없고 카테고리도 없으면 빈 배열(500 아님) — Task 2 테스트.
5. 추천에 본품 자신의 품목, 삭제된 상품, 활성 버전이 없는 상품이 끼지 않는다 — Task 2 테스트.

---

### Task 1: core 선택 옵션 조회에 대표 이미지·추가 상품 전용 여부

**Files:**
- Modify: `apps/core/src/modules/catalog/core/addons/product-addon.dto.ts`
- Modify: `apps/core/src/modules/catalog/core/addons/product-addon.reader.ts` (`toViews`)
- Test: `apps/core/src/modules/catalog/core/addons/product-addon.reader.integration.spec.ts` (DB 가드 스펙), 필요하면 `product-addon.reader.spec.ts`

**Interfaces:**
- Produces: `ProductAddonViewDto` 에 `thumbnail: string | null`(활성 버전 `product_images.is_primary = true` 행의 `fileId`), `isAddonOnly: boolean`(활성 버전 `is_addon_only`). 연결 대상의 활성 버전 행이 없으면 `thumbnail: null`, `isAddonOnly: false`.

- [ ] **Step 1:** 통합 스펙에 케이스 추가: 대표 이미지가 있는 연결 상품은 `thumbnail` 이 그 `fileId`, 없는 상품은 `null`; `is_addon_only = true` 인 상품은 `isAddonOnly: true`.
- [ ] **Step 2:** 실행해 실패 확인 `REQUIRE_CORE_DB=1 npx jest product-addon.reader.integration --maxWorkers=2`(로컬 DB 가 없으면 단위 스펙 쪽에 같은 단언을 두고 그걸로 확인).
- [ ] **Step 3:** `toViews` 쿼리에 `productImages`(같은 versionId, isPrimary) left join 과 `productMasterVersions.isAddonOnly` 선택을 더하고 DTO 에 두 칸(`@ApiProperty`)을 넣는다.
- [ ] **Step 4:** 스펙 통과, `npm run type-check` 0.
- [ ] **Step 5:** 커밋 `[core] 선택 옵션 조회에 대표 이미지와 추가 상품 전용 여부를 싣는다`

### Task 2: core 선택 옵션 추천 API

**Files:**
- Create: `apps/core/src/modules/catalog/core/addons/product-addon-recommendation.reader.ts`
- Modify: `product-addon.dto.ts`, `product-addon.service.ts`, `product-addon.controller.ts`, addons 가 등록된 catalog 모듈 파일(reader provider 추가)
- Test: `apps/core/src/modules/catalog/core/addons/product-addon-recommendation.reader.integration.spec.ts`(`describeIfDb` 가드), 순수 정렬·채우기 함수는 `product-addon-recommendation.reader.spec.ts`

**Interfaces:**
- Consumes: Task 1 의 썸네일·추가 상품 전용 조회 방식(같은 join 을 재사용할 수 있으면 private 헬퍼로 뽑는다).
- Produces:
  - `GET /masters/:masterId/addon-recommendations` → `ProductAddonRecommendationDto[]`
  - `ProductAddonRecommendationDto { masterId: string; variantId: string; productName: string; optionText: string; price: number | null; thumbnail: string | null; isAddonOnly: boolean; reason: 'co_ordered' | 'same_category'; coOrderCount: number | null }`
  - `ProductAddonService.recommend(masterId: string, tx?): Promise<ProductAddonRecommendationDto[]>`
  - `export const ADDON_RECOMMENDATION_LIMIT = 10`, `export const CO_ORDER_LOOKBACK_DAYS = 180`
  - 순수 함수 `mergeRecommendations(coOrdered: Candidate[], sameCategory: Candidate[], limit: number): Candidate[]` — 함께 주문 먼저(주문 수 내림차순), 같은 variantId 는 한 번만, limit 에서 자른다.

- [ ] **Step 1:** 단위 스펙 `mergeRecommendations`: 함께 주문 3개 + 같은 카테고리 12개 → 10개, 앞 3개가 `co_ordered` 주문 수 내림차순; 같은 품목이 양쪽에 있으면 `co_ordered` 로 한 번; 둘 다 비면 `[]`.
- [ ] **Step 2:** 통합 스펙: 본품 A 와 같은 주문에 B 가 2번, C 가 1번 들어간 주문 → `[B(2), C(1), ...]`; A 자신의 품목·삭제된 상품·활성 버전 없는 상품 제외; 주문 이력도 카테고리도 없는 본품 → `[]`.
- [ ] **Step 3:** 두 스펙 실패 확인.
- [ ] **Step 4:** reader 구현. 이 reader 는 `sales_order_lines`(inventory 스키마)와 catalog 스키마를 함께 읽는 교차 BC 조회라 `DbService<MergedSchema>` 를 주입하고 `tx?: AnyTx` 를 받는다(`ProductSellableQuantityService` 와 같은 방식, CLAUDE.md 의 seam 규칙). 함께 주문: 본품 마스터의 품목이 든 주문(최근 `CO_ORDER_LOOKBACK_DAYS` 일, `sales_orders` 생성 시각 기준)의 다른 줄 `variant_id` 를 주문 수로 묶는다. 같은 카테고리: 본품 활성 버전의 주 카테고리(`product_master_categories.is_primary`)에 속한 다른 마스터의 활성 버전 품목. 두 쪽 모두 활성 버전·미삭제 마스터만, 상품명·옵션명·가격(`product_variant_price_cache.base_price`)·썸네일·추가 상품 전용을 채운다. 옵션명은 기존 `optionLabelsOf` 와 같은 규칙(이름 없으면 옵션값 표시명).
- [ ] **Step 5:** service `recommend`, controller 라우트(`@RequirePermission('catalog.product.read')`, `@ApiResponse` 타입), 모듈 등록.
- [ ] **Step 6:** 스펙 통과, `npm run type-check` 0, `npx jest route-classification --maxWorkers=2` 통과.
- [ ] **Step 7:** 커밋 `[core] 선택 옵션 추천: 함께 주문된 상품과 같은 카테고리 상품을 최대 10개 돌려준다`

### Task 3: 어드민 선택 옵션 화면 — 사진·상품 종류·추천

**Files:**
- Modify: `apps/admin-web/src/lib/types/dto/products.ts` (`ProductAddonView` 에 두 칸, `ProductAddonRecommendation` 타입)
- Modify: `apps/admin-web/src/lib/api/domains/products/versions.client.ts` (`getAddonRecommendations(masterId)`)
- Modify: `apps/admin-web/src/lib/services/products/query-keys.ts`, `queries.ts` (`useAddonRecommendations(masterId: string, enabled: boolean)`)
- Modify: `apps/admin-web/src/features/order/input/add-window/product-picker.tsx` (선택 prop `recommended`)
- Modify: `apps/admin-web/src/features/mall/products-detail/components/addons/index.tsx`
- Test: `apps/admin-web/src/features/order/input/add-window/product-picker.recommended.spec.tsx`(새), `addons` 의 기존 모델 스펙에 필요한 만큼

**Interfaces:**
- Consumes: Task 1·2 응답 모양.
- Produces: `ProductPicker` 의 새 선택 prop `recommended?: { heading: string; items: RecommendedPick[] }`, `type RecommendedPick = AddItemPick & { thumbnail: string | null; reason: string }`. 기존 호출처는 prop 을 안 넘기므로 동작이 그대로다.

- [ ] **Step 1:** 렌더 스펙: `recommended` 를 넘기고 검색어가 비어 있으면 heading 과 각 줄(사진, 이름·옵션, 이유, 가격, 선택 버튼)이 보이고 선택 버튼이 `choose(pick)` 과 같게 동작(multi 면 위 선택 표에 들어감); 검색어를 입력해 검색하면 추천 영역이 사라짐; `items` 가 빈 배열이면 영역이 없음; prop 이 없으면 기존과 같음.
- [ ] **Step 2:** 실패 확인 `npm run test:admin-web -- product-picker.recommended --maxWorkers=2`.
- [ ] **Step 3:** 피커에 추천 영역 구현(기존 `ProductThumbnailCell`·`LIST_TABLE`·`LIST_SMALL_PRIMARY` 스타일 재사용, 이미 고른 품목은 선택 버튼 대신 "선택됨").
- [ ] **Step 4:** 선택 옵션 섹션: 피커를 열 때 `useAddonRecommendations(masterId, picking)` 로 받아 이유 문구("함께 주문 {n}건" / "같은 카테고리")와 heading 을 만들어 넘긴다. 이미 연결된 품목은 목록에서 빼지 않는다(피커가 선택됨으로 보인다). 선택 옵션 줄에 사진 칸(`ProductThumbnailCell`)과 상품 종류 표시를 더한다. grid 열 정의를 사진 칸만큼 넓힌다.
- [ ] **Step 5:** 스펙 통과, 기존 `input-window.render.spec.tsx`·`upload.render.spec.tsx` 도 통과, `npm run type-check` 0, `npx jest screen-access.gate mutation-guard.gate --maxWorkers=2` 통과.
- [ ] **Step 6:** 커밋 `[admin-web] 상품 상세 선택 옵션: 사진과 상품 종류를 보이고 함께 주문된 상품을 추천한다`

### Task 4: 스토어프론트 선택 옵션 데이터 — 사진·링크·가격·멤버십

**Files:**
- Modify: `web/almondyoung-storefront/src/lib/utils/addon-lines.ts` (`AddonChoice`, `resolveAddonChoices`)
- Modify: `web/almondyoung-storefront/src/domains/products/product-details/templates/product-actions-wrappers/product-actions-wrapper/index.tsx` (countryCode 전달 — 이 컴포넌트가 받는 값에서 구할 수 없으면 `region` 의 첫 국가가 아니라 페이지가 쓰는 countryCode 를 prop 으로 받는다; 호출처를 따라가 정한다)
- Test: `web/almondyoung-storefront/src/lib/utils/addon-lines.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type AddonMembership =
    | { kind: "price"; price: number }
    | { kind: "hidden" }
    | { kind: "membersOnly" }
  export type AddonChoice = {
    variantId: string
    label: string
    variant: HttpTypes.StoreProductVariant
    soldOut: boolean
    membersOnly: boolean
    thumbnail: string | null
    href: string | null
    price: number | null
    originalPrice: number | null
    membership: AddonMembership | null
  }
  resolveAddonChoices(links, products, isMember: boolean, countryCode: string): AddonChoice[]
  ```
  `href` 는 추가 상품 전용이 아니면 `/${countryCode}/products/${product.handle}`, 맞으면 `null`. `price`·`originalPrice` 는 `getPricesForVariant(variant)` 의 `calculated_price_number`·`original_price_number`; `originalPrice` 는 `price` 보다 클 때만 값, 아니면 `null`. `membership` 은 `isMember` 면 항상 `null`; 아니면 구매 제한 → `membersOnly`, 가격 비공개 → `hidden`, `variant.metadata.membershipPrice` 가 양수이고 `price` 보다 작으면 → `price`, 그 밖은 `null`.

- [ ] **Step 1:** 테스트 추가: thumbnail 이 없으면 `null`; 추가 상품 전용이면 `href: null`, 아니면 `/kr/products/<handle>`; 원가가 판매가보다 클 때만 `originalPrice`; 회원이면 `membership: null`; 구매 제한 → `{kind:"membersOnly"}`; 가격 비공개 → `{kind:"hidden"}`; 멤버십가 9600 < 판매가 12800 → `{kind:"price", price:9600}`; 멤버십가 ≥ 판매가 → `null`.
- [ ] **Step 2:** 실패 확인 `cd web/almondyoung-storefront && npx vitest run src/lib/utils/addon-lines.test.ts --maxWorkers=2`.
- [ ] **Step 3:** 구현(`getIsMembershipOnly`, `getRequiresMembershipToPurchase`, `getPricesForVariant` 재사용), wrapper 가 countryCode 를 넘기게 고친다.
- [ ] **Step 4:** 테스트 통과, `cd web/almondyoung-storefront && npx tsc --noEmit` 0.
- [ ] **Step 5:** 커밋 `[storefront] 선택 옵션에 사진·상세 링크·정가·멤버십 정보를 싣는다`

### Task 5: 스토어프론트 선택 옵션 화면

**Files:**
- Modify: `web/almondyoung-storefront/src/domains/products/product-details/components/product-actions/addon-select.tsx`
- Modify: `web/almondyoung-storefront/src/i18n/messages/{ko,en,ja}/productDetail.json` (`addons` 아래 키: `subtitle`, `hiddenPrice`, `membershipPrice`, `showMore`, `viewDetail`; 기존 `title`·`soldOut`·`membersOnly` 재사용)
- Test: `web/almondyoung-storefront/src/domains/products/product-details/components/product-actions/addon-select.test.tsx`

**Interfaces:**
- Consumes: Task 4 의 `AddonChoice`. `AddonSelect` 의 props(`choices`, `selectedIds`, `onToggle`, `disabled`)는 바꾸지 않는다 — 호출처(`index.tsx`, `mobile-actions.tsx`) 수정 없음.

- [ ] **Step 1:** 테스트 갱신·추가: 머리 버튼(`aria-expanded`)을 누르면 목록이 접힘; 6개면 5줄 + "선택 옵션 1개 더 보기", 누르면 6줄; 5개면 더 보기 없음; `href` 가 있으면 사진이 새 탭 링크(`target="_blank"`, aria-label "{name} 상세 새 탭에서 보기"), `null` 이면 링크 없음; 품절 줄은 체크박스 disabled 이고 사진 위 "품절" 표시, 오른쪽 라벨 없음; `membership.kind` 별로 "멤버십할인가 9,600원" / "멤버십할인가 멤버십 회원 공개" / "멤버십 전용"; `originalPrice` 가 있으면 취소선 가격; 썸네일 `null` 이면 이미지 없이 빈 칸; 이름을 누르면 `onToggle(choice, true)`.
- [ ] **Step 2:** 실패 확인 `npx vitest run src/domains/products/product-details/components/product-actions/addon-select.test.tsx --maxWorkers=2`.
- [ ] **Step 3:** 구현. 구조는 시안 그대로: 테두리 상자, 머리(제목 + `hidden sm:inline` 보조 문구 + 꺾쇠), 줄 = 체크박스(`@/components/ui/checkbox`) · 사진 72px(모바일 60px, `rounded-[10px]`, 품절 띠 `bg-black/60 text-white text-[11px]`) · `<label>` 안에 이름, 가격(취소선 + 굵은 판매가), 멤버십 줄(`ProductMembershipBadge size="sm"` + `text-purple-deep font-bold` 가격). 비활성 줄은 `text-muted-foreground`. 사진 링크는 `next/link` 가 아니라 `<a>`(새 탭). 이미지는 저장소에서 상품 썸네일을 그리는 기존 방식(`next/image` 래퍼가 있으면 그것)을 따른다.
- [ ] **Step 4:** 테스트 통과, 같은 폴더의 `selected-item-row`·`index` 관련 테스트 통과, `npx tsc --noEmit` 0.
- [ ] **Step 5:** 로컬에서 상세 페이지를 PC·모바일 폭으로 열어 시안과 비교(서버 기동은 사용자에게 묻고). 못 띄우면 그 사실을 보고에 적는다.
- [ ] **Step 6:** 커밋 `[storefront] 상품 상세 선택 옵션: 사진·정가·멤버십할인가를 보이고 사진으로 상세를 새 탭에서 연다`
