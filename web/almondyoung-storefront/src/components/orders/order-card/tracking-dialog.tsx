"use client"

// 임시: WMS 출고가 정상화되면 이 창을 지우고 배송 조회를 /mypage/order/track 화면으로 되돌린다.
// 지금은 셀메이트로 출고해 배송 추적을 못 하므로 송장번호와 택배사 조회 링크만 보여 준다.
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
import { useEffect, useState, useTransition } from "react"

type Parcel = Pick<
  StoreShipment,
  "carrierName" | "trackingNumber" | "trackingUrl"
>

export function TrackingDialog({
  orderId,
  open,
  onOpenChange,
}: {
  orderId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [parcels, setParcels] = useState<Parcel[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [, startTransition] = useTransition()
  const t = useTranslations("mypage.order.delivery.popup")

  useEffect(() => {
    if (!open) return

    let alive = true
    setParcels(null)
    setFailed(false)
    setCopied(null)

    startTransition(async () => {
      try {
        const tracking = await getOrderTrackingByMedusaId(orderId)
        if (!alive) return

        const seen = new Set<string>()
        setParcels(
          tracking.shipments.filter((s) => {
            if (!s.trackingNumber || seen.has(s.trackingNumber)) return false

            seen.add(s.trackingNumber)
            return true
          })
        )
      } catch (error: unknown) {
        const err = error as Error & { digest?: string }
        // UNAUTHORIZED 는 error.tsx 가 토큰을 되살린다
        if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED")
          throw error

        if (alive) setFailed(true)
      }
    })

    return () => {
      alive = false
    }
  }, [open, orderId])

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
        : parcels.length > 1
          ? t("split", { count: parcels.length })
          : t("single")

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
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
}
