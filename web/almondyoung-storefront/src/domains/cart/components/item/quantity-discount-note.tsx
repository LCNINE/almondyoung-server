"use client"

import { useQuantityDiscountNow } from "@/hooks/use-quantity-discount-now"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import type { HttpTypes } from "@medusajs/types"
import { useCart } from "@/contexts/cart-context"
import {
  isTimeSaleVariant,
  useTimeSale,
} from "@/components/providers/time-sale-provider"
import { formatPrice } from "@/lib/utils/price-utils"
import { isMembershipGroup } from "@/lib/utils/membership-group"
import { cartLineTierInfo } from "@/lib/utils/quantity-discount"

type QuantityDiscountNoteProps = {
  item: HttpTypes.StoreCartLineItem
  className?: string
}

/** 장바구니 줄의 수량 할인을 아낀 금액, 또는 다음 구간까지 더 담으면 아끼는 금액 한 줄로 알린다. */
export function QuantityDiscountNote({
  item,
  className,
}: QuantityDiscountNoteProps) {
  const t = useTranslations("cart.items")
  const { cart } = useCart()
  const { sales } = useTimeSale()
  const now = useQuantityDiscountNow([item.product?.metadata])

  const { quantityDiscount, next } = cartLineTierInfo(item, {
    isMember: isMembershipGroup(cart?.customer?.groups),
    isTimeSale: isTimeSaleVariant(sales, item),
    now,
  })

  if (quantityDiscount <= 0 && !next) return null

  const bold = (chunks: ReactNode) => (
    <strong className="font-bold">{chunks}</strong>
  )

  return (
    <div className={className}>
      {quantityDiscount > 0 && (
        <p
          className="text-foreground text-xs"
          data-testid="line-quantity-discount"
        >
          {t.rich("quantitySaved", {
            amount: formatPrice(quantityDiscount),
            b: bold,
          })}
        </p>
      )}
      {next && (
        <p
          className="text-muted-foreground text-xs"
          data-testid="line-quantity-nudge"
        >
          {t.rich("quantityNudgeSave", {
            count: next.addQuantity,
            amount: formatPrice(next.saving),
            b: bold,
          })}
        </p>
      )}
    </div>
  )
}
