"use client"

import type { UseQueryResult } from "@tanstack/react-query"
import type {
  BeautyTopLifecycle,
  BeautyTopMapTile,
  BeautyTopMarketDetail,
  BeautyTopPosition,
  BeautyTopPriceComparison,
  BeautyTopRankItem,
  BeautyTopRanking,
  BeautyTopShop,
} from "../types"
import { useArea } from "../use-area"
import { useBeautyTop } from "../use-beautytop"
import type { Area } from "./model/rank"

export function useFlowShop(
  id: number | null | undefined
): UseQueryResult<BeautyTopShop> {
  return useBeautyTop<BeautyTopShop>(
    { resource: "shop", id: id ?? undefined, kind: "SHOP" },
    !!id
  )
}

export function useFlowPosition(id: number): UseQueryResult<BeautyTopPosition> {
  return useBeautyTop<BeautyTopPosition>({
    resource: "position",
    id,
    kind: "SHOP",
    sort: "reviews",
  })
}

export function useRankAt(
  area: Area | null,
  rank: number | null,
  enabled = true
) {
  const query = useBeautyTop<BeautyTopRanking>(
    {
      resource: "ranking",
      sort: "reviews",
      ...area,
      page_size: 1,
      page: rank ?? undefined,
    },
    enabled && !!area && !!rank && rank >= 1
  )

  return {
    ...query,
    data: query.data
      ? ((query.data.items[0] ?? null) as BeautyTopRankItem | null)
      : undefined,
  }
}

export function usePriceComparison(
  area: Area | null,
  enabled = true
): UseQueryResult<BeautyTopPriceComparison> {
  return useBeautyTop<BeautyTopPriceComparison>(
    { resource: "price-comparison", ...area },
    enabled && !!area
  )
}

export function useAreaMarket(area: Area | null, enabled = true) {
  const gu = useArea<BeautyTopMarketDetail>(
    "market",
    area ? { sido: area.sido, gugun: area.gugun, category: area.category } : {},
    enabled && !!area
  )
  const sido = useArea<BeautyTopMarketDetail>(
    "market",
    area ? { sido: area.sido, category: area.category } : {},
    enabled && !!area
  )

  return { gu, sido }
}

export function useAreaLifecycle(
  area: Area | null,
  enabled = true
): UseQueryResult<BeautyTopLifecycle> {
  return useArea<BeautyTopLifecycle>(
    "lifecycle",
    area ? { sido: area.sido, gugun: area.gugun, category: area.category } : {},
    enabled && !!area
  )
}

export function ourReviews(shop: BeautyTopShop | undefined): number | null {
  const current = shop?.growth?.metrics?.find(
    (m) => m.key === "visitor_reviews"
  )?.current

  return typeof current === "number" ? current : null
}

export function useMapTile(
  bbox: [number, number, number, number] | null,
  zoom: number,
  area: Area | null,
  enabled = true
): UseQueryResult<BeautyTopMapTile> {
  return useBeautyTop<BeautyTopMapTile>(
    {
      resource: "map",
      bbox: bbox?.map((v) => v.toFixed(6)).join(","),
      zoom,
      sido: area?.sido,
      category: area?.category,
    },
    enabled && !!bbox && !!area
  )
}

export function mapLayers(
  tiles: (BeautyTopMapTile | undefined)[],
  ourId: number
) {
  const pins: { id: number; lat: number; lng: number }[] = []
  const heat: { lat: number; lng: number; count: number }[] = []
  for (const tile of tiles) {
    for (const item of tile?.items ?? []) {
      if (tile?.mode === "clusters")
        heat.push({
          lat: item.latitude,
          lng: item.longitude,
          count: item.count ?? 1,
        })
      else if (item.id !== ourId)
        pins.push({ id: item.id, lat: item.latitude, lng: item.longitude })
    }
  }

  return { pins, heat }
}
