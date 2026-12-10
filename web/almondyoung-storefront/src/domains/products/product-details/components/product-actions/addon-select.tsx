"use client"

import { Checkbox } from "@/components/ui/checkbox"
import { cn } from "@/lib/utils"
import type { AddonChoice } from "@/lib/utils/addon-lines"
import { getPricesForVariant } from "@/lib/utils/get-product-price"
import { useTranslations } from "next-intl"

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

  if (choices.length === 0) return null

  return (
    <div className="flex flex-col gap-y-2 py-2">
      <span className="text-sm font-bold">{t("title")}</span>

      <ul className="border-border flex flex-col rounded-lg border">
        {choices.map((choice) => {
          const amount = getPricesForVariant(
            choice.variant
          )?.calculated_price_number
          const checked = selectedIds.includes(choice.variantId)
          const rowDisabled = !!disabled || choice.soldOut || choice.membersOnly

          return (
            <li
              key={choice.variantId}
              className="border-border border-b last:border-b-0"
            >
              <label
                className={cn(
                  "flex min-h-11 items-center gap-3 px-3 py-2 text-sm",
                  rowDisabled
                    ? "text-muted-foreground cursor-not-allowed"
                    : "cursor-pointer"
                )}
              >
                <Checkbox
                  checked={checked}
                  disabled={rowDisabled}
                  onCheckedChange={(value) => onToggle(choice, value === true)}
                />

                <span className="flex-1">{choice.label}</span>

                <span className="shrink-0 font-medium">
                  {choice.soldOut
                    ? t("soldOut")
                    : choice.membersOnly
                      ? t("membersOnly")
                      : amount != null
                        ? t("price", { amount: amount.toLocaleString() })
                        : null}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
