"use client"

import { usePathname, useSearchParams } from "next/navigation"
import { useEffect, type ReactNode } from "react"
import { useCountryCode } from "@/hooks/use-country-code"
import type { BeautyTopAccess } from "@/lib/beautytop/access"
import { loginHref } from "../login-href"
import { FlowFrame } from "../parts/flow-frame"
import { MaskedResult } from "./masked-result"
import { PremiumGate } from "./premium-gate"

type ShopAccessProps = {
  access: BeautyTopAccess
  shopId: number
  children: ReactNode
}

export function ShopAccess({ access, shopId, children }: ShopAccessProps) {
  const countryCode = useCountryCode()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const name = searchParams.get("name")
  const query = searchParams.toString()
  const path = `${pathname.replace(new RegExp(`^/${countryCode}`), "")}${query ? `?${query}` : ""}`

  useEffect(() => {
    if (access === "anonymous")
      window.location.assign(loginHref(countryCode, path))
  }, [access, countryCode, path])

  if (access === "anonymous") return null
  if (access === "nonMember")
    return (
      <FlowFrame shopName={name ?? undefined}>
        {pathname.endsWith("/lock") ? (
          children
        ) : (
          <MaskedResult shopId={shopId} name={name} />
        )}
      </FlowFrame>
    )

  return (
    <PremiumGate
      shopId={shopId}
      name={name}
      path={path}
      wide={pathname.endsWith("/area")}
      lockPage={pathname.endsWith("/lock")}
    >
      {children}
    </PremiumGate>
  )
}
