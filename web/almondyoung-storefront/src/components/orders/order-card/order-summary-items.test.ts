import { createTranslator } from "next-intl"
import { describe, expect, it, vi } from "vitest"
import type { HttpTypes } from "@medusajs/types"
import type { CustomerReturn } from "@/lib/types/ui/returns"
import mypage from "@/i18n/messages/ko/mypage.json"
import { mapOrderSummaryItems } from "./order-summary-items"
import { groupOrderItems } from "./order-status-groups"

vi.mock("@/lib/api/ugc/almond-designs", () => ({ getAlmondDesign: vi.fn() }))

const translate = createTranslator({
  locale: "ko",
  messages: { mypage },
  namespace: "mypage.order.list",
})
const t = (key: string, values?: Record<string, string | number>) =>
  translate(key as Parameters<typeof translate>[0], values)

const order = {
  id: "order-3065",
  items: [
    { id: "a", title: "반품 상품", quantity: 3, unit_price: 1000, total: 0 },
    { id: "b", title: "준비 상품", quantity: 1, unit_price: 2000, total: 2000 },
  ],
} as HttpTypes.StoreOrder
const ret = (overrides: Partial<CustomerReturn> = {}): CustomerReturn => ({
  returnId: "r1",
  kind: "return",
  stage: "requested",
  requestedAt: "2026-10-20T00:00:00Z",
  reason: "CHANGE_OF_MIND",
  feeBearer: "customer",
  items: [{ itemId: "a", quantity: 1 }],
  canCancel: true,
  refund: null,
  ...overrides,
})

describe("mapOrderSummaryItems", () => {
  it("줄 메타데이터의 시안 id 를 almondDesignId 로 옮기고 없으면 비운다", () => {
    const id = "0b9d6b1e-5c0a-4a53-9d3c-8a1f2e3d4c5b"
    const mapped = mapOrderSummaryItems(
      {
        id: "o",
        items: [
          { id: "x", title: "시안", quantity: 1, metadata: { almond_design_id: id } },
          { id: "y", title: "일반", quantity: 1 },
          { id: "z", title: "깨진 값", quantity: 1, metadata: { almond_design_id: "../x" } },
        ],
      } as unknown as HttpTypes.StoreOrder,
      [],
      t
    )

    expect(mapped[0].almondDesignId).toBe(id)
    expect(mapped[1].almondDesignId).toBeUndefined()
    expect(mapped[2].almondDesignId).toBeUndefined()
  })

  it("기본 옵션값만 있는 상품은 품번으로 되돌아가지 않는다", () => {
    const orderWithDefaultOption = {
      id: "order-default",
      items: [
        {
          id: "default-item",
          title: "단일 상품",
          quantity: 1,
          variant: {
            title: "SKU-DEFAULT",
            options: [{ option: { title: "기본 옵션" }, value: "기본 옵션값" }],
          },
        },
      ],
    } as unknown as HttpTypes.StoreOrder

    expect(mapOrderSummaryItems(orderWithDefaultOption, [], t)[0].options).toEqual([])
  })

  it("일부만 보낸 주문은 상품마다 배송 상태를 붙인다", () => {
    const partialOrder = {
      id: "order-partial",
      items: ["sent", "half", "left", "print"].map((id) => ({
        id,
        title: id,
        quantity: 2,
      })),
    } as unknown as HttpTypes.StoreOrder
    const shipped = (channelOrderItemId: string, shippedQuantity: number) => ({
      channelOrderItemId,
      orderedQuantity: 2,
      shippedQuantity,
    })
    const labels = mapOrderSummaryItems(
      partialOrder,
      [],
      (key, values) => `${key}${values?.total ? `:${values.count}/${values.total}` : ""}`,
      {},
      [shipped("sent", 2), shipped("half", 1), shipped("left", 0)]
    ).map((item) => item.shipmentLabel)

    expect(labels).toEqual([
      "itemShipment.shipping",
      "itemShipment.partial:1/2",
      "itemShipment.preparing",
      undefined,
    ])
  })

  it("옵션 이름과 값을 품번 대신 표시한다", () => {
    const orderWithOptions = {
      id: "order-options",
      items: [
        {
          id: "option-item",
          title: "테스트 상품",
          quantity: 1,
          unit_price: 1000,
          total: 1000,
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
    } as unknown as HttpTypes.StoreOrder

    expect(mapOrderSummaryItems(orderWithOptions, [], t)[0].options).toEqual([
      "굵기: 0.20 / 컬: JC / 길이: 7mm",
    ])
  })

  it("옵션 관계 정보가 없으면 주문 당시 variant 제목을 표시한다", () => {
    const orderWithoutOptions = {
      id: "order-without-options",
      items: [
        {
          id: "missing-options",
          title: "테스트 상품",
          quantity: 1,
          variant_title: "SKU-001",
          variant: { title: "SKU-001" },
        },
        {
          id: "empty-options",
          title: "테스트 상품",
          quantity: 1,
          variant_title: "SKU-002",
          variant: { title: "SKU-002", options: [] },
        },
        {
          id: "deleted-variant",
          title: "테스트 상품",
          quantity: 1,
          variant_title: "SKU-003",
          variant: null,
        },
      ],
    } as unknown as HttpTypes.StoreOrder

    const options = mapOrderSummaryItems(orderWithoutOptions, [], t).map((item) => item.options)

    expect(options).toEqual([["SKU-001"], ["SKU-002"], ["SKU-003"]])
  })

  it("keeps original returned-line prices, partial quantities and review eligibility", () => {
    const items = mapOrderSummaryItems(order, [ret()], t, { a: "/review/a" })
    const groups = groupOrderItems(items, "상품 준비 중")

    expect(groups).toHaveLength(2)
    expect(groups[0].isOrderStatus).toBe(false)
    expect(groups[1].items.map((item) => item.id)).toEqual(["b"])
    expect(items[0].price).toBe("3,000원 · 3개")
    expect(items[0].statusHint).toContain("1개")
    expect(items[0].reviewHref).toBe("/review/a")
    expect(items[1].price).toBe("2,000원 · 1개")
  })

  it("includes every return in the selected status and excludes canceled or completed returns when active", () => {
    const items = mapOrderSummaryItems(
      order,
      [
        ret(),
        ret({ returnId: "r2", stage: "processing" }),
        ret({ returnId: "old", stage: "refunded" }),
        ret({ returnId: "canceled", stage: "canceled" }),
      ],
      t
    )

    expect(items[0].returnLinks?.map((link) => link.href)).toEqual([
      "/mypage/order/returns/r1?orderId=order-3065",
      "/mypage/order/returns/r2?orderId=order-3065",
    ])
  })

  it("keeps exchange and return completion in different groups", () => {
    const items = mapOrderSummaryItems(
      order,
      [
        ret({ kind: "exchange", stage: "exchanged" }),
        ret({
          returnId: "r2",
          stage: "refunded",
          items: [{ itemId: "b", quantity: 1 }],
        }),
      ],
      t
    )
    const groups = groupOrderItems(items, "결제 완료")

    expect(groups).toHaveLength(2)
    expect(groups.every((group) => !group.isOrderStatus)).toBe(true)
    expect(items[0].returnLinks?.[0].label).toBe("교환 상세 보기")
    expect(items[1].returnLinks?.[0].label).toBe("반품 상세 보기")
  })

  it("keeps canceled returns out of status grouping", () => {
    const items = mapOrderSummaryItems(order, [ret({ stage: "canceled" })], t)

    expect(groupOrderItems(items, "상품 준비 중")).toHaveLength(1)
    expect(items[0].returnLinks).toBeUndefined()
  })
})

describe("mapOrderSummaryItems quantity discount", () => {
  it("notes the quantity discount recorded on the order line", () => {
    const tiered = {
      id: "order-qd",
      items: [
        {
          id: "t",
          title: "구간 상품",
          quantity: 3,
          unit_price: 9500,
          total: 28500,
          metadata: { price_breakdown: { base_unit: 10000, before_tier_unit: 10000, tier_discount_unit: 500 } },
        },
        { id: "p", title: "일반 상품", quantity: 1, unit_price: 2000, total: 2000 },
      ],
    } as unknown as HttpTypes.StoreOrder

    const [withTier, plain] = mapOrderSummaryItems(tiered, [], t)

    expect(withTier.discountNote).toBe("수량 할인 -1,500원")
    expect(plain.discountNote).toBeUndefined()
  })
})

describe("mapOrderSummaryItems 선택 옵션", () => {
  const withAddons = {
    id: "order-addon",
    items: [
      { id: "x", title: "선택 옵션", quantity: 1, metadata: { addon_of: "g1" } },
      { id: "p", title: "다른 상품", quantity: 1 },
      { id: "m", title: "본품", quantity: 1, metadata: { addon_group: "g1" } },
    ],
  } as unknown as HttpTypes.StoreOrder

  it("줄 메타데이터의 묶음 키를 옮긴다", () => {
    const items = mapOrderSummaryItems(withAddons, [], t)

    expect(items.map((item) => [item.id, item.addonGroup, item.addonOf])).toEqual([
      ["x", undefined, "g1"],
      ["p", undefined, undefined],
      ["m", "g1", undefined],
    ])
  })

  it("선택 옵션 줄엔 리뷰 링크를 달지 않는다", () => {
    const items = mapOrderSummaryItems(withAddons, [], t, {
      m: "/review/m",
      x: "/review/x",
    })

    expect(items.find((item) => item.id === "m")?.reviewHref).toBe("/review/m")
    expect(items.find((item) => item.id === "x")?.reviewHref).toBeUndefined()
  })
})
