"use client"

import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  OPENING_CATEGORY_KEYS,
  OPENING_GUGUN,
  openingPath,
  type OpeningCategory,
} from "@/lib/beautytop/opening-areas"
import { cn } from "@/lib/utils"
import { BetaBadge } from "../parts/beta-badge"
import { BottomBar, BottomButton } from "../parts/bottom-button"
import { FlowHeader } from "../parts/flow-header"
import styles from "../parts/flow.module.css"

export function OpeningPickStep({
  initialCategory,
  initialGugun,
}: {
  initialCategory: OpeningCategory
  initialGugun: string | null
}) {
  const t = useTranslations("beautytop.opening")
  const tc = useTranslations("beautytopFlow.common")
  const [category, setCategory] = useState(initialCategory)
  const [gugun, setGugun] = useState(initialGugun)

  return (
    <>
      <FlowHeader brand back={{ href: "/beautytop", label: tc("back") }} />
      <div className="flex flex-col gap-[10px] px-6 pt-3">
        <span className="flex items-center gap-2 text-[15px] font-bold text-[#4e5968]">
          {t("radar")}
          <BetaBadge />
        </span>
        <h1 className="m-0 text-[26px] leading-9 font-bold">
          {t.rich("pickTitle", { br: () => <br /> })}
        </h1>
      </div>
      <div
        role="group"
        aria-label={t("categoryGroup")}
        className={cn(styles.rise, "flex flex-wrap gap-2 px-6 pt-6")}
        style={{ animationDelay: "100ms" }}
      >
        {OPENING_CATEGORY_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === category}
            onClick={() => setCategory(key)}
            className={cn(
              styles.press,
              "h-11 rounded-full px-4 text-[16px] font-bold",
              key === category
                ? "bg-[#191f28] text-white"
                : "bg-[#f2f4f6] text-[#191f28]"
            )}
          >
            {key}
          </button>
        ))}
      </div>
      <div
        role="group"
        aria-label={t("gugunGroup")}
        className={cn(
          styles.rise,
          "grid grid-cols-4 gap-2 px-6 pt-5 lg:grid-cols-5"
        )}
        style={{ animationDelay: "180ms" }}
      >
        {OPENING_GUGUN.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={name === gugun}
            onClick={() => setGugun(name)}
            className={cn(
              styles.press,
              "h-11 rounded-xl text-[15px]",
              name === gugun
                ? "bg-[#1b64da] font-bold text-white"
                : "bg-[#f2f4f6] font-semibold text-[#191f28]"
            )}
          >
            {name}
          </button>
        ))}
      </div>
      <BottomBar>
        <BottomButton
          href={gugun ? openingPath(gugun, category) : undefined}
          disabled={!gugun}
        >
          {gugun ? t("pickNext", { gugun, category }) : t("pickNone")}
        </BottomButton>
      </BottomBar>
    </>
  )
}
