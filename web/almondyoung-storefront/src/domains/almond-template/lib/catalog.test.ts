import { describe, expect, it } from "vitest"
import { productionDaysOf } from "./catalog"

describe("productionDaysOf", () => {
  it("gives 1~2 business days for kinds WowPress ships next day", () => {
    for (const kind of [
      "card",
      "bizcard",
      "nail",
      "pet",
      "mini",
      "window",
      "leaflet",
      "invitation",
    ]) {
      expect(productionDaysOf(kind)).toEqual([1, 2])
    }
  })

  it("gives 2~3 business days for the menu board", () => {
    expect(productionDaysOf("menu")).toEqual([2, 3])
  })

  it("returns nothing for unresearched or unknown kinds", () => {
    expect(productionDaysOf("diploma")).toBeUndefined()
    expect(productionDaysOf("mystery")).toBeUndefined()
    expect(productionDaysOf(null)).toBeUndefined()
    expect(productionDaysOf(undefined)).toBeUndefined()
  })
})
