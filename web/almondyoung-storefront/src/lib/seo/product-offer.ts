import {
  getAvailableQuantity,
  isComingSoonVariant,
  isUnlimitedStockVariant,
  isVariantSoldOut,
} from "../utils/cart-availability"

type Variant = Parameters<typeof getAvailableQuantity>[0]

export type OfferInventory = {
  availability: "https://schema.org/InStock" | "https://schema.org/OutOfStock"
  inventoryLevel?: { "@type": "QuantitativeValue"; value: number }
}

// 모든 옵션의 남은 수를 알 때만 합계를 싣는다. 하나라도 직배송·무제한이면 합계는 거짓이 된다.
export function toOfferInventory(variants: Variant[]): OfferInventory {
  if (variants.length === 0 || variants.every(isVariantSoldOut)) {
    return { availability: "https://schema.org/OutOfStock" }
  }

  const counts = variants.map((v) => {
    if (isUnlimitedStockVariant(v)) return null

    const n = getAvailableQuantity(v)
    const quantityMissing =
      n !== null &&
      !isComingSoonVariant(v) &&
      typeof v?.inventory_quantity !== "number"

    return quantityMissing ? null : n
  })
  if (counts.some((n) => n === null)) {
    return { availability: "https://schema.org/InStock" }
  }

  const value = counts.reduce<number>((sum, n) => sum + (n ?? 0), 0)

  return {
    availability: "https://schema.org/InStock",
    inventoryLevel: { "@type": "QuantitativeValue", value },
  }
}
