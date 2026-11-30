import { ErrorBoundary } from "@/components/shared/error-boundary"
import { MainSectionSkeleton } from "@/components/skeletons/page-skeletons"
import { Suspense } from "react"
import { HeroBanner } from "../components/banner/hero-banner"
import { HomeQuickLinks } from "../components/quick-links"
import { HomeSection } from "../components/shared/home-section"
import { BrandShowcaseWrapper } from "./brand-showcase"
import { DailySuppliesWrapper } from "./daily-supplies"
import { MemberSavingsWrapper } from "./member-savings"
import { CategoryBestProductsWrapper } from "./best-categories"
import { OverseasShowcaseWrapper } from "./overseas-showcase"
import { ShopTradeWrapper } from "./shop-trade"
import { isTimeSaleVisible, TimeSaleWrapper } from "./time-sale"
import { TimeSaleSkeleton } from "./time-sale/skeleton"
import {
  InterestCategoriesSlot,
  isInterestBannerVisible,
} from "./interest-categories"
import {
  NEW_ARRIVALS_CATEGORY,
  SHOWCASE_CATEGORIES,
  ShowcaseCategoryWrapper,
} from "./showcase-categories"
// import { WelcomeDealWrapper } from "./welcome-deals" // 웰컴딜 보류로 홈 섹션 숨김

import { MembershipHallSection } from "@/domains/membership-hall/components/membership-hall-section"
import MembershipBanner from "../components/banner/membership-banner"

/*
 * ============================================================================
 * MEDUSA PROMOTION 연동 가이드 (향후 구현용)
 * ============================================================================
 *
 * 아래 섹션들은 Medusa의 Promotion 모듈과 연동하여 구현해야 합니다.
 * 현재는 주석 처리되어 있으며, 프로모션 시스템 구축 후 활성화하세요.
 *
 * ## 1. Medusa Promotion 기본 개념
 *
 * Medusa v2에서 Promotion은 다음과 같은 구조를 가집니다:
 * - Promotion: 할인 캠페인 (예: 웰컴딜, 타임세일)
 * - PromotionRule: 프로모션 적용 조건 (상품, 카테고리, 고객 등)
 * - Campaign: 여러 프로모션을 그룹화 (예: 신규 회원 캠페인)
 *
 * ## 2. 프로모션 타입별 구현 방법
 *
 * ### 웰컴딜 (WelcomeDealSection)
 * - Campaign: "welcome-deal"
 * - 조건: is_automatic=true, application_method.type="automatic"
 * - 대상: 신규 가입 회원
 * - API:
 *   ```typescript
 *   const { promotions } = await sdk.store.promotion.list({
 *     campaign_id: "welcome-deal-campaign-id",
 *     is_automatic: true
 *   })
 *   // 프로모션에 연결된 상품 ID 추출
 *   const productIds = promotions.flatMap(p =>
 *     p.rules?.filter(r => r.attribute === "items.product.id")
 *       .flatMap(r => r.values?.map(v => v.value))
 *   )
 *   const products = await getProductsByIds(productIds)
 *   ```
 *
 * ### 타임세일 (TimeSaleSection)
 * - Campaign: "time-sale"
 * - 조건: starts_at, ends_at 설정 (시간 제한)
 * - 구현:
 *   ```typescript
 *   const now = new Date()
 *   const { promotions } = await sdk.store.promotion.list({
 *     campaign_id: "time-sale-campaign-id",
 *     starts_at: { $lte: now },
 *     ends_at: { $gte: now }
 *   })
 *   ```
 *
 * ### 번들 할인 (BundleSection)
 * - type: "buyget" (Buy X Get Y)
 * - application_method.type: "automatic"
 * - 구현:
 *   ```typescript
 *   const { promotions } = await sdk.store.promotion.list({
 *     type: ["buyget"],
 *     is_automatic: true
 *   })
 *   ```
 *
 * ### 디지털 에셋 (DigitalAssetSection)
 * - 별도 카테고리로 관리 권장
 * - product.metadata.type = "digital" 로 필터링
 *
 * ## 3. 프로모션 Admin 설정 가이드
 *
 * Medusa Admin에서 프로모션 생성 시:
 * 1. Promotion > Create Promotion
 * 2. Code: 프로모션 식별자 (예: WELCOME100)
 * 3. Type: "standard" 또는 "buyget"
 * 4. Application Method:
 *    - Type: "automatic" (자동 적용) 또는 "code" (코드 입력)
 *    - Value: 할인 금액 또는 비율
 *    - Target Type: "order" (주문) 또는 "items" (상품)
 * 5. Rules: 적용 조건 설정
 *    - items.product.id: 특정 상품
 *    - items.product.category_id: 특정 카테고리
 *    - customer.groups.id: 특정 고객 그룹
 *
 * ## 4. 필요한 API 엔드포인트
 *
 * lib/api/medusa/promotions.ts 생성 필요:
 * ```typescript
 * export async function getActivePromotions(campaignId?: string) {
 *   const { promotions } = await sdk.store.promotion.list({
 *     campaign_id: campaignId,
 *     is_automatic: true,
 *     fields: "+rules,+rules.values"
 *   })
 *   return promotions
 * }
 *
 * export async function getPromotionProducts(promotionId: string) {
 *   const promotion = await sdk.store.promotion.retrieve(promotionId, {
 *     fields: "+rules,+rules.values"
 *   })
 *   const productIds = promotion.rules
 *     ?.filter(r => r.attribute === "items.product.id")
 *     .flatMap(r => r.values?.map(v => v.value) || [])
 *   return getProductsByIds(productIds || [])
 * }
 * ```
 *
 * ============================================================================
 */

interface HomeLogoutTemplateProps {
  countryCode: string
}

/*──────────────────
 * 비로그인 사용자용
 *─────────────────*/
export async function HomeLogoutTemplate({
  countryCode,
}: HomeLogoutTemplateProps) {
  const [bannerVisible, timeSaleVisible] = await Promise.all([
    isInterestBannerVisible(),
    isTimeSaleVisible(),
  ])

  return (
    <div className="w-full">
      {/* 메인 히어로 배너 */}
      <HeroBanner />

      <div className="xl:hidden">
        <HomeQuickLinks />
      </div>

      <ErrorBoundary fallback={null}>
        <Suspense fallback={timeSaleVisible ? <TimeSaleSkeleton /> : null}>
          <TimeSaleWrapper countryCode={countryCode} />
        </Suspense>
      </ErrorBoundary>

      {/* 관심 카테고리 슬롯 (선택 배너 또는 선택된 카테고리 베스트) */}
      <HomeSection
        background="muted"
        className={bannerVisible ? "py-9 lg:py-14" : "md:py-12 lg:py-16"}
      >
        <ErrorBoundary
          fallback={<div>관심 카테고리 섹션을 불러오지 못했어요.</div>}
        >
          <Suspense fallback={<MainSectionSkeleton />}>
            <InterestCategoriesSlot countryCode={countryCode} />
          </Suspense>
        </ErrorBoundary>
      </HomeSection>

      {/* 브랜드별 탐색 (브랜드관 카테고리 자식들) — 실패·빈 목록이면 섹션 띠까지 통째로 빠진다.
          HomeSection 을 컴포넌트 안에 둔 이유: 밖에 두면 브랜드 0개일 때 빈 보더 띠가 남는다. */}
      <ErrorBoundary fallback={null}>
        <Suspense
          fallback={
            <HomeSection className="lg:py-16">
              <MainSectionSkeleton />
            </HomeSection>
          }
        >
          <BrandShowcaseWrapper />
        </Suspense>
      </ErrorBoundary>

      <HomeSection>
        <ErrorBoundary fallback={null}>
          <Suspense fallback={<MainSectionSkeleton />}>
            <ShowcaseCategoryWrapper
              countryCode={countryCode}
              {...NEW_ARRIVALS_CATEGORY}
            />
          </Suspense>
        </ErrorBoundary>
      </HomeSection>

      {/* 카테고리별 제품 섹션  */}
      <HomeSection>
        <ErrorBoundary
          fallback={<div>카테고리별 제품 섹션을 불러오지 못했어요.</div>}
        >
          <Suspense fallback={<MainSectionSkeleton />}>
            <CategoryBestProductsWrapper countryCode={countryCode} />
          </Suspense>
        </ErrorBoundary>
      </HomeSection>

      {/* 해외 직구 — 판매량순 캐러셀 */}
      <ErrorBoundary fallback={null}>
        <Suspense
          fallback={
            <HomeSection background="muted">
              <MainSectionSkeleton />
            </HomeSection>
          }
        >
          <OverseasShowcaseWrapper countryCode={countryCode} />
        </Suspense>
      </ErrorBoundary>

      {/* 머신 회원가 — 멤버십가로 아끼는 돈이 큰 머신 4개 */}
      <ErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <MemberSavingsWrapper countryCode={countryCode} />
        </Suspense>
      </ErrorBoundary>

      {/* 아몬드템플릿 / 원데이 클래스 — 루트 카테고리 통째로 */}
      {SHOWCASE_CATEGORIES.map((c) => (
        <HomeSection key={c.handle} className="border-t-0">
          <ErrorBoundary fallback={null}>
            <Suspense fallback={<MainSectionSkeleton />}>
              <ShowcaseCategoryWrapper countryCode={countryCode} {...c} />
            </Suspense>
          </ErrorBoundary>
        </HomeSection>
      ))}

      {/* 매일 쓰는 샵 소모품 — 일회용품 판매량순 6개 */}
      <ErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <DailySuppliesWrapper countryCode={countryCode} />
        </Suspense>
      </ErrorBoundary>

      {/* 샵매매 — 최신 매물 캐러셀 */}
      <ErrorBoundary fallback={null}>
        <Suspense
          fallback={
            <HomeSection background="muted" className="border-t-0">
              <MainSectionSkeleton />
            </HomeSection>
          }
        >
          <ShopTradeWrapper />
        </Suspense>
      </ErrorBoundary>

      <ErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <MembershipHallSection
            countryCode={countryCode}
            banner={<MembershipBanner />}
          />
        </Suspense>
      </ErrorBoundary>

      {/* 웰컴 딜 섹션 - 웰컴딜 보류로 숨김 (재개 시 주석 해제) */}
      {/* <HomeSection>
        <ErrorBoundary fallback={<div>웰컴 딜 섹션을 불러오지 못했어요.</div>}>
          <Suspense fallback={<MainSectionSkeleton />}>
            <WelcomeDealWrapper countryCode={countryCode} />
          </Suspense>
        </ErrorBoundary>
      </HomeSection> */}
    </div>
  )
}
