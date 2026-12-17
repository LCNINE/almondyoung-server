"use client"

import { ChevronRight, LocateFixed, Minus, Plus, RotateCw } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useRef, useState, type ReactNode } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { BeautyTopError } from "@/lib/beautytop/client"
import { cn } from "@/lib/utils"
import { KakaoMap, type Bbox, type MapControls } from "../kakao-map"
import {
  barWidths,
  bboxAround,
  crowdVerdict,
  recentQuarter,
} from "../model/area"
import { periodMonth } from "../model/dates"
import {
  initialService,
  neighborhoodTop,
  orderedServices,
} from "../model/price"
import { areaOf } from "../model/rank"
import { CardPanel } from "../parts/flow-frame"
import { FlowHeader } from "../parts/flow-header"
import { FlowTitle } from "../parts/flow-title"
import { Footnote } from "../parts/footnote"
import { SlotNumber } from "../parts/slot-number"
import styles from "../parts/flow.module.css"
import {
  mapLayers,
  useAreaLifecycle,
  useAreaMarket,
  useFlowPosition,
  useFlowShop,
  useMapTile,
  usePriceComparison,
} from "../use-flow-data"
import { LoadingStep } from "./loading-step"
import { PinShopCard } from "./pin-shop-card"
import { WaitStep } from "./wait-step"

const muted = (chunks: ReactNode) => (
  <span className="text-[15px] font-normal text-[#4e5968]">{chunks}</span>
)

function ResidentBar({
  label,
  value,
  width,
  color,
  delay,
}: {
  label: string
  value: ReactNode
  width: number
  color: string
  delay: number
}) {
  return (
    <div className="flex flex-col gap-[6px]">
      <div className="flex justify-between text-[15px]">
        <span className="text-[#4e5968]">{label}</span>
        <span className="font-bold">{value}</span>
      </div>
      <div className="h-3 overflow-hidden rounded-[6px] bg-[#f2f4f6]">
        <div
          className={cn(styles.bar, "h-full rounded-[6px]")}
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

function ValueRow({
  label,
  value,
  delay,
}: {
  label: string
  value: ReactNode
  delay: number
}) {
  return (
    <div
      className={cn(
        styles.rise,
        "flex min-h-14 items-center justify-between gap-3 px-6"
      )}
      style={{ animationDelay: `${delay}ms` }}
    >
      <span className="text-[17px] text-[#4e5968]">{label}</span>
      <span className="text-right text-[20px] leading-6 font-bold">
        {value}
      </span>
    </div>
  )
}

export function SearchHere({
  onClick,
  className,
}: {
  onClick: () => void
  className?: string
}) {
  const t = useTranslations("beautytopFlow.area")

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        styles.press,
        "absolute top-4 left-1/2 z-10 flex h-11 -translate-x-1/2 items-center gap-[6px] rounded-[22px] bg-[#191f28] px-[18px] text-[15px] font-bold text-white",
        className
      )}
    >
      <RotateCw aria-hidden="true" className="size-4" />
      {t("searchHere")}
    </button>
  )
}

export function Legend() {
  const t = useTranslations("beautytopFlow.area")

  return (
    <div className="flex items-center gap-4 text-[14px] text-[#4e5968]">
      <span className="flex items-center gap-[6px]">
        <span className="size-3 rounded-full bg-[#191f28]" />
        {t("ourShop")}
      </span>
      <span className="flex items-center gap-[6px]">
        <span className="size-3 rounded-full bg-[#1b64da]" />
        {t("otherShop")}
      </span>
      <span className="flex items-center gap-[6px]">
        <span className="size-3 rounded-full bg-[#1b64da] opacity-30" />
        {t("dense")}
      </span>
    </div>
  )
}

export function AreaStep({ shopId }: { shopId: number }) {
  const t = useTranslations("beautytopFlow")
  const shop = useFlowShop(shopId)
  const position = useFlowPosition(shopId)
  const area = position.data ? areaOf(position.data) : null
  const prices = usePriceComparison(area, !!shop.data)
  const { gu, sido } = useAreaMarket(area)
  const lifecycle = useAreaLifecycle(area)
  const [mapOk, setMapOk] = useState(true)
  const controls = useRef<MapControls | null>(null)
  const [searchBox, setSearchBox] = useState<Bbox | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [pickCount, setPickCount] = useState(0)
  const pickShop = (id: number) => {
    setPicked(id)
    setPickCount((n) => n + 1)
  }
  const lat = shop.data?.latitude
  const lng = shop.data?.longitude
  const hasCoords = typeof lat === "number" && typeof lng === "number"
  const showMap = hasCoords && mapOk
  const heatTile = useMapTile(
    hasCoords ? bboxAround(lat, lng, 600) : null,
    16,
    area,
    showMap
  )
  const pinTile = useMapTile(
    hasCoords ? bboxAround(lat, lng, 300) : null,
    18,
    area,
    showMap
  )
  const searchTile = useMapTile(searchBox, 16, area, showMap)
  const layers = useMemo(
    () =>
      mapLayers(
        searchBox ? [searchTile.data] : [heatTile.data, pinTile.data],
        shopId
      ),
    [searchBox, searchTile.data, heatTile.data, pinTile.data, shopId]
  )
  const back = { href: `/beautytop/${shopId}`, label: t("common.toResult") }

  const failed = shop.error ?? position.error
  if (failed)
    return (
      <CardPanel>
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
      </CardPanel>
    )
  if (
    !shop.data ||
    !position.data ||
    (area && (gu.isPending || sido.isPending))
  )
    return (
      <CardPanel>
        <LoadingStep />
      </CardPanel>
    )

  const category = area?.category ?? ""
  const ours = gu.data?.residents_per_shop
  const avg = sido.data?.residents_per_shop
  const hasPopulation =
    gu.data?.population?.available !== false &&
    typeof ours === "number" &&
    typeof avg === "number"
  const widths = hasPopulation ? barWidths(ours, avg) : null
  const quarter = lifecycle.data?.available
    ? recentQuarter(lifecycle.data.monthly ?? [])
    : null
  const option = initialService(
    orderedServices(prices.data?.groups ?? [], shop.data.prices ?? [])
  )
  const top = option ? null : neighborhoodTop(prices.data?.groups ?? [])
  const median = option ? option.median : (top?.median ?? null)
  const medianLabel = option
    ? t("area.median", { service: option.name })
    : top
      ? t("area.median", { service: top.name })
      : t("area.medianNoService")
  const popMonth = gu.data?.population?.period
    ? periodMonth(gu.data.population.period)
    : null
  const foot =
    hasPopulation && popMonth && quarter
      ? t("area.footBoth", {
          month: popMonth,
          first: quarter.firstMonth,
          last: quarter.lastMonth,
        })
      : hasPopulation && popMonth
        ? t("area.footPopulation", { month: popMonth })
        : quarter
          ? t("area.footLifecycle", {
              first: quarter.firstMonth,
              last: quarter.lastMonth,
            })
          : null
  const mapProps = hasCoords
    ? {
        center: { lat, lng },
        ourLabel: t("area.ourShop"),
        label: t("area.mapLabel"),
        pins: layers.pins,
        heat: layers.heat,
        onUnavailable: () => setMapOk(false),
      }
    : null

  return (
    <>
      <div className="flex flex-col lg:w-[440px] lg:shrink-0 lg:overflow-y-auto lg:bg-white">
        <FlowHeader back={back} />
        {hasPopulation && widths ? (
          <>
            <FlowTitle
              title={t.rich("area.title", {
                category,
                crowd: crowdVerdict(ours, avg),
                br: () => <br />,
                em: (chunks) => (
                  <span className="text-[#1b64da]">{chunks}</span>
                ),
              })}
              sub={t("area.sub", {
                ours: ours.toLocaleString("ko-KR"),
                avg: avg.toLocaleString("ko-KR"),
              })}
            />
            <div
              className={cn(styles.rise, "flex flex-col gap-[14px] px-6 pt-5")}
              style={{ animationDelay: "150ms" }}
            >
              <ResidentBar
                label={t("area.ourArea")}
                value={t.rich("area.residents", {
                  n: () => <SlotNumber value={ours} />,
                })}
                width={widths.ours}
                color="#1b64da"
                delay={300}
              />
              <ResidentBar
                label={t("area.average")}
                value={t.rich("area.residents", {
                  n: () => <SlotNumber value={avg} />,
                })}
                width={widths.average}
                color="#b0b8c1"
                delay={450}
              />
            </div>
          </>
        ) : (
          <FlowTitle title={t("area.titlePlain")} />
        )}
        {showMap && mapProps && (
          <div className="px-6 pt-5 lg:hidden">
            <LocalizedClientLink
              href={`/beautytop/${shopId}/area/map`}
              aria-label={t("area.mapCard")}
              className="block overflow-hidden rounded-2xl border border-[#e5e8eb]"
            >
              <div className="pointer-events-none relative h-[200px]">
                <KakaoMap {...mapProps} />
              </div>
              <div className="flex h-12 items-center justify-between border-t border-[#e5e8eb] px-4">
                <span className="flex items-center gap-2 text-[14px] text-[#4e5968]">
                  <span className="size-3 rounded-full bg-[#1b64da] opacity-35" />
                  {t("area.mapLegendDense")}
                </span>
                <span className="flex items-center gap-[2px] text-[15px] font-bold">
                  {t("area.mapMore")}
                  <ChevronRight aria-hidden="true" className="size-4" />
                </span>
              </div>
            </LocalizedClientLink>
          </div>
        )}
        <div className="flex flex-col pt-3">
          {area && typeof gu.data?.shops === "number" && (
            <ValueRow
              label={t("area.shops", { category })}
              value={t.rich("area.shopsValue", {
                n: () => <SlotNumber value={gu.data?.shops ?? 0} />,
                muted,
              })}
              delay={1780}
            />
          )}
          <ValueRow
            label={medianLabel}
            value={
              median !== null
                ? t.rich("area.medianValue", {
                    n: () => <SlotNumber value={median} />,
                    muted,
                  })
                : muted(t("area.medianNone"))
            }
            delay={1860}
          />
          {quarter && (
            <ValueRow
              label={t("area.quarter")}
              value={
                quarter.opened === 0 && quarter.closed === 0
                  ? t("area.quarterQuiet")
                  : t("area.quarterValue", {
                      opened: quarter.opened,
                      closed: quarter.closed,
                    })
              }
              delay={1940}
            />
          )}
        </div>
        {showMap && (
          <div className="hidden px-6 pt-5 lg:block">
            <Legend />
          </div>
        )}
        {foot && <Footnote>{foot}</Footnote>}
      </div>
      {showMap && mapProps && (
        <div className="relative hidden flex-1 lg:block">
          <KakaoMap
            {...mapProps}
            level={3}
            interactive
            pinLabel={t("area.pinLabel")}
            picked={picked}
            onPick={pickShop}
            onReady={(c) => (controls.current = c)}
          />
          <SearchHere
            onClick={() =>
              controls.current && setSearchBox(controls.current.bounds())
            }
          />
          {picked !== null && (
            <div className="absolute bottom-6 left-6 z-10 w-[340px] rounded-2xl bg-white px-5 pt-4 pb-5 shadow-[0_4px_16px_rgba(0,0,0,.16)]">
              <PinShopCard
                key={`${picked}-${pickCount}`}
                id={picked}
                ourShop={shop.data}
                ourServices={orderedServices(
                  prices.data?.groups ?? [],
                  shop.data.prices ?? []
                )}
                onClose={() => setPicked(null)}
              />
            </div>
          )}
          <div className="absolute right-6 bottom-6 z-10 flex flex-col gap-2">
            <button
              type="button"
              aria-label={t("area.recenter")}
              onClick={() => {
                controls.current?.recenter()
                setPicked(null)
                setSearchBox(null)
              }}
              className="flex size-11 items-center justify-center rounded-xl bg-white shadow-[0_2px_8px_rgba(0,0,0,.12)]"
            >
              <LocateFixed
                aria-hidden="true"
                className="size-5 text-[#1b64da]"
              />
            </button>
            <div className="flex flex-col overflow-hidden rounded-xl bg-white shadow-[0_2px_8px_rgba(0,0,0,.12)]">
              <button
                type="button"
                aria-label={t("area.zoomIn")}
                onClick={() => controls.current?.zoom(-1)}
                className="flex size-11 items-center justify-center"
              >
                <Plus aria-hidden="true" className="size-5" />
              </button>
              <button
                type="button"
                aria-label={t("area.zoomOut")}
                onClick={() => controls.current?.zoom(1)}
                className="flex size-11 items-center justify-center border-t border-[#e5e8eb]"
              >
                <Minus aria-hidden="true" className="size-5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
