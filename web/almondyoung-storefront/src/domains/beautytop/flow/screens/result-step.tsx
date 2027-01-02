"use client"

import { useTranslations } from "next-intl"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { cn } from "@/lib/utils"
import { crowdVerdict, recentQuarter } from "../model/area"
import { seoulDay } from "../model/dates"
import { initialService, orderedServices, priceVerdict } from "../model/price"
import {
  areaOf,
  pickRankScopes,
  resultCase,
  reviewChange,
  reviewsToPass,
} from "../model/rank"
import { FlowHeader, HeaderLink } from "../parts/flow-header"
import { FlowRow } from "../parts/flow-row"
import { Footnote } from "../parts/footnote"
import { SlotNumber } from "../parts/slot-number"
import styles from "../parts/flow.module.css"
import {
  ourReviews,
  useAreaLifecycle,
  useAreaMarket,
  useFlowPosition,
  useFlowShop,
  usePriceComparison,
  useRankAt,
} from "../use-flow-data"
import { LoadingStep } from "./loading-step"
import { WaitStep } from "./wait-step"
import { BeautyTopError } from "@/lib/beautytop/client"

const won = (value: number) => value.toLocaleString("ko-KR")

export function ResultStep({
  shopId,
  name,
}: {
  shopId: number
  name: string | null
}) {
  const t = useTranslations("beautytopFlow")
  const shop = useFlowShop(shopId)
  const position = useFlowPosition(shopId)
  const area = position.data ? areaOf(position.data) : null
  const scopes =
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
  const top = useRankAt(
    area,
    1,
    ready && kase !== "first" && kase !== "onlyShop"
  )
  const prices = usePriceComparison(area, ready)
  const ranksSettled = !neighbor.isFetching && !top.isFetching
  const { gu: guMarket, sido: sidoMarket } = useAreaMarket(area, ranksSettled)
  const lifecycle = useAreaLifecycle(area, ranksSettled)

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
        back={{ href: "/beautytop", label: t("common.toStart") }}
      />
    )
  if (!shop.data || !position.data) return <LoadingStep name={name} />

  const change = reviewChange(shop.data)
  const changeDay = change ? seoulDay(change.previousAt) : null
  const rankedDay = position.data.metrics_updated_at
    ? seoulDay(position.data.metrics_updated_at)
    : null
  const clickable = kase === "ranked" || kase === "first"

  const rankSub = (() => {
    const above = neighbor.data?.visitor_reviews
    if (reviews === null || typeof above !== "number") return undefined

    if (kase === "ranked" && gu) {
      const count = reviewsToPass(reviews, above)

      return count > 0
        ? t("result.rowRankRanked", { count: won(count), rank: gu.rank - 1 })
        : undefined
    }
    if (kase === "first" && reviews > above)
      return t("result.rowRankFirst", { count: won(reviews - above) })

    return undefined
  })()

  const topTitle = area
    ? t("result.rowTop", { gugun: area.gugun })
    : t("result.rowTopNoArea")
  const topSub =
    kase === "first" || kase === "onlyShop"
      ? t("result.rowTopMine")
      : top.data
        ? t("result.rowTopSub", {
            name: top.data.name,
            count: won(top.data.visitor_reviews ?? 0),
          })
        : undefined

  const priceSub = (() => {
    if (area && !prices.data) return undefined

    const option = initialService(
      orderedServices(prices.data?.groups ?? [], shop.data.prices ?? [])
    )
    if (!option) return t("result.rowPriceNone")

    const verdict = priceVerdict(option)
    const base = { service: option.name, price: won(option.ourPrice) }
    if (!verdict) return t("result.rowPriceOnly", base)
    if (verdict.kind === "same") return t("result.rowPriceSame", base)

    return t(
      verdict.kind === "cheaper"
        ? "result.rowPriceCheaper"
        : "result.rowPricePricier",
      { ...base, gap: won(verdict.gap) }
    )
  })()

  const areaSub = (() => {
    const ours = guMarket.data?.residents_per_shop
    const average = sidoMarket.data?.residents_per_shop
    if (area && typeof ours === "number" && typeof average === "number") {
      const crowd = crowdVerdict(ours, average)
      const key =
        crowd === "less"
          ? "result.rowAreaLess"
          : crowd === "more"
            ? "result.rowAreaMore"
            : "result.rowAreaAverage"

      return t(key, { category: area.category })
    }
    const quarter = lifecycle.data?.available
      ? recentQuarter(lifecycle.data.monthly ?? [])
      : null
    if (!quarter) return undefined
    if (quarter.opened === 0 && quarter.closed === 0)
      return t("result.rowAreaQuiet")

    return t("result.rowAreaQuarter", {
      opened: quarter.opened,
      closed: quarter.closed,
    })
  })()

  const card = (
    <>
      <span className="text-[17px] font-bold">{shop.data.name}</span>
      {gu && area && kase !== "onlyShop" && (
        <span className="text-[17px] text-[#4e5968]">
          {t("result.scope", {
            gugun: area.gugun,
            category: area.category,
            total: won(gu.total),
          })}
        </span>
      )}
      {kase === "onlyShop" && area && (
        <span className="pt-[6px] text-[26px] leading-9 font-extrabold">
          {t.rich("result.onlyShop", {
            gugun: area.gugun,
            category: area.category,
            br: () => <br />,
            em: (chunks) => <span className="text-[#1b64da]">{chunks}</span>,
          })}
        </span>
      )}
      {(kase === "ranked" || kase === "first") && gu && (
        <span className="text-[60px] leading-[68px] font-extrabold text-[#1b64da]">
          {t.rich("result.rank", { n: () => <SlotNumber value={gu.rank} /> })}
        </span>
      )}
      {kase === "noRank" && (
        <>
          <span
            className={cn(
              styles.rise,
              "flex items-center pt-[10px] text-[30px] leading-10 font-extrabold"
            )}
            style={{ animationDelay: "180ms" }}
          >
            {t("result.noRank")}
            <span
              aria-hidden="true"
              className="ml-[6px] inline-flex items-center gap-1"
            >
              {[0, 1, 2].map((i) => (
                <i
                  key={i}
                  className={cn(
                    styles.hop,
                    "block size-[6px] rounded-full bg-[#b0b8c1]"
                  )}
                  style={{ animationDelay: `${i * 160}ms` }}
                />
              ))}
            </span>
          </span>
          <span
            className={cn(
              styles.rise,
              "pt-[2px] text-[14px] leading-5 text-[#4e5968]"
            )}
            style={{ animationDelay: "320ms" }}
          >
            {t("result.noRankHint")}
          </span>
        </>
      )}
      {change && changeDay && kase !== "noRank" && (
        <span className="pt-[6px] text-[16px] leading-6">
          {t(
            change.delta > 0
              ? "result.reviewUp"
              : change.delta < 0
                ? "result.reviewDown"
                : "result.reviewSame",
            {
              ...changeDay,
              delta: Math.abs(change.delta),
            }
          )}
        </span>
      )}
    </>
  )
  const cardClass = cn(
    styles.rise,
    "flex flex-col gap-[6px] rounded-[24px] bg-[#f2f4f6] px-6 py-7"
  )

  return (
    <>
      <FlowHeader
        brand
        right={
          <HeaderLink href="/beautytop">{t("common.changeShop")}</HeaderLink>
        }
      />
      <div className="px-5 pt-2">
        {clickable ? (
          <LocalizedClientLink
            href={`/beautytop/${shopId}/rank`}
            className={cn(cardClass, styles.press)}
          >
            {card}
          </LocalizedClientLink>
        ) : (
          <div className={cardClass}>{card}</div>
        )}
      </div>
      <div className="flex flex-col pt-3">
        {clickable && (
          <FlowRow
            href={`/beautytop/${shopId}/rank`}
            title={t("result.rowRank")}
            sub={rankSub}
            delay={150}
          />
        )}
        <FlowRow
          href={
            kase === "first" || kase === "onlyShop"
              ? `/beautytop/${shopId}/rank`
              : `/beautytop/${shopId}/top`
          }
          title={topTitle}
          sub={topSub}
          delay={240}
        />
        <FlowRow
          href={`/beautytop/${shopId}/price`}
          title={t("result.rowPrice")}
          sub={priceSub}
          delay={330}
        />
        <FlowRow
          href={`/beautytop/${shopId}/area`}
          title={t("result.rowArea")}
          sub={areaSub}
          delay={420}
        />
      </div>
      {rankedDay && <Footnote>{t("common.rankedAt", rankedDay)}</Footnote>}
    </>
  )
}
