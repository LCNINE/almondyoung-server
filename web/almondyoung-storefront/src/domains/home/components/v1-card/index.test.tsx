import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
import { TimeSaleProvider } from "@/components/providers/time-sale-provider"
import type { TimeSale } from "@/lib/api/medusa/time-sale"
import { V1ProductCard, type V1CardItem } from "./index"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/contexts/cart-context", () => ({ useCart: () => ({ cart: null }) }))
vi.mock("@/components/shared/localized-client-link", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock("@/domains/products/components/thumbnail/thumbnail-image", () => ({
  default: () => null,
}))

const sale = (id: string, membershipOnly: boolean): TimeSale => ({
  id,
  startsAt: null,
  endsAt: "2099-01-01T00:00:00.000Z",
  priceListIds: [`list-${id}`],
  productIds: [],
  variantIds: [`v-${id}`],
  membershipOnlyVariantIds: membershipOnly ? [`v-${id}`] : [],
})

const render = (item: Partial<V1CardItem>) => {
  const card = createElement(V1ProductCard, {
    item: {
      id: "a",
      handle: "a",
      title: "상품",
      imageSrc: "",
      price: 1700,
      regularPrice: 1700,
      membershipPrice: 1450,
      comingSoon: null,
      discontinuing: null,
      isMember: false,
      hidesMembershipPrice: false,
      pricedVariant: null,
      ...item,
    },
  })

  return renderToStaticMarkup(
    createElement(TimeSaleProvider, {
      sales: [sale("member", true), sale("all", false)],
      children: card,
    })
  )
}

const prices = (item: Partial<V1CardItem>) =>
  render(item).match(/[\d,]+(?=원)/g)

it("회원에게도 윗줄은 일반가, 아랫줄은 멤버십가다", () => {
  expect(prices({ price: 1450 })).toEqual(["1,700", "1,450"])
  expect(prices({ price: 1700 })).toEqual(["1,700", "1,450"])
})

it("멤버십가와 다른 세일가는 그대로 보여 준다", () => {
  expect(prices({ price: 1600 })).toEqual(["1,600", "1,450"])
  expect(prices({ price: 1200, membershipPrice: null })).toEqual(["1,200"])
})

const memberSale = {
  regularPrice: 1500,
  membershipPrice: null,
  pricedVariant: { id: "v-member", priceListId: null },
}

it("멤버십 특가: 비회원에게 배지는 보이고 특가 금액은 숨긴다", () => {
  const html = render({ ...memberSale, price: 1500 })

  expect(html).toContain("membershipBadge")
  expect(html).toContain("멤버십 회원 공개")
  expect(html).toContain("1,500원")
})

it("멤버십 특가: 회원에게 일반가와 특가를 함께 보여 준다", () => {
  const item = {
    ...memberSale,
    price: 1200,
    membershipPrice: 1200,
    isMember: true,
    pricedVariant: { id: "v-member", priceListId: "list-member" },
  }

  expect(prices(item)).toEqual(["1,500", "1,200"])
  expect(render(item)).toContain("membershipBadge")
})

it("일반 타임세일: 비회원에게 정가와 세일가를 보여 준다", () => {
  const item = {
    price: 1200,
    regularPrice: 1500,
    membershipPrice: null,
    pricedVariant: { id: "v-all", priceListId: "list-all" },
  }

  expect(prices(item)).toEqual(["1,500", "1,200"])
  expect(render(item)).toContain("20%")
})

it("회원에게 상시 멤버십가가 적용된 옵션은 세일로 보지 않는다", () => {
  const html = render({
    price: 1450,
    isMember: true,
    pricedVariant: { id: "v-member", priceListId: "list-membership" },
  })

  expect(html).not.toContain("membershipBadge")
})
