import { cn } from "@/lib/utils"
import type { HttpTypes } from "@medusajs/types"
import { useTranslations } from "next-intl"
import { variantStockLabel } from "./option-stock"

export default function StockText({
  variant,
  copy,
  className,
}: {
  variant: HttpTypes.StoreProductVariant
  copy: "option" | "remaining"
  className?: string
}) {
  const t = useTranslations("productDetail.options")
  const stock = variantStockLabel(variant)

  if (stock.kind === "plenty") {
    return (
      <span
        data-stock="plenty"
        className={cn("text-[12px] text-gray-500", className)}
      >
        {t("stockPlenty")}
      </span>
    )
  }
  if (stock.kind === "low") {
    return (
      <span
        data-stock="low"
        className={cn("text-[12px] font-medium text-red-500", className)}
      >
        {t("stockLow", { count: stock.n })}
      </span>
    )
  }
  if (stock.kind === "count") {
    return (
      <span
        data-stock="count"
        className={cn("text-[12px] text-gray-500", className)}
      >
        {copy === "option"
          ? t("stockCount", { count: stock.n })
          : t("stockRemaining", { count: stock.n })}
      </span>
    )
  }

  return null
}
