import { describe, expect, it } from "vitest"
import type { HttpTypes } from "@medusajs/types"
import { calculateStockStatus, filterSoldOut } from "./stock-status"

const product = (
  id: string,
  variants: Partial<HttpTypes.StoreProductVariant>[]
) => ({ id, variants }) as HttpTypes.StoreProduct

describe("filterSoldOut", () => {
  it("전 옵션 품절만 빼고 순서는 유지한다", () => {
    const list = [
      product("a", [{ manage_inventory: true, inventory_quantity: 3 }]),
      product("sold", [{ manage_inventory: true, inventory_quantity: 0 }]),
      product("b", [{ manage_inventory: true, inventory_quantity: 1 }]),
    ]

    expect(filterSoldOut(list).map((p) => p.id)).toEqual(["a", "b"])
  })

  it("재고 미관리·백오더·일부 품절은 남긴다", () => {
    const list = [
      product("untracked", [{ manage_inventory: false }]),
      product("backorder", [
        {
          manage_inventory: true,
          allow_backorder: true,
          inventory_quantity: 0,
        },
      ]),
      product("partial", [
        { manage_inventory: true, inventory_quantity: 0 },
        { manage_inventory: true, inventory_quantity: 2 },
      ]),
    ]

    expect(filterSoldOut(list)).toHaveLength(3)
  })

  it("keepComingSoon 이면 재고 없는 출시예정 상품은 남긴다", () => {
    const list = [
      product("soon", [
        {
          manage_inventory: true,
          inventory_quantity: 0,
          metadata: { comingSoon: true },
        },
      ]),
      product("sold", [{ manage_inventory: true, inventory_quantity: 0 }]),
    ]

    expect(filterSoldOut(list).map((p) => p.id)).toEqual([])
    expect(
      filterSoldOut(list, { keepComingSoon: true }).map((p) => p.id)
    ).toEqual(["soon"])
  })
})

describe("calculateStockStatus", () => {
  const tracked = (n: number) => ({
    manage_inventory: true,
    allow_backorder: false,
    inventory_quantity: n,
  })
  const unlimited = {
    manage_inventory: false,
    metadata: { unlimitedStock: true },
  }

  it("inStock carries total", () => {
    expect(
      calculateStockStatus(product("p", [tracked(4), tracked(8)]))
    ).toEqual({
      kind: "inStock",
      total: 12,
    })
  })

  it("all variants unlimitedStock → plenty", () => {
    expect(calculateStockStatus(product("p", [unlimited, unlimited]))).toEqual({
      kind: "plenty",
    })
  })

  it("backorder variants without flag → untracked", () => {
    expect(
      calculateStockStatus(
        product("p", [
          {
            manage_inventory: true,
            allow_backorder: true,
            inventory_quantity: 0,
          },
        ])
      )
    ).toEqual({ kind: "untracked" })
  })

  it("mixed tracked + unlimited → plenty, never a low count", () => {
    expect(calculateStockStatus(product("p", [tracked(2), unlimited]))).toEqual(
      {
        kind: "plenty",
      }
    )
  })

  it("a sold out option reads partialSoldOut without a count when an unlimited option exists", () => {
    expect(
      calculateStockStatus(product("p", [tracked(0), tracked(2), unlimited]))
    ).toEqual({ kind: "partialSoldOut", total: null })
  })
})
