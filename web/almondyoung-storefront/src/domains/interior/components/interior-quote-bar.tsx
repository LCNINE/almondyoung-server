"use client"

import { Phone } from "lucide-react"
import { useTranslations } from "next-intl"
import LocalizedClientLink from "@/components/shared/localized-client-link"

interface InteriorQuoteBarProps {
  tourId: string
  contact: { name: string; phone: string }
}

export function InteriorQuoteBar({ tourId, contact }: InteriorQuoteBarProps) {
  const t = useTranslations("interior.bar")

  return (
    <div className="text-foreground bg-white px-4 pt-3.5 pb-[max(16px,env(safe-area-inset-bottom))] break-keep md:flex md:items-center md:gap-3 md:px-6 md:py-3.5">
      <div className="mb-3 md:mb-0 md:flex-1">
        <p className="text-[15px] leading-[21px] font-bold md:text-[16px]">
          {t("title")}
        </p>
        <p className="text-muted-foreground mt-0.5 text-[13px] leading-[18px]">
          {t("sub", { name: contact.name })}
        </p>
      </div>
      <div className="flex gap-2 md:gap-3">
        <a
          href={`tel:${contact.phone.replace(/\D/g, "")}`}
          aria-label={t("callNamed", { name: contact.name })}
          className="bg-secondary focus-visible:ring-ring flex h-[52px] shrink-0 items-center justify-center gap-1.5 rounded-xl px-5 text-[15px] font-bold focus-visible:ring-2 focus-visible:outline-none"
        >
          <Phone aria-hidden className="h-[18px] w-[18px]" />
          <span className="md:hidden">{t("call")}</span>
          <span className="hidden md:inline">{contact.phone}</span>
        </a>
        <LocalizedClientLink
          href={`/interior/quote?tour=${tourId}`}
          className="bg-primary hover:bg-primary/90 focus-visible:ring-ring flex h-[52px] flex-1 items-center justify-center rounded-xl text-[16px] font-bold text-white focus-visible:ring-2 focus-visible:outline-none md:w-60 md:flex-none"
        >
          {t("cta")}
        </LocalizedClientLink>
      </div>
    </div>
  )
}
