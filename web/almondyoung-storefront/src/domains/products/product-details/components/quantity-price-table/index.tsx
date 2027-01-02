"use client"

import type { ReactNode } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"
import type { MemberTierHint, TierRow } from "@/lib/utils/quantity-discount"

type QuantityPriceTableProps = {
  rows: TierRow[]
  memberHints?: MemberTierHint[]
  hiddenMemberQuantity?: number | null
  currentPrice: number
  /** 회원 구간의 아끼는 금액을 계산할 1개 기준 회원가. */
  memberBasePrice?: number
  className?: string
}

/** 수량 할인 구간을 가격표처럼 줄마다 보여 준다. 박스·배지 없이 조건과 아끼는 금액만. */
export default function QuantityPriceTable({
  rows,
  memberHints = [],
  hiddenMemberQuantity,
  currentPrice,
  memberBasePrice,
  className,
}: QuantityPriceTableProps) {
  const t = useTranslations("productDetail.quantityDiscount")
  const showMember = memberHints.length > 0 || !!hiddenMemberQuantity

  if (!rows.length && !showMember) return null

  return (
    <div
      className={cn(
        "border-border flex flex-col gap-2 border-y py-3 text-sm",
        className
      )}
      aria-label={t("title")}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5 tabular-nums">
        <PriceLine
          label={t("single")}
          unitPrice={currentPrice}
          data-tier-quantity={1}
        />
        {rows.map((row) => (
          <PriceLine
            key={row.minQuantity}
            label={t("tierFrom", { count: row.minQuantity })}
            unitPrice={row.unitPrice}
            saving={(currentPrice - row.unitPrice) * row.minQuantity}
            count={row.minQuantity}
            data-tier-quantity={row.minQuantity}
          />
        ))}
        {!hiddenMemberQuantity &&
          memberHints.map((hint) => (
            <PriceLine
              key={`member-${hint.minQuantity}`}
              label={t("memberTierFrom", { count: hint.minQuantity })}
              unitPrice={hint.unitPrice}
              saving={
                ((memberBasePrice ?? currentPrice) - hint.unitPrice) *
                hint.minQuantity
              }
              count={hint.minQuantity}
              data-member-tier-quantity={hint.minQuantity}
            />
          ))}
      </div>

      {hiddenMemberQuantity ? (
        <p className="text-foreground">
          {t("hiddenMemberLine", { count: hiddenMemberQuantity })}
        </p>
      ) : null}

      {showMember && (
        <LocalizedClientLink
          href="/mypage/membership"
          className="text-foreground inline-flex min-h-9 items-center self-start font-medium underline underline-offset-4"
        >
          {t("joinForBundle")}
        </LocalizedClientLink>
      )}
    </div>
  )
}

type PriceLineProps = {
  label: string
  unitPrice: number
  saving?: number
  count?: number
  "data-tier-quantity"?: number
  "data-member-tier-quantity"?: number
}

function PriceLine({
  label,
  unitPrice,
  saving,
  count,
  ...data
}: PriceLineProps) {
  const t = useTranslations("productDetail.quantityDiscount")
  const bold = (chunks: ReactNode) => (
    <strong className="text-foreground font-bold">{chunks}</strong>
  )

  return (
    <>
      <span className="text-muted-foreground" {...data}>
        {label}
      </span>
      <span className="text-foreground">
        {count
          ? t.rich("unitPriceRich", {
              amount: unitPrice.toLocaleString(),
              b: bold,
            })
          : t("unitPrice", { amount: unitPrice.toLocaleString() })}
      </span>
      <span className="text-foreground text-[13px]">
        {saving && saving > 0 && count
          ? t.rich("tierSaving", {
              count,
              amount: saving.toLocaleString(),
              b: bold,
            })
          : null}
      </span>
    </>
  )
}
