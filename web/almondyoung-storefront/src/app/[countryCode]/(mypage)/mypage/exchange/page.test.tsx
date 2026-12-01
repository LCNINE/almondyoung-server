import { createTranslator } from "next-intl"
import { beforeEach, expect, it, vi } from "vitest"
import mypage from "@/i18n/messages/ko/mypage.json"

const { getOrder, getReturnable } = vi.hoisted(() => ({
  getOrder: vi.fn(),
  getReturnable: vi.fn(),
}))

vi.mock("@/lib/api/medusa/orders", () => ({ getOrder }))
vi.mock("@/lib/api/medusa/returns", () => ({ getReturnable }))
vi.mock("@/app/[countryCode]/(mypage)/_components/mypage-layout", () => ({
  default: () => null,
}))
vi.mock("@components/layout", () => ({ WithHeaderLayout: () => null }))
vi.mock("next-intl/server", () => ({
  getTranslations: async (
    namespace: "mypage.menu" | "mypage.order.returnRequest"
  ) => createTranslator({ locale: "ko", messages: { mypage }, namespace }),
}))

import ExchangePage from "./page"

beforeEach(() => {
  getOrder.mockResolvedValue({
    id: "order_1",
    items: [
      {
        id: "with-options",
        title: "옵션 상품",
        variant_title: "SKU-001",
        quantity: 1,
        variant: {
          options: [{ option: { title: "굵기" }, value: "0.20" }],
        },
      },
      {
        id: "default-options",
        title: "단일 상품",
        variant_title: "SKU-DEFAULT",
        quantity: 1,
        variant: {
          options: [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }],
        },
      },
    ],
  })
  getReturnable.mockResolvedValue([
    {
      itemId: "with-options",
      returnableQuantity: 1,
      windowEndsAt: null,
      exchangeable: true,
    },
    {
      itemId: "default-options",
      returnableQuantity: 1,
      windowEndsAt: null,
      exchangeable: true,
    },
  ])
})

it("반품·교환 신청 화면에서 실제 옵션만 표시한다", async () => {
  const page = await ExchangePage({
    searchParams: Promise.resolve({ orderId: "order_1", type: "exchange" }),
  })
  const request = page.props.children.props.children

  const titles = request.props.lines.map((line: { variantTitle: string | null }) => line.variantTitle)
  expect(titles).toEqual(["굵기: 0.20", null])
})
