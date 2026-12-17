import type { BeautyTopPriceComparison, BeautyTopShopPrice } from "../../types"

type Group = BeautyTopPriceComparison["groups"][number]

export type ServiceOption = {
  serviceId: string
  name: string
  ourPrice: number
  median: number | null
  brands: number
  newestObservedAt: string | null
}
export type PriceVerdict = { kind: "cheaper" | "pricier" | "same"; gap: number } | null
export type CalcLine = { kind: "same" } | { kind: "up"; lose: number } | { kind: "down"; need: number }

export const PRICE_STEP = 1000
export const PRICE_MIN = 1000
export const PRICE_MAX = 200000

export function orderedServices(groups: Group[], prices: BeautyTopShopPrice[]): ServiceOption[] {
  const ours = new Map<string, { name: string; prices: number[] }>()
  for (const p of prices) {
    if (!p.service_id || !(p.price > 0)) continue

    const entry = ours.get(p.service_id) ?? { name: p.menu_name, prices: [] }
    entry.prices.push(p.price)
    ours.set(p.service_id, entry)
  }

  const lowerMedian = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b)

    return sorted[Math.floor((sorted.length - 1) / 2)]
  }

  const options: ServiceOption[] = []
  for (const g of groups) {
    const entry = ours.get(g.service_id)
    if (!entry) continue

    options.push({
      serviceId: g.service_id,
      name: g.name,
      ourPrice: lowerMedian(entry.prices),
      median: g.median,
      brands: g.brands,
      newestObservedAt: g.newest_observed_at,
    })
    ours.delete(g.service_id)
  }
  for (const [serviceId, entry] of Array.from(ours)) {
    options.push({
      serviceId,
      name: entry.name,
      ourPrice: lowerMedian(entry.prices),
      median: null,
      brands: 0,
      newestObservedAt: null,
    })
  }

  return options
}

export function initialService(options: ServiceOption[]): ServiceOption | null {
  return options.find((o) => o.median !== null) ?? options[0] ?? null
}

export function neighborhoodTop(groups: Group[]): Group | null {
  return groups.find((g) => g.median !== null) ?? null
}

export function priceVerdict(option: ServiceOption): PriceVerdict {
  if (option.median === null) return null

  const gap = Math.abs(option.ourPrice - option.median)
  if (gap === 0) return { kind: "same", gap: 0 }

  return { kind: option.ourPrice < option.median ? "cheaper" : "pricier", gap }
}

export function calculatorLine(current: number, next: number): CalcLine {
  if (next === current) return { kind: "same" }
  if (next > current) return { kind: "up", lose: Math.floor(((next - current) * 100) / next) }

  return { kind: "down", need: Math.ceil((current * 100) / next) }
}

export function sharedService(
  ours: ServiceOption[],
  theirs: BeautyTopShopPrice[]
): { name: string; ours: number; theirs: number } | null {
  const their = orderedServices([], theirs)
  for (const option of ours) {
    const match = their.find((o) => o.serviceId === option.serviceId)
    if (match) return { name: option.name, ours: option.ourPrice, theirs: match.ourPrice }
  }

  return null
}
