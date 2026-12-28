"use server"

import { api } from "@lib/api/api"
import { ApiAuthError, HttpApiError } from "@lib/api/api-error"
import type { StoreReturnProgressDto } from "@lib/types/dto/returns"
import type { CustomerReturnProgress } from "@lib/types/ui/returns"

// ── Tracking types ────────────────────────────────────────────────────────

export interface StoreTrackingEvent {
  status: string
  location: string | null
  timestamp: string
}

export interface StoreShipment {
  /** 배송 묶음의 유일 키 — 목록 key 로 쓴다. 스토어프론트가 Core 보다 먼저 배포되므로 옛 응답엔 없다 */
  legId?: string
  /** sellmate_upload 는 택배사 사건 전까지 status 가 unknown 이다. 옛 응답엔 없다 */
  source?: "wms" | "legacy" | "print" | "sellmate_upload"
  /** @deprecated 출고주문이 아닌 묶음(print·sellmate_upload)도 값이 채워진다 — legId 를 쓴다 */
  fulfillmentOrderId: string
  carrier: string
  carrierName: string
  trackingNumber: string
  trackingUrl: string | null
  status: string
  shippedAt: string | null
  deliveredAt: string | null
  eta: string | null
  trackingEvents: StoreTrackingEvent[]
  /** 송장에 담긴 상품. 모르면 없다 */
  parcelItems?: { productName: string; quantity: number }[]
}

export interface StoreOrderTrackingResponse {
  orderId: string
  channelOrderId: string
  /** unknown = 송장은 등록됐지만 배송 상태를 확인 중 */
  status: "not_shipped" | "preparing" | "shipping" | "unknown" | "delivered"
  shipments: StoreShipment[]
  /** 아직 보내지 않은 상품이 남아 있다 */
  hasUnshippedItems?: boolean
}

export type StoreOrderAction =
  | "cancel"
  | "track"
  | "return"
  | "exchange"
  | "receipt"

// core `store-order-actions.dto.ts` 와 같은 값 — `store-order-actions.storefront-parity.spec.ts`(루트 jest)가 대조한다
export type StoreFulfillmentStatus =
  | "not_created"
  | "preparing"
  | "shipping"
  | "partially_shipping"
  | "delivered"
  | "canceled"
  // 송장은 등록됐지만 배송 상태 확인 중 — 셀메이트 업로드 송장만 있고 택배사 사건이 없는 주문(배송조회 전체 unknown 과 같은 판정)
  | "unknown"

export type StoreRefundStatus =
  | "none"
  | "pending"
  | "manual_pending"
  | "succeeded"
  | "failed"
  // 채널 주문 정산(#1016 36번 재설계, 스펙 §8.2): 지연·거절 / 계좌 송금 대기
  | "delayed"
  | "transfer_pending"

/**
 * core 가 보내는 원본 값. core 는 스토어프론트보다 먼저 값을 늘린다(같은 SST 스택이라 배포 순서가 없다) —
 * 표시 전에 반드시 `toRefundStatus`/`resolveRefundStatus`(`@/lib/orders/refund-status`)로 접는다.
 */
export type StoreRefundStatusWire = StoreRefundStatus | (string & {})

export type StoreCancelUnavailableReason =
  | "already_shipped"
  | "already_cancelled"
  | "channel_order"
  | "already_processing"
  | "print_in_production"
  | "digital_downloaded"
  | "cancel_requested"

export type StoreClaimStatus =
  | "none"
  | "return_requested"
  | "exchange_requested"
  | "returning"
  | "completed"

export interface RefundSummary {
  status: StoreRefundStatusWire
  amount: number | null
  currency: string
  paymentMethodLabel: string | null
  manualRequired: boolean
  expectedProcessingMessage: string | null
  lastUpdatedAt: string | null
}

export interface StoreShippedItem {
  channelOrderItemId: string
  orderedQuantity: number
  shippedQuantity: number
}

export interface StoreOrderActionsResponse {
  orderId: string
  channelOrderId: string
  orderStatus: string
  fulfillmentStatus: StoreFulfillmentStatus
  /** partially_shipping 일 때만 — 상품별 보낸 수량 */
  shippedItems?: StoreShippedItem[]
  printInProduction?: boolean
  refundStatus: StoreRefundStatusWire
  claimStatus: StoreClaimStatus
  availableActions: StoreOrderAction[]
  cancelUnavailableReason?: StoreCancelUnavailableReason
  /** 결제 상태. 무통장입금 미확인 시 'awaiting_payment', 확인 완료 시 'paid'. */
  paymentStatus?: "paid" | "awaiting_payment"
  refundSummary?: RefundSummary
  channelInfo?: {
    channel: string
    cancelUrl?: string
    returnUrl?: string
  }
}

export interface StoreCancelOrderRequest {
  reasonCode?:
    | "CHANGE_OF_MIND"
    | "WRONG_ORDER"
    | "FOUND_CHEAPER"
    | "DELAY"
    | "OTHER"
  reasonDetail?: string
  /** 인쇄 상품을 빼고 나머지만 취소 — 첫 요청이 PRINT_PARTIAL_CANCEL_AVAILABLE 일 때 고객 동의 뒤 */
  excludePrint?: boolean
}

/** Medusa order ID 기반 — 스토어프론트에서 주로 사용 */
export async function getOrderActionsByMedusaId(
  medusaOrderId: string
): Promise<StoreOrderActionsResponse> {
  return api<StoreOrderActionsResponse>(
    "wms",
    `/store/orders/by-channel-order/${encodeURIComponent(medusaOrderId)}/actions`,
    { method: "GET", withAuth: true }
  )
}

/**
 * 주문목록 페이지용 배치 조회
 * 미수집·타인 주문은 응답에서 빠지므로 channelOrderId 로 매핑해 사용한다.
 */
export async function getOrderActionsBatchByMedusaId(
  medusaOrderIds: string[]
): Promise<StoreOrderActionsResponse[]> {
  if (medusaOrderIds.length === 0) return []
  return api<StoreOrderActionsResponse[]>(
    "wms",
    "/store/orders/by-channel-order/actions/batch",
    {
      method: "POST",
      body: { channelOrderIds: medusaOrderIds },
      withAuth: true,
    }
  )
}

export type StoreCancelOrderResult =
  | { success: true; actions: StoreOrderActionsResponse }
  | { success: false; error: string; code?: string }

/**
 * Medusa order ID 기반 취소 — 스토어프론트에서 주로 사용
 *
 * 서버 액션이 throw 하면 프로덕션 빌드에서 메시지가 지워져 Next 내부 문구가
 * 그대로 토스트에 노출된다. "이미 출고된 주문은 취소할 수 없습니다" 같은 거절
 * 사유는 사용자에게 보여줘야 하므로 결과 객체로 돌려준다.
 * (인증 실패만 error.tsx 토큰 복구로 전파)
 */
export async function cancelOrderByMedusaId(
  medusaOrderId: string,
  dto?: StoreCancelOrderRequest
): Promise<StoreCancelOrderResult> {
  try {
    const actions = await api<StoreOrderActionsResponse>(
      "wms",
      `/store/orders/by-channel-order/${encodeURIComponent(medusaOrderId)}/cancel-request`,
      {
        method: "POST",
        body: dto ?? {},
        withAuth: true,
        // 서버 필수 헤더. 시도마다 새 키여야 과거 실패 응답이 재생되지 않는다.
        headers: { "Idempotency-Key": crypto.randomUUID() },
      }
    )
    return { success: true, actions }
  } catch (error) {
    if (error instanceof ApiAuthError) throw error
    if (error instanceof HttpApiError)
      return { success: false, error: error.message, code: error.data?.code }
    throw error
  }
}

/** Core SO UUID 기반 (필요 시 사용) */
export async function getOrderActions(
  coreOrderId: string
): Promise<StoreOrderActionsResponse> {
  return api<StoreOrderActionsResponse>(
    "wms",
    `/store/orders/${encodeURIComponent(coreOrderId)}/actions`,
    { method: "GET", withAuth: true }
  )
}

// ── Tracking ──────────────────────────────────────────────────────────────

/** Medusa order ID 기반 배송조회 — 스토어프론트에서 주로 사용 */
export async function getOrderTrackingByMedusaId(
  medusaOrderId: string
): Promise<StoreOrderTrackingResponse> {
  return api<StoreOrderTrackingResponse>(
    "wms",
    `/store/orders/by-channel-order/${encodeURIComponent(medusaOrderId)}/tracking`,
    { method: "GET", withAuth: true }
  )
}

// ── Return progress ───────────────────────────────────────────────────────

/** 반품 상세의 회수·창고 진행. 인증 외 실패는 null — 화면은 회수 정보 칸만 «확인 중»으로 둔다. */
export async function getReturnProgressByMedusaId(
  medusaOrderId: string,
  medusaReturnId: string
): Promise<CustomerReturnProgress | null> {
  try {
    const dto = await api<StoreReturnProgressDto>(
      "wms",
      `/store/orders/by-channel-order/${encodeURIComponent(medusaOrderId)}/returns/${encodeURIComponent(medusaReturnId)}/progress`,
      { method: "GET", withAuth: true }
    )
    return { ...dto }
  } catch (error) {
    if (error instanceof ApiAuthError) throw error
    return null
  }
}
