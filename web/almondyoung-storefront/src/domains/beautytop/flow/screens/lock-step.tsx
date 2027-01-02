"use client"

import { useTranslations } from "next-intl"
import { useCountryCode } from "@/hooks/use-country-code"
import { loginHref } from "../login-href"
import { BottomButton } from "../parts/bottom-button"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"
import styles from "../parts/flow.module.css"
import { rememberReturnShop } from "../return-shop"

export function LockStep({ shopId }: { shopId: number }) {
  const t = useTranslations("beautytopFlow")
  const countryCode = useCountryCode()
  const checks = [t("lock.check1"), t("lock.check2"), t("lock.check3")]

  const join = () => {
    rememberReturnShop(window.sessionStorage, shopId)
    window.location.assign(loginHref(countryCode, "/mypage/membership"))
  }

  return (
    <>
      <FlowHeader
        back={{ href: `/beautytop/${shopId}`, label: t("common.toResult") }}
      />
      <FlowTitle
        title={t.rich("lock.title", { br: () => <br /> })}
        sub={t("lock.sub")}
      />
      <ul className="m-0 flex list-none flex-col px-6 pt-5">
        {checks.map((check, i) => (
          <li
            key={i}
            className={`${styles.rise} flex min-h-14 items-center gap-[14px]`}
            style={{ animationDelay: `${100 + i * 100}ms` }}
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#1b64da"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="shrink-0"
            >
              <path d="M5 12l5 5 9-10" />
            </svg>
            <span className="text-[18px] font-bold">{check}</span>
          </li>
        ))}
      </ul>
      <p className="m-0 mt-auto px-6 pt-4 text-[13px] leading-5 text-[#4e5968]">
        {t("lock.refund")}
      </p>
      <div className="px-5 pt-4 pb-6">
        <BottomButton onClick={join}>{t("lock.join")}</BottomButton>
      </div>
    </>
  )
}
