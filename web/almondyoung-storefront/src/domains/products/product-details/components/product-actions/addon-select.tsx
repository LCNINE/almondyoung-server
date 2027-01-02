"use client"

import { ProductMembershipBadge } from "@/components/shared/badges/product-membership-badge"
import { Checkbox } from "@/components/ui/checkbox"
import { cn } from "@/lib/utils"
import type { AddonChoice } from "@/lib/utils/addon-lines"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import { ChevronDown } from "lucide-react"
import { useTranslations } from "next-intl"
import Image from "next/image"
import { useId, useState } from "react"
import StockText from "./stock-text"

const VISIBLE_ROWS = 5

type AddonSelectProps = {
  choices: AddonChoice[]
  selectedIds: string[]
  onToggle: (choice: AddonChoice, checked: boolean) => void
  disabled?: boolean
}

export default function AddonSelect({
  choices,
  selectedIds,
  onToggle,
  disabled,
}: AddonSelectProps) {
  const t = useTranslations("productDetail.addons")
  const [expanded, setExpanded] = useState(true)
  const [showAll, setShowAll] = useState(false)
  const idPrefix = useId()

  if (choices.length === 0) return null

  const shown = showAll ? choices : choices.slice(0, VISIBLE_ROWS)
  const hiddenCount = choices.length - shown.length

  return (
    <div className="border-border my-2 border">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex min-h-[52px] w-full items-center gap-2 px-4 text-left"
      >
        <span className="text-[15px] font-bold">{t("title")}</span>
        <span className="hidden text-[13px] text-[#888] sm:inline">
          {t("subtitle")}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "ml-auto h-5 w-5 shrink-0 text-[#555] transition-transform",
            expanded && "rotate-180"
          )}
        />
      </button>

      {expanded && (
        <>
          <ul>
            {shown.map((choice) => (
              <AddonRow
                key={choice.variantId}
                choice={choice}
                inputId={`${idPrefix}-${choice.variantId}`}
                checked={selectedIds.includes(choice.variantId)}
                disabled={!!disabled || choice.soldOut || choice.membersOnly}
                onToggle={onToggle}
              />
            ))}
          </ul>

          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="min-h-12 w-full border-t border-[#e5e5e5] text-[14px] text-[#333]"
            >
              {t("showMore", { count: hiddenCount })}
            </button>
          )}
        </>
      )}
    </div>
  )
}

type AddonRowProps = {
  choice: AddonChoice
  inputId: string
  checked: boolean
  disabled: boolean
  onToggle: (choice: AddonChoice, checked: boolean) => void
}

function AddonRow({
  choice,
  inputId,
  checked,
  disabled,
  onToggle,
}: AddonRowProps) {
  const t = useTranslations("productDetail.addons")

  return (
    <li
      className={cn(
        "flex items-center gap-3.5 border-t border-[#e5e5e5] px-4 py-3.5",
        checked && "bg-[#fafafa]"
      )}
    >
      <Checkbox
        id={inputId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onToggle(choice, value === true)}
        className="h-5 w-5"
      />

      <AddonThumbnail choice={choice} />

      <label
        htmlFor={inputId}
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-1",
          disabled
            ? "text-muted-foreground cursor-not-allowed"
            : "cursor-pointer"
        )}
      >
        <span className="text-[15px]">{choice.label}</span>

        {choice.price !== null && (
          <span className="flex flex-wrap items-baseline gap-1.5">
            {choice.originalPrice !== null && (
              <span className="text-[14px] text-[#999] line-through">
                {t("price", { amount: choice.originalPrice.toLocaleString() })}
              </span>
            )}
            <span className="text-[16px] font-bold">
              {t("price", { amount: choice.price.toLocaleString() })}
            </span>
          </span>
        )}

        {!choice.soldOut && (
          <StockText variant={choice.variant} copy="option" />
        )}

        {choice.membership && (
          <span className="flex items-center gap-1">
            <ProductMembershipBadge
              size="sm"
              label={
                choice.membership.kind === "membersOnly"
                  ? t("membersOnly")
                  : t("membershipPrice")
              }
            />
            {choice.membership.kind === "price" && (
              <span className="text-purple-deep text-[14px] font-bold">
                {t("price", {
                  amount: choice.membership.price.toLocaleString(),
                })}
              </span>
            )}
            {choice.membership.kind === "hidden" && (
              <span className="text-purple-deep text-[14px] font-bold">
                {t("hiddenPrice")}
              </span>
            )}
          </span>
        )}
      </label>
    </li>
  )
}

function AddonThumbnail({ choice }: { choice: AddonChoice }) {
  const t = useTranslations("productDetail.addons")
  const className =
    "relative block h-[60px] w-[60px] shrink-0 overflow-hidden rounded-[10px] border border-[#e5e5e5] bg-muted sm:h-[72px] sm:w-[72px]"

  const content = (
    <>
      {choice.thumbnail && (
        <Image
          src={getThumbnailUrl(choice.thumbnail)}
          alt=""
          fill
          sizes="72px"
          quality={50}
          className="object-cover"
        />
      )}
      {choice.soldOut && (
        <span className="absolute inset-x-0 bottom-0 bg-black/60 py-0.5 text-center text-[11px] text-white">
          {t("soldOut")}
        </span>
      )}
    </>
  )

  if (choice.href) {
    return (
      <a
        href={choice.href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t("viewDetail", { name: choice.label })}
        data-testid="addon-thumbnail"
        className={className}
      >
        {content}
      </a>
    )
  }

  return (
    <span data-testid="addon-thumbnail" className={className}>
      {content}
    </span>
  )
}
