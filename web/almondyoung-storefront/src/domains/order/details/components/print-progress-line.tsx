"use client"

import { useTranslations } from "next-intl"
import type { PrintProgress } from "@/lib/types/ui/print-orders"

const STATUS_KEY = {
  received: "received",
  in_production: "inProduction",
  shipped: "shipped",
  delivered: "delivered",
} as const

// 인쇄 줄이 지금 어느 단계인지 한 단어로, 출고 뒤엔 송장도 같이 보여 준다
export function PrintProgressLine({ progress }: { progress: PrintProgress }) {
  const t = useTranslations("mypage.order.printProgress")
  const key = STATUS_KEY[progress.status]

  if (!key) return null

  return (
    <p className="text-muted-foreground mt-2 flex flex-wrap gap-x-2 text-[13px]">
      <span className="text-foreground font-bold">{t(key)}</span>
      {progress.trackingNumber ? (
        <span>{t("tracking", { number: progress.trackingNumber })}</span>
      ) : null}
    </p>
  )
}
