import { describe, expect, it } from "vitest"
import { toOfferInventory } from "./product-offer"

const tracked = (n: number) => ({
  manage_inventory: true,
  allow_backorder: false,
  inventory_quantity: n,
})

describe("toOfferInventory", () => {
  it("counted variants sum into inventoryLevel", () => {
    expect(toOfferInventory([tracked(23), tracked(0), tracked(4)])).toEqual({
      availability: "https://schema.org/InStock",
      inventoryLevel: { "@type": "QuantitativeValue", value: 27 },
    })
  })

  it("unlimited variants give InStock without inventoryLevel", () => {
    expect(
      toOfferInventory([
        tracked(3),
        { manage_inventory: false, metadata: { unlimitedStock: true } },
      ])
    ).toEqual({ availability: "https://schema.org/InStock" })
  })

  it("untracked backorder gives InStock without inventoryLevel", () => {
    expect(
      toOfferInventory([
        {
          manage_inventory: true,
          allow_backorder: true,
          inventory_quantity: 0,
        },
      ])
    ).toEqual({ availability: "https://schema.org/InStock" })
  })

  it("a tracked variant without a quantity gives no inventoryLevel", () => {
    expect(
      toOfferInventory([
        tracked(3),
        { manage_inventory: true, allow_backorder: false },
      ])
    ).toEqual({ availability: "https://schema.org/InStock" })
  })

  it("all sold out gives OutOfStock", () => {
    expect(toOfferInventory([tracked(0), tracked(0)])).toEqual({
      availability: "https://schema.org/OutOfStock",
    })
  })

  it("no variants gives OutOfStock", () => {
    expect(toOfferInventory([])).toEqual({
      availability: "https://schema.org/OutOfStock",
    })
  })
})
