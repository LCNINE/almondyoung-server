import {
  getAvailableQuantity,
  isUnlimitedStockVariant,
  isVariantSoldOut,
} from "../../../../../lib/utils/cart-availability"
import { LOW_STOCK_THRESHOLD } from "../../../components/product-card/quantity/stock-status"

type VariantStock = Parameters<typeof getAvailableQuantity>[0]

export type StockLabel =
  | { kind: "count"; n: number }
  | { kind: "low"; n: number }
  | { kind: "plenty" }
  | { kind: "soldOut" }
  | { kind: "none" }

export function variantStockLabel(variant: VariantStock): StockLabel {
  if (isVariantSoldOut(variant)) return { kind: "soldOut" }
  if (isUnlimitedStockVariant(variant)) return { kind: "plenty" }

  const n = getAvailableQuantity(variant)
  if (n === null) return { kind: "none" }

  return n <= LOW_STOCK_THRESHOLD ? { kind: "low", n } : { kind: "count", n }
}
