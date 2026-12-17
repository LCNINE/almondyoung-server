"use client"

import { ChevronDown } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { BeautyTopError } from "@/lib/beautytop/client"
import { seoulDay } from "../model/dates"
import {
  initialService,
  neighborhoodTop,
  orderedServices,
  priceVerdict,
} from "../model/price"
import { areaOf } from "../model/rank"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"
import { Footnote } from "../parts/footnote"
import {
  useFlowPosition,
  useFlowShop,
  usePriceComparison,
} from "../use-flow-data"
import { LoadingStep } from "./loading-step"
import { PriceCalculator } from "./price-calculator"
import { ServiceSheet } from "./service-sheet"
import { WaitStep } from "./wait-step"

const won = (value: number) => value.toLocaleString("ko-KR")

export function PriceStep({ shopId }: { shopId: number }) {
  const t = useTranslations("beautytopFlow")
  const shop = useFlowShop(shopId)
  const position = useFlowPosition(shopId)
  const area = position.data ? areaOf(position.data) : null
  const prices = usePriceComparison(area, !!shop.data)
  const [picked, setPicked] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const back = { href: `/beautytop/${shopId}`, label: t("common.toResult") }

  const failed = shop.error ?? position.error ?? prices.error
  if (failed)
    return (
      <WaitStep
        seconds={
          failed instanceof BeautyTopError ? failed.retryAfterSeconds : 5
        }
        onRetry={() => {
          shop.refetch()
          position.refetch()
          prices.refetch()
        }}
        back={back}
      />
    )
  if (!shop.data || !position.data || (area && !prices.data))
    return <LoadingStep />

  const groups = prices.data?.groups ?? []
  const options = orderedServices(groups, shop.data.prices ?? [])
  const option =
    options.find((o) => o.serviceId === picked) ?? initialService(options)
  const em = (chunks: React.ReactNode) => (
    <span className="text-[#1b64da]">{chunks}</span>
  )
  const br = () => <br />

  if (!option) {
    const top = neighborhoodTop(groups)

    return (
      <>
        <FlowHeader back={back} />
        {top?.median != null ? (
          <FlowTitle
            title={t.rich("price.titleNone", {
              service: top.name,
              price: won(top.median),
              em,
              br,
            })}
            sub={t("price.subNone")}
          />
        ) : (
          <FlowTitle title={t("price.titleEmpty")} />
        )}
      </>
    )
  }

  const verdict = priceVerdict(option)
  const day = option.newestObservedAt ? seoulDay(option.newestObservedAt) : null
  const base = { service: option.name, price: won(option.ourPrice), em, br }
  const title = !verdict
    ? t.rich("price.titleOnly", base)
    : verdict.kind === "same"
      ? t.rich("price.titleSame", base)
      : t.rich("price.titleGap", {
          ...base,
          gap: won(verdict.gap),
          kind: verdict.kind,
        })
  const scope = {
    gugun: area?.gugun ?? "",
    category: area?.category ?? "",
    brands: option.brands,
  }
  const sub = !verdict
    ? t("price.subOnly")
    : day
      ? t("price.subGap", { ...scope, ...day })
      : t("price.subGapNoDay", scope)

  return (
    <>
      <FlowHeader back={back} />
      <div className="px-6 pt-1">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setSheetOpen(true)}
          className="-ml-3 flex min-h-10 items-center gap-[6px] rounded-xl bg-[#f2f4f6] px-3 text-[15px] font-bold text-[#4e5968]"
        >
          {t("price.chip", { service: option.name })}
          <ChevronDown aria-hidden="true" className="size-4" />
        </button>
      </div>
      <FlowTitle title={title} sub={sub} />
      <PriceCalculator key={option.serviceId} current={option.ourPrice} />
      <Footnote>{t("price.footnote")}</Footnote>
      {sheetOpen && (
        <ServiceSheet
          options={options}
          selected={option.serviceId}
          onPick={(id) => {
            setPicked(id)
            setSheetOpen(false)
          }}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </>
  )
}
