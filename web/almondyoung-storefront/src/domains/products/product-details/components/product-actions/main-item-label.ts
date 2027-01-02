import { HttpTypes } from "@medusajs/types"
import type { SelectedItem } from "./types"

export function showsMainLabel(isSimple: boolean, hasSelectedAddons: boolean) {
  return !isSimple || hasSelectedAddons
}

export function withMainLabel(
  item: SelectedItem,
  product: Pick<HttpTypes.StoreProduct, "title">,
  isSimple: boolean,
  hasSelectedAddons: boolean
): SelectedItem {
  if (!isSimple || !hasSelectedAddons || !product.title) return item

  return { ...item, label: product.title }
}
