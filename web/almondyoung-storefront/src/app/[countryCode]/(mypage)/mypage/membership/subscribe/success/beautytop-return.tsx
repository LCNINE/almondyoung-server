"use client"

import { useTranslations } from "next-intl"
import { useEffect, useRef, useState, type ReactNode } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { takeReturnShop } from "@/domains/beautytop/flow/return-shop"

export function BeautytopReturn({ children }: { children: ReactNode }) {
  const t = useTranslations("mypage.membershipSubscribe")
  const taken = useRef(false)
  const [shopId, setShopId] = useState<number | null>(null)

  useEffect(() => {
    if (taken.current) return

    taken.current = true
    setShopId(takeReturnShop(window.sessionStorage))
  }, [])

  if (shopId === null) return children

  return (
    <div className="flex flex-col items-center gap-3">
      <LocalizedClientLink
        href={`/beautytop/${shopId}`}
        className="block w-full rounded-md bg-amber-500 px-4 py-3 text-center text-sm leading-5 font-semibold text-white transition-colors hover:bg-amber-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600"
      >
        {t("beautytopReturn")}
      </LocalizedClientLink>
      <LocalizedClientLink
        href="/"
        className="text-muted-foreground px-3 py-2 text-sm underline-offset-4 hover:underline"
      >
        {t("continueShopping")}
      </LocalizedClientLink>
    </div>
  )
}
