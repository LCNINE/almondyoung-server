"use client"

import { useTranslations } from "next-intl"
import { BeautyTopError } from "@/lib/beautytop/client"
import { cn } from "@/lib/utils"
import { seoulDay } from "../model/dates"
import {
  areaOf,
  neighborRanks,
  pickRankScopes,
  resultCase,
  reviewsToPass,
  type RankScopes,
} from "../model/rank"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"
import { Footnote } from "../parts/footnote"
import { SlotNumber } from "../parts/slot-number"
import styles from "../parts/flow.module.css"
import {
  ourReviews,
  useFlowPosition,
  useFlowShop,
  useRankAt,
} from "../use-flow-data"
import type { Area } from "../model/rank"
import { LoadingStep } from "./loading-step"
import { WaitStep } from "./wait-step"

const won = (value: number) => value.toLocaleString("ko-KR")

function NeighborList({
  area,
  ranks,
  below,
}: {
  area: Area
  ranks: number[]
  below: boolean
}) {
  const t = useTranslations("beautytopFlow.rank")
  const first = useRankAt(area, ranks[0] ?? null)
  const second = useRankAt(area, ranks[1] ?? null)
  const rows = [
    { rank: ranks[0], item: first.data },
    { rank: ranks[1], item: second.data },
  ].flatMap(({ rank, item }) => (rank && item ? [{ rank, item }] : []))
  if (rows.length === 0) return null

  return (
    <>
      <div className="mt-3 h-3 bg-[#f2f4f6]" />
      <div className="px-6 pt-5 pb-1 text-[15px] font-bold text-[#4e5968]">
        {t(below ? "below" : "above")}
      </div>
      {rows.map(({ rank, item }, i) => (
        <div
          key={rank}
          className={cn(
            styles.rise,
            "flex min-h-[60px] items-center gap-[14px] px-6"
          )}
          style={{ animationDelay: `${460 + i * 80}ms` }}
        >
          <span className="w-9 shrink-0 text-[17px] font-bold">
            {t("neighborRank", { rank })}
          </span>
          <span className="min-w-0 flex-1 truncate text-[17px]">
            {item.name}
          </span>
          {typeof item.visitor_reviews === "number" && (
            <span className="text-[15px] text-[#4e5968] tabular-nums">
              {t("neighborReviews", { count: won(item.visitor_reviews) })}
            </span>
          )}
        </div>
      ))}
    </>
  )
}

export function RankStep({ shopId }: { shopId: number }) {
  const t = useTranslations("beautytopFlow")
  const shop = useFlowShop(shopId)
  const position = useFlowPosition(shopId)
  const area = position.data ? areaOf(position.data) : null
  const scopes: RankScopes =
    position.data && area ? pickRankScopes(position.data, area) : {}
  const reviews = ourReviews(shop.data)
  const kase = resultCase(scopes, reviews)
  const gu = scopes.guCategory
  const ready = !!shop.data && !!position.data
  const neighbor = useRankAt(
    area,
    kase === "ranked" ? (gu?.rank ?? 0) - 1 : kase === "first" ? 2 : null,
    ready
  )
  const back = { href: `/beautytop/${shopId}`, label: t("common.toResult") }

  const failed = shop.error ?? position.error
  if (failed)
    return (
      <WaitStep
        seconds={
          failed instanceof BeautyTopError ? failed.retryAfterSeconds : 5
        }
        onRetry={() => {
          shop.refetch()
          position.refetch()
        }}
        back={back}
      />
    )
  if (!shop.data || !position.data) return <LoadingStep />

  const em = (chunks: React.ReactNode) => (
    <span className="text-[#1b64da]">{chunks}</span>
  )
  const above = neighbor.data?.visitor_reviews
  const toPass =
    kase === "ranked" && reviews !== null && typeof above === "number"
      ? reviewsToPass(reviews, above)
      : null
  const title = (() => {
    if (kase === "ranked" && gu && toPass !== null && toPass > 0)
      return t.rich("rank.titleRanked", {
        rank: gu.rank - 1,
        em,
        br: () => <br />,
        n: () => <SlotNumber value={toPass} />,
      })
    if (kase === "ranked" && gu && area)
      return t.rich("rank.titlePlace", {
        gugun: area.gugun,
        rank: gu.rank,
        em,
        br: () => <br />,
      })
    if ((kase === "first" || kase === "onlyShop") && area)
      return t.rich("rank.titleFirst", {
        gugun: area.gugun,
        em,
        br: () => <br />,
      })

    return null
  })()
  const sub =
    kase === "first" && reviews !== null && typeof above === "number"
      ? reviews > above
        ? t("rank.subFirst", { count: won(reviews - above) })
        : undefined
      : kase === "onlyShop"
        ? undefined
        : reviews !== null
          ? t("rank.subReviews", { count: won(reviews) })
          : undefined

  const lines = (
    [
      ["guCategory", scopes.guCategory],
      ["guAll", scopes.guAll],
      ["nationCategory", scopes.nationCategory],
      ["nationAll", scopes.nationAll],
    ] as const
  ).flatMap(([key, r]) => (r ? [[key, r] as const] : []))
  const neighbors = gu ? neighborRanks(kase, gu.rank, gu.total) : []
  const rankedDay = position.data.metrics_updated_at
    ? seoulDay(position.data.metrics_updated_at)
    : null

  return (
    <>
      <FlowHeader back={back} />
      {title ? (
        <FlowTitle title={title} sub={sub} />
      ) : (
        <FlowTitle title={t("result.noRank")} sub={t("result.noRankHint")} />
      )}
      <div className="flex flex-col pt-5">
        {lines.map(([key, r], i) => (
          <div
            key={key}
            className={cn(
              styles.rise,
              "flex min-h-16 items-center justify-between gap-3 px-6"
            )}
            style={{ animationDelay: `${100 + i * 80}ms` }}
          >
            <span className="text-[17px] text-[#4e5968]">
              {t(`rank.${key}`, {
                gugun: area?.gugun ?? "",
                category: area?.category ?? "",
              })}
            </span>
            <span className="text-[20px] leading-6 font-bold">
              {t.rich("rank.place", {
                total: won(r.total),
                n: () => <SlotNumber value={r.rank} />,
                muted: (chunks) => (
                  <span className="text-[15px] font-normal text-[#4e5968]">
                    {chunks}
                  </span>
                ),
              })}
            </span>
          </div>
        ))}
      </div>
      {area && neighbors.length > 0 && (
        <NeighborList area={area} ranks={neighbors} below={kase === "first"} />
      )}
      <Footnote>
        {rankedDay
          ? `${t("rank.footnote")} · ${t("common.rankedAt", rankedDay)}`
          : t("rank.footnote")}
      </Footnote>
    </>
  )
}
