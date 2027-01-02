"use client"

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { PriceRow } from "@/domains/checkout/components/shared/price-row"
import { CheckoutMembershipTagIcon } from "@/icons/membership-tag-icon"
import {
  addPromotionToCart,
  removePromotionFromCart,
  previewCouponCode,
  claimCoupon,
  type CouponPreviewResult,
} from "@/lib/api/medusa/store"
import type { ShippingInfo } from "@/lib/types/ui/cart"
import type { Promotion } from "@/lib/types/ui/promotion"
import { formatPrice } from "@/lib/utils/price-utils"
import {
  couponName,
  minOrderRemaining,
  shouldShowCap,
  sortCheckoutCoupons,
} from "@/lib/utils/coupon-discount"
import { DATE_FORMATS, formatDate } from "@/lib/utils/format-date"
import { cn } from "@/lib/utils"
import { useTranslations } from "next-intl"
import { useCallback, useState, useTransition } from "react"
import { useParams } from "next/navigation"
import { toast } from "sonner"

const PREVIEW_REASON_KEYS = [
  "COUPON_NOT_FOUND",
  "COUPON_INACTIVE",
  "COUPON_EXPIRED",
  "COUPON_NOT_STARTED",
  "COUPON_GROUP_RESTRICTED",
  "COUPON_NOT_ASSIGNED",
  "LOGIN_REQUIRED",
] as const
type PreviewReasonKey = (typeof PREVIEW_REASON_KEYS)[number]

function isKnownReason(r: string | undefined): r is PreviewReasonKey {
  return PREVIEW_REASON_KEYS.includes(r as PreviewReasonKey)
}

async function tryRestoreTokenAndRedirect(
  countryCode: string
): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/restore-token", {
      method: "POST",
      credentials: "include",
    })
    if (res.ok) return true
  } catch {}
  window.location.href = `/${countryCode}/login?redirect_to=${encodeURIComponent(
    window.location.pathname + window.location.search
  )}`
  return false
}

const INLINE_COUPON_COUNT = 3

interface DiscountSectionProps {
  cartId: string
  isMembership: boolean
  membershipDiscount: number
  quantityDiscount?: number
  itemSubtotal: number
  orderSubtotal: number
  cartDiscountTotal?: number
  shipping: ShippingInfo
  promotions: Promotion[]
  appliedPromotionCode?: string | null
  onCouponApplied?: () => void
}

export const DiscountSection = ({
  cartId,
  isMembership = false,
  membershipDiscount,
  quantityDiscount = 0,
  itemSubtotal,
  orderSubtotal,
  cartDiscountTotal,
  shipping,
  promotions,
  appliedPromotionCode,
  onCouponApplied,
}: DiscountSectionProps) => {
  const t = useTranslations("checkout.discount")
  const params = useParams()
  const countryCode = params.countryCode as string
  const [isPending, startTransition] = useTransition()
  const [selectedCoupon, setSelectedCoupon] = useState<string>(
    appliedPromotionCode ?? ""
  )
  const [isPickerOpen, setIsPickerOpen] = useState(false)

  const handleCouponChange = useCallback(
    (code: string) => {
      const previousCoupon = selectedCoupon
      startTransition(async () => {
        try {
          if (previousCoupon) {
            await removePromotionFromCart(cartId, [previousCoupon])
          }
          if (code) {
            await addPromotionToCart(cartId, [code])
          }
          setSelectedCoupon(code)
          onCouponApplied?.()
        } catch (error) {
          const err = error as Error & { digest?: string }
          if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED") {
            await tryRestoreTokenAndRedirect(countryCode)
            return
          }
          // 새 쿠폰 적용 실패 → 제거했던 기존 쿠폰 롤백
          if (previousCoupon && code) {
            try {
              await addPromotionToCart(cartId, [previousCoupon])
            } catch {
              setSelectedCoupon("")
              onCouponApplied?.()
            }
          }
          if (err.digest === "COUPON_NOT_ASSIGNED") {
            toast.error(t("toasts.couponNotAssigned"))
          } else if (err.digest === "COUPON_LIMIT_EXCEEDED") {
            toast.error(t("toasts.couponLimitExceeded"))
          } else if (err.digest === "COUPON_EXPIRED") {
            toast.error(t("toasts.couponExpired"))
          } else if (err.digest === "COUPON_NOT_STARTED") {
            toast.error(t("toasts.couponNotStarted"))
          } else if (err.digest === "SHIPPING_COUPON_STACKED") {
            toast.error(t("toasts.shippingCouponStacked"))
          } else {
            toast.error(t("toasts.couponApplyFailed"))
          }
        }
      })
    },
    [cartId, countryCode, selectedCoupon, onCouponApplied, t]
  )

  const handleCouponRemove = useCallback(() => {
    if (!selectedCoupon) return

    startTransition(async () => {
      try {
        await removePromotionFromCart(cartId, [selectedCoupon])
        setSelectedCoupon("")
        onCouponApplied?.()
      } catch {
        toast.error(t("toasts.couponRemoveFailed"))
        onCouponApplied?.()
      }
    })
  }, [cartId, selectedCoupon, onCouponApplied, t])

  // 서버 계산 할인액(cartDiscountTotal)만 신뢰 — 항상 number이므로 클라 재계산 폴백 불필요
  const couponDiscount = selectedCoupon ? (cartDiscountTotal ?? 0) : 0
  // 쿠폰은 붙었으나 서버 할인이 0 = 룰 미충족(최소구매액 등) → 정직 표기
  const couponNotApplied = !!selectedCoupon && couponDiscount === 0

  // 총 할인 금액 = 멤버십 할인 + 수량 할인 + 쿠폰 할인
  const totalDiscount = membershipDiscount + quantityDiscount + couponDiscount

  const formatPromoLabel = (promo: Promotion) =>
    promo.application_method?.type === "percentage"
      ? t("percentDiscount", { value: promo.application_method.value })
      : t("amountDiscount", {
          amount: formatPrice(promo.application_method?.value ?? 0),
        })

  const remainingOf = (promo: Promotion) =>
    promo.code === selectedCoupon && couponDiscount > 0
      ? 0
      : minOrderRemaining(promo.min_order_amount, itemSubtotal, orderSubtotal)

  const conditionOf = (promo: Promotion) => {
    const cap = shouldShowCap(
      promo.application_method,
      promo.max_discount_amount
    )
      ? t("maxCap", {
          amount: formatPrice(promo.max_discount_amount as number),
        })
      : null
    // 상품 대상 쿠폰은 대상이 응답에 없어 조건 없음이라고 말할 수 없다.
    const minOrder = promo.min_order_amount
      ? t("minOrder", { amount: formatPrice(promo.min_order_amount) })
      : promo.application_method?.target_type === "items"
        ? null
        : t("noCondition")

    return [minOrder, cap].filter(Boolean).join(", ")
  }

  const sortedPromotions = sortCheckoutCoupons(
    promotions,
    itemSubtotal,
    orderSubtotal
  )
  const inlinePromotions = sortedPromotions.filter(
    (promo, index) =>
      index < INLINE_COUPON_COUNT || promo.code === selectedCoupon
  )
  const usableCount = promotions.filter((p) => remainingOf(p) === 0).length
  const isSelectedListed = promotions.some((p) => p.code === selectedCoupon)

  const renderCoupon = (promo: Promotion) => {
    const remaining = remainingOf(promo)
    const selected = promo.code === selectedCoupon
    const notice =
      remaining > 0
        ? t("minOrderRemaining", {
            minimum: formatPrice(promo.min_order_amount ?? 0),
            amount: formatPrice(remaining),
          })
        : selected && couponNotApplied
          ? t("notApplicable")
          : null

    return (
      <CouponOption
        key={promo.id}
        title={formatPromoLabel(promo)}
        name={couponName(promo.name) ?? promo.code}
        condition={remaining > 0 ? null : conditionOf(promo)}
        notice={notice}
        selected={selected}
        unusable={remaining > 0}
        disabled={isPending || (remaining > 0 && !selected)}
        onClick={() => {
          setIsPickerOpen(false)
          if (selected) handleCouponRemove()
          else handleCouponChange(promo.code)
        }}
      />
    )
  }

  return (
    <section aria-labelledby="discount-heading" className="mb-8">
      <h2
        id="discount-heading"
        className="mb-3 text-base font-bold text-gray-900 lg:text-xl"
      >
        {t("title")}
      </h2>

      <div className="flex w-full flex-col gap-5 rounded-md border border-gray-200 bg-white p-4 lg:gap-6 lg:rounded-[10px] lg:p-6">
        <DiscountRow
          label={t("totalLabel")}
          isMembership={isMembership}
          totalDiscount={totalDiscount}
          membershipDiscount={membershipDiscount}
          quantityDiscount={quantityDiscount}
          couponDiscount={couponDiscount}
          shipping={shipping}
        />

        <hr className="border-t border-gray-100" />

        {/* 쿠폰 */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-900 lg:text-sm">
              {t("couponLabel")}
            </span>
            <span
              className="text-xs text-gray-500 lg:text-sm"
              aria-live="polite"
            >
              {isPending
                ? t("applying")
                : t("usableCount", { count: usableCount })}
            </span>
          </div>

          {promotions.length === 0 && !selectedCoupon ? (
            <p className="rounded-lg border border-gray-200 px-3 py-4 text-sm text-gray-500">
              {t("noCoupons")}
            </p>
          ) : (
            <ul className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200">
              {selectedCoupon && !isSelectedListed && (
                <CouponOption
                  title={selectedCoupon}
                  notice={couponNotApplied ? t("notApplicable") : null}
                  selected
                  disabled={isPending}
                  onClick={handleCouponRemove}
                />
              )}
              {inlinePromotions.map(renderCoupon)}
            </ul>
          )}

          {promotions.length > INLINE_COUPON_COUNT && (
            <button
              type="button"
              onClick={() => setIsPickerOpen(true)}
              aria-haspopup="dialog"
              className="h-11 w-full rounded-lg border border-gray-200 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
            >
              {t("showAll", { count: promotions.length })}
            </button>
          )}

          <Dialog open={isPickerOpen} onOpenChange={setIsPickerOpen}>
            <DialogContent
              aria-describedby={undefined}
              className="top-auto bottom-0 left-0 flex max-h-[80dvh] max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-t-2xl rounded-b-none p-0 sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[70dvh] sm:max-w-[480px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
            >
              <DialogHeader className="flex-row items-baseline gap-2 px-5 pt-5 pb-3 text-left">
                <DialogTitle>{t("selectTitle")}</DialogTitle>
                <span className="text-[13px] text-gray-500">
                  {t("usableCount", { count: usableCount })}
                </span>
              </DialogHeader>
              <ul className="min-h-0 flex-1 divide-y divide-gray-100 overflow-y-auto overscroll-contain px-2 pb-[max(16px,env(safe-area-inset-bottom))]">
                {sortedPromotions.map(renderCoupon)}
              </ul>
            </DialogContent>
          </Dialog>

          {/* 코드 직접 입력 */}
          <DirectCouponInput
            cartId={cartId}
            selectedCoupon={selectedCoupon}
            onApplied={(code) => {
              setSelectedCoupon(code)
              onCouponApplied?.()
            }}
          />
        </div>
      </div>
    </section>
  )
}

interface CouponOptionProps {
  title: string
  name?: string
  condition?: string | null
  notice?: string | null
  selected: boolean
  unusable?: boolean
  disabled: boolean
  onClick: () => void
}

const CouponOption = ({
  title,
  name,
  condition,
  notice,
  selected,
  unusable = false,
  disabled,
  onClick,
}: CouponOptionProps) => (
  <li>
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 px-3 py-3.5 text-left break-keep transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gray-900 disabled:cursor-not-allowed",
        selected ? "bg-gray-50" : "enabled:hover:bg-gray-50"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "h-5 w-5 shrink-0 rounded-full",
          selected
            ? "border-[6px] border-gray-900"
            : "border-[1.5px] border-gray-300",
          unusable && !selected && "border-gray-200 bg-gray-100"
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "text-[15px] leading-5 font-bold break-words",
            unusable ? "text-gray-500" : "text-gray-900"
          )}
        >
          {title}
        </span>
        {name && (
          <span
            className={cn(
              "text-[13px] break-words",
              unusable ? "text-gray-500" : "text-gray-600"
            )}
          >
            {name}
          </span>
        )}
        {condition && (
          <span className="text-[13px] text-gray-600">{condition}</span>
        )}
        {notice && (
          <span className="text-[13px] font-semibold text-gray-900">
            {notice}
          </span>
        )}
      </span>
    </button>
  </li>
)

interface DiscountRowProps {
  label: string
  isMembership: boolean
  totalDiscount: number
  membershipDiscount: number
  quantityDiscount: number
  couponDiscount: number
  shipping: ShippingInfo
}

const DiscountRow = ({
  label,
  isMembership,
  totalDiscount,
  membershipDiscount,
  quantityDiscount,
  couponDiscount,
}: DiscountRowProps) => {
  const t = useTranslations("checkout.discount")
  const hasMembershipDiscount = isMembership && membershipDiscount > 0
  const hasDiscount = totalDiscount > 0
  const hasCouponDiscount = couponDiscount > 0

  return (
    <div className="flex flex-col gap-1.5">
      <PriceRow>
        <PriceRow.Label size="sm" weight="medium">
          {label}
        </PriceRow.Label>
        <PriceRow.Value size="base" weight="bold">
          {hasDiscount
            ? t("amountMinusWon", { amount: formatPrice(totalDiscount) })
            : t("zero")}
        </PriceRow.Value>
      </PriceRow>

      {hasMembershipDiscount && (
        <PriceRow>
          <PriceRow.Label
            size="xs"
            tone="membership"
            weight="medium"
            className="flex items-center gap-1"
          >
            <CheckoutMembershipTagIcon />
            {t("membershipDiscount")}
          </PriceRow.Label>
          <PriceRow.Value size="xs" tone="membership" weight="medium">
            {t("amountMinusWon", { amount: formatPrice(membershipDiscount) })}
          </PriceRow.Value>
        </PriceRow>
      )}

      {quantityDiscount > 0 && (
        <PriceRow>
          <PriceRow.Label size="xs" weight="medium">
            {t("quantityDiscount")}
          </PriceRow.Label>
          <PriceRow.Value size="xs" tone="discount" weight="medium">
            {t("amountMinusWon", { amount: formatPrice(quantityDiscount) })}
          </PriceRow.Value>
        </PriceRow>
      )}

      {hasCouponDiscount && (
        <PriceRow>
          <PriceRow.Label size="xs" tone="accent" weight="medium">
            {t("couponDiscount")}
          </PriceRow.Label>
          <PriceRow.Value size="xs" tone="discount" weight="medium">
            {t("amountMinusWon", { amount: formatPrice(couponDiscount) })}
          </PriceRow.Value>
        </PriceRow>
      )}
    </div>
  )
}

/*──────────────────────────────────────────────────────────────
 * DirectCouponInput — 쿠폰 코드 직접 입력 + 미리보기 + 적용
 *──────────────────────────────────────────────────────────────*/
interface DirectCouponInputProps {
  cartId: string
  selectedCoupon: string
  onApplied: (code: string) => void
}

const DirectCouponInput = ({
  cartId,
  selectedCoupon,
  onApplied,
}: DirectCouponInputProps) => {
  const t = useTranslations("checkout.discount")
  const td = useTranslations("checkout.discount.directInput")
  const params = useParams()
  const countryCode = params.countryCode as string
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState("")
  const [preview, setPreview] = useState<CouponPreviewResult | null>(null)
  const [isPreviewing, startPreviewing] = useTransition()
  const [isApplying, startApplying] = useTransition()

  const upperCode = code.trim().toUpperCase()

  const handleUnauthorized = async () => {
    const restored = await tryRestoreTokenAndRedirect(countryCode)
    if (!restored) return
    // 토큰 복구 성공 시 재시도 없이 사용자에게 다시 버튼을 누르게 함
    toast.error(t("toasts.couponApplyFailed"))
  }

  const handleCheck = () => {
    if (!upperCode) return
    setPreview(null)
    startPreviewing(async () => {
      try {
        const result = await previewCouponCode(upperCode)
        setPreview(result)
      } catch {
        setPreview({ valid: false, reason: "COUPON_NOT_FOUND" })
      }
    })
  }

  const handleApply = () => {
    if (upperCode === selectedCoupon) {
      toast.error(td("alreadyApplied"))
      return
    }
    startApplying(async () => {
      try {
        if (selectedCoupon) {
          await removePromotionFromCart(cartId, [selectedCoupon])
        }
        await addPromotionToCart(cartId, [upperCode])
        onApplied(upperCode)
        setCode("")
        setPreview(null)
        setOpen(false)
      } catch (error) {
        const err = error as Error & { digest?: string }
        if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED") {
          // 기존 쿠폰이 제거됐을 수 있으므로 cart refresh
          onApplied("")
          await handleUnauthorized()
          return
        }
        // 새 쿠폰 적용 실패 → 기존 쿠폰 rollback 시도
        if (selectedCoupon) {
          try {
            await addPromotionToCart(cartId, [selectedCoupon])
          } catch {
            // rollback 실패 시 cart refresh로 상태 동기화
            onApplied("")
          }
        }
        if (err.digest === "COUPON_NOT_ASSIGNED") {
          toast.error(t("toasts.couponNotAssigned"))
        } else if (err.digest === "COUPON_LIMIT_EXCEEDED") {
          toast.error(t("toasts.couponLimitExceeded"))
        } else if (err.digest === "SHIPPING_COUPON_STACKED") {
          toast.error(t("toasts.shippingCouponStacked"))
        } else {
          toast.error(t("toasts.couponApplyFailed"))
        }
      }
    })
  }

  const handleClaim = () => {
    const promotionId =
      preview?.promotion?.promotion_id_to_claim ?? preview?.promotion?.id
    if (!promotionId) return
    startApplying(async () => {
      let claimSucceeded = false
      try {
        await claimCoupon(promotionId)
        claimSucceeded = true
        if (selectedCoupon) {
          await removePromotionFromCart(cartId, [selectedCoupon])
        }
        await addPromotionToCart(cartId, [upperCode])
        onApplied(upperCode)
        setCode("")
        setPreview(null)
        setOpen(false)
      } catch (error) {
        const err = error as Error & { digest?: string }
        if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED") {
          await handleUnauthorized()
          return
        }
        // 새 쿠폰 적용 실패 → 기존 쿠폰 rollback 시도
        if (selectedCoupon) {
          try {
            await addPromotionToCart(cartId, [selectedCoupon])
          } catch {
            onApplied("")
          }
        }
        toast.error(
          claimSucceeded
            ? t("toasts.claimSuccessApplyFailed")
            : t("toasts.claimAndApplyFailed")
        )
      }
    })
  }

  // known reason map — 동적 key 대신 안전한 정적 매핑
  const previewError: string | null = (() => {
    if (!preview || preview.valid || preview.claimable) return null
    const reason = preview.reason
    if (isKnownReason(reason)) return td(`errors.${reason}`)
    return td("errors.UNKNOWN")
  })()

  const previewName = couponName(preview?.promotion?.name)
  const previewDiscount = preview?.promotion?.discount
  const discountLabel = (() => {
    if (!previewDiscount) return null
    const base =
      previewDiscount.type === "percentage"
        ? `${previewDiscount.value}%${td("discountSuffix")}`
        : `${formatPrice(previewDiscount.value)}원${td("discountSuffix")}`
    // 직접 입력으로 코드를 넣은 고객도 상한을 여기서 알아야 한다 (#488 A4).
    return shouldShowCap(previewDiscount, previewDiscount.max_discount_amount)
      ? `${base} (${t("maxCap", {
          amount: formatPrice(previewDiscount.max_discount_amount as number),
        })})`
      : base
  })()

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v)
          setCode("")
          setPreview(null)
        }}
        className="self-start text-xs text-gray-500 underline underline-offset-2 hover:text-gray-700"
      >
        {td("tabLabel")}
      </button>

      {open && (
        <div className="flex flex-col gap-2">
          {/* 입력 행 */}
          <div className="flex gap-2">
            <Input
              value={code}
              onChange={(e) => {
                setCode(e.target.value.toUpperCase())
                setPreview(null)
              }}
              onKeyDown={(e) => e.key === "Enter" && handleCheck()}
              placeholder={td("placeholder")}
              className="h-10 flex-1 text-sm uppercase placeholder:text-gray-400 placeholder:normal-case"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCheck}
              disabled={!upperCode || isPreviewing}
              className="h-10 shrink-0 px-4 text-xs"
            >
              {isPreviewing ? td("checking") : td("checkButton")}
            </Button>
          </div>

          {/* 미리보기 카드 */}
          {preview && (
            <div
              className={`rounded-[5px] border px-3 py-2.5 text-xs ${
                preview.valid || preview.claimable
                  ? "border-green-200 bg-green-50"
                  : "bg-destructive/5 border-red-200"
              }`}
            >
              {preview.valid || preview.claimable ? (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    {/* 이름이 있으면 이름이 제목이고 할인은 아래 줄로 내려간다 (#789).
                        없으면 지금까지처럼 할인이 제목이다. */}
                    <span className="truncate font-medium text-green-800">
                      {previewName ?? discountLabel ?? td("confirmed")}
                    </span>
                    {previewName && discountLabel && (
                      <span className="text-green-700">{discountLabel}</span>
                    )}
                    {!preview.claimable && (
                      <span className="text-xs text-green-600">
                        {td("confirmHint")}
                      </span>
                    )}
                    {preview.claimable && (
                      <span className="text-green-700">
                        {td("claimableHint")}
                      </span>
                    )}
                    {preview.promotion?.expires_at && (
                      <span className="text-green-600">
                        {td("expiresAt", {
                          date: formatDate(
                            preview.promotion.expires_at,
                            DATE_FORMATS.KO_DOT
                          ),
                        })}
                      </span>
                    )}
                  </div>
                  {preview.claimable ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleClaim}
                      disabled={isApplying}
                      className="h-8 shrink-0 bg-green-700 px-3 text-xs hover:bg-green-800"
                    >
                      {isApplying ? td("claiming") : td("claimButton")}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleApply}
                      disabled={isApplying}
                      className="h-8 shrink-0 bg-green-700 px-3 text-xs hover:bg-green-800"
                    >
                      {isApplying ? td("applying") : td("applyButton")}
                    </Button>
                  )}
                </div>
              ) : (
                <span className="text-red-700">{previewError}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
