import type { HttpTypes } from "@medusajs/types"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api/medusa/products", () => ({ listProducts: vi.fn() }))

import { fetchUntilFilled } from "./fetch-products"

const candidates = Array.from({ length: 100 }, (_, i) => ({ id: `p${i}` }))

const run = (soldOut: (index: number) => boolean) => {
  const fetchBatch = vi.fn(async (ids: string[]) =>
    ids.map((id) => ({ id }) as HttpTypes.StoreProduct)
  )

  return {
    fetchBatch,
    result: fetchUntilFilled({
      candidates,
      count: 10,
      batchSize: 30,
      fetchBatch,
      keep: (products) =>
        products.filter((product) => !soldOut(Number(product.id.slice(1)))),
    }),
  }
}

describe("fetchUntilFilled", () => {
  it("첫 묶음에서 다 차면 더 받지 않는다", async () => {
    const { fetchBatch, result } = run((i) => i % 2 === 0)

    expect((await result).shown.map((p) => p.id)).toEqual(
      [1, 3, 5, 7, 9, 11, 13, 15, 17, 19].map((i) => `p${i}`)
    )
    expect(fetchBatch).toHaveBeenCalledTimes(1)
  })

  it("품절이 많으면 순서를 지키며 다음 묶음에서 채운다", async () => {
    const { fetchBatch, result } = run((i) => i < 25)

    expect((await result).shown.map((p) => p.id)).toEqual(
      [25, 26, 27, 28, 29, 30, 31, 32, 33, 34].map((i) => `p${i}`)
    )
    expect(fetchBatch).toHaveBeenCalledTimes(2)
  })

  it("전부 품절이면 끝까지 보고 빈 목록이다", async () => {
    const { fetchBatch, result } = run(() => true)

    expect((await result).shown).toEqual([])
    expect(fetchBatch).toHaveBeenCalledTimes(4)
  })
})
