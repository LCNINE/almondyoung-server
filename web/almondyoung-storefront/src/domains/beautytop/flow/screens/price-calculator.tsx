"use client"

import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  calculatorLine,
  PRICE_MAX,
  PRICE_MIN,
  PRICE_STEP,
} from "../model/price"
import { SlotNumber } from "../parts/slot-number"
import { cn } from "@/lib/utils"
import styles from "../parts/flow.module.css"

const stepButton =
  "size-14 shrink-0 rounded-full bg-white text-[28px] font-bold text-[#191f28] disabled:opacity-30"

export function PriceCalculator({ current }: { current: number }) {
  const t = useTranslations("beautytopFlow.price")
  const [next, setNext] = useState(
    Math.min(PRICE_MAX, Math.max(PRICE_MIN, current))
  )
  const line = calculatorLine(current, next)
  const [first, second] =
    line.kind === "same"
      ? [t("lineSame1"), t("lineSame2")]
      : line.kind === "up"
        ? [t("lineUp1", { lose: line.lose }), t("lineUp2")]
        : [t("lineDown1", { need: line.need }), t("lineDown2")]

  return (
    <div
      className={cn(
        styles.rise,
        "mx-5 mt-7 flex flex-col gap-5 rounded-[24px] bg-[#f2f4f6] px-5 py-6"
      )}
      style={{ animationDelay: "220ms" }}
    >
      <span className="px-1 text-[18px] font-bold">{t("calcTitle")}</span>
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          aria-label={t("down")}
          disabled={next <= PRICE_MIN}
          onClick={() => setNext((v) => Math.max(PRICE_MIN, v - PRICE_STEP))}
          className={cn(styles.press, stepButton)}
        >
          −
        </button>
        <span
          aria-live="polite"
          className="text-[30px] font-extrabold tabular-nums"
        >
          {t.rich("won", { n: () => <SlotNumber key={next} value={next} /> })}
        </span>
        <button
          type="button"
          aria-label={t("up")}
          disabled={next >= PRICE_MAX}
          onClick={() => setNext((v) => Math.min(PRICE_MAX, v + PRICE_STEP))}
          className={cn(styles.press, stepButton)}
        >
          +
        </button>
      </div>
      <div className="flex flex-col gap-[2px] rounded-2xl bg-white px-4 py-[18px] text-center text-[18px] leading-7 font-bold">
        <span className="text-[#1b64da]">{first}</span>
        <span>{second}</span>
      </div>
    </div>
  )
}
