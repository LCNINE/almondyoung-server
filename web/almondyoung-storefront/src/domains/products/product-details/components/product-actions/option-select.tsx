import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { isVariantSoldOut } from "@/lib/utils/cart-availability"
import { formatDate } from "@/lib/utils/format-date"
import { getPricesForVariant } from "@/lib/utils/get-product-price"
import { HttpTypes } from "@medusajs/types"
import Image from "next/image"
import { useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { pickComingSoon } from "./coming-soon"
import { pickEarliestRestock } from "./restock"
import { ComingSoonBadge } from "@/components/shared/badges/coming-soon-badge"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import { Search } from "lucide-react"
import { variantStockLabel, type StockLabel } from "./option-stock"
import OptionImageViewer from "./option-image-viewer"

// 표시할 옵션 값이 이 개수를 초과하면 목록 대신 드롭다운으로 전환
const DROPDOWN_THRESHOLD = 8

interface OptionSelectProps {
  option: HttpTypes.StoreProductOption
  current?: string
  updateOption: (optionId: string, value: string) => void
  title: string
  disabled?: boolean
  variants?: HttpTypes.StoreProductVariant[] | null
  selectedOptions?: Record<string, string | undefined>
  selectedValues?: Set<string>
  optionImages?: (optionTitle: string, value: string) => string | null
  viewerVariant?: "dialog" | "fullscreen"
}

type VariantOptionsMap = Record<string, string>

function toOptionsMap(
  options: HttpTypes.StoreProductVariant["options"]
): VariantOptionsMap {
  if (!options) return {}
  return Object.fromEntries(options.map((o) => [o.option_id, o.value]))
}

// Medusa 는 옵션값 순서를 저장하지 않고 사전순으로 돌려준다. 어드민에서 정한 순서는
// channel-adapter 가 variant metadata 의 pimOptionRanks 로 실어 보낸다.
function sortByPimRank(
  values: string[],
  optionId: string,
  optionTitle: string | null | undefined,
  variants: HttpTypes.StoreProductVariant[]
): string[] {
  const rankByValue = new Map<string, number>()
  for (const variant of variants) {
    const value = toOptionsMap(variant.options)[optionId]
    if (value == null || rankByValue.has(value)) continue
    const ranks = (variant.metadata as Record<string, unknown> | null)
      ?.pimOptionRanks
    const rank = optionTitle
      ? (ranks as Record<string, unknown>)?.[optionTitle]
      : undefined
    if (typeof rank === "number") rankByValue.set(value, rank)
  }

  if (rankByValue.size === 0) return values

  return [...values].sort((a, b) => {
    const rankA = rankByValue.get(a) ?? Number.MAX_SAFE_INTEGER
    const rankB = rankByValue.get(b) ?? Number.MAX_SAFE_INTEGER
    return rankA !== rankB ? rankA - rankB : a.localeCompare(b)
  })
}

function hasStock(variant: HttpTypes.StoreProductVariant): boolean {
  return !isVariantSoldOut(variant)
}

function getRowStyle(isCurrent: boolean, isOutOfStock: boolean): string {
  if (isOutOfStock) return "border-gray-200 bg-gray-50 text-gray-400"
  if (isCurrent) return "border-[1.5px] border-black font-bold"
  return "border-gray-200 hover:border-gray-400"
}

export default function OptionSelect({
  option,
  current,
  updateOption,
  title,
  disabled,
  variants,
  selectedOptions,
  optionImages,
  viewerVariant = "dialog",
}: OptionSelectProps) {
  const [previewValue, setPreviewValue] = useState<string | null>(null)
  const previewButtonRef = useRef<HTMLButtonElement | null>(null)

  const closePreview = () => {
    setPreviewValue(null)
    requestAnimationFrame(() => previewButtonRef.current?.focus())
  }
  const t = useTranslations("productDetail.options")
  const {
    visibleValues,
    outOfStockSet,
    discontinuingSet,
    comingSoonByValue,
    restockByValue,
    priceByValue,
    stockByValue,
  } = useMemo(() => {
    const rawValues = (option.values ?? []).map((v) => v.value)
    const allValues = variants
      ? sortByPimRank(rawValues, option.id, option.title, variants)
      : rawValues
    if (!variants) {
      return {
        visibleValues: allValues,
        outOfStockSet: new Set<string>(),
        discontinuingSet: new Set<string>(),
        comingSoonByValue: {} as Record<string, { date: string | null }>,
        restockByValue: {} as Record<string, { date: string }>,
        priceByValue: {} as Record<string, number>,
        stockByValue: {} as Record<string, StockLabel>,
      }
    }

    // 최저가(대표가와 동일 기준) — 옵션 상대가 (+N) 계산용
    const pricedAmounts = variants
      .map((v) => getPricesForVariant(v)?.calculated_price_number)
      .filter((n): n is number => typeof n === "number")
    const cheapest = pricedAmounts.length ? Math.min(...pricedAmounts) : 0

    const visible: string[] = []
    const outOfStock = new Set<string>()
    const discontinuing = new Set<string>()
    const comingSoonByValue: Record<string, { date: string | null }> = {}
    // 품절 옵션의 입고예정일. 품절 칩은 누를 수 없어 RestockNotice 가 영영 안 뜨므로
    // (선택된 variant 만 보는 컴포넌트다) 날짜를 칩 라벨에 직접 적는다.
    const restockByValue: Record<string, { date: string }> = {}
    // 값 → 최저가 대비 추가금(extra). 최저가 옵션은 0.
    const priceByValue: Record<string, number> = {}
    // 값 하나가 variant 하나일 때만 남은 수를 적는다 — 여러 개에 걸치면 어느 수인지 모호하다
    const stockByValue: Record<string, StockLabel> = {}

    for (const value of allValues) {
      const matchingVariants = variants.filter((v) => {
        const opts = toOptionsMap(v.options)
        if (opts[option.id] !== value) return false

        return Object.entries(selectedOptions ?? {}).every(
          ([key, val]) => key === option.id || !val || opts[key] === val
        )
      })

      if (matchingVariants.length === 0) continue

      visible.push(value)
      if (matchingVariants.every((v) => v.metadata?.discontinuing === true)) {
        discontinuing.add(value)
      }

      if (!matchingVariants.some(hasStock)) {
        outOfStock.add(value)
        // 출시예정이 재입고보다 우선 — 한 번도 안 나온 상품에 "입고" 는 틀린 안내다.
        const comingSoon = pickComingSoon(matchingVariants)
        if (comingSoon) comingSoonByValue[value] = comingSoon
        else {
          const restock = pickEarliestRestock(matchingVariants)
          if (restock) restockByValue[value] = { date: restock.date }
        }
      }

      // ponytail: 옵션값이 variant 1개에만 매핑될 때만 가격 표기. 다중옵션 상품은
      // 값 하나가 여러 가격에 걸쳐 모호하므로 생략(단일옵션 니들류가 실제 대상).
      if (matchingVariants.length === 1) {
        stockByValue[value] = variantStockLabel(matchingVariants[0])
        const p = getPricesForVariant(matchingVariants[0])
        if (p) {
          priceByValue[value] = p.calculated_price_number - cheapest
        }
      }
    }

    return {
      visibleValues: visible,
      outOfStockSet: outOfStock,
      discontinuingSet: discontinuing,
      comingSoonByValue,
      restockByValue,
      priceByValue,
      stockByValue,
    }
  }, [option, variants, selectedOptions])

  const imageOf = (value: string) =>
    optionImages && option.title ? optionImages(option.title, value) : null
  const hasAnyImage = visibleValues.some((value) => imageOf(value))
  const slides = visibleValues.flatMap((value) => {
    const imageFileId = imageOf(value)
    if (!imageFileId) return []

    const stock: StockLabel = outOfStockSet.has(value)
      ? { kind: "soldOut" }
      : (stockByValue[value] ?? { kind: "none" })

    return [{ value, imageFileId, stock }]
  })

  // 값이 많으면 드롭다운으로 전환해 세로 공간을 절약
  const useDropdown = visibleValues.length > DROPDOWN_THRESHOLD

  // 전부 출시예정이면 칩마다 붙는 뱃지가 같은 말을 옵션 수만큼 반복할 뿐이다. 상품 전체가
  // 출시예정이라는 건 이미지 위 뱃지가 이미 말하고 있으므로 개별 뱃지는 생략한다.
  // 일부만 출시예정일 때는 어느 색이 안 나왔는지가 정보라서 그대로 붙인다.
  const everyValueComingSoon =
    visibleValues.length > 0 &&
    visibleValues.every((value) => comingSoonByValue[value])

  const discontinuingBadge = (className: string) => (
    <span
      className={cn(
        "rounded-[5px] bg-red-600 px-[7px] text-[12px] leading-5 font-extrabold whitespace-nowrap text-white",
        className
      )}
    >
      {t("discontinuingBadge")}
    </span>
  )

  // 드롭다운 항목엔 칩 모서리가 없어 이름 옆에 붙인다.
  const renderValueLabel = (value: string, isOutOfStock: boolean) => {
    const label = renderStockLabel(value, isOutOfStock)
    if (!discontinuingSet.has(value)) return label

    return (
      <span className="inline-flex items-center gap-1.5">
        {label}
        {discontinuingBadge("shrink-0")}
      </span>
    )
  }

  const renderStockLabel = (value: string, isOutOfStock: boolean) => {
    if (!isOutOfStock) return value
    const comingSoon = comingSoonByValue[value]
    if (!comingSoon) {
      const restock = restockByValue[value]
      if (!restock) return t("outOfStockSuffix", { value })
      return (
        <span className="flex flex-col items-center leading-tight">
          {value}
          <span className="text-[11px] opacity-70">
            {t("optionRestockShort", { date: formatDate(restock.date, "M/d") })}
          </span>
        </span>
      )
    }
    if (everyValueComingSoon) return value
    return (
      <span className="inline-flex items-center gap-1.5">
        {value}
        <ComingSoonBadge date={comingSoon.date} />
      </span>
    )
  }

  const renderStock = (value: string, isOutOfStock: boolean) => {
    if (isOutOfStock && !comingSoonByValue[value]) {
      return (
        <span
          data-stock="soldOut"
          className="text-[12px] whitespace-nowrap text-gray-400"
        >
          {t("soldOut")}
        </span>
      )
    }
    const stock = stockByValue[value]
    if (stock?.kind === "low") {
      return (
        <span
          data-stock="low"
          className="text-[12px] font-medium whitespace-nowrap text-red-500"
        >
          {t("stockLow", { count: stock.n })}
        </span>
      )
    }
    if (stock?.kind === "count") {
      return (
        <span
          data-stock="count"
          className="text-[12px] font-normal whitespace-nowrap text-gray-500"
        >
          {t("stockCount", { count: stock.n })}
        </span>
      )
    }

    return null
  }

  const renderRowName = (value: string, isOutOfStock: boolean) => {
    const comingSoon = comingSoonByValue[value]
    const restock = restockByValue[value]

    return (
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="truncate">{value}</span>
          {isOutOfStock && comingSoon && !everyValueComingSoon && (
            <ComingSoonBadge date={comingSoon.date} />
          )}
          {discontinuingSet.has(value) && discontinuingBadge("shrink-0")}
        </span>
        {isOutOfStock && !comingSoon && restock && (
          <span className="text-[11px] font-normal opacity-70">
            {t("optionRestockShort", { date: formatDate(restock.date, "M/d") })}
          </span>
        )}
      </span>
    )
  }

  const renderImageSlot = (value: string) => {
    if (!hasAnyImage) return null

    const fileId = imageOf(value)
    if (!fileId) {
      return (
        <span
          data-testid="option-image-blank"
          className="ml-2 size-11 shrink-0 rounded-md bg-gray-100"
        />
      )
    }

    return (
      <button
        type="button"
        data-testid="option-image-preview"
        aria-label={t("previewImage", { value })}
        disabled={disabled}
        onClick={(event) => {
          previewButtonRef.current = event.currentTarget
          setPreviewValue(value)
        }}
        className="relative ml-2 size-11 shrink-0"
      >
        <Image
          src={getThumbnailUrl(fileId)}
          alt=""
          width={44}
          height={44}
          className="size-11 rounded-md object-cover"
        />
        <span className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full bg-black/60 text-white">
          <Search className="size-2.5" aria-hidden="true" />
        </span>
      </button>
    )
  }

  const renderDropdownThumb = (value: string) => {
    if (!hasAnyImage) return null

    const fileId = imageOf(value)
    if (!fileId) {
      return (
        <span
          data-testid="option-select-thumb-blank"
          className="size-8 shrink-0 rounded-md bg-gray-100"
        />
      )
    }

    return (
      <Image
        data-testid="option-select-thumb"
        src={getThumbnailUrl(fileId)}
        alt=""
        width={32}
        height={32}
        className="size-8 shrink-0 rounded-md object-cover"
      />
    )
  }

  const renderPriceLabel = (value: string) => {
    const extra = priceByValue[value]
    // 최저가 대비 추가금이 있을 때만 표기. 최저가 옵션은 라벨 없음.
    if (!extra || extra <= 0) return null
    return (
      <span className="text-xs whitespace-nowrap opacity-70">
        {t("optionPriceExtra", { amount: extra.toLocaleString() })}
      </span>
    )
  }

  return (
    <div className="flex flex-col gap-y-3">
      <span className="text-sm font-medium">{title}</span>

      {useDropdown ? (
        <Select
          value={current ?? ""}
          onValueChange={(v) => updateOption(option.id, v)}
          disabled={disabled}
        >
          <SelectTrigger className="w-full" data-testid="option-select-trigger">
            <SelectValue placeholder={t("selectPlaceholder")} />
          </SelectTrigger>
          {/* Tailwind v4에서 select.tsx의 max-h-[--radix-...] 변수 클래스가
              무효라 목록이 잘리므로, 유효한 max-height로 내부 스크롤을 보장 */}
          <SelectContent className="max-h-[50vh]">
            {visibleValues.map((v) => {
              const isOutOfStock = outOfStockSet.has(v)
              return (
                <SelectItem
                  key={v}
                  value={v}
                  disabled={isOutOfStock}
                  data-testid="option-select-item"
                >
                  <span className="flex w-full items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2">
                      {renderDropdownThumb(v)}
                      {renderValueLabel(v, isOutOfStock)}
                    </span>
                    <span className="inline-flex items-center gap-2">
                      {renderPriceLabel(v)}
                      {!isOutOfStock && renderStock(v, isOutOfStock)}
                    </span>
                  </span>
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      ) : (
        <div className="flex flex-col gap-2">
          {visibleValues.map((v) => {
            const isOutOfStock = outOfStockSet.has(v)
            const isCurrent = v === current
            const isDisabled = disabled || isOutOfStock

            return (
              <div
                key={v}
                data-testid="option-button"
                data-selected={isCurrent || undefined}
                className={cn(
                  "flex h-[60px] items-center rounded-lg border text-sm transition-colors",
                  getRowStyle(isCurrent, isOutOfStock)
                )}
              >
                {renderImageSlot(v)}
                <button
                  type="button"
                  onClick={() => updateOption(option.id, v)}
                  disabled={isDisabled}
                  aria-pressed={isCurrent}
                  className="flex h-full min-w-0 flex-1 items-center justify-between gap-3 px-3 text-left disabled:cursor-not-allowed"
                >
                  {renderRowName(v, isOutOfStock)}
                  <span className="inline-flex shrink-0 items-center gap-2">
                    {renderPriceLabel(v)}
                    {renderStock(v, isOutOfStock)}
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      )}

      {previewValue !== null && (
        <OptionImageViewer
          key={previewValue}
          open
          onOpenChange={(open) => !open && closePreview()}
          slides={slides}
          startValue={previewValue}
          onChoose={(value) => {
            updateOption(option.id, value)
            closePreview()
          }}
          variant={viewerVariant}
        />
      )}
    </div>
  )
}
