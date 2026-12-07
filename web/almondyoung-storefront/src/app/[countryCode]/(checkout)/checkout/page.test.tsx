import { describe, expect, it, vi } from "vitest"

const retrieveCart = vi.hoisted(() => vi.fn().mockResolvedValue(null))

vi.mock("@/lib/api/medusa/cart", () => ({
  retrieveCart,
  refreshCartPricesDuringRender: async () => {},
}))
vi.mock("@/lib/api/medusa/customer", () => ({
  recoverCustomerCart: async () => null,
}))
vi.mock("domains/checkout/components/unavailable-items-notice", () => ({
  default: () => null,
}))
vi.mock("domains/checkout/templates/checkout-template", () => ({
  default: () => null,
}))
vi.mock("@/lib/api/medusa/promotion", () => ({ getMyPromotions: vi.fn() }))
vi.mock("@components/protected-route", () => ({ default: () => null }))

import CheckoutPage from "./page"

describe("체크아웃 장바구니 조회", () => {
  it("옵션 이름과 값 관계를 요청한다", async () => {
    const page = await CheckoutPage({
      params: Promise.resolve({ countryCode: "kr" }),
      searchParams: Promise.resolve({ cartId: "cart_1" }),
    })
    const manager = page.props.children as {
      type: (props: {
        cartId?: string
        countryCode: string
      }) => Promise<unknown>
      props: { cartId?: string; countryCode: string }
    }
    await manager.type(manager.props)

    const fields = retrieveCart.mock.calls[0][1] as string
    expect(fields.split(",").map((field) => field.trim())).toEqual(
      expect.arrayContaining([
        "*items.variant.options",
        "*items.variant.options.option",
      ])
    )
  })
})
