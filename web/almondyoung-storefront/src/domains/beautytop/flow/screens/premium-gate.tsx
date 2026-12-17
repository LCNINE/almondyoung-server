"use client"

import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { useCountryCode } from "@/hooks/use-country-code"
import {
  acknowledgePremiumUse,
  BeautyTopError,
  openPremium,
} from "@/lib/beautytop/client"
import { loginHref } from "../login-href"
import { FlowFrame } from "../parts/flow-frame"
import { ConfirmStep } from "./confirm-step"
import { LoadingStep } from "./loading-step"
import { MaskedResult } from "./masked-result"
import { WaitStep } from "./wait-step"

type Gate =
  | { kind: "opening" }
  | { kind: "open" }
  | { kind: "confirm"; days: number | null; busy: boolean }
  | { kind: "masked"; days: number | null }
  | { kind: "membershipRequired" }
  | { kind: "wait"; seconds: number; auto: boolean }

type PremiumGateProps = {
  shopId: number
  name: string | null
  path: string
  wide: boolean
  lockPage: boolean
  children: ReactNode
}

export function PremiumGate({
  shopId,
  name,
  path,
  wide,
  lockPage,
  children,
}: PremiumGateProps) {
  const t = useTranslations("beautytopFlow.common")
  const countryCode = useCountryCode()
  const router = useRouter()
  const [gate, setGate] = useState<Gate>({ kind: "opening" })
  const waits = useRef(0)
  const pathRef = useRef(path)
  pathRef.current = path
  const back = name
    ? {
        href: `/beautytop/search?q=${encodeURIComponent(name)}`,
        label: t("toPick"),
      }
    : { href: "/beautytop", label: t("toStart") }

  const fail = useCallback(
    (error: unknown) => {
      const code = error instanceof BeautyTopError ? error.code : "FAILED"
      if (code === "LOGIN_REQUIRED") {
        window.location.assign(loginHref(countryCode, pathRef.current))
        return
      }
      if (code === "CONFIRMATION_REQUIRED" && error instanceof BeautyTopError) {
        setGate({
          kind: "confirm",
          days: error.withdrawalDaysRemaining,
          busy: false,
        })
        return
      }
      if (code === "MEMBERSHIP_REQUIRED") {
        setGate({ kind: "membershipRequired" })
        return
      }

      setGate({
        kind: "wait",
        seconds: error instanceof BeautyTopError ? error.retryAfterSeconds : 5,
        auto: waits.current++ < 3,
      })
    },
    [countryCode]
  )

  const open = useCallback(() => {
    setGate({ kind: "opening" })
    openPremium().then(() => {
      waits.current = 0
      setGate({ kind: "open" })
    }, fail)
  }, [fail])

  useEffect(() => {
    open()
  }, [open])

  const leaveLock = gate.kind === "open" && lockPage

  useEffect(() => {
    if (leaveLock) router.replace(`/${countryCode}/beautytop/${shopId}`)
  }, [leaveLock, router, countryCode, shopId])

  const acknowledge = (days: number | null) => {
    setGate({ kind: "confirm", days, busy: true })
    acknowledgePremiumUse().then(() => setGate({ kind: "open" }), fail)
  }

  if (gate.kind === "open" && !leaveLock)
    return (
      <FlowFrame variant={wide ? "wide" : "card"} shopName={name ?? undefined}>
        {children}
      </FlowFrame>
    )

  return <FlowFrame shopName={name ?? undefined}>{gateScreen()}</FlowFrame>

  function gateScreen() {
    switch (gate.kind) {
      case "opening":
      case "open":
        return <LoadingStep name={name} />
      case "confirm":
        return (
          <ConfirmStep
            days={gate.days}
            busy={gate.busy}
            back={back}
            onLater={() => setGate({ kind: "masked", days: gate.days })}
            onNow={() => acknowledge(gate.days)}
          />
        )
      case "masked":
        return (
          <MaskedResult
            shopId={shopId}
            name={name}
            onLocked={() =>
              setGate({ kind: "confirm", days: gate.days, busy: false })
            }
          />
        )
      case "membershipRequired":
        return lockPage ? (
          children
        ) : (
          <MaskedResult shopId={shopId} name={name} />
        )
      case "wait":
        return (
          <WaitStep
            seconds={gate.seconds}
            onRetry={open}
            back={back}
            autoRetries={gate.auto ? 1 : 0}
          />
        )
    }
  }
}
