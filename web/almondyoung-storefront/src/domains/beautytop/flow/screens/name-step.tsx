"use client"

import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useCountryCode } from "@/hooks/use-country-code"
import { loginHref, searchPath } from "../login-href"
import { BetaBadge } from "../parts/beta-badge"
import { BottomBar, BottomButton } from "../parts/bottom-button"
import { FlowRow } from "../parts/flow-row"
import { FlowTitle } from "../parts/flow-title"
import styles from "../parts/flow.module.css"

export function NameStep({
  initial,
  signedIn,
}: {
  initial: string
  signedIn: boolean
}) {
  const t = useTranslations("beautytopFlow.main")
  const router = useRouter()
  const countryCode = useCountryCode()
  const [name, setName] = useState(initial)
  const term = name.trim()
  const ready = term.length >= 2

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!ready) return

    const path = searchPath(term)
    router.push(
      signedIn ? `/${countryCode}${path}` : loginHref(countryCode, path)
    )
  }

  return (
    <form onSubmit={submit} className="flex flex-1 flex-col">
      <FlowTitle title={t.rich("title", { br: () => <br /> })} sub={t("sub")} />
      <div
        className={`${styles.rise} flex flex-col gap-2 px-6 pt-9`}
        style={{ animationDelay: "120ms" }}
      >
        <label
          htmlFor="beautytop-shop-name"
          className="text-[14px] text-[#4e5968]"
        >
          {t("label")}
        </label>
        <input
          id="beautytop-shop-name"
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={40}
          autoComplete="off"
          aria-describedby={ready ? undefined : "beautytop-shop-name-hint"}
          className="h-14 rounded-none border-0 border-b-2 border-[#1b64da] bg-white p-0 text-[24px] font-bold text-[#191f28] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#1b64da]"
        />
        {!ready && (
          <p
            id="beautytop-shop-name-hint"
            className="m-0 text-[14px] leading-5 text-[#4e5968]"
          >
            {t("tooShort")}
          </p>
        )}
      </div>
      <div className="mt-auto pt-6">
        <div className="mx-5 h-px bg-[#f2f4f6]" />
        <div className="pt-2">
          <FlowRow
            href="/beautytop/opening"
            title={
              <span className="flex items-center gap-2">
                {t("noShop")}
                <BetaBadge />
              </span>
            }
            sub={t("noShopSub")}
            delay={240}
          />
        </div>
        <BottomBar>
          <BottomButton type="submit" disabled={!ready}>
            {t("next")}
          </BottomButton>
        </BottomBar>
      </div>
    </form>
  )
}
