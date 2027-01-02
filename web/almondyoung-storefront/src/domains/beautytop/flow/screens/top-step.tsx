"use client"

import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { useCountryCode } from "@/hooks/use-country-code"
import { BeautyTopError } from "@/lib/beautytop/client"
import { cn } from "@/lib/utils"
import { barWidths } from "../model/area"
import { seoulDay } from "../model/dates"
import { initialService, orderedServices } from "../model/price"
import { areaOf, pickRankScopes, resultCase } from "../model/rank"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"
import { Footnote } from "../parts/footnote"
import styles from "../parts/flow.module.css"
import {
  ourReviews,
  useFlowPosition,
  useFlowShop,
  usePriceComparison,
  useRankAt,
} from "../use-flow-data"
import { LoadingStep } from "./loading-step"
import { WaitStep } from "./wait-step"

const won = (value: number) => value.toLocaleString("ko-KR")

function Bar({
  label,
  value,
  width,
  color,
  delay,
}: {
  label: string
  value: string
  width: number
  color: string
  delay: number
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-between text-[16px]">
        <span>{label}</span>
        <span className="font-bold tabular-nums">{value}</span>
      </div>
      <div className="h-[14px] rounded-[7px] bg-[#f2f4f6]">
        <div
          className={cn(styles.bar, "h-[14px] rounded-[7px]")}
          style={{
            width: `${width}%`,
            background: color,
            animationDelay: `${delay}ms`,
          }}
        />
      </div>
    </div>
  )
}

function CompareRow({
  label,
  top,
  ours,
  delay,
}: {
  label: string
  top: string
  ours: string
  delay: number
}) {
  return (
    <div
      className={cn(
        styles.rise,
        "flex min-h-[72px] items-center justify-between gap-3 px-6"
      )}
      style={{ animationDelay: `${delay}ms` }}
    >
      <span className="text-[17px] text-[#4e5968]">{label}</span>
      <span className="flex flex-col items-end gap-[2px]">
        <span className="text-[18px] font-bold text-[#1b64da]">{top}</span>
        <span className="text-[15px] text-[#4e5968]">{ours}</span>
      </span>
    </div>
  )
}

export function TopStep({ shopId }: { shopId: number }) {
  const t = useTranslations("beautytopFlow")
  const router = useRouter()
  const countryCode = useCountryCode()
  const shop = useFlowShop(shopId)
  const position = useFlowPosition(shopId)
  const area = position.data ? areaOf(position.data) : null
  const scopes =
    position.data && area ? pickRankScopes(position.data, area) : {}
  const reviews = ourReviews(shop.data)
  const kase = resultCase(scopes, reviews)
  const ready = !!shop.data && !!position.data
  const mine = kase === "first" || kase === "onlyShop"
  const leader = useRankAt(area, 1, ready && !mine)
  const topShop = useFlowShop(leader.data?.id)
  const prices = usePriceComparison(area, !!topShop.data)
  const back = { href: `/beautytop/${shopId}`, label: t("common.toResult") }

  useEffect(() => {
    if (ready && mine)
      router.replace(`/${countryCode}/beautytop/${shopId}/rank`)
  }, [ready, mine, router, countryCode, shopId])

  const failed = shop.error ?? position.error ?? leader.error ?? topShop.error
  if (failed)
    return (
      <WaitStep
        seconds={
          failed instanceof BeautyTopError ? failed.retryAfterSeconds : 5
        }
        onRetry={() => {
          shop.refetch()
          position.refetch()
          leader.refetch()
          topShop.refetch()
        }}
        back={back}
      />
    )
  if (
    !ready ||
    mine ||
    (area && leader.data === undefined) ||
    (leader.data && !topShop.data)
  )
    return <LoadingStep />
  if (!area || !leader.data || !topShop.data)
    return (
      <>
        <FlowHeader back={back} />
        <FlowTitle title={t("result.noRank")} sub={t("result.noRankHint")} />
      </>
    )

  const topReviews = leader.data.visitor_reviews
  const widths =
    typeof topReviews === "number"
      ? barWidths(topReviews, reviews ?? 0)
      : null
  const ourOption = prices.data
    ? initialService(
        orderedServices(prices.data.groups ?? [], shop.data.prices ?? [])
      )
    : null
  const topOption = ourOption
    ? orderedServices([], topShop.data.prices ?? []).find(
        (o) => o.serviceId === ourOption.serviceId
      )
    : undefined
  const topGap =
    topShop.data.posting?.status === "STALE"
      ? null
      : (topShop.data.posting?.median_gap_days ?? null)
  const ourGap = shop.data.posting?.median_gap_days ?? null
  const rankedDay = position.data?.metrics_updated_at
    ? seoulDay(position.data.metrics_updated_at)
    : null

  return (
    <>
      <FlowHeader back={back} />
      <FlowTitle
        title={t.rich("top.title", {
          gugun: area.gugun,
          name: leader.data.name,
          br: () => <br />,
          em: (chunks) => <span className="text-[#1b64da]">{chunks}</span>,
        })}
        sub={t("top.sub")}
      />
      {widths && typeof topReviews === "number" && (
        <div className="mx-5 mt-6 flex flex-col gap-5 rounded-[24px] bg-[#f2f4f6] p-6">
          <span className="text-[18px] font-bold">{t("top.reviews")}</span>
          <Bar
            label={t("top.topShop")}
            value={t("top.count", { count: won(topReviews) })}
            width={widths.ours}
            color="#1b64da"
            delay={200}
          />
          {reviews !== null ? (
            <Bar
              label={t("top.ourShop")}
              value={t("top.count", { count: won(reviews) })}
              width={widths.average}
              color="#191f28"
              delay={350}
            />
          ) : (
            <div className="flex justify-between text-[16px]">
              <span>{t("top.ourShop")}</span>
              <span className="text-[#4e5968]">{t("top.ourReviewsNone")}</span>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-col pt-3">
        {ourOption && topOption && (
          <CompareRow
            label={t("top.price", { service: ourOption.name })}
            top={t("top.topPrice", { price: won(topOption.ourPrice) })}
            ours={t("top.ourPrice", { price: won(ourOption.ourPrice) })}
            delay={450}
          />
        )}
        {topGap !== null && (
          <CompareRow
            label={t("top.posting")}
            top={t("top.topPosting", { days: topGap })}
            ours={
              ourGap !== null
                ? t("top.ourPosting", { days: ourGap })
                : t("top.ourPostingNone")
            }
            delay={540}
          />
        )}
      </div>
      <Footnote>
        {rankedDay
          ? `${t("top.footnote")} · ${t("common.rankedAt", rankedDay)}`
          : t("top.footnote")}
      </Footnote>
    </>
  )
}
