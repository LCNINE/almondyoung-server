"use client"

import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"

type QuantityOptionNoteProps = {
  /** 고른 옵션 이름. 있으면 어느 옵션이 대상이 아닌지 적는다(여러 옵션을 함께 고른 화면에서 헷갈리지 않게). */
  optionLabel?: string
  className?: string
}

/** 고른 옵션이 수량 할인 대상이 아닐 때 한 줄로 알린다. */
export default function QuantityOptionNote({
  optionLabel,
  className,
}: QuantityOptionNoteProps) {
  const t = useTranslations("productDetail.quantityDiscount")

  return (
    <p className={cn("text-muted-foreground text-[13px]", className)}>
      {optionLabel
        ? t("notEligibleOption", { option: optionLabel })
        : t("notEligible")}
    </p>
  )
}
