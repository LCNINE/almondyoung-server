"use client"

import { Check } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import { cn } from "@/lib/utils"
import type { ServiceOption } from "../model/price"
import styles from "../parts/flow.module.css"

const won = (value: number) => value.toLocaleString("ko-KR")

export function ServiceSheet({
  options,
  selected,
  onPick,
  onClose,
}: {
  options: ServiceOption[]
  selected: string
  onPick: (serviceId: string) => void
  onClose: () => void
}) {
  const t = useTranslations("beautytopFlow.price")

  const sheet = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const opener = document.activeElement
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
      if (event.key !== "Tab" || !sheet.current) return

      const items = Array.from(
        sheet.current.querySelectorAll<HTMLElement>("button")
      )
      const first = items[0]
      const last = items[items.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    window.addEventListener("keydown", onKey)

    return () => {
      window.removeEventListener("keydown", onKey)
      if (opener instanceof HTMLElement) opener.focus()
    }
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 lg:absolute">
      <button
        type="button"
        aria-label={t("sheetClose")}
        onClick={onClose}
        className="absolute inset-0 bg-black/40"
      />
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label={t("sheetTitle")}
        className={cn(
          styles.rise,
          "absolute inset-x-0 bottom-0 max-h-[80%] overflow-y-auto rounded-t-[24px] bg-white px-3 pt-3 pb-7"
        )}
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-4 h-1 w-10 rounded-[2px] bg-[#d1d6db]"
        />
        <div className="px-4 pb-2 text-[20px] font-bold">{t("sheetTitle")}</div>
        <div className="px-4 pb-3 text-[15px] text-[#4e5968]">
          {t("sheetSub")}
        </div>
        {options.map((o) => (
          <button
            key={o.serviceId}
            type="button"
            autoFocus={o.serviceId === selected}
            aria-pressed={o.serviceId === selected}
            onClick={() => onPick(o.serviceId)}
            className={cn(
              styles.press,
              "flex min-h-16 w-full items-center gap-3 rounded-2xl px-4 text-left text-[17px] hover:bg-[#f2f4f6]"
            )}
          >
            <span className="flex flex-1 flex-col gap-[2px]">
              <span className="font-bold">{o.name}</span>
              <span className="text-[15px] text-[#4e5968]">
                {o.median !== null
                  ? t("sheetLine", { price: won(o.ourPrice), brands: o.brands })
                  : t("sheetLineNone", { price: won(o.ourPrice) })}
              </span>
            </span>
            <Check
              aria-hidden="true"
              className={cn(
                "size-6 text-[#1b64da]",
                o.serviceId !== selected && "invisible"
              )}
            />
          </button>
        ))}
      </div>
    </div>
  )
}
