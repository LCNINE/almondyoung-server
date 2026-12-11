// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import productDetail from "@/i18n/messages/ko/productDetail.json"
import MobileActions from "./mobile-actions"

vi.mock("next/navigation", () => ({
  useParams: () => ({ countryCode: "kr" }),
  usePathname: () => "/kr/products/p1",
}))
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-testid="drawer">{children}</div> : null,
  DrawerContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}))
vi.mock("./almond-design-notice", () => ({ AlmondDesignNotice: () => null }))
vi.mock("./selected-item-row", () => ({
  default: ({
    item,
    addon,
  }: {
    item: { label: string }
    addon?: boolean
  }) => (
    <div data-testid={addon ? "addon-row" : "main-row"}>{item.label}</div>
  ),
}))
vi.mock("./option-select", () => ({
  default: () => <div>옵션 선택 컨트롤</div>,
}))

const variant = {
  id: "v1",
  title: "빨강",
  calculated_price: {
    calculated_amount: 10000,
    original_amount: 10000,
    currency_code: "krw",
  },
  metadata: {
    membershipPrice: 8000,
    membershipTieredPrices: [{ minQuantity: 4, price: 7000 }],
  },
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

function renderActions(
  overrides: Partial<Parameters<typeof MobileActions>[0]> = {}
) {
  const props = {
    product: {
      id: "p1",
      metadata: {},
      variants: [variant],
      options: [{ id: "color", title: "색상" }],
    },
    options: {},
    setOptionValue: vi.fn(),
    selectedItems: [],
    updateQuantity: vi.fn(),
    removeItem: vi.fn(),
    selectedValuesMap: {},
    totalQuantity: 0,
    totalPrice: 0,
    pricingOf: vi.fn(),
    pricingContext: {
      isMember: false,
      hideMemberPrices: false,
      now: new Date("2026-11-11T00:00:00Z"),
    },
    isSimple: false,
    isWelcomeMembership: false,
    membersOnlyPurchase: false,
    inStock: true,
    handleAddToCart: vi.fn(),
    handleBuyNow: vi.fn(),
    isPending: false,
    show: true,
    ...overrides,
  } as Parameters<typeof MobileActions>[0]

  act(() =>
    root.render(
      <NextIntlClientProvider locale="ko" messages={{ productDetail }}>
        <MobileActions {...props} />
      </NextIntlClientProvider>
    )
  )
}

function openOffers() {
  const trigger = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.includes("혜택 보기")
  )
  expect(trigger).toBeDefined()
  act(() => trigger!.click())
}

describe("mobile quantity discount entry", () => {
  it("opens the offer before option selection even when every option has identical tiers", () => {
    renderActions()
    expect(container.textContent).toContain("멤버십 수량 할인 · 4개부터")
    expect(container.querySelector('[data-testid="drawer"]')).toBeNull()
    openOffers()
    expect(container.querySelector('[data-testid="drawer"]')).not.toBeNull()
    expect(container.textContent).toContain("멤버십 회원은 이렇게 할인받아요")
    expect(
      container.querySelectorAll("[data-member-bundle-quantity]")
    ).toHaveLength(2)
    expect(
      container.querySelector('a[href="/kr/mypage/membership"]')
    ).not.toBeNull()
  })

  it("places the paper preview immediately after the option chips in the sheet", () => {
    renderActions({ paperPreview: <section data-testid="paper-preview" /> })
    openOffers()

    const preview = container.querySelector('[data-testid="paper-preview"]')
    expect(preview?.previousElementSibling?.textContent).toBe(
      "옵션 선택 컨트롤"
    )
  })

  it("shows a guest the member-only cards in the purchase sheet", () => {
    renderActions({
      selectedItems: [
        { variantId: "v1", variant, quantity: 1, label: "빨강", price: {} },
      ] as never,
    })
    openOffers()
    expect(container.textContent).toContain("개당 7,000원")
    expect(container.textContent).toContain("4개 총 28,000원")
    expect(container.querySelector("button[data-bundle-quantity]")).toBeNull()
  })

  it("keeps member prices private in both the sticky entry and sheet", () => {
    renderActions({
      pricingContext: {
        isMember: false,
        hideMemberPrices: true,
        now: new Date("2026-11-11T00:00:00Z"),
      },
    })
    openOffers()
    expect(container.textContent).toContain(
      "4개부터 수량 할인 · 할인가 회원 공개"
    )
    expect(container.textContent).not.toContain("7,000")
    expect(container.textContent).not.toContain("0%")
  })
})

const plainVariant = {
  id: "v1",
  title: "기본",
  calculated_price: {
    calculated_amount: 10000,
    original_amount: 10000,
    currency_code: "krw",
  },
  metadata: {},
}

const addonChoices = [
  {
    variantId: "a1",
    label: "보관 케이스",
    soldOut: false,
    membersOnly: false,
    thumbnail: null,
    href: null,
    price: 3000,
    originalPrice: null,
    membership: null,
    variant: {
      id: "a1",
      calculated_price: {
        calculated_amount: 3000,
        original_amount: 3000,
        currency_code: "krw",
      },
    },
  },
  {
    variantId: "a2",
    label: "리필 팁",
    soldOut: true,
    membersOnly: false,
    thumbnail: null,
    href: null,
    price: 2000,
    originalPrice: null,
    membership: null,
    variant: {
      id: "a2",
      calculated_price: {
        calculated_amount: 2000,
        original_amount: 2000,
        currency_code: "krw",
      },
    },
  },
]

function renderSimple(
  overrides: Partial<Parameters<typeof MobileActions>[0]> = {}
) {
  renderActions({
    product: {
      id: "p1",
      title: "아몬드 상품",
      metadata: {},
      variants: [plainVariant],
      options: [],
    } as never,
    isSimple: true,
    selectedItems: [
      {
        variantId: "v1",
        variant: plainVariant,
        quantity: 1,
        label: "기본",
        price: {},
      },
    ] as never,
    ...overrides,
  })
}

function clickCart() {
  const button = container.querySelector<HTMLButtonElement>(
    '[data-testid="mobile-cart-button"]'
  )
  expect(button).not.toBeNull()
  act(() => button!.click())
}

describe("mobile add-ons", () => {
  it("adds a simple product directly when it has no add-ons", () => {
    const handleAddToCart = vi.fn()
    renderSimple({ handleAddToCart })
    clickCart()

    expect(handleAddToCart).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="drawer"]')).toBeNull()
  })

  it("opens the sheet for a simple product with add-ons instead of adding", () => {
    const handleAddToCart = vi.fn()
    renderSimple({ handleAddToCart, addonChoices: addonChoices as never })
    clickCart()

    expect(handleAddToCart).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="drawer"]')).not.toBeNull()
  })

  it("shows the add-on area in the sheet with sold-out choices disabled", () => {
    renderSimple({ addonChoices: addonChoices as never })
    clickCart()

    const drawer = container.querySelector('[data-testid="drawer"]')!
    expect(drawer.textContent).toContain("선택 옵션")
    expect(drawer.textContent).toContain("보관 케이스")
    expect(drawer.textContent).toContain("3,000원")
    expect(drawer.textContent).toContain("품절")

    const boxes =
      drawer.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')
    expect(boxes).toHaveLength(2)
    expect(boxes[0].disabled).toBe(false)
    expect(boxes[1].disabled).toBe(true)
  })

  it("renders no add-on area when there are no choices", () => {
    renderSimple({ purchaseHidden: true })
    clickCart()

    const drawer = container.querySelector('[data-testid="drawer"]')!
    expect(drawer.querySelector('[role="checkbox"]')).toBeNull()
    expect(drawer.textContent).not.toContain("선택 옵션")
  })

  it("labels the main row with the product title once an add-on is selected", () => {
    const addonItem = {
      variantId: "a1",
      variant: plainVariant,
      quantity: 1,
      label: "보관 케이스",
      price: {},
    }
    renderSimple({ addonChoices: addonChoices as never })
    clickCart()
    const before = container.querySelector('[data-testid="main-row"]')!
    expect(before.textContent).toBe("기본")

    renderSimple({
      addonChoices: addonChoices as never,
      selectedAddons: [addonItem] as never,
    })
    const drawer = container.querySelector('[data-testid="drawer"]')!
    expect(drawer.querySelector('[data-testid="main-row"]')!.textContent).toBe(
      "아몬드 상품"
    )
    expect(drawer.querySelector('[data-testid="addon-row"]')!.textContent).toBe(
      "보관 케이스"
    )
  })
})
