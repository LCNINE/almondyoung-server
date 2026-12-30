import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ShippingGroupsProvider } from "@/contexts/shipping-groups-context"
import cart from "@/i18n/messages/ko/cart.json"
import productDetail from "@/i18n/messages/ko/productDetail.json"
import type { ShippingGroup } from "@/lib/api/medusa/shipping-group-types"

import { ProductShippingNotice } from "."

const GROUPS: ShippingGroup[] = [
  {
    code: "default",
    name: "기본배송",
    policy: { type: "conditional_free", baseFee: 2500, freeThreshold: 50_000 },
  },
  { code: "meal", name: "간편식", policy: { type: "flat", baseFee: 3000 } },
  { code: "gift", name: "사은품", policy: { type: "free", baseFee: 0 } },
]

const render = (metadata: Record<string, unknown>, groups = GROUPS) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="ko" messages={{ cart, productDetail }}>
      <ShippingGroupsProvider groups={groups}>
        <ProductShippingNotice product={{ metadata }} />
      </ShippingGroupsProvider>
    </NextIntlClientProvider>
  ).replace(/<[^>]+>/g, "")

describe("ProductShippingNotice", () => {
  it("기본 그룹은 설정된 배송비와 무료 기준을 적는다", () => {
    expect(render({})).toBe("배송비 2,500원 (50,000원 이상 구매 시 무료)")
  })

  it("금액은 그룹 설정을 따라간다", () => {
    const changed: ShippingGroup[] = [
      { ...GROUPS[0], policy: { type: "flat", baseFee: 3500 } },
    ]
    expect(render({}, changed)).toBe("배송비 3,500원")
  })

  it("무료 그룹은 무료배송으로 적는다", () => {
    expect(render({ shippingGroupCode: "gift" })).toBe("무료배송")
  })

  it("개별 그룹은 장바구니와 같은 문구 한 줄만 적는다", () => {
    expect(render({ shippingGroupCode: "meal" })).toBe(
      "간편식 배송비 3,000원 별도"
    )
  })

  it("그룹을 모르거나 디지털 상품이면 그리지 않는다", () => {
    expect(render({}, [])).toBe("")
    expect(render({ shippingGroupCode: "none" })).toBe("")
    expect(render({ fulfillmentKind: "digital" })).toBe("")
  })
})
