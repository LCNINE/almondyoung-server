import type { HttpTypes } from "@medusajs/types"
import { orderLineQuantityDiscount } from "@/lib/utils/quantity-discount"
import { getVariantOptionLabel } from "@/lib/utils/variant-option-label"
import type { StoreShippedItem } from "@/lib/api/orders/store-orders"
import type { CustomerReturn } from "@/lib/types/ui/returns"
import { isDigitalItem } from "@/lib/api/medusa/shipping-method-policy"
import {
  DATE_FORMATS,
  formatDate as formatDateText,
} from "@/lib/utils/format-date"
import {
  itemReturnStatus,
  originalLineTotal,
  type ItemReturnStatus,
} from "@/domains/order/list/item-return-status"
import { almondDesignIdOf } from "@/domains/almond-template/components/design-line-thumbnail"

export interface OrderSummaryItem {
  id: string
  title: string
  thumbnail: string
  href?: string
  price: string
  /** 주문 때 받은 수량 할인(같은 옵션 N개 이상) 안내 */
  discountNote?: string
  options?: string[]
  variantId?: string
  isDigital?: boolean
  /** 편집기로 만든 줄이면 주문한 시안 id */
  almondDesignId?: string
  reviewHref?: string
  addonGroup?: string
  addonOf?: string
  isAddon?: boolean
  statusLabel?: string
  statusHint?: string
  /** 일부만 보낸 주문에서 이 상품의 배송 상태 */
  shipmentLabel?: string
  returnLinks?: { href: string; label: string }[]
}

type OrderItemTranslator = (
  key: string,
  values?: Record<string, string | number>
) => string

function returnStatusText(
  status: ItemReturnStatus,
  lineQuantity: number,
  tList: OrderItemTranslator
): { label: string; hint?: string } {
  const hints: string[] = []

  if (status.quantity < lineQuantity) {
    hints.push(tList("itemReturn.quantity", { count: status.quantity }))
  }

  if (status.key === "returning" || status.key === "exchanging") {
    hints.push(
      tList(
        status.stage === "processing"
          ? "itemReturn.inspecting"
          : "itemReturn.waitingPickup"
      )
    )
  } else if (status.key === "returned" && status.refundedAt) {
    hints.push(
      tList("itemReturn.refundedOn", {
        date: formatDateText(status.refundedAt, DATE_FORMATS.KO_DOT),
      })
    )
  }

  return {
    label: tList(`itemReturn.${status.key}`),
    hint: hints.length > 0 ? hints.join(" · ") : undefined,
  }
}

function shipmentText(
  shipped: StoreShippedItem,
  tList: OrderItemTranslator
): string {
  if (shipped.shippedQuantity === 0) return tList("itemShipment.preparing")

  if (shipped.shippedQuantity < shipped.orderedQuantity) {
    return tList("itemShipment.partial", {
      total: shipped.orderedQuantity,
      count: shipped.shippedQuantity,
    })
  }

  return tList("itemShipment.shipping")
}

function addonKey(
  metadata: Record<string, unknown> | null | undefined,
  name: string
): string | undefined {
  const value = metadata?.[name]

  return typeof value === "string" && value ? value : undefined
}

export function mapOrderSummaryItems(
  order: HttpTypes.StoreOrder,
  orderReturns: CustomerReturn[],
  tList: OrderItemTranslator,
  reviewHrefs: Record<string, string> = {},
  shippedItems: StoreShippedItem[] = []
): OrderSummaryItem[] {
  const shippedByItem = new Map(
    shippedItems.map((shipped) => [shipped.channelOrderItemId, shipped])
  )

  return (order.items ?? []).map((item) => {
    const handle = item.product_handle || item.variant?.product?.handle
    const returnStatus = itemReturnStatus(item.id, orderReturns)
    const lineTotal = returnStatus
      ? originalLineTotal(item)
      : typeof item.total === "number"
        ? item.total
        : (item.unit_price ?? 0) * (item.quantity ?? 0)
    const quantityDiscount = orderLineQuantityDiscount(item)
    const returnText = returnStatus
      ? returnStatusText(returnStatus, item.quantity ?? 0, tList)
      : null
    const shipped = returnStatus ? undefined : shippedByItem.get(item.id)
    const optionLabel = getVariantOptionLabel(item.variant, item.variant_title)
    const addonGroup = addonKey(item.metadata, "addon_group")
    const addonOf = addonKey(item.metadata, "addon_of")

    return {
      id: item.id,
      title:
        item.title ||
        item.variant?.product?.title ||
        tList("defaultProductName"),
      thumbnail:
        item.thumbnail ||
        item.variant?.product?.thumbnail ||
        "https://placehold.co/80x80",
      href: handle ? `/products/${handle}` : undefined,
      price: `${lineTotal.toLocaleString()}원 · ${tList("itemQuantity", { count: item.quantity ?? 0 })}`,
      ...(quantityDiscount > 0
        ? { discountNote: tList("quantityDiscount", { amount: quantityDiscount.toLocaleString() }) }
        : {}),
      options: optionLabel ? [optionLabel] : [],
      variantId: item.variant_id ?? undefined,
      isDigital: isDigitalItem(item),
      almondDesignId: almondDesignIdOf(item.metadata),
      reviewHref: addonOf ? undefined : reviewHrefs[item.id],
      ...(shipped ? { shipmentLabel: shipmentText(shipped, tList) } : {}),
      ...(addonGroup ? { addonGroup } : {}),
      ...(addonOf ? { addonOf } : {}),
      ...(returnStatus && returnText
        ? {
            statusLabel: returnText.label,
            statusHint: returnText.hint,
            returnLinks: orderReturns
              .filter(
                (ret) =>
                  itemReturnStatus(item.id, [ret])?.key === returnStatus.key
              )
              .map((ret) => ({
                href: `/mypage/order/returns/${encodeURIComponent(ret.returnId)}?orderId=${encodeURIComponent(order.id)}`,
                label: tList(
                  returnStatus.key === "exchanging" ||
                    returnStatus.key === "exchanged"
                    ? "itemReturn.viewExchangeDetail"
                    : "itemReturn.viewReturnDetail"
                ),
              })),
          }
        : {}),
    }
  })
}
