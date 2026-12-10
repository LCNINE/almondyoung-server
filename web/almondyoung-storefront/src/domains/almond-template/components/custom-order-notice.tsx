"use client"

import { Check } from "lucide-react"
import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { RemakeConditions } from "./remake-conditions"
import { productionDaysOf } from "../lib/catalog"
import { isMadeToOrder } from "../lib/customer-print-file"

interface CustomOrderNoticeProps {
  id?: string
  className?: string
  withAgreement?: boolean
  agreed?: boolean
  onAgreeChange?: (agreed: boolean) => void
  // 내 파일로 주문한 인쇄 상품이 있으면 파일 문제로 생긴 불량은 재제작·환불되지 않는다는 것까지 동의받는다
  withCustomerFile?: boolean
  productionDays?: [number, number]
}

interface MetadataCarrier {
  metadata?: Record<string, unknown> | null
  product_handle?: string | null
}

// 템플릿으로 게시한 상품에 시안이나 고객 인쇄 파일이 붙은 줄 = 주문제작 인쇄 줄. 상품 handle 은 PIM masterId 다
export function cartHasAlmondDesign(items: readonly MetadataCarrier[]) {
  return items.some(
    (item) =>
      isMadeToOrder(item.product_handle ?? "") &&
      (!!item.metadata?.almond_design_id || !!item.metadata?.print_file_id)
  )
}

export function cartHasCustomerPrintFile(items: readonly MetadataCarrier[]) {
  return items.some((item) => !!item.metadata?.print_file_id)
}

// 주문제작 줄 전부의 종류를 알 때만 안내한다. 하나라도 모르면 지어내지 않는다
export function cartProductionDays(
  items: readonly MetadataCarrier[]
): [number, number] | undefined {
  const days = items
    .filter(
      (item) =>
        isMadeToOrder(item.product_handle ?? "") &&
        (!!item.metadata?.almond_design_id || !!item.metadata?.print_file_id)
    )
    .map((item) => {
      const kind = item.metadata?.print_kind

      return productionDaysOf(typeof kind === "string" ? kind : undefined)
    })

  if (days.length === 0) return undefined

  const known = days.filter((range) => range !== undefined)

  if (known.length !== days.length) return undefined

  return [
    Math.max(...known.map(([min]) => min)),
    Math.max(...known.map(([, max]) => max)),
  ]
}

export function isCustomOrderPaymentBlocked(
  items: readonly MetadataCarrier[],
  agreed: boolean
) {
  return cartHasAlmondDesign(items) && !agreed
}

export const CUSTOM_ORDER_NOTICE_PAGE_ID = "custom-order-notice"

const STEPS = [1, 2, 3] as const

export function CustomOrderNotice({
  id,
  className,
  withAgreement = false,
  agreed = false,
  onAgreeChange,
  withCustomerFile = false,
  productionDays,
}: CustomOrderNoticeProps) {
  const t = useTranslations(
    withAgreement
      ? "checkout.customOrderNotice"
      : "productDetail.customOrderNotice"
  )

  return (
    <div
      id={id}
      className={cn(
        "shrink-0 overflow-hidden rounded-2xl border bg-white transition-colors",
        withAgreement && agreed ? "border-foreground" : "border-border",
        className
      )}
    >
      <div className="p-5">
        <p className="text-[17px] leading-7 font-bold text-foreground">
          {t("headline")}
          <br />
          <span className="text-muted-foreground">{t("headlineSub")}</span>
        </p>

        <ol className="mt-5 flex flex-col">
          {STEPS.map((step) => {
            const last = step === STEPS.length

            return (
              <li key={step} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <span
                    className={cn(
                      "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                      last
                        ? "border-2 border-border text-muted-foreground"
                        : "bg-foreground text-white"
                    )}
                  >
                    {step}
                  </span>
                  {!last && <span className="w-0.5 flex-1 bg-border" />}
                </div>
                <div className={cn(!last && "pb-5")}>
                  <p className="text-[15px] font-bold text-foreground">
                    {t(`step${step}Title`)}
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {t(`step${step}Body`)}
                  </p>
                </div>
              </li>
            )
          })}
        </ol>

        {withAgreement && productionDays && (
          <p className="mt-4 text-sm font-bold text-foreground">
            {t("production", {
              min: productionDays[0],
              max: productionDays[1],
            })}
          </p>
        )}

        {withAgreement && withCustomerFile && (
          <div className="mt-4 rounded-lg border border-border px-3 py-2.5">
            <p className="text-sm font-bold text-foreground">{t("fileStepTitle")}</p>
            <p className="mt-0.5 text-[13px] text-muted-foreground">{t("fileStepBody")}</p>
          </div>
        )}

        <p className="mt-4 rounded-lg bg-muted px-3 py-2.5 text-[13px] text-muted-foreground">
          {t("otherItems")}
        </p>
      </div>

      {withAgreement && (
        <div className={cn("border-t border-border", agreed && "bg-muted")}>
        <label className="flex cursor-pointer items-start gap-2.5 px-5 py-4 text-sm leading-5 font-bold text-foreground">
          <input
            type="checkbox"
            className="peer sr-only"
            checked={agreed}
            onChange={(e) => onAgreeChange?.(e.target.checked)}
          />
          <span
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded-full peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
              agreed ? "bg-foreground text-white" : "border-2 border-border text-transparent"
            )}
          >
            <Check className="size-3.5" strokeWidth={3} />
          </span>
          <span className="pt-0.5">{t(withCustomerFile ? "agreeWithFile" : "agree")}</span>
        </label>
        <RemakeConditionsButton />
        </div>
      )}
    </div>
  )
}

function RemakeConditionsButton() {
  const t = useTranslations("almondEditor.remakeConditions")

  return (
    <div className="px-5 pb-4 pl-[3.5rem]">
      <Dialog>
        <DialogTrigger asChild>
          <button
            type="button"
            className="text-[13px] text-muted-foreground underline underline-offset-2"
          >
            {t("view")}
          </button>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-2 overflow-y-auto text-[13px] leading-5 text-muted-foreground">
            <RemakeConditions />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// 하단 고정 영역에 카드를 통째로 두면 옵션·선택 목록을 가린다. 한 줄로 알리고 누르면 카드로 데려간다
export function CustomOrderNoticeLine({ targetId }: { targetId: string }) {
  const t = useTranslations("productDetail.customOrderNotice")

  return (
    <button
      type="button"
      onClick={() =>
        document
          .getElementById(targetId)
          ?.scrollIntoView({ behavior: "smooth", block: "center" })
      }
      className="flex w-full items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2.5 text-left text-[13px]"
    >
      <span className="font-bold text-foreground">{t("short")}</span>
      <span className="shrink-0 text-muted-foreground">{t("more")}</span>
    </button>
  )
}
