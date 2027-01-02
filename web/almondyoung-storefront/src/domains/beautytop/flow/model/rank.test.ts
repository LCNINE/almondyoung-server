import { describe, expect, it } from "vitest"
import type { BeautyTopPosition, BeautyTopShop } from "../../types"
import {
  areaOf,
  neighborRanks,
  pickRankScopes,
  resultCase,
  reviewChange,
  reviewsToPass,
} from "./rank"

const pos: BeautyTopPosition = {
  available: true,
  ranks: [
    { label: "a", rank: 13688, total: 36631, filters: {} },
    { label: "b", rank: 2104, total: 9300, filters: { category: "속눈썹" } },
    { label: "c", rank: 1203, total: 4880, filters: { sido: "경기", gugun: "부천시" } },
    { label: "d", rank: 41, total: 212, filters: { sido: "경기", gugun: "부천시", category: "속눈썹" } },
  ],
}
const area = { sido: "경기", gugun: "부천시", category: "속눈썹" }

type Metric = BeautyTopShop["growth"]["metrics"][number]
const shopWith = (metric: Omit<Metric, "current">) =>
  ({ growth: { metrics: [{ current: 0, ...metric }] } }) as unknown as BeautyTopShop

describe("rank model", () => {
  it("finds every scope by its filters, not by order or label", () => {
    expect(pickRankScopes(pos, area)).toEqual({
      guCategory: { rank: 41, total: 212 },
      guAll: { rank: 1203, total: 4880 },
      nationCategory: { rank: 2104, total: 9300 },
      nationAll: { rank: 13688, total: 36631 },
    })
    expect(pickRankScopes({ available: true, ranks: [...(pos.ranks ?? [])].reverse() }, area)).toEqual(
      pickRankScopes(pos, area)
    )
    expect(areaOf(pos)).toEqual(area)
  })

  it("ignores rows whose filters are missing or blank", () => {
    const noisy: BeautyTopPosition = {
      available: true,
      ranks: [
        { label: "x", rank: 1, total: 2 },
        { label: "y", rank: 2, total: 3, filters: { category: "" } },
        ...(pos.ranks ?? []),
      ],
    }
    expect(pickRankScopes(noisy, area)).toEqual(pickRankScopes(pos, area))
  })

  it("has no area when the shop has no district scope", () => {
    const bare = { available: true, ranks: (pos.ranks ?? []).slice(0, 2) }
    expect(areaOf(bare)).toBeNull()
    expect(resultCase({}, 351)).toBe("noRank")
  })

  it("counts reviews needed to pass the shop above", () => {
    expect(reviewsToPass(351, 355)).toBe(5)
  })

  it("picks the result case", () => {
    expect(resultCase({ guCategory: { rank: 41, total: 212 } }, 351)).toBe("ranked")
    expect(resultCase({ guCategory: { rank: 1, total: 212 } }, 400)).toBe("first")
    expect(resultCase({ guCategory: { rank: 1, total: 1 } }, 30)).toBe("onlyShop")
    expect(resultCase({ guCategory: { rank: 7, total: 9 } }, 0)).toBe("noRank")
    expect(resultCase({ guCategory: { rank: 7, total: 9 } }, null)).toBe("noRank")
  })

  it("lists the neighbours to show", () => {
    expect(neighborRanks("ranked", 41, 212)).toEqual([39, 40])
    expect(neighborRanks("ranked", 2, 212)).toEqual([1])
    expect(neighborRanks("first", 1, 2)).toEqual([2])
    expect(neighborRanks("onlyShop", 1, 1)).toEqual([])
  })

  it("shows the review change only when the server paired two dates", () => {
    const ready = {
      key: "visitor_reviews",
      status: "READY",
      delta: 12,
      previous_at: "2026-11-30T20:00:00+09:00",
      current_at: "2026-12-14T09:00:00+09:00",
    }
    expect(reviewChange(shopWith(ready))).toEqual({ delta: 12, previousAt: "2026-11-30T20:00:00+09:00" })
    expect(reviewChange(shopWith({ ...ready, delta: 0 }))).toEqual({ delta: 0, previousAt: ready.previous_at })
    for (const broken of [{ status: "STALE" }, { delta: null }, { previous_at: null }, { current_at: null }]) {
      expect(reviewChange(shopWith({ ...ready, ...broken }))).toBeNull()
    }
  })
})
