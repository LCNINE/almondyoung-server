"use client"

import { cartRequiresShipping } from "@/lib/api/medusa/shipping-method-policy"
import { showTrackLink } from "@/lib/orders/core-order-view"
import { useTranslations } from "next-intl"
import type { HttpTypes } from "@medusajs/types"
import type { StoreOrderActionsResponse } from "@/lib/api/orders/store-orders"
import type { CustomerReturn } from "@/lib/types/ui/returns"
import type { DigitalAssetOwnership } from "@/lib/types/ui/library.ui"
import OrderActions from "@/components/orders/order-card/order-actions"
import OrderStatusCards from "@/components/orders/order-card/order-status-cards"
import { mapOrderSummaryItems } from "@/components/orders/order-card/order-summary-items"
import type {
  PrintFileRejection,
  PrintProgress,
} from "@/lib/types/ui/print-orders"
import { PrintFileReupload } from "./print-file-reupload"
import { PrintProgressLine } from "./print-progress-line"

export default function OrderDetailsStatusCards({
  order,
  status,
  coreActions,
  returns,
  intentId,
  refundRequestStatus,
  autoOpenRefund,
  autoOpenRefundMedia,
  digitalOwnerships,
  reviewHrefs,
  printFileRejections = [],
  printProgress = [],
}: {
  order: HttpTypes.StoreOrder
  status: string
  coreActions?: StoreOrderActionsResponse
  returns: CustomerReturn[] | null
  intentId?: string
  refundRequestStatus?: string
  autoOpenRefund?: boolean
  /** 데스크톱·모바일 화면이 둘 다 마운트되므로 보이는 쪽만 자동으로 연다 */
  autoOpenRefundMedia?: string
  reviewHrefs?: Record<string, string>
  digitalOwnerships: DigitalAssetOwnership[]
  printFileRejections?: PrintFileRejection[]
  printProgress?: PrintProgress[]
}) {
  const tList = useTranslations("mypage.order.list")
  const items = mapOrderSummaryItems(
    order,
    returns ?? [],
    tList,
    reviewHrefs,
    coreActions?.shippedItems
  )
  const rejectionByItem = new Map(
    printFileRejections.map((rejection) => [
      rejection.channelOrderItemId,
      rejection,
    ])
  )
  const progressByItem = new Map(
    printProgress.map((progress) => [progress.channelOrderItemId, progress])
  )
  const bankTransferStatus = order.metadata?.bank_transfer_status as
    | string
    | undefined
  const awaitingDeposit =
    bankTransferStatus === "awaiting_deposit" &&
    order.payment_status !== "captured"

  return (
    <OrderActions
      orderId={order.id}
      paymentStatus={order.payment_status ?? ""}
      productName={
        (items.find((item) => !item.addonOf) ?? items[0])?.title ??
        tList("defaultProductName")
      }
      itemCount={items.length}
      coreActions={coreActions}
      bankTransferStatus={bankTransferStatus}
      refundRequestStatus={refundRequestStatus}
      refundIntentId={intentId}
      autoOpenRefund={autoOpenRefund && items.some((item) => !item.statusLabel)}
      autoOpenRefundMedia={autoOpenRefundMedia}
      refundBlocked={digitalOwnerships.some(
        (ownership) => !!ownership.exercisedAt
      )}
      hasReturns={items.some((item) => item.statusLabel)}
      trackingHref={
        showTrackLink({
          requiresShipping: cartRequiresShipping(order.items),
          canTrack: coreActions?.availableActions.includes("track") ?? false,
          medusaFulfillmentStatus: order.fulfillment_status,
          actions: coreActions,
        })
          ? `/mypage/order/track?orderId=${encodeURIComponent(order.id)}`
          : undefined
      }
      isDetails
    >
      {(actions, statusMenu) => (
        <OrderStatusCards
          status={status}
          items={items}
          hideDigitalDownload={digitalOwnerships.length > 0}
          showDesigns
          renderItemExtra={(itemId) => {
            const rejection = rejectionByItem.get(itemId)
            if (rejection) return <PrintFileReupload rejection={rejection} />

            const progress = progressByItem.get(itemId)

            return progress ? <PrintProgressLine progress={progress} /> : null
          }}
          paymentStatusLabel={awaitingDeposit ? "입금 대기" : undefined}
          statusMenu={statusMenu}
        >
          {actions}
        </OrderStatusCards>
      )}
    </OrderActions>
  )
}
