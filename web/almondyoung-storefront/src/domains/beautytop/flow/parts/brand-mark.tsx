import LocalizedClientLink from "@/components/shared/localized-client-link"
import { BrandLogo } from "@/components/shared/brand-logo"
import { useTranslations } from "next-intl"
import styles from "./flow.module.css"

export function BrandMark({ size }: { size: "mobile" | "pc" }) {
  const t = useTranslations("beautytopFlow.common")

  return (
    <span className="flex items-center gap-[10px]">
      <LocalizedClientLink
        href="/"
        className={`${styles.brand} flex h-11 items-center`}
      >
        <BrandLogo
          appearance="light"
          alt={t("almondyoung")}
          className={size === "pc" ? "h-[22px] w-auto" : "h-[18px] w-auto"}
        />
      </LocalizedClientLink>
      <span aria-hidden="true" className="h-[14px] w-px bg-[#d1d6db]" />
      <LocalizedClientLink
        href="/beautytop"
        className={
          size === "pc"
            ? "text-[19px] font-bold text-[#4e5968]"
            : "text-[16px] font-bold text-[#4e5968]"
        }
      >
        {t("beautytop")}
      </LocalizedClientLink>
    </span>
  )
}
