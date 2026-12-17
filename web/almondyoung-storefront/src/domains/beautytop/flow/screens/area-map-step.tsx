"use client"

import { ChevronLeft, LocateFixed } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useRef, useState } from "react"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import { useCountryCode } from "@/hooks/use-country-code"
import { cn } from "@/lib/utils"
import { KakaoMap, type Bbox, type MapControls } from "../kakao-map"
import { bboxAround, nearbyCount } from "../model/area"
import { orderedServices } from "../model/price"
import { areaOf } from "../model/rank"
import { SlotNumber } from "../parts/slot-number"
import styles from "../parts/flow.module.css"
import { buttonClass } from "../parts/bottom-button"
import {
  mapLayers,
  useFlowPosition,
  useFlowShop,
  useMapTile,
} from "../use-flow-data"
import { Legend, SearchHere } from "./area-step"
import { BeautyTopError } from "@/lib/beautytop/client"
import { LoadingStep } from "./loading-step"
import { PinShopCard } from "./pin-shop-card"
import { WaitStep } from "./wait-step"

const quarters = ([w, s, e, n]: Bbox): Bbox[] => {
  const midLng = (w + e) / 2
  const midLat = (s + n) / 2

  return [
    [w, s, midLng, midLat],
    [midLng, s, e, midLat],
    [w, midLat, midLng, n],
    [midLng, midLat, e, n],
  ]
}

export function AreaMapStep({ shopId }: { shopId: number }) {
  const t = useTranslations("beautytopFlow")
  const router = useRouter()
  const countryCode = useCountryCode()
  const shop = useFlowShop(shopId)
  const position = useFlowPosition(shopId)
  const area = position.data ? areaOf(position.data) : null
  const lat = shop.data?.latitude
  const lng = shop.data?.longitude
  const hasCoords = typeof lat === "number" && typeof lng === "number"
  const [mapOk, setMapOk] = useState(true)
  const [searchBox, setSearchBox] = useState<Bbox | null>(null)
  const [viewBox, setViewBox] = useState<Bbox | null>(null)
  const controls = useRef<MapControls | null>(null)
  const firstView = useRef<Bbox | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [pickCount, setPickCount] = useState(0)
  const pickShop = (id: number) => {
    setPicked(id)
    setPickCount((n) => n + 1)
  }
  const areaHref = `/beautytop/${shopId}/area`
  const near = hasCoords ? bboxAround(lat, lng, 300) : null
  const pinTile = useMapTile(near, 18, area)
  const split = pinTile.data?.truncated && near ? quarters(near) : null
  const q0 = useMapTile(split?.[0] ?? null, 18, area)
  const q1 = useMapTile(split?.[1] ?? null, 18, area)
  const q2 = useMapTile(split?.[2] ?? null, 18, area)
  const q3 = useMapTile(split?.[3] ?? null, 18, area)
  const heatTile = useMapTile(
    hasCoords ? bboxAround(lat, lng, 600) : null,
    16,
    area
  )
  const searchTile = useMapTile(searchBox, 16, area)
  const viewTile = useMapTile(viewBox, 16, area)
  const layers = useMemo(
    () =>
      mapLayers(
        searchBox ? [searchTile.data] : [heatTile.data, pinTile.data],
        shopId
      ),
    [searchBox, searchTile.data, heatTile.data, pinTile.data, shopId]
  )

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1024px)")
    const leave = () => {
      if (wide.matches) router.replace(`/${countryCode}${areaHref}`)
    }
    leave()
    wide.addEventListener("change", leave)

    return () => wide.removeEventListener("change", leave)
  }, [router, countryCode, areaHref])

  useEffect(() => {
    if (shop.data && (!hasCoords || !mapOk))
      router.replace(`/${countryCode}${areaHref}`)
  }, [shop.data, hasCoords, mapOk, router, countryCode, areaHref])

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
        back={{ href: areaHref, label: t("common.toArea") }}
      />
    )
  if (!shop.data || !position.data || !hasCoords) return <LoadingStep />

  const nearTiles = split
    ? [q0.data, q1.data, q2.data, q3.data]
    : [pinTile.data]
  const nearby = nearTiles.every((tile) => !!tile)
    ? nearbyCount(
        { id: shopId, latitude: lat, longitude: lng },
        nearTiles.flatMap((tile) => (tile ? [tile] : []))
      )
    : null
  const total = viewTile.data?.total

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden">
      <div className="absolute inset-0">
        <KakaoMap
          center={{ lat, lng }}
          ourLabel={t("area.ourShop")}
          label={t("area.mapLabel")}
          pins={layers.pins}
          heat={layers.heat}
          level={3}
          interactive
          pinLabel={t("area.pinLabel")}
          picked={picked}
          onPick={pickShop}
          onUnavailable={() => setMapOk(false)}
          onReady={(c) => {
            controls.current = c
            firstView.current = c.bounds()
            setViewBox(firstView.current)
          }}
        />
      </div>
      <div className="relative z-10 flex items-center gap-1 px-2 pt-2">
        <LocalizedClientLink
          href={areaHref}
          aria-label={t("common.toArea")}
          className="flex size-12 items-center justify-center rounded-full bg-white shadow-[0_2px_8px_rgba(0,0,0,.12)]"
        >
          <ChevronLeft aria-hidden="true" className="size-6" />
        </LocalizedClientLink>
        <h1 className="m-0 flex h-12 items-center rounded-3xl bg-white px-4 text-[17px] font-bold shadow-[0_2px_8px_rgba(0,0,0,.12)]">
          {t("area.mapTitle", { category: area?.category ?? "" })}
        </h1>
      </div>
      <SearchHere
        className="top-[72px]"
        onClick={() => {
          if (!controls.current) return

          const box = controls.current.bounds()
          setSearchBox(box)
          setViewBox(box)
        }}
      />
      <div className="relative z-10 mt-auto flex flex-col">
        <button
          type="button"
          aria-label={t("area.recenter")}
          onClick={() => {
            controls.current?.recenter()
            setPicked(null)
            setSearchBox(null)
            setViewBox(firstView.current)
          }}
          className="mr-4 mb-4 flex size-12 items-center justify-center self-end rounded-full bg-white shadow-[0_2px_8px_rgba(0,0,0,.16)]"
        >
          <LocateFixed aria-hidden="true" className="size-6 text-[#1b64da]" />
        </button>
        <div
          className={cn(
            styles.rise,
            "flex flex-col gap-4 rounded-t-[24px] bg-white px-6 pt-3 pb-6 shadow-[0_-4px_16px_rgba(0,0,0,.08)]"
          )}
        >
          <div
            aria-hidden="true"
            className="h-1 w-10 self-center rounded-[2px] bg-[#d1d6db]"
          />
          {picked !== null ? (
            <PinShopCard
              key={`${picked}-${pickCount}`}
              id={picked}
              ourShop={shop.data}
              ourServices={orderedServices([], shop.data.prices ?? [])}
              onClose={() => setPicked(null)}
            />
          ) : (
            <>
              <div className="flex flex-col gap-1">
                {typeof total === "number" && (
                  <p className="m-0 text-[22px] leading-[30px] font-bold">
                    {t.rich("area.inMap", {
                      n: () => <SlotNumber key={total} value={total} />,
                      em: (chunks) => (
                        <span className="text-[#1b64da]">{chunks}</span>
                      ),
                    })}
                  </p>
                )}
                {typeof nearby === "number" && (
                  <p className="m-0 text-[16px] leading-6 text-[#4e5968]">
                    {t("area.nearby", { count: nearby })}
                  </p>
                )}
              </div>
              <Legend />
              <LocalizedClientLink
                href={areaHref}
                className={buttonClass("primary")}
              >
                {t("area.backToArea")}
              </LocalizedClientLink>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
