"use client"

// 임시: WMS 출고가 정상화되면 이 창을 지우고 배송 조회를 /mypage/order/track 화면으로 되돌린다.
// 지금은 셀메이트로 출고해 배송 추적을 못 하므로 택배사 조회 화면으로 보낸다.
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  getOrderTrackingByMedusaId,
  type StoreShipment,
} from "@/lib/api/orders/store-orders"
import { ExternalLink } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState, useTransition } from "react"

type Parcel = Pick<
  StoreShipment,
  "carrierName" | "trackingNumber" | "trackingUrl" | "parcelItems"
>

/**
 * 송장이 하나면 택배사 조회 화면을 새 탭으로 바로 연다.
 * 송장이 여럿이거나 조회 주소가 없거나 아직 안 보낸 상품이 있으면 송장 목록 창을 띄운다.
 */
export function useTracking(orderId: string) {
  const [open, setOpen] = useState(false)
  const [parcels, setParcels] = useState<Parcel[] | null>(null)
  const [hasUnshipped, setHasUnshipped] = useState(false)
  const [failed, setFailed] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [, startTransition] = useTransition()
  const t = useTranslations("mypage.order.delivery.popup")

  const track = () => {
    // 응답을 기다린 뒤 window.open 을 부르면 사파리가 팝업으로 막아서 클릭 순간 빈 탭을 먼저 연다
    const tab = window.open("", "_blank")
    if (tab) tab.opener = null

    setParcels(null)
    setFailed(false)
    setCopied(null)

    startTransition(async () => {
      try {
        const tracking = await getOrderTrackingByMedusaId(orderId)
        const seen = new Set<string>()
        const unique = tracking.shipments.filter((s) => {
          if (!s.trackingNumber || seen.has(s.trackingNumber)) return false

          seen.add(s.trackingNumber)
          return true
        })
        const unshipped = tracking.hasUnshippedItems ?? false
        const url =
          unique.length === 1 && !unshipped ? unique[0].trackingUrl : null

        if (url && tab) {
          tab.location.href = url
          return
        }

        tab?.close()
        setParcels(unique)
        setHasUnshipped(unshipped)
        setOpen(true)
      } catch (error: unknown) {
        tab?.close()
        const err = error as Error & { digest?: string }
        // UNAUTHORIZED 는 error.tsx 가 토큰을 되살린다
        if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED")
          throw error

        setFailed(true)
        setOpen(true)
      }
    })
  }

  const copy = (no: string) => {
    navigator.clipboard
      ?.writeText(no)
      .then(() => setCopied(no))
      .catch(() => {})
  }

  const subtitle = failed
    ? t("failed")
    : parcels === null
      ? t("loading")
      : parcels.length === 0
        ? t("empty")
        : hasUnshipped
          ? t("partial")
          : parcels.length > 1
            ? t("split", { count: parcels.length })
            : t("single")

  const dialog = (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{subtitle}</DialogDescription>
        </DialogHeader>
        {parcels && parcels.length > 0 && (
          <ul className="flex flex-col gap-3">
            {parcels.map((p) => (
              <li
                key={p.trackingNumber}
                className="border-border rounded-lg border p-4 text-sm"
              >
                <dl className="space-y-2">
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{t("carrier")}</dt>
                    <dd>{p.carrierName}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-muted-foreground">
                      {t("trackingNumber")}
                    </dt>
                    <dd className="flex items-center tabular-nums">
                      {p.trackingNumber}
                      <button
                        type="button"
                        onClick={() => copy(p.trackingNumber)}
                        className="bg-secondary ml-2 h-6 rounded-full px-2 text-xs font-medium"
                      >
                        {copied === p.trackingNumber ? t("copied") : t("copy")}
                      </button>
                    </dd>
                  </div>
                </dl>
                {p.parcelItems && (
                  <ul className="border-secondary mt-3 space-y-1 border-t pt-3">
                    {p.parcelItems.map((item, index) => (
                      <li key={index} className="flex justify-between gap-3">
                        <span className="min-w-0 break-keep">
                          {item.productName}
                        </span>
                        <span className="text-muted-foreground shrink-0">
                          {t("itemQuantity", { count: item.quantity })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {p.trackingUrl && (
                  <a
                    href={p.trackingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="border-border active:bg-secondary mt-4 flex h-11 items-center justify-center gap-1.5 rounded-lg border font-medium"
                  >
                    {t("openCarrier", { carrier: p.carrierName })}
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )

  return { track, dialog }
}
