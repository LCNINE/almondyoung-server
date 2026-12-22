"use client"

import { Button } from "@/components/ui/button"
import { HttpTypes } from "@medusajs/types"
import { isMembershipGroup, type CustomerGroupRef } from "@/lib/utils/membership-group"
import CartTotals from "@/components/shared/cart-totals"
import Divider from "@/components/shared/divider"
import { buildCartSummaryTotals } from "@/domains/cart/utils/build-cart-summary-totals"
import { Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo } from "react"

import PriceErrorNotice from "../components/price-error-notice"
import { useCartDiscountContext } from "../hooks/use-cart-discount-context"
import { FreeShippingProgress } from "../components/free-shipping-progress"

type SummaryProps = {
  cart: HttpTypes.StoreCart & {
    promotions: HttpTypes.StorePromotion[]
    customer?: { groups?: CustomerGroupRef[] } | null
  }
  selectedIds: Set<string>
  onCheckout: () => void
  isPendingCheckout: boolean
}

export default function Summary({
  cart,
  selectedIds,
  onCheckout,
  isPendingCheckout,
}: SummaryProps) {
  const t = useTranslations("cart.summary")
  const discountContext = useCartDiscountContext(isMembershipGroup(cart.customer?.groups), cart.items)
  const selectedCount = selectedIds.size
  const totalsPreview = useMemo(
    () => buildCartSummaryTotals(cart, selectedIds),
    [cart, selectedIds]
  )
  const selectedItems = useMemo(
    () => cart.items?.filter((item) => selectedIds.has(item.id)) ?? [],
    [cart.items, selectedIds]
  )

  // 필수 금액 값이 유효한지 체크
  const isTotalValid = cart.total !== null && cart.total !== undefined
  const hasError = !isTotalValid

  const isDisabled = hasError || selectedCount === 0 || isPendingCheckout

  return (
    <div className="flex flex-col gap-y-4">
      <h2 className="text-2xl font-semibold">{t("title")}</h2>

      {selectedCount > 0 && (
        <FreeShippingProgress items={selectedItems} showSeparateFreeNotice />
      )}

      <Divider />
      <CartTotals totals={totalsPreview} discountContext={discountContext} />

      {hasError && <PriceErrorNotice />}

      {selectedCount === 0 && !hasError && (
        <p className="text-sm text-muted-foreground">{t("selectItems")}</p>
      )}

      <Button
        className="h-10 w-full"
        disabled={isDisabled}
        onClick={onCheckout}
        data-testid="checkout-button"
      >
        {isPendingCheckout && (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        )}
        {selectedCount > 0
          ? t("checkoutWithCount", { count: selectedCount })
          : t("checkout")}
      </Button>
    </div>
  )
}
