import { renderToStaticMarkup } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import type { StoreCartLineItem } from "@medusajs/types"
import { describe, expect, it, vi } from "vitest"
import checkout from "@/i18n/messages/ko/checkout.json"

vi.mock("@/lib/api/ugc/almond-designs", () => ({ getAlmondDesign: vi.fn() }))

import { OrderProductsSection } from "./order-products-shipping"

describe("결제 화면 상품 옵션", () => {
  it("기본 옵션값은 숨기고 품번 대신 기본 수량을 표시한다", () => {
    const item = {
      id: "item_default",
      title: "단일 상품",
      variant_title: "SKU-DEFAULT",
      unit_price: 1000,
      quantity: 1,
      requires_shipping: false,
      variant: {
        options: [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }],
      },
    } as unknown as StoreCartLineItem

    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="ko" messages={{ checkout }} timeZone="Asia/Seoul">
        <OrderProductsSection products={[item]} shipping={0} />
      </NextIntlClientProvider>
    )

    expect(html).toContain("기본 | 1개")
    expect(html).not.toContain("기본 옵션값")
    expect(html).not.toContain("SKU-DEFAULT")
  })

  it("품번 대신 옵션 이름과 값을 표시한다", () => {
    const item = {
      id: "item_1",
      title: "테스트 상품",
      product_title: "테스트 상품",
      variant_title: "SKU-001",
      unit_price: 1000,
      quantity: 1,
      requires_shipping: false,
      variant: {
        options: [
          { option: { title: "굵기" }, value: "0.20" },
          { option: { title: "컬" }, value: "JC" },
          { option: { title: "길이" }, value: "7mm" },
        ],
      },
    } as unknown as StoreCartLineItem

    const html = renderToStaticMarkup(
      <NextIntlClientProvider
        locale="ko"
        messages={{ checkout }}
        timeZone="Asia/Seoul"
      >
        <OrderProductsSection products={[item]} shipping={0} />
      </NextIntlClientProvider>
    )

    expect(html).toContain("굵기: 0.20 / 컬: JC / 길이: 7mm")
    expect(html).not.toContain("SKU-001")
  })

  it("옵션 관계가 없으면 기존 variant 제목을 표시한다", () => {
    const item = {
      id: "item_2",
      title: "테스트 상품",
      variant_title: "SKU-002",
      unit_price: 1000,
      quantity: 1,
      requires_shipping: false,
    } as unknown as StoreCartLineItem

    const html = renderToStaticMarkup(
      <NextIntlClientProvider
        locale="ko"
        messages={{ checkout }}
        timeZone="Asia/Seoul"
      >
        <OrderProductsSection products={[item]} shipping={0} />
      </NextIntlClientProvider>
    )

    expect(html).toContain("SKU-002 | 1개")
  })
})
