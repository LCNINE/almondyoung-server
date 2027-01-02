import type { BeautyTopPosition, BeautyTopShop } from "../../types"

export type Area = { sido: string; gugun: string; category: string }
export type Rank = { rank: number; total: number }
export type RankScopes = {
  guCategory?: Rank
  guAll?: Rank
  nationCategory?: Rank
  nationAll?: Rank
}
export type ResultCase = "noRank" | "onlyShop" | "first" | "ranked"

type Filters = NonNullable<NonNullable<BeautyTopPosition["ranks"]>[number]["filters"]>

function scopeOf(filters: Filters | undefined): keyof RankScopes | null {
  if (!filters) return null

  const entries = Object.entries(filters)
  if (entries.some(([, value]) => typeof value !== "string" || value === "")) return null

  const keys = entries.map(([key]) => key).sort().join(",")
  if (keys === "") return "nationAll"
  if (keys === "category") return "nationCategory"
  if (keys === "gugun,sido") return "guAll"
  if (keys === "category,gugun,sido") return "guCategory"

  return null
}

export function areaOf(position: BeautyTopPosition): Area | null {
  const found = position.ranks?.find((r) => scopeOf(r.filters) === "guCategory")
  const filters = found?.filters
  if (!filters?.sido || !filters.gugun || !filters.category) return null

  return { sido: filters.sido, gugun: filters.gugun, category: filters.category }
}

export function pickRankScopes(position: BeautyTopPosition, area: Area): RankScopes {
  const scopes: RankScopes = {}
  for (const r of position.ranks ?? []) {
    const scope = scopeOf(r.filters)
    if (!scope || scopes[scope]) continue

    const f = r.filters ?? {}
    const sameGu = f.sido === area.sido && f.gugun === area.gugun
    const sameCategory = f.category === area.category
    const matches =
      scope === "nationAll" ||
      (scope === "nationCategory" && sameCategory) ||
      (scope === "guAll" && sameGu) ||
      (scope === "guCategory" && sameGu && sameCategory)
    if (matches) scopes[scope] = { rank: r.rank, total: r.total }
  }

  return scopes
}

export function resultCase(scopes: RankScopes, ourReviews: number | null): ResultCase {
  const gu = scopes.guCategory
  if (!ourReviews || !gu) return "noRank"
  if (gu.total === 1) return "onlyShop"
  if (gu.rank === 1) return "first"

  return "ranked"
}

export function reviewsToPass(ours: number, above: number): number {
  return above - ours + 1
}

export function neighborRanks(c: ResultCase, rank: number, total: number): number[] {
  if (c === "ranked") return [rank - 2, rank - 1].filter((r) => r >= 1)
  if (c === "first") return [2, 3].filter((r) => r <= total)

  return []
}

export function reviewChange(shop: BeautyTopShop): { delta: number; previousAt: string } | null {
  const metric = shop.growth?.metrics?.find((m) => m.key === "visitor_reviews")
  if (
    metric?.status !== "READY" ||
    typeof metric.delta !== "number" ||
    !metric.previous_at ||
    !metric.current_at
  )
    return null

  return { delta: metric.delta, previousAt: metric.previous_at }
}
