import { useTranslations } from "next-intl"

export function BetaBadge() {
  const t = useTranslations("beautytopFlow.common")

  return (
    <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-[#f2f4f6] px-2 text-[12px] font-bold text-[#4e5968]">
      {t("beta")}
    </span>
  )
}
