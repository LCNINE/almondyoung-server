// @vitest-environment jsdom

import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import type { HttpTypes } from "@medusajs/types"
import { expect, it, vi } from "vitest"
import cart from "@/i18n/messages/ko/cart.json"
import cartEnglish from "@/i18n/messages/en/cart.json"
import cartJapanese from "@/i18n/messages/ja/cart.json"
import checkoutEnglish from "@/i18n/messages/en/checkout.json"
import checkoutJapanese from "@/i18n/messages/ja/checkout.json"
import { updateLineItem } from "@/lib/api/medusa/cart"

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

it.each([
  ["PC", Item.Desktop],
  ["모바일", Item.Mobile],
] as const)(
  "%s에서 기본 옵션값은 숨기고 실제 옵션은 보여 준다",
  (_name, Component) => {
    const defaultOption = [
      { option: { title: "기본 옵션" }, value: "기본 옵션값" },
    ]
    const mixedOptions = [
      ...defaultOption,
      { option: { title: "굵기" }, value: "0.20" },
    ]

    const defaultHtml = renderItem(Component, defaultOption)
    const mixedHtml = renderItem(Component, mixedOptions)

    expect(defaultHtml).not.toContain("기본 옵션값")
    expect(mixedHtml).toContain("굵기: 0.20")
    expect(mixedHtml).not.toContain("기본 옵션값")
  }
)

it.each([
  {
    locale: "en",
    messages: cartEnglish,
    error: checkoutEnglish.fail.purchaseLimitExceeded,
  },
  {
    locale: "ja",
    messages: cartJapanese,
    error: checkoutJapanese.fail.purchaseLimitUnavailable,
  },
])(
  "$locale 장바구니에 서버가 반환한 구매 한도 안내를 표시한다",
  async ({ locale, messages, error }) => {
    vi.mocked(updateLineItem).mockResolvedValueOnce({ error })
    const item = {
      id: "cart-item",
      product_title: "Test product",
      product_handle: "test",
      quantity: 1,
      unit_price: 1000,
    } as unknown as HttpTypes.StoreCartLineItem
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      act(() =>
        root.render(
          <NextIntlClientProvider
            locale={locale}
            messages={{ cart: messages }}
            timeZone="Asia/Seoul"
          >
            <Item cartId="cart" item={item}>
              <Item.Desktop />
            </Item>
          </NextIntlClientProvider>
        )
      )
      const quantity = container.querySelector(
        '[data-testid="product-quantity-input"]'
      )
      const plus = quantity?.nextElementSibling as HTMLButtonElement
      expect(plus).toBeInstanceOf(HTMLButtonElement)
      await act(async () => plus.click())
      expect(updateLineItem).toHaveBeenCalledWith({
        cartId: "cart",
        lineId: "cart-item",
        quantity: 2,
      })
      expect(container.textContent).toContain(error)
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  }
)
