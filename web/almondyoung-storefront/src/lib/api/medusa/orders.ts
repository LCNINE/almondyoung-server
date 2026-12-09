"use server"

import { sdk } from "@/lib/config/medusa"
import { HttpTypes, OrderStatus } from "@medusajs/types"
import { revalidatePath, revalidateTag } from "next/cache"
import { handleMedusaAuthError } from "./auth-utils"
import { getAuthHeaders, getCacheOptions } from "../../data/cookies"

export interface MedusaOrder {
  id: string
  display_id: number
  status: string
  fulfillment_status: string
  payment_status: string
  created_at: string
  updated_at: string
  total: number
  items: Array<{
    id: string
    title: string
    thumbnail?: string
    quantity: number
    variant_title?: string | null
    variant?: {
      id: string
      title: string
      options?: Array<{ value: string; option?: { title: string } | null }> | null
      product_id?: string
      product?: {
        id: string
        title: string
        thumbnail?: string
      }
    }
    product_id?: string
  }>
}

export interface MedusaOrdersResponse {
  orders: MedusaOrder[]
  count: number
  offset: number
  limit: number
}

// Medusa 주문 목록 조회
export async function getOrders(params?: {
  limit?: number
  offset?: number
  /** 화면에서 필요한 필드만 요청할 때 사용. 생략하면 주문목록 기본 필드. */
  fields?: string
  status?: OrderStatus | OrderStatus[]
  /** ISO 8601 datetime string — 이 날짜 이후 주문만 조회 */
  dateFrom?: string
  /** ISO 8601 datetime string — 이 날짜 이전 주문만 조회 */
  dateTo?: string
  /** 상품명 검색어 — 주문 아이템 title 부분일치 */
  q?: string
}): Promise<HttpTypes.StoreOrderListResponse | null> {
  const filters: HttpTypes.StoreOrderFilters & Record<string, unknown> = {
    fields:
      params?.fields ??
      "id,display_id,status,fulfillment_status,payment_status,created_at,updated_at,total,currency_code,metadata,*items,*items.adjustments,*items.tax_lines,+items.requires_shipping,+items.product_type,*items.variant,*items.variant.product,*items.variant.options,*items.variant.options.option,*payment_collections,*payment_collections.payment_sessions,+payment_collections.payment_sessions.data",
    order: "-created_at",
  }

  if (typeof params?.limit === "number") {
    filters.limit = params.limit
  }

  if (typeof params?.offset === "number") {
    filters.offset = params.offset
  }

  if (params?.status) {
    filters.status = params.status
  }

  if (params?.dateFrom || params?.dateTo) {
    const dateFilter: Record<string, string> = {}
    if (params.dateFrom) dateFilter["$gte"] = params.dateFrom
    if (params.dateTo) dateFilter["$lte"] = params.dateTo
    filters["created_at"] = dateFilter
  }

  if (params?.q) {
    filters["q"] = params.q
  }

  const authHeaders = await getAuthHeaders()

  if (!authHeaders) return null

  const headers = { ...authHeaders }

  try {
    // 표준 /store/orders 는 쿼리 validator 가 strict 라 created_at/q 필터를 거부한다.
    // 기간·검색 필터가 있을 때만 커스텀 /store/orders-list 로 우회
    // (getOrdersListWorkflow + 본인주문 스코핑, 기간·상품명검색 지원).
    // 필터 없는 일반 조회는 검증된 표준 엔드포인트를 그대로 써서 새 라우트 의존을 최소화한다.
    const useCustomRoute = Boolean(
      params?.dateFrom || params?.dateTo || params?.q
    )
    const res = useCustomRoute
      ? await sdk.client.fetch<HttpTypes.StoreOrderListResponse>(
          "/store/orders-list",
          { method: "GET", query: filters, headers }
        )
      : await sdk.store.order.list(filters, headers)
    return res
  } catch (error) {
    await handleMedusaAuthError(error)
    console.error("getOrders error:", error)
    return null
  }
}

// Medusa 주문 상세 조회
export async function getOrder(
  orderId: string
): Promise<HttpTypes.StoreOrder | null> {
  const authHeaders = await getAuthHeaders()

  if (!authHeaders) return null

  const headers = {
    ...authHeaders,
  }

  return await sdk.store.order
    // +metadata: 무통장 입금확인중(metadata.bank_transfer_status) 표시를 위해 기본 필드에 추가
    // +items.requires_shipping/product_type: 디지털 판별(다운로드 CTA·배송정보 숨김)에 필요 — 기본 필드에 없어 명시 요청
    .retrieve(
      orderId,
      {
        // +payment_collections.payment_sessions: 세션 data.intentId(wallet 결제 intent)로
        // 현금영수증(GET /v1/cash-receipts?intentId=)을 조회하기 위함.
        // +customer_id: 소유권 검증용. store 상세 기본 필드에 없어 빠지면 주인도 남으로 판정된다
        fields:
          "+customer_id,+metadata,+items.metadata,+items.requires_shipping,+items.product_type,*items.variant.options,*items.variant.options.option,+payment_collections.payment_sessions.data",
      },
      headers
    )
    .then(({ order }) => order)
    .catch(async (error) => {
      await handleMedusaAuthError(error)
      console.error("getOrder error:", error)
      return null
    })
}

// 리뷰 작성 자격은 여기서 따로 만들지 않는다. 아래 confirm-purchase 가 Medusa 쪽에서
// confirmPurchaseWorkflow 를 돌리고, 그 step 2 가 ugc 에 등록한다(내부키 인증).
export async function captureOrderPayment(
  orderId: string
): Promise<{ success: boolean; message?: string }> {
  const authHeaders = await getAuthHeaders()
  if (!authHeaders) {
    return {
      success: false,
      message: "로그인이 필요합니다.",
    }
  }

  const headers = {
    ...authHeaders,
  }

  const getErrorStatus = (error: any): number | undefined =>
    error?.status ?? error?.response?.status

  try {
    await sdk.client.fetch(`/store/orders/${orderId}/confirm-purchase`, {
      method: "POST",
      headers,
    })

    revalidatePath("/mypage/order/list")
    revalidateTag("review-eligibilities")
    return { success: true }
  } catch (error: any) {
    const status = getErrorStatus(error)

    // 인증 만료로 인한 401일 때만 로그인 리다이렉트 처리
    if (status === 401) {
      await handleMedusaAuthError(error)
    }

    const message =
      status === 403 || status === 404 || status === 405 || status === 501
        ? "구매확정 기능을 처리할 수 없습니다. 잠시 후 다시 시도해주세요."
        : error?.message ||
          error?.response?.data?.message ||
          "구매확정에 실패했습니다. 잠시 후 다시 시도해주세요."

    console.error("captureOrderPayment(store) error:", error)
    return {
      success: false,
      message,
    }
  }
}

export const listOrders = async (
  limit: number = 10,
  offset: number = 0,
  filters?: Record<string, any>
) => {
  const headers = {
    ...(await getAuthHeaders()),
  }

  const next = {
    ...(await getCacheOptions("orders")),
  }

  return sdk.client
    .fetch<HttpTypes.StoreOrderListResponse>(`/store/orders`, {
      method: "GET",
      query: {
        limit,
        offset,
        order: "-created_at",
        fields: "*items,+items.metadata,*items.variant,*items.product",
        ...filters,
      },
      headers,
      next,
      cache: "force-cache",
    })
    .then(({ orders }) => orders)
    .catch(async (error) => {
      await handleMedusaAuthError(error)
      console.error("listOrders error:", error)
      return null
    })
}
