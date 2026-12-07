"use client"

import LocalizedClientLink from "@/components/shared/localized-client-link"
import { CustomButton } from "@/components/shared/custom-buttons"
import { Button } from "@/components/ui/button"
import { formatDate } from "@/lib/utils/format-date"
import OrderSummaryCard from "@components/orders/order-card/order-summary-card"
import { useTracking } from "@components/orders/order-card/tracking-dialog"
import { ChevronRight, Package } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ShippingOrder } from "../../types/mypage-types"

interface ShippingItemsSectionProps {
  initialOrders: ShippingOrder[]
}

function ShippingCard({ order }: { order: ShippingOrder }) {
  const t = useTranslations("mypage.shipping")

  const tracking = useTracking(order.orderId)

  return (
    <>
      <OrderSummaryCard
        orderId={order.orderId}
        orderDate={formatDate(order.createdAt, "yyyy. M. d")}
        status={order.status}
        deliveryInfo={order.deliveryInfo}
        items={[
          {
            id: order.orderId,
            title: order.productName,
            thumbnail: order.productImage,
            price: order.price,
            options: order.options,
          },
        ]}
      >
        <CustomButton
          variant="outline"
          color="secondary"
          size="md"
          fullWidth
          onClick={tracking.track}
        >
          {t("trackButton")}
        </CustomButton>
      </OrderSummaryCard>
      {tracking.dialog}
    </>
  )
}

export function ShippingItemsSection({
  initialOrders,
}: ShippingItemsSectionProps) {
  const t = useTranslations("mypage.shipping")

  if (initialOrders.length === 0) {
    return (
      <section className="bg-background mt-6 rounded-lg p-8">
        <div className="flex flex-col items-center justify-center gap-4 py-8">
          <Package className="h-12 w-12 text-gray-300" />
          <div className="text-center">
            <p className="text-base font-medium text-gray-600">
              {t("emptyTitle")}
            </p>
            <p className="mt-1 text-sm text-gray-400">
              {t("emptyDescription")}
            </p>
          </div>
          <Button asChild>
            <LocalizedClientLink href="/best">
              {t("shopNow")}
            </LocalizedClientLink>
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section className="mt-6 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-black">{t("orderTitle")}</h2>
        <LocalizedClientLink
          href="/mypage/order/list"
          className="text-mint-deep flex items-center gap-0.5 text-sm font-medium"
        >
          {t("viewAll")}
          <ChevronRight className="h-4 w-4" />
        </LocalizedClientLink>
      </div>
      {initialOrders.map((order) => (
        <ShippingCard key={order.orderId} order={order} />
      ))}
    </section>
  )
}
