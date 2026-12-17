"use client"

import type { UseQueryResult } from "@tanstack/react-query"
import type {
  BeautyTopLifecycle,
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
