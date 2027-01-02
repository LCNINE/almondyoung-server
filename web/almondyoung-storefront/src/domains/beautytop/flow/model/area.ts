import type { BeautyTopLifecycleMonth, BeautyTopMapTile, BeautyTopShop } from "../../types"

export type Crowd = "less" | "average" | "more"

const EARTH_RADIUS_M = 6_371_000

export function crowdVerdict(ours: number, average: number): Crowd {
  if (ours > average * 1.1) return "less"
  if (ours < average * 0.9) return "more"

  return "average"
}

export function barWidths(ours: number, average: number): { ours: number; average: number } {
  const max = Math.max(ours, average)
  if (max <= 0) return { ours: 0, average: 0 }

  return { ours: Math.round((ours / max) * 100), average: Math.round((average / max) * 100) }
}

const monthIndex = (month: string) => {
  const [year, m] = month.split("-").map(Number)

  return year * 12 + m - 1
}

export function recentQuarter(
  monthly: BeautyTopLifecycleMonth[]
): { opened: number; closed: number; firstMonth: number; lastMonth: number } | null {
  const done = monthly
    .filter((m) => !m.partial)
    .sort((a, b) => monthIndex(a.month) - monthIndex(b.month))
    .slice(-3)
  if (done.length < 3) return null
  if (done.some((m, i) => i > 0 && monthIndex(m.month) - monthIndex(done[i - 1].month) !== 1)) return null

  return {
    opened: done.reduce((sum, m) => sum + m.opened, 0),
    closed: done.reduce((sum, m) => sum + m.closed, 0),
    firstMonth: Number(done[0].month.slice(5, 7)),
    lastMonth: Number(done[2].month.slice(5, 7)),
  }
}

export function bboxAround(lat: number, lng: number, meters: number): [number, number, number, number] {
  const dLat = ((meters / EARTH_RADIUS_M) * 180) / Math.PI
  const dLng = dLat / Math.cos((lat * Math.PI) / 180)

  return [lng - dLng, lat - dLat, lng + dLng, lat + dLat]
}

function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (d: number) => (d * Math.PI) / 180
  const h =
    Math.sin(rad(bLat - aLat) / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2

  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h))
}

export function nearbyCount(
  center: { id: number; latitude: number; longitude: number },
  tiles: BeautyTopMapTile[],
  radiusM = 300
): number | null {
  const complete = tiles.every((t) => t.mode === "points" && !t.truncated && t.items.length === t.total)
  if (!complete) return null

  const near = new Set<number>()
  for (const tile of tiles) {
    for (const item of tile.items) {
      if (item.id === center.id) continue
      if (distanceM(center.latitude, center.longitude, item.latitude, item.longitude) <= radiusM) near.add(item.id)
    }
  }

  return near.size
}

export type PlaceLink = { kind: "naver" | "kakao"; href: string }

export function placeLink(shop: BeautyTopShop): PlaceLink | null {
  const naver = shop.naver?.url
  if (naver && /^https:\/\/([a-z0-9-]+\.)*naver\.(com|me)\//i.test(naver)) return { kind: "naver", href: naver }
  if (typeof shop.latitude !== "number" || typeof shop.longitude !== "number") return null

  return {
    kind: "kakao",
    href: `https://map.kakao.com/link/map/${encodeURIComponent(shop.name)},${shop.latitude},${shop.longitude}`,
  }
}
