import { Metadata } from "next"
import React from "react"
import { getTranslations } from "next-intl/server"
import { MainHeader } from "@/components/layout/header/main-header"
import { MobileBackHeader } from "@/components/layout/header/m-back-header"
import { getBaseURL } from "@lib/utils/env"
import { NOINDEX } from "@lib/seo"

export const metadata: Metadata = {
  metadataBase: new URL(getBaseURL()),
  robots: NOINDEX,
}

export default async function CartLayout(props: {
  children: React.ReactNode
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params
  const t = await getTranslations("cart.header")

  return (
    <div className="bg-muted flex min-h-screen flex-col">
      {/* PC 헤더 */}
      <div className="hidden md:block">
        <MainHeader showSeasonTheme={false} />
      </div>

      {/* 모바일 헤더 */}
      <div className="md:hidden">
        <MobileBackHeader title={t("title")} fallbackHref={`/${countryCode}`} />
      </div>

      <div className="container mx-auto pt-16 md:max-w-[1280px] md:px-[32px] md:py-8 md:pt-8">
        {props.children}
      </div>
    </div>
  )
}
