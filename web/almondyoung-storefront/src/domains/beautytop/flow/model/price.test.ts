import { describe, expect, it } from "vitest"
import type { BeautyTopPriceComparison, BeautyTopShopPrice } from "../../types"
import {
  calculatorLine,
  initialService,
  neighborhoodTop,
  orderedServices,
  priceVerdict,
  sharedService,
  type ServiceOption,
} from "./price"

type Group = BeautyTopPriceComparison["groups"][number]

const g = (service_id: string, name: string, brands: number, median: number | null): Group => ({
  service_id,
  name,
  brands,
  menus: brands,
  min: 0,
  max: 0,
  median,
  average: null,
  oldest_observed_at: null,
  newest_observed_at: "2026-12-11T00:00:00Z",
})
const p = (service_id: string | null, price: number, menu_name = "메뉴"): BeautyTopShopPrice => ({
  menu_name,
  service_id,
  price,
  price_max: null,
  price_kind: "FIXED",
  observed_at: "2026-12-11T00:00:00Z",
})
const opt = (ourPrice: number, median: number | null, brands: number, serviceId = "s"): ServiceOption => ({
  serviceId,
  name: serviceId,
  ourPrice,
  median,
  brands,
  newestObservedAt: null,
})

const groups = [g("eyelash_perm", "속눈썹펌", 12, 50000), g("extension", "속눈썹 연장", 9, 55000), g("lower", "아래 속눈썹펌", 7, 20000)]
const prices = [p("extension", 60000), p("lower", 20000), p("nutrition", 30000, "영양"), p(null, 99000)]

describe("price model", () => {
  it("orders our services by the neighbourhood list, then the rest of our menu", () => {
    const options = orderedServices(groups, prices)
    expect(options.map((o) => o.serviceId)).toEqual(["extension", "lower", "nutrition"])
    expect(options[2]).toMatchObject({ name: "영양", median: null, brands: 0 })
    expect(initialService(options)?.serviceId).toBe("extension")
  })

  it("uses the lower median of our duplicate menus and drops unpriced ones", () => {
    const menus = [p("eyelash_perm", 40000), p("eyelash_perm", 60000), p("eyelash_perm", 45000), p("eyelash_perm", 50000), p("eyelash_perm", 0)]
    expect(orderedServices(groups, menus)[0].ourPrice).toBe(45000)
    expect(orderedServices(groups, [p("extension", 0), p("lower", -1000), p("nutrition", 30000)]).map((o) => o.serviceId)).toEqual(["nutrition"])
  })

  it("compares with the usual price only when there is one", () => {
    expect(priceVerdict(opt(45000, 50000, 12))).toEqual({ kind: "cheaper", gap: 5000 })
    expect(priceVerdict(opt(60000, 55000, 9))).toEqual({ kind: "pricier", gap: 5000 })
    expect(priceVerdict(opt(20000, 20000, 7))).toEqual({ kind: "same", gap: 0 })
    expect(priceVerdict(opt(30000, null, 2))).toBeNull()
    expect(initialService([opt(30000, null, 2, "nutrition")])?.serviceId).toBe("nutrition")
    expect(initialService([opt(30000, null, 2, "first"), opt(45000, 50000, 12, "second")])?.serviceId).toBe("second")
    expect(initialService([])).toBeNull()
  })

  it("picks the most listed service with a usual price for the neighbourhood", () => {
    expect(neighborhoodTop([g("a", "A", 2, null), ...groups])?.service_id).toBe("eyelash_perm")
  })

  it("keeps earnings equal in the calculator", () => {
    expect(calculatorLine(45000, 45000)).toEqual({ kind: "same" })
    expect(calculatorLine(45000, 50000)).toEqual({ kind: "up", lose: 10 })
    expect(calculatorLine(45000, 40000)).toEqual({ kind: "down", need: 113 })
  })
})

describe("sharedService", () => {
  const price = (service_id: string, price: number, menu_name = service_id): BeautyTopShopPrice => ({
    menu_name,
    service_id,
    price,
    price_max: null,
    price_kind: "FIXED",
    observed_at: "2026-12-01T00:00:00Z",
  })

  it("compares the first of our services the other shop also lists", () => {
    const ours = orderedServices([], [price("cut", 22000, "커트"), price("perm", 90000, "펌")])
    expect(sharedService(ours, [price("perm", 80000), price("color", 50000)])).toEqual({ name: "펌", ours: 90000, theirs: 80000 })
  })

  it("has nothing to compare without a shared service", () => {
    expect(sharedService(orderedServices([], [price("cut", 22000)]), [price("color", 50000)])).toBeNull()
  })
})
