"use server"

import { getOrders } from "@/lib/api/medusa/orders"
import { listProducts } from "@/lib/api/medusa/products"
import type {
  InquiryOrder,
  InquiryProduct,
} from "../types/inquiry-target"

const ORDER_PAGE_SIZE = 10
const PRODUCT_SEARCH_LIMIT = 20

const pimMasterIdOf = (metadata: Record<string, unknown> | null | undefined) =>
  typeof metadata?.pimMasterId === "string" ? metadata.pimMasterId : null

export async function listInquiryOrders(
  offset = 0
): Promise<{ orders: InquiryOrder[]; hasMore: boolean }> {
  const res = await getOrders({
    limit: ORDER_PAGE_SIZE,
    offset,
    fields:
      "id,display_id,created_at,*items,*items.variant,*items.variant.product",
  })

  if (!res) return { orders: [], hasMore: false }

  const orders = res.orders.flatMap((order) =>
    order.display_id
      ? [
          {
            id: order.id,
            displayId: order.display_id,
            createdAt: String(order.created_at),
            items: (order.items ?? []).map((item) => ({
              id: item.id,
              title: item.product_title ?? item.title,
              variantTitle: item.variant_title ?? "",
              quantity: item.quantity,
              thumbnail: item.thumbnail ?? null,
              pimMasterId: pimMasterIdOf(item.variant?.product?.metadata),
            })),
          },
        ]
      : []
  )

  return { orders, hasMore: offset + res.orders.length < (res.count ?? 0) }
}

export async function searchInquiryProducts(
  countryCode: string,
  q: string
): Promise<InquiryProduct[]> {
  const { response } = await listProducts({
    countryCode,
    queryParams: {
      q,
      limit: PRODUCT_SEARCH_LIMIT,
      fields: "id,title,thumbnail,metadata",
    },
  })

  return response.products.flatMap((product) => {
    const pimMasterId = pimMasterIdOf(product.metadata)

    return pimMasterId
      ? [{ pimMasterId, title: product.title, thumbnail: product.thumbnail ?? null }]
      : []
  })
}
