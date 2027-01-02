"use client"

import { useState, useTransition } from "react"
import type { Promotion } from "@/lib/types/ui/promotion"
import { formatPrice } from "@/lib/utils/price-utils"
import { couponName, shouldShowCap } from "@/lib/utils/coupon-discount"
import { Copy, Check } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

const TICKET_MASK = ["top", "bottom"]
  .map(
    (side) =>
      `radial-gradient(circle 8px at calc(100% - 76px) ${side === "top" ? "0" : "100%"}, transparent 97%, #000) ${side} / 100% 51% no-repeat`
  )
  .join(", ")

export function CouponCard({
  promo,
  expiry,
  onClaim,
  expired = false,
  badgeLabel,
}: {
  promo: Promotion
  expiry: string
  onClaim?: () => Promise<void>
  /** 「지난 쿠폰」 스타일(흐림 + 배지, 발급 버튼 없음). 만료·사용완료 탭이 공유한다. */
  expired?: boolean
  /**
   * 배지 문구를 갈아끼운다. 기본값은 「만료됨」 (#488 A1 — 사용완료 탭이 같은 카드를
   * 쓰면서 배지만 「사용완료」로 바꾼다). `expired` 가 false 면 배지 자체가 없으므로 무시된다.
   */
  badgeLabel?: string
}) {
  const t = useTranslations("mypage.coupon")
  const router = useRouter()
  const [copied, setCopied] = useState(false)
  const [claimed, setClaimed] = useState(false)
  const [isPending, startTransition] = useTransition()

  const handleCopy = async () => {
    await navigator.clipboard.writeText(promo.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const handleClaim = () => {
    if (!onClaim) return
    startTransition(async () => {
      try {
        await onClaim()
        setClaimed(true)
        toast.success(t("toasts.claimSuccess"))
        router.refresh()
      } catch (error: unknown) {
        const err = error as Error & { digest?: string }
        // UNAUTHORIZED는 삼키지 않고 re-throw → error.tsx 토큰 복구 처리
        if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED") {
          throw error
        }
        toast.error(t("toasts.claimFailed"))
      }
    })
  }

  const discountLabel =
    promo.application_method?.type === "percentage"
      ? t("percentDiscount", { value: promo.application_method.value })
      : t("wonDiscount", {
          value: formatPrice(promo.application_method?.value ?? 0),
        })

  const cap = shouldShowCap(promo.application_method, promo.max_discount_amount)
    ? t("maxCap", { amount: formatPrice(promo.max_discount_amount as number) })
    : null
  // 상품 대상 쿠폰은 대상이 응답에 없어 조건 없음이라고 말할 수 없다.
  const minOrder = promo.min_order_amount
    ? t("minOrder", { amount: formatPrice(promo.min_order_amount) })
    : promo.application_method?.target_type === "items"
      ? null
      : t("noCondition")
  const condition = [minOrder, cap].filter(Boolean).join(", ")

  const stubClass =
    "relative flex w-[76px] shrink-0 flex-col items-center justify-center gap-1 px-2 text-center text-[13px] leading-[17px] font-semibold break-keep"
  const perforationClass =
    "before:absolute before:inset-y-3.5 before:left-0 before:border-l-[1.5px] before:border-dashed before:border-stone-300"

  return (
    <li className="[filter:drop-shadow(0_0_0.6px_#9ca3af)_drop-shadow(0_1px_3px_rgba(0,0,0,0.12))]">
      <div
        className="flex items-stretch rounded-[14px] bg-white"
        style={{ mask: TICKET_MASK, WebkitMask: TICKET_MASK }}
      >
        <div className="min-w-0 flex-1 py-4 pr-3 pl-[18px] break-keep">
          <p
            className={`text-2xl leading-[30px] font-extrabold tracking-tight ${
              expired ? "text-stone-400" : "text-stone-900"
            }`}
          >
            {discountLabel}
          </p>
          <p
            className={`mt-0.5 text-sm font-semibold break-words ${
              expired ? "text-stone-400" : "text-stone-800"
            }`}
          >
            {couponName(promo.name) ?? promo.code}
          </p>
          <div
            className={`mt-2.5 text-[13px] leading-[19px] ${
              expired ? "text-stone-400" : "text-stone-500"
            }`}
          >
            {condition && <p>{condition}</p>}
            <p>{expiry}</p>
          </div>
        </div>

        {expired ? (
          <span className={`${stubClass} ${perforationClass} text-stone-400`}>
            {badgeLabel ?? t("expiredBadge")}
          </span>
        ) : onClaim ? (
          <button
            type="button"
            onClick={handleClaim}
            disabled={isPending || claimed}
            className={`${stubClass} rounded-r-[14px] bg-stone-900 text-white transition-colors hover:bg-stone-700 disabled:cursor-not-allowed disabled:bg-stone-400`}
          >
            {claimed
              ? t("claimed")
              : isPending
                ? t("claiming")
                : t("claimButton")}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleCopy}
            aria-label={t("copyAria")}
            className={`${stubClass} ${perforationClass} rounded-r-[14px] text-stone-700 transition-colors hover:bg-stone-50`}
          >
            {copied ? (
              <Check className="h-5 w-5" />
            ) : (
              <Copy className="h-5 w-5" />
            )}
            {t("copyCode")}
          </button>
        )}
      </div>
    </li>
  )
}
