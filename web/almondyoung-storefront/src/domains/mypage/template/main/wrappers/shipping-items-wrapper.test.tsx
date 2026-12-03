import { beforeEach, describe, expect, it, vi } from "vitest"

const getOrders = vi.hoisted(() => vi.fn())

vi.mock("@lib/api/medusa/orders", () => ({ getOrders }))
vi.mock("./mypage-order-status", () => ({
  resolveMypageShippingStatus: () => ({ statusLabel: "배송 중" }),
  resolveMypageCoreView: async () => ({
    statusLabel: "배송 중",
    cancelledByCore: false,
  }),
}))
vi.mock("../../../components/desktop/shipping-items-section", () => ({
  ShippingItemsSection: () => null,
}))

import { ShippingItemsWrapper } from "./shipping-items-wrapper"

beforeEach(() => getOrders.mockReset())

describe("배송 중 상품 옵션", () => {
  it("기본 옵션값만 있는 상품은 옵션 목록을 비운다", async () => {
    getOrders.mockResolvedValue({
      orders: [
        {
          id: "order_default",
          status: "pending",
          items: [
            {
              title: "단일 상품",
              variant: {
                title: "SKU-DEFAULT",
                options: [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }],
              },
            },
          ],
        },
      ],
    })

    const element = await ShippingItemsWrapper()
    const { initialOrders } = element.props as {
      initialOrders: Array<{ options: string[] }>
    }

    expect(initialOrders[0].options).toEqual([])
  })

  it("품번 대신 옵션 이름과 값을 전달한다", async () => {
    getOrders.mockResolvedValue({
      orders: [
        {
          id: "order_1",
          status: "pending",
          items: [
            {
              title: "테스트 상품",
              variant: {
                title: "SKU-001",
                options: [
                  { option: { title: "굵기" }, value: "0.20" },
                  { option: { title: "컬" }, value: "JC" },
                  { option: { title: "길이" }, value: "7mm" },
                ],
              },
            },
          ],
        },
      ],
    })

    const element = await ShippingItemsWrapper()
    const { initialOrders } = element.props as {
      initialOrders: Array<{ options: string[] }>
    }

    expect(initialOrders[0].options).toEqual([
      "굵기: 0.20 / 컬: JC / 길이: 7mm",
    ])
  })

  it("옵션 관계가 없으면 기존 제목을 전달한다", async () => {
    getOrders.mockResolvedValue({
      orders: [
        {
          id: "order_2",
          status: "pending",
          items: [{ variant_title: "SKU-002", variant: { title: "SKU-002" } }],
        },
      ],
    })

    const element = await ShippingItemsWrapper()
    const { initialOrders } = element.props as {
      initialOrders: Array<{ options: string[] }>
    }

    expect(initialOrders[0].options).toEqual(["SKU-002"])
  })
})
