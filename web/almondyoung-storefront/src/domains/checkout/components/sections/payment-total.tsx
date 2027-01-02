"use client"

import { PriceRow } from "@/domains/checkout/components/shared/price-row"
import { CheckoutMembershipTagIcon } from "@/icons/membership-tag-icon"
import type { CartTotals } from "@/lib/types/ui/cart"
import { convertToLocale } from "@/lib/utils/price-utils"
import { useTranslations } from "next-intl"

export const PAYMENT_TOTAL_ANCHOR_ID = "payment-total"

interface PaymentTotalSectionProps {
  totals: CartTotals
}

export const PaymentTotalSection = ({ totals }: PaymentTotalSectionProps) => {
  const t = useTranslations("checkout.paymentTotal")
  const {
    currency_code,
    original_item_subtotal,
    shipping,
    shippingBreakdown,
    membershipDiscount,
    quantityDiscount,
    totalDiscount,
    finalTotal,
  } = totals

  const saving = membershipDiscount + quantityDiscount + totalDiscount

  const formatAmount = (amount: number) =>
    convertToLocale({ amount, currency_code, maximumFractionDigits: 0 })

  return (
    <section id={PAYMENT_TOTAL_ANCHOR_ID} className="mb-8">
      <h2 className="mb-3 text-base font-bold text-gray-900 lg:text-xl">
        {t("title")}
      </h2>

      <div className="overflow-hidden rounded-md border border-gray-200 bg-white lg:rounded-[10px]">
        <div className="space-y-3 p-4 lg:p-6">
          <PriceRow>
            <PriceRow.Label size="sm">{t("itemAmount")}</PriceRow.Label>
            <PriceRow.Value
              className="text-[14px] lg:text-sm"
              data-testid="cart-subtotal"
              data-value={original_item_subtotal}
            >
              {formatAmount(original_item_subtotal)}
            </PriceRow.Value>
          </PriceRow>

          <PriceRow>
            <PriceRow.Label size="sm">{t("shipping")}</PriceRow.Label>
            <PriceRow.Value
              className="text-[14px] lg:text-sm"
              data-testid="cart-shipping"
              data-value={shipping}
            >
              {formatAmount(shipping)}
            </PriceRow.Value>
          </PriceRow>

          {(shippingBreakdown?.length ?? 0) > 1 && (
            <div className="space-y-2 border-l-4 border-[#edeff2] pl-[10px]">
              {shippingBreakdown!.map((method) => (
                <div
                  key={method.id}
                  className="flex items-center justify-between text-[13px] leading-[19px] text-[#767678] lg:text-[15px] lg:leading-[21px]"
                >
                  <span>{method.name}</span>
                  <span>{formatAmount(method.amount)}</span>
                </div>
              ))}
            </div>
          )}

          {membershipDiscount > 0 && (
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
              <PriceRow.Value
                tone="discount"
                className="text-[14px] lg:text-sm"
                data-testid="cart-membership-discount"
                data-value={membershipDiscount}
              >
                - {formatAmount(membershipDiscount)}
              </PriceRow.Value>
            </PriceRow>
          )}

          {quantityDiscount > 0 && (
            <PriceRow>
              <PriceRow.Label size="xs" weight="medium">
                {t("quantityDiscount")}
              </PriceRow.Label>
              <PriceRow.Value
                tone="discount"
                className="text-[14px] lg:text-sm"
                data-testid="checkout-quantity-discount"
                data-value={quantityDiscount}
              >
                - {formatAmount(quantityDiscount)}
              </PriceRow.Value>
            </PriceRow>
          )}

          {totalDiscount > 0 && (
            <PriceRow>
              <PriceRow.Label
                size="sm"
                className="inline-flex items-baseline gap-1"
              >
                {t("discount")}
                <span className="text-[11px] font-normal text-gray-400 lg:text-[11px]">
                  {t("couponEtc")}
                </span>
              </PriceRow.Label>
              <PriceRow.Value
                tone="discount"
                className="text-[14px] lg:text-sm"
                data-testid="cart-discount"
                data-value={totalDiscount}
              >
                - {formatAmount(totalDiscount)}
              </PriceRow.Value>
            </PriceRow>
          )}
        </div>
        <PriceRow highlight="total">
          <PriceRow.Label size="base" weight="bold">
            {t("totalAmount")}
          </PriceRow.Label>
          <PriceRow.Value
            size="lg"
            weight="bold"
            tone="discount"
            data-testid="cart-total"
            data-value={finalTotal}
          >
            {formatAmount(finalTotal)}
          </PriceRow.Value>
        </PriceRow>
      </div>
      {saving > 0 && (
        <p
          className="mt-2 text-right text-sm text-gray-900"
          data-testid="checkout-total-saving"
        >
          {t.rich("orderSaved", {
            amount: formatAmount(saving),
            b: (chunks) => <strong className="font-bold">{chunks}</strong>,
          })}
        </p>
      )}
    </section>
  )
}
