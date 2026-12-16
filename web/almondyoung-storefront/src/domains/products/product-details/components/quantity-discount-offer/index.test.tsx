// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import productDetail from "@/i18n/messages/ko/productDetail.json"
import QuantityDiscountOffer from "./index"

vi.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "kr" }),
  usePathname: () => "/kr",
}))

const variant = (
  id: string,
  title: string,
  minQuantity: number,
  price: number
) => ({
  id,
  title,
  calculated_price: {
    calculated_amount: 10000,
    original_amount: 10000,
    currency_code: "krw",
  },
  metadata: {
    membershipPrice: 8000,
    membershipTieredPrices: [{ minQuantity, price }],
  },
})
const blue = variant("blue", "파랑", 3, 7000)
const green = variant("green", "초록", 6, 6000)
const plain = { ...variant("plain", "할인 없음", 1, 0), metadata: {} }
const product = { metadata: {}, variants: [plain, blue, green] } as never
const context = {
  isMember: false,
  hideMemberPrices: false,
  now: new Date("2026-11-11T00:00:00Z"),
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function renderOffer(
  props: Partial<Parameters<typeof QuantityDiscountOffer>[0]> = {}
) {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ko" messages={{ productDetail }}>
        <QuantityDiscountOffer product={product} context={context} {...props} />
      </NextIntlClientProvider>
    )
  )
}

const memberLines = () =>
  Array.from(container.querySelectorAll("[data-member-tier-quantity]")).map(
    (line) => line.getAttribute("data-member-tier-quantity")
  )

describe("QuantityDiscountOffer", () => {
  it("sums up in one line before an option is chosen when options differ", () => {
    renderOffer()
    expect(container.textContent).toContain(
      "멤버십 회원은 옵션에 따라 3개부터 최대"
    )
    expect(memberLines()).toEqual([])
  })

  it("shows the price table of the chosen option with the saving", () => {
    renderOffer({ focusVariant: blue as never })
    expect(memberLines()).toEqual(["3"])
    expect(container.textContent).toContain("개당 7,000원")
    expect(container.textContent).toContain("3개에 3,000원 아껴요")
    expect(container.textContent).toContain("멤버십 가입하고 수량할인 받기")
  })

  it("shows the table before choosing when every option has the same tiers", () => {
    renderOffer({ product: { metadata: {}, variants: [blue] } as never })
    expect(memberLines()).toEqual(["3"])
  })

  it("leaves regular tiers of the chosen option to its own row when asked", () => {
    const member = { ...context, isMember: true }
    renderOffer({
      focusVariant: blue as never,
      showWhenFocused: false,
      context: member,
    })
    expect(container.innerHTML).toBe("")
    renderOffer({ focusVariant: blue as never, showWhenFocused: false })
    expect(memberLines()).toEqual(["3"])
  })

  it("explains when the chosen option is not eligible", () => {
    renderOffer({ focusVariant: plain as never })
    expect(container.textContent).toContain(
      "할인 없음 옵션은 수량 할인 대상이 아닙니다"
    )
  })

  it("keeps hidden member prices private", () => {
    renderOffer({
      context: { ...context, hideMemberPrices: true },
      focusVariant: blue as never,
    })
    expect(container.textContent).toContain(
      "멤버십 회원은 3개부터 더 싸게 살 수 있어요"
    )
    expect(container.textContent).not.toContain("7,000")
    expect(memberLines()).toEqual([])
  })

  it("removes the offer outside the discount period", () => {
    renderOffer({
      product: {
        metadata: { quantityDiscount: { endsAt: "2026-11-10T00:00:00Z" } },
        variants: [blue, green],
      } as never,
    })
    expect(container.innerHTML).toBe("")
  })
})
