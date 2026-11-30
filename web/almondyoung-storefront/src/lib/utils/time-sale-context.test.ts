import type { TimeSale } from "@/lib/api/medusa/time-sale"
import { describe, expect, it } from "vitest"
import { packTimeSales, unpackTimeSales } from "./time-sale-context"

const sale = (over: Partial<TimeSale>): TimeSale => ({
  id: "s1",
  startsAt: null,
  endsAt: null,
  priceListIds: ["pl1"],
  productIds: ["p1", "p2"],
  ...over,
})

const roundTrip = (value: TimeSale) =>
  unpackTimeSales(packTimeSales([value]))[0]

describe("packTimeSales", () => {
  it("걸린 옵션이 전부 멤버십 전용이면 목록을 한 번만 싣고 되돌린다", () => {
    const value = sale({
      variantIds: ["v1", "v2"],
      membershipOnlyVariantIds: ["v2", "v1"],
    })

    const [packed] = packTimeSales([value])
    expect(packed.membershipOnlyVariantIds).toBeUndefined()
    expect(packed.productIds).toEqual([])
    expect(new Set(roundTrip(value).membershipOnlyVariantIds)).toEqual(
      new Set(["v1", "v2"])
    )
  })

  it("일부만 멤버십 전용이거나 없으면 그대로 보존한다", () => {
    for (const ids of [["v1"], []]) {
      const value = sale({
        variantIds: ["v1", "v2"],
        membershipOnlyVariantIds: ids,
      })

      expect(roundTrip(value).membershipOnlyVariantIds).toEqual(ids)
    }
  })

  it("옵션 id 가 없는 옛 응답은 상품 id 를 남긴다", () => {
    expect(roundTrip(sale({}))).toEqual(sale({}))
  })
})
