import type { HttpTypes } from "@medusajs/types"

// 상품 상세의 <head> 에서만 쓴다. 키워드는 상품 하나에 수십 KB 라 목록 카드로 내려가면 HTML 이 불어난다
const DETAIL_ONLY_METADATA_KEYS = new Set([
  "seoKeywords",
  "seoTitle",
  "seoDescription",
])

/** 목록 카드가 안 쓰는 metadata 를 뗀다 */
export function toListProducts(
  products: HttpTypes.StoreProduct[]
): HttpTypes.StoreProduct[] {
  return products.map((product) => {
    if (!product.metadata) return product

    return {
      ...product,
      metadata: Object.fromEntries(
        Object.entries(product.metadata).filter(
          ([key]) => !DETAIL_ONLY_METADATA_KEYS.has(key)
        )
      ),
    }
  })
}
