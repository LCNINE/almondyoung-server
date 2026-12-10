"use client"

import { CustomButton } from "@/components/shared/custom-buttons"
import { useAddToCart } from "@/hooks/api/use-add-to-cart"
import { addToCart as addLineToCart } from "@/lib/api/medusa/cart"
import { showCartAddedToast } from "@/components/shared/cart-added-toast"
import { useTranslations } from "next-intl"
import { toast } from "sonner"

export default function OrderItemCartButton({
  variantId,
  title,
  thumbnail,
  addonVariantIds = [],
}: {
  variantId: string
  title: string
  thumbnail?: string | null
  addonVariantIds?: string[]
}) {
  const t = useTranslations("mypage.order.actions")
  const { addToCart, isLoading } = useAddToCart()

  const handleClick = async () => {
    const key = addonVariantIds.length > 0 ? crypto.randomUUID() : null
    const result = await addToCart({
      variantId,
      ...(key ? { metadata: { addon_group: key } } : {}),
    })
    if (!result.success) return

    let addonFailed = false
    for (const addonVariantId of addonVariantIds) {
      const added = await addLineToCart({
        variantId: addonVariantId,
        quantity: 1,
        countryCode: "kr",
        metadata: { addon_of: key },
      }).catch(() => ({ error: "failed" }))
      if (added.error) addonFailed = true
    }

    showCartAddedToast({ title, thumbnail })
    if (addonFailed) toast.error(t("addonPartialFail"))
  }

  return (
    <CustomButton
      type="button"
      variant="outline"
      color="secondary"
      size="sm"
      isLoading={isLoading}
      onClick={handleClick}
      className="shrink-0"
    >
      {t("addToCart")}
    </CustomButton>
  )
}
