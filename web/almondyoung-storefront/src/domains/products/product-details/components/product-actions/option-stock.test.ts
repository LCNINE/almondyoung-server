import { describe, expect, it } from "vitest"
import { isUnlimitedStockVariant } from "../../../../../lib/utils/cart-availability"
import { variantStockLabel } from "./option-stock"

const tracked = (n: number) => ({
  manage_inventory: true,
  allow_backorder: false,
  inventory_quantity: n,
})

describe("variantStockLabel", () => {
  it("sold out is soldOut", () => {
    expect(variantStockLabel(tracked(0))).toEqual({ kind: "soldOut" })
  })

  it("coming soon is soldOut", () => {
    expect(
      variantStockLabel({ ...tracked(30), metadata: { comingSoon: true } })
    ).toEqual({ kind: "soldOut" })
  })

  it("unlimitedStock variant is plenty", () => {
    expect(
      variantStockLabel({
        manage_inventory: false,
        metadata: { unlimitedStock: true },
      })
    ).toEqual({ kind: "plenty" })
  })

  it("drop-ship on backorder with zero stock is plenty", () => {
    expect(
      variantStockLabel({
        manage_inventory: true,
        allow_backorder: true,
        inventory_quantity: 0,
        metadata: { unlimitedStock: true },
      })
    ).toEqual({ kind: "plenty" })
  })

  it("pre-stock backorder variant without unlimitedStock is none", () => {
    expect(
      variantStockLabel({
        manage_inventory: true,
        allow_backorder: true,
        inventory_quantity: 0,
      })
    ).toEqual({ kind: "none" })
  })

  it("5 or fewer is low", () => {
    expect(variantStockLabel(tracked(5))).toEqual({ kind: "low", n: 5 })
    expect(variantStockLabel(tracked(1))).toEqual({ kind: "low", n: 1 })
  })

  it("more than 5 is count", () => {
    expect(variantStockLabel(tracked(6))).toEqual({ kind: "count", n: 6 })
  })
})

describe("isUnlimitedStockVariant", () => {
  it("only true for metadata.unlimitedStock === true", () => {
    expect(
      isUnlimitedStockVariant({ metadata: { unlimitedStock: true } })
    ).toBe(true)
    expect(
      isUnlimitedStockVariant({ metadata: { unlimitedStock: "true" } })
    ).toBe(false)
    expect(isUnlimitedStockVariant({})).toBe(false)
    expect(isUnlimitedStockVariant(null)).toBe(false)
  })
})
