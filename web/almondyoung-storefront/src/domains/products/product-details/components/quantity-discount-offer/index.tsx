"use client"

import type { HttpTypes } from "@medusajs/types"
import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"
import {
  productQuantitySummary,
  variantTierRows,
  type QuantityPricingContext,
} from "../product-actions/quantity-pricing"
import QuantityOptionNote from "../quantity-option-note"
import QuantityPriceTable from "../quantity-price-table"

type QuantityDiscountOfferProps = {
  product: Pick<HttpTypes.StoreProduct, "variants" | "metadata">
  context: QuantityPricingContext
  focusVariant?: HttpTypes.StoreProductVariant
  /** 옵션을 고른 뒤에도 가격표를 보일지. 모바일 시트는 고른 옵션 줄이 넛지로 안내하므로 끈다(회원 전용 구간은 줄에 안 나오니 그대로 보인다). */
  showWhenFocused?: boolean
  className?: string
}

/** 고른 옵션이 있으면 그 옵션의 가격표, 없으면 옵션들이 같은 구간일 때만 가격표를 보이고 다르면 한 줄로 요약한다. */
export default function QuantityDiscountOffer({
  product,
  context,
  focusVariant,
  showWhenFocused = true,
  className,
}: QuantityDiscountOfferProps) {
  const t = useTranslations("productDetail.quantityDiscount")

  const offers = (product.variants ?? [])
    .map((variant) => ({
      variant,
      ...variantTierRows(variant, product, context),
    }))
    .filter(
      (offer) =>
        offer.rows.length > 0 ||
        offer.memberHints.length > 0 ||
        offer.hiddenMemberQuantity
    )

  if (!offers.length) return null

  const summary = productQuantitySummary(product, context)

  if (focusVariant) {
    const focus = {
      variant: focusVariant,
      ...variantTierRows(focusVariant, product, context),
    }
    const eligible =
      focus.rows.length > 0 ||
      focus.memberHints.length > 0 ||
      !!focus.hiddenMemberQuantity

    if (!eligible) {
      return summary ? (
        <QuantityOptionNote
          optionLabel={focus.variant.title ?? undefined}
          className={className}
        />
      ) : null
    }

    if (!showWhenFocused && focus.rows.length > 0) return null

    return <OfferTable offer={focus} className={className} />
  }

  if (summary?.varies) {
    return (
      <p className={cn("text-foreground text-sm", className)}>
        {summary.pricesHidden
          ? t("hiddenMemberLine", { count: summary.minQuantity })
          : t(summary.memberOnly ? "optionVariesMember" : "optionVaries", {
              count: summary.minQuantity,
              percent: summary.percent,
            })}
      </p>
    )
  }

  return <OfferTable offer={offers[0]} className={className} />
}

type Offer = ReturnType<typeof variantTierRows> & {
  variant: HttpTypes.StoreProductVariant
}

function OfferTable({
  offer,
  className,
}: {
  offer: Offer
  className?: string
}) {
  if (offer.currentPrice === null) return null

  const membershipPrice = Number(offer.variant.metadata?.membershipPrice)
  const memberBasePrice =
    Number.isFinite(membershipPrice) && membershipPrice > 0
      ? Math.min(offer.currentPrice, membershipPrice)
      : offer.currentPrice

  return (
    <QuantityPriceTable
      rows={offer.rows}
      memberHints={offer.memberHints}
      hiddenMemberQuantity={offer.hiddenMemberQuantity}
      currentPrice={offer.currentPrice}
      memberBasePrice={memberBasePrice}
      className={className}
    />
  )
}
