import { describe, expect, it } from "vitest"
import type { BeautyTopLifecycleMonth, BeautyTopMapTile, BeautyTopShop } from "../../types"
import { barWidths, bboxAround, crowdVerdict, nearbyCount, placeLink, recentQuarter } from "./area"

const EARTH_RADIUS_M = 6_371_000
const DEGREE_M = (EARTH_RADIUS_M * Math.PI) / 180

const m = (month: string, opened: number, closed: number, partial = false): BeautyTopLifecycleMonth => ({ month, opened, closed, partial })

const center = { id: 1, latitude: 37.5, longitude: 126.76 }
let nextId = 100
const north = (meters: number) => ({ id: nextId++, latitude: center.latitude + meters / DEGREE_M, longitude: center.longitude })
const tileWith = (...items: { id: number; latitude: number; longitude: number }[]): BeautyTopMapTile => ({
  mode: "points",
  truncated: false,
  total: items.length,
  items,
})

describe("area model", () => {
  it("judges crowding against the average with a 10% band", () => {
    expect(crowdVerdict(1640, 1200)).toBe("less")
    expect(crowdVerdict(1320, 1200)).toBe("average")
    expect(crowdVerdict(1080, 1200)).toBe("average")
    expect(crowdVerdict(980, 1200)).toBe("more")
  })

  it("sizes bars against the larger value", () => {
    expect(barWidths(1640, 1200)).toEqual({ ours: 100, average: 73 })
    expect(barWidths(0, 0)).toEqual({ ours: 0, average: 0 })
  })

  it("sums the last three finished months only when they are consecutive", () => {
    expect(recentQuarter([m("2026-09", 2, 3), m("2026-10", 8, 5), m("2026-11", 5, 1), m("2026-12", 1, 0, true)])).toEqual({
      opened: 15,
      closed: 9,
      firstMonth: 9,
      lastMonth: 11,
    })
    expect(recentQuarter([m("2026-09", 2, 3), m("2026-11", 5, 1), m("2026-12", 1, 0, true)])).toBeNull()
    expect(recentQuarter([m("2026-09", 1, 1), m("2026-09", 2, 3), m("2026-11", 5, 1)])).toBeNull()
    expect(recentQuarter([m("2026-08", 1, 1), m("2026-09", 2, 3), m("2026-11", 5, 1)])).toBeNull()
    expect(recentQuarter([m("2026-11", 0, 0), m("2026-12", 0, 0), m("2027-01", 0, 0)])).toEqual({
      opened: 0,
      closed: 0,
      firstMonth: 11,
      lastMonth: 1,
    })
  })

  it("draws a box around a point", () => {
    const [west, south, east, northEdge] = bboxAround(center.latitude, center.longitude, 300)
    expect(north(299.9).latitude).toBeLessThan(northEdge)
    expect(center.latitude - (north(299.9).latitude - center.latitude)).toBeGreaterThan(south)
    expect(east - west).toBeGreaterThan(northEdge - south)
  })

  it("counts nearby shops only from a complete point list", () => {
    expect(nearbyCount(center, [{ ...tileWith(north(10)), truncated: true }])).toBeNull()
    expect(nearbyCount(center, [{ ...tileWith(north(10)), total: 2 }])).toBeNull()
    expect(nearbyCount(center, [{ mode: "clusters", truncated: false, total: 0, items: [] }])).toBeNull()
    const near = north(250)
    expect(nearbyCount(center, [tileWith(center, near, north(310)), tileWith(near)])).toBe(1)
  })
})

describe("placeLink", () => {
  const shop = (over: Partial<BeautyTopShop>) =>
    ({ id: 1, name: "샵 이름", latitude: 37.5, longitude: 127, naver: null, ...over }) as BeautyTopShop

  it("prefers the Naver Place link", () => {
    expect(placeLink(shop({ naver: { url: "https://map.naver.com/p/entry/place/1" } }))).toEqual({
      kind: "naver",
      href: "https://map.naver.com/p/entry/place/1",
    })
  })

  it("falls back to a Kakao Map link from the name and coordinates", () => {
    expect(placeLink(shop({}))).toEqual({
      kind: "kakao",
      href: "https://map.kakao.com/link/map/%EC%83%B5%20%EC%9D%B4%EB%A6%84,37.5,127",
    })
  })

  it("ignores a link that is not Naver over https", () => {
    expect(placeLink(shop({ naver: { url: "javascript:alert(1)" } }))?.kind).toBe("kakao")
    expect(placeLink(shop({ naver: { url: "https://evil.example/naver.com/" } }))?.kind).toBe("kakao")
  })

  it("has no link without Naver or coordinates", () => {
    expect(placeLink(shop({ latitude: null }))).toBeNull()
  })
})
