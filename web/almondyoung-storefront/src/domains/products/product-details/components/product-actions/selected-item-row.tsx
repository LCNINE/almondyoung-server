import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { HttpTypes } from "@medusajs/types"
import { X } from "lucide-react"
import Image from "next/image"
import { useTranslations } from "next-intl"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import type { ReactNode } from "react"
import ProductPrice from "../product-price"
import type { ItemQuantityPricing } from "./quantity-pricing"
import QuantityStepper from "./quantity-stepper"
import StockText from "./stock-text"
import { SelectedItem } from "./types"

// desktop(md) / mobile(sm) 레이아웃 차이만 여기서
const SIZE_STYLES = {
  md: {
    container: "gap-4 px-4 py-3",
    leftCol: "gap-2",
    label: "text-sm font-medium",
    right: "items-start",
    image: 56,
    imageSize: "size-14",
    imageGap: "gap-3",
  },
  sm: {
    container: "px-3 py-2",
    leftCol: "gap-1",
    label: "text-sm",
    right: "items-center",
    image: 44,
    imageSize: "size-11",
    imageGap: "gap-2.5",
  },
} as const

type SelectedItemRowProps = {
  item: SelectedItem
  product: HttpTypes.StoreProduct
  size?: "sm" | "md"
  showLabel?: boolean
  showRemove?: boolean
  incrementDisabled?: boolean
  directInputDisabled?: boolean
  onDecrement: () => void
  onIncrement: () => void
  onQuantityChange: (next: number) => void
  onInvalidBlur: () => void
  onEmptyInput?: () => void
  onRemove: () => void
  pricing?: ItemQuantityPricing
  /** 다음 수량 할인 구간까지 더 담기 */
  onAddQuantity?: (count: number) => void
  addon?: boolean
  imageFileId?: string | null
}

export default function SelectedItemRow({
  item,
  product,
  size = "md",
  showLabel = true,
  showRemove = true,
  incrementDisabled,
  directInputDisabled,
  onDecrement,
  onIncrement,
  onQuantityChange,
  onInvalidBlur,
  onEmptyInput,
  onRemove,
  pricing,
  onAddQuantity,
  addon = false,
  imageFileId,
}: SelectedItemRowProps) {
  const s = SIZE_STYLES[size]
  const t = useTranslations("productDetail.quantityDiscount")
  const tAddon = useTranslations("productDetail.addons")
  const next = pricing?.next
  const appliedSaving =
    pricing?.appliedPercent != null
      ? (pricing.currentPrice - pricing.unitPrice) * item.quantity
      : 0
  const nextQuantity = item.quantity + (next?.addQuantity ?? 0)
  const nextSaving = next
    ? (pricing.currentPrice - next.unitPrice) * nextQuantity
    : 0
  const progress = next ? (item.quantity / nextQuantity) * 100 : 0
  const bold = (chunks: ReactNode) => (
    <strong className="font-bold">{chunks}</strong>
  )
  const priceProduct = addon
    ? { ...product, variants: [item.variant] }
    : product

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between rounded-lg",
        s.container
      )}
    >
      <div className={cn("flex items-start", s.imageGap)}>
        {imageFileId && (
          <Image
            data-testid="selected-item-image"
            src={getThumbnailUrl(imageFileId)}
            alt=""
            width={s.image}
            height={s.image}
            className={cn("shrink-0 rounded-md object-cover", s.imageSize)}
          />
        )}
        <div className={cn("flex flex-col", s.leftCol)}>
          {addon && (
            <span className="bg-secondary text-muted-foreground self-start rounded-md px-2 py-0.5 text-xs font-medium">
              {tAddon("badge")}
            </span>
          )}
          {showLabel && <span className={s.label}>{item.label}</span>}

          <QuantityStepper
            quantity={item.quantity}
            size={size}
            onDecrement={onDecrement}
            onIncrement={onIncrement}
            onQuantityChange={onQuantityChange}
            onInvalidBlur={onInvalidBlur}
            onEmptyInput={onEmptyInput}
            incrementDisabled={incrementDisabled}
            directInputDisabled={directInputDisabled}
          />

          {appliedSaving > 0 && (
            <p className="text-foreground text-[13px]">
              {t.rich("appliedSave", {
                amount: appliedSaving.toLocaleString(),
                b: bold,
              })}
            </p>
          )}
          {next &&
            onAddQuantity &&
            !incrementDisabled &&
            !directInputDisabled && (
              <div className="flex flex-col gap-1.5">
                <div
                  className="bg-secondary h-1 w-40 overflow-hidden rounded-full"
                  aria-hidden="true"
                >
                  <div
                    className="bg-foreground h-full rounded-full"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <p className="text-foreground text-[13px]">
                    {t.rich("nudgeSave", {
                      count: next.addQuantity,
                      amount: nextSaving.toLocaleString(),
                      b: bold,
                    })}
                  </p>
                  <button
                    type="button"
                    className="border-border text-foreground hover:bg-muted h-[26px] shrink-0 rounded-md border px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
                    onClick={() => onAddQuantity?.(next.addQuantity)}
                  >
                    {t("nudgeAdd", { count: next.addQuantity })}
                  </button>
                </div>
              </div>
            )}
        </div>
      </div>

      <div className={cn("flex gap-2", s.right)}>
        <div className="flex flex-col items-end gap-0.5">
          <ProductPrice
            product={priceProduct}
            variant={item.variant}
            quantity={item.quantity}
            unitPrice={pricing?.unitPrice}
          />
          <StockText variant={item.variant} copy="remaining" />
        </div>

        {showRemove && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onRemove}
            className="h-6 w-6 self-start text-gray-400 hover:text-gray-600"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  )
}
