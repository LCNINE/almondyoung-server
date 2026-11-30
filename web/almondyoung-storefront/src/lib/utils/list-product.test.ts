import type { HttpTypes } from "@medusajs/types"
import { describe, expect, it } from "vitest"
import { toListProducts } from "./list-product"

const product = (metadata: Record<string, unknown> | null) =>
  ({ id: "p1", title: "상품", metadata }) as HttpTypes.StoreProduct

describe("toListProducts", () => {
  it("상세에서만 쓰는 SEO 값만 떼고 카드가 쓰는 metadata 는 남긴다", () => {
    const [result] = toListProducts([
      product({
        seoKeywords: "속눈썹, 글루",
        seoTitle: "제목",
        seoDescription: "설명",
        isMembershipOnly: true,
        brand: "로만사",
      }),
    ])

    expect(result).toEqual(product({ isMembershipOnly: true, brand: "로만사" }))
  })

  it("원본을 바꾸지 않고 metadata 가 없으면 그대로 둔다", () => {
    const original = product({ seoKeywords: "a" })

    toListProducts([original, product(null)])

    expect(original.metadata).toEqual({ seoKeywords: "a" })
    expect(toListProducts([product(null)])[0].metadata).toBeNull()
  })
})
