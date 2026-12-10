import { renderToStaticMarkup } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import type { HttpTypes } from "@medusajs/types"
import { expect, it, vi } from "vitest"
import cart from "@/i18n/messages/ko/cart.json"

vi.mock("@/components/providers/time-sale-provider", () => ({
  useTimeSaleForLine: () => null,
}))
vi.mock("@/lib/api/ugc/almond-designs", () => ({ getAlmondDesign: vi.fn() }))
vi.mock("@/lib/api/medusa/cart", () => ({
  deleteLineItem: vi.fn(),
  deleteLineItems: vi.fn(),
  updateLineItem: vi.fn(),
}))
vi.mock("@/components/shared/localized-client-link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))
vi.mock("../shipping-group-notice", () => ({ ShippingGroupNotice: () => null }))
vi.mock("./quantity-discount-note", () => ({
  QuantityDiscountNote: () => null,
}))

import Item from "./index"

function renderItem(
  Component: typeof Item.Desktop,
  options: Array<{ option: { title: string }; value: string }>
) {
  const item = {
    id: "cart-item",
    product_title: "테스트 상품",
    product_handle: "test",
    quantity: 1,
    unit_price: 1000,
    variant: { options },
  } as unknown as HttpTypes.StoreCartLineItem

  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale="ko"
      messages={{ cart }}
      timeZone="Asia/Seoul"
    >
      <Component item={item} totalPrice={1000} />
    </NextIntlClientProvider>
  )
}

it.each([["PC", Item.Desktop], ["모바일", Item.Mobile]] as const)(
  "%s에서 기본 옵션값은 숨기고 실제 옵션은 보여 준다",
  (_name, Component) => {
    const defaultOption = [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }]
    const mixedOptions = [...defaultOption, { option: { title: "굵기" }, value: "0.20" }]

    const defaultHtml = renderItem(Component, defaultOption)
    const mixedHtml = renderItem(Component, mixedOptions)

    expect(defaultHtml).not.toContain("기본 옵션값")
    expect(mixedHtml).toContain("굵기: 0.20")
    expect(mixedHtml).not.toContain("기본 옵션값")
  }
)
