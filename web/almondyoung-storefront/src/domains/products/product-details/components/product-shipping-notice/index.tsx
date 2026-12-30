"use client"

import { ShippingGroupNoticeLine } from "@/components/shared/shipping-group-notice-line"
import { useShippingGroups } from "@/contexts/shipping-groups-context"
import {
  isDigitalProduct,
  type DigitalProductInput,
} from "@/lib/api/medusa/shipping-method-policy"
import { formatPrice } from "@/lib/utils/price-utils"
import { resolveShippingGroupNotice } from "@/lib/utils/shipping-group-notice"
import { useTranslations } from "next-intl"
import { describeShippingFee } from "../../utils/describe-shipping-fee"

interface ProductShippingNoticeProps {
  product: DigitalProductInput
}

/**
 * 상품 상세 가격 바로 아래의 배송비 한 줄.
 *
 * 배송비가 접힌 아코디언 안에만 있으면 고객이 배송비를 모른 채 담고(#661), 페이지를 읽는
 * AI 쇼핑 도우미도 가격 비교에서 배송비를 "별도 확인"으로 적는다.
 * 개별 배송비 그룹은 장바구니/주문서와 같은 문구를 쓰고, 기본·무료 그룹은 금액만 적는다.
 * 그룹을 못 찾았거나 배송이 없는 디지털 상품이면 그리지 않는다.
 */
export function ProductShippingNotice({ product }: ProductShippingNoticeProps) {
  const t = useTranslations("productDetail.price")
  const groups = useShippingGroups()

  if (isDigitalProduct(product)) return null

  const notice = resolveShippingGroupNotice(product.metadata, groups)
  if (notice) {
    return <ShippingGroupNoticeLine notice={notice} className="text-[13px]" />
  }

  const fee = describeShippingFee(product.metadata, groups)
  if (fee.kind === "unknown") return null

  return (
    <p className="text-muted-foreground text-[13px]">
      {fee.kind === "free"
        ? t("shippingFree")
        : fee.kind === "conditionalFree"
          ? t("shippingConditionalFree", {
              amount: formatPrice(fee.amount),
              threshold: formatPrice(fee.threshold),
            })
          : t(fee.kind === "flat" ? "shippingFlat" : "shippingPerQuantity", {
              amount: formatPrice(fee.amount),
            })}
    </p>
  )
}
