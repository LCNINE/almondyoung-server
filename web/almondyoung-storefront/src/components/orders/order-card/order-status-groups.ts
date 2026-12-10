import { groupAddonLines } from "@/lib/utils/addon-lines"
import type { OrderSummaryItem } from "./order-summary-items"

export interface OrderStatusGroup {
  key: string
  status: string
  hint?: string
  isOrderStatus: boolean
  items: OrderSummaryItem[]
  bundles: OrderSummaryItem[][]
}

function bundleAddons(items: OrderSummaryItem[]): OrderSummaryItem[][] {
  const lines = items.map((item) => ({
    id: item.id,
    metadata: { addon_group: item.addonGroup, addon_of: item.addonOf },
    item,
  }))

  return groupAddonLines(lines).map(({ line, addons }) => [
    { ...line.item, isAddon: false },
    ...addons.map((addon) => ({ ...addon.item, isAddon: true })),
  ])
}

export function groupOrderItems(
  items: OrderSummaryItem[],
  status: string,
  deliveryInfo?: string
): OrderStatusGroup[] {
  const groups = new Map<string, OrderStatusGroup>()

  for (const item of items) {
    const isOrderStatus = !item.statusLabel
    const key = isOrderStatus ? "order" : `return:${item.statusLabel}`
    const group = groups.get(key)

    if (group) {
      group.items.push(item)

      if (group.hint !== item.statusHint && !isOrderStatus) {
        group.hint = undefined
      }
    } else {
      groups.set(key, {
        key,
        status: item.statusLabel ?? status,
        hint: isOrderStatus ? deliveryInfo : item.statusHint,
        isOrderStatus,
        items: [item],
        bundles: [],
      })
    }
  }

  return Array.from(groups.values()).map((group) => {
    const bundles = bundleAddons(group.items)

    return { ...group, bundles, items: bundles.flat() }
  })
}

export function collapseBundles(
  bundles: OrderSummaryItem[][],
  limit: number
): { items: OrderSummaryItem[]; hiddenCount: number } {
  const items = bundles.slice(0, limit).flat()
  const total = bundles.reduce((sum, bundle) => sum + bundle.length, 0)

  return { items, hiddenCount: total - items.length }
}
