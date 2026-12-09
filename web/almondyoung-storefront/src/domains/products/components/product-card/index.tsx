"use client"

import LocalizedClientLink from "@/components/shared/localized-client-link"
import { ProductQuickActions } from "domains/products/components/product-quick-actions"
import { getProductPrice } from "@/lib/utils/get-product-price"
import { isDigitalProduct } from "@/lib/api/medusa/shipping-method-policy"
import { fetchRatingSummaryBatched } from "@/lib/api/ugc/rating-summary-batch"
import { HttpTypes } from "@medusajs/types"
import { Camera, Lock, Star } from "lucide-react"
import { useTranslations } from "next-intl"
import React, { useEffect, useMemo, useState } from "react"
import ProductPrice from "./price"
import { useVariantTimeSale } from "@/components/providers/time-sale-provider"
import Thumbnail, { listPhotoUrls } from "../thumbnail"
import { Quantity } from "./quantity"
import { TimeSaleBadge } from "./time-sale-badge"
import QuantityDiscountBadge from "./quantity-discount-badge"
import { calculateStockStatus } from "./quantity/stock-status"
import { SoldOutOverlay } from "@/components/products/sold-out-overlay"
import { pickDiscontinuing } from "@/domains/products/product-details/components/product-actions/discontinuing"
import { OverseasBadge } from "@/components/shared/badges/overseas-badge"
import {
  getIsOverseas,
  getRequiresMembershipToPurchase,
} from "@/lib/utils/product-card"

type RatingSummary = {
  averageRating: number
  totalCount: number
}

const toFiniteNumber = (value: unknown) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0
  if (typeof value === "string") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

const getMetadataRatingSummary = (
  metadata: HttpTypes.StoreProduct["metadata"]
): RatingSummary => ({
  averageRating: toFiniteNumber(
    metadata?.averageRating ?? metadata?.rating ?? metadata?.reviewRating
  ),
  totalCount: toFiniteNumber(
    metadata?.reviewCount ?? metadata?.totalCount ?? metadata?.reviewTotalCount
  ),
})

// 카드마다 호출하지만 같은 tick 의 요청은 한 번으로 합쳐진다
const fetchRatingSummary = fetchRatingSummaryBatched

function ProductCardRating({
  rating,
  reviewCount,
}: {
  rating: number
  reviewCount: number
}) {
  if (reviewCount <= 0) return <div className="mt-1 h-3.5" aria-hidden />

  const clampedRating = Math.max(0, Math.min(5, rating))
  const roundedRating = Math.round(clampedRating * 2) / 2

  return (
    <div
      className="mt-1 flex items-center gap-0.5"
      aria-label={`평점 ${clampedRating.toFixed(1)}점, 리뷰 ${reviewCount.toLocaleString()}개`}
    >
      {Array.from({ length: 5 }).map((_, index) => {
        const fillPercent = Math.max(
          0,
          Math.min(100, (roundedRating - index) * 100)
        )

        return (
          <span key={index} className="relative h-3 w-3">
            <Star
              className="absolute h-3 w-3 fill-gray-200 text-gray-200"
              aria-hidden="true"
            />
            {fillPercent > 0 && (
              <span
                className="absolute block h-3 overflow-hidden"
                style={{ width: `${fillPercent}%` }}
                aria-hidden="true"
              >
                <Star className="fill-primary text-primary h-3 w-3" />
              </span>
            )}
          </span>
        )
      })}
      <span className="ml-[3px] text-[10px] leading-none font-medium tracking-[-0.1px] text-gray-30">
        ({reviewCount.toLocaleString()})
      </span>
    </div>
  )
}

export default function ProductCard({
  product,
  isMembership,
  isMembershipOnly,
  overlay,
  countryCode = "kr",
  isWishlisted = false,
  onClick,
  onQuickAction,
  enablePhotoSwipe = true,
  priority,
}: {
  product: HttpTypes.StoreProduct
  isMembership: boolean
  isMembershipOnly: boolean
  overlay?: React.ReactNode
  countryCode?: string
  isWishlisted?: boolean
  onClick?: () => void
  /** 찜을 켤 때·장바구니에 담았을 때 */
  onQuickAction?: (kind: "wish" | "cart") => void
  /** 가로로 넘기는 줄 안에서는 사진 넘기기가 줄 넘기기와 겹쳐 끈다 */
  enablePhotoSwipe?: boolean
  /** 첫 화면에 보이는 카드. 썸네일을 lazy 없이 먼저 받는다 */
  priority?: boolean
}) {
  const { cheapestPrice, cheapestVariant } = getProductPrice({
    product,
  })
  // 카드에 보이는 가격을 만든 세일. 상품이 세일에 들어 있어도 멤버십가가 더 싸 그쪽이 보이면 null 이다.
  const { timeSale, membershipOnly: isMembershipOnlySale } = useVariantTimeSale(
    cheapestVariant,
    isMembership
  )
  const isTimeSale = timeSale !== null
  const tCard = useTranslations("productCard")
  const isDigital = isDigitalProduct(product)
  const photoCount = listPhotoUrls(product.thumbnail, product.images).length
  const showPhotoCount = photoCount > 1 && enablePhotoSwipe

  const isSingleOption = (product.variants?.length ?? 0) <= 1
  const isSoldOut = useMemo(
    () => calculateStockStatus(product).kind === "soldOut",
    [product]
  )
  const discontinuing = useMemo(
    () => pickDiscontinuing(product.variants),
    [product.variants]
  )
  const membersOnlyPurchase =
    !isMembership && getRequiresMembershipToPurchase(product)
  const productReviewId =
    typeof product.metadata?.pimMasterId === "string"
      ? product.metadata.pimMasterId
      : product.handle
  const metadataSummary = useMemo(
    () => getMetadataRatingSummary(product.metadata),
    [product.metadata]
  )
  const [ratingSummary, setRatingSummary] =
    useState<RatingSummary>(metadataSummary)

  useEffect(() => {
    setRatingSummary(metadataSummary)

    if (!productReviewId) return

    let ignore = false

    fetchRatingSummary(productReviewId).then((summary) => {
      if (!ignore) setRatingSummary(summary)
    })

    return () => {
      ignore = true
    }
  }, [metadataSummary, productReviewId])

  return (
    <LocalizedClientLink
      href={`/products/${product.handle}`}
      className="group cursor-pointer"
      onClick={onClick}
    >
      <div>
        <div className="relative">
          <Thumbnail
            thumbnail={product.thumbnail}
            images={product.images}
            size="full"
            enableSwipe={enablePhotoSwipe}
            priority={priority}
            overlay={
              <>
                {overlay}
                {isSoldOut && (
                  <SoldOutOverlay
                    variants={product.variants}
                    className="rounded-large"
                  />
                )}
              </>
            }
          />

          {/* 우측 위 뱃지들은 한 줄에 쌓는다 — 따로 두면 같은 좌표에서 서로를 덮는다 */}
          {(membersOnlyPurchase || showPhotoCount) && (
            <div className="absolute top-2 right-2 z-10 flex flex-col items-end gap-1">
              {membersOnlyPurchase && (
                <span className="inline-flex items-center gap-1 rounded bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white">
                  <Lock className="size-3" />
                  {tCard("membersOnly")}
                </span>
              )}

              {/* 호버하면 찜·장바구니가 뜨고 점 인디케이터가 장수를 대신 알린다 */}
              {showPhotoCount && (
                <span className="bg-foreground/75 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-white transition-opacity md:group-hover:opacity-0">
                  <Camera className="h-3 w-3" />
                  {photoCount}
                </span>
              )}
            </div>
          )}

          {/* 좌측 위도 한 줄에 쌓는다. 우측 위는 멤버십·사진 장수, 우측 아래는 찜·장바구니가 쓴다 */}
          {(timeSale?.endsAt || isDigital || discontinuing) && (
            <div className="absolute top-2 left-2 z-10 flex flex-col items-start gap-1">
              {timeSale?.endsAt && (
                <TimeSaleBadge
                  endsAt={timeSale.endsAt}
                  membershipOnly={isMembershipOnlySale}
                />
              )}
              {isDigital && (
                <span className="bg-primary/90 rounded px-2 py-0.5 text-[11px] font-medium text-white">
                  {tCard("digitalBadge")}
                </span>
              )}
              {discontinuing && (
                <span className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">
                  {tCard(
                    discontinuing === "all"
                      ? "discontinuingBadge"
                      : "partialDiscontinuingBadge"
                  )}
                </span>
              )}
            </div>
          )}

          {/* 장바구니 담기 및 위시리스트 버튼  */}
          <ProductQuickActions
            productId={product.id ?? ""}
            productHandle={product.handle ?? ""}
            productTitle={product.title ?? ""}
            productImage={product.thumbnail ?? undefined}
            variantId={product.variants?.[0]?.id}
            productPrice={cheapestPrice?.calculated_price_number ?? 0}
            productCurrency={cheapestPrice?.currency_code}
            isSingleOption={isSingleOption}
            countryCode={countryCode}
            isWishlisted={isWishlisted}
            membersOnlyPurchase={membersOnlyPurchase}
            onWishlistChange={
              onQuickAction ? (on) => on && onQuickAction("wish") : undefined
            }
            onAddedToCart={
              onQuickAction ? () => onQuickAction("cart") : undefined
            }
            printMasterId={
              typeof product.metadata?.pimMasterId === "string"
                ? product.metadata.pimMasterId
                : undefined
            }
          />
        </div>

        <div
          className={`mt-4 min-h-20 ${isTimeSale ? "flex flex-col gap-2" : ""}`}
        >
          <h3 className="text-foreground line-clamp-1 text-[14px] leading-tight">
            {getIsOverseas(product) && <OverseasBadge />}
            {product.title}
          </h3>
          {!isTimeSale && (
            <ProductCardRating
              rating={ratingSummary.averageRating}
              reviewCount={ratingSummary.totalCount}
            />
          )}

          <div className={`flex flex-col ${isTimeSale ? "gap-2" : "gap-3"}`}>
            {cheapestPrice && (
              <ProductPrice
                price={cheapestPrice}
                membershipPrice={
                  cheapestVariant?.metadata?.membershipPrice as number
                }
                isMembership={isMembership}
                isMembershipOnly={isMembershipOnly}
                isTimeSale={isTimeSale}
                isMembershipOnlySale={isMembershipOnlySale}
              />
            )}

            <QuantityDiscountBadge product={product} isMembership={isMembership} />

            {!isSoldOut && <Quantity product={product} />}

            {isTimeSale && (
              <ProductCardRating
                rating={ratingSummary.averageRating}
                reviewCount={ratingSummary.totalCount}
              />
            )}
          </div>
        </div>
      </div>
    </LocalizedClientLink>
  )
}
