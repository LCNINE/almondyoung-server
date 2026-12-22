import type { HttpTypes } from "@medusajs/types"
import { describe, expect, it } from "vitest"
import { buildPaymentItems } from "./build-payment-items"

const line = (
  id: string,
  unitPrice: number,
  quantity: number,
  discount?: number
) =>
  ({
    id,
    title: id,
    unit_price: unitPrice,
    quantity,
    adjustments:
      discount === undefined
        ? []
        : [{ id: `adj_${id}`, code: "NAIL", amount: discount }],
  }) as unknown as HttpTypes.StoreCartLineItem

const shipping = (amount: number, discount: number) =>
  ({
    id: "ship",
    name: "택배",
    amount,
    adjustments: [{ id: "adj_ship", code: "NAIL", amount: discount }],
  }) as unknown as HttpTypes.StoreCartShippingMethod

const discountAmounts = (items: ReturnType<typeof buildPaymentItems>) =>
  items.map((item) => item.discounts?.[0]?.amount)

// wallet 의 상품별 결제 금액 계산과 같다. 할인이 상품 금액을 넘으면 0 원이 된다
const payable = (item: ReturnType<typeof buildPaymentItems>[number]) => {
  const discount = (item.discounts ?? []).reduce(
    (sum, d) =>
      sum + (d.kind === "ITEM_PER_UNIT" ? d.amount * item.quantity : d.amount),
    0
  )

  return Math.max(0, item.unitPrice * item.quantity - discount)
}

describe("buildPaymentItems", () => {
  it("소수로 나뉜 쿠폰 할인을 합계가 같은 정수로 보낸다", () => {
    const items = buildPaymentItems([
      line("a", 160, 100, 710.4),
      line("b", 2000, 2, 177.6),
      line("c", 20000, 2, 1776),
      line("d", 500, 15, 333),
    ])

    expect(discountAmounts(items)).toEqual([710, 178, 1776, 333])
  })

  it("정수 할인은 그대로 둔다", () => {
    const items = buildPaymentItems([line("a", 9000, 3, 2997)])

    expect(discountAmounts(items)).toEqual([2997])
  })

  it("부동소수점 오차가 있어도 1원이 어긋나지 않는다", () => {
    const items = buildPaymentItems([
      line("a", 1000, 1, 332.99999999999994),
      line("b", 1000, 1, 333.00000000000006),
      line("c", 1000, 1, 333),
    ])

    expect(discountAmounts(items)).toEqual([333, 333, 333])
  })

  it("0원이 된 할인은 빼고 보낸다", () => {
    const items = buildPaymentItems([
      line("a", 10, 1, 0.3),
      line("b", 100000, 1, 2996.7),
    ])

    expect(items[0].discounts).toBeUndefined()
    expect(discountAmounts(items)).toEqual([undefined, 2997])
  })

  it("배송비 할인도 상품 할인과 합쳐서 나눈다", () => {
    const items = buildPaymentItems(
      [line("a", 10000, 1, 99.5)],
      [shipping(3000, 0.5)]
    )

    const total = discountAmounts(items).reduce<number>(
      (sum, amount) => sum + (amount ?? 0),
      0
    )
    expect(total).toBe(100)
  })

  it("쿠폰이 겹쳐도 상품 금액보다 많이 할인하지 않는다", () => {
    const stacked = (id: string) =>
      ({
        ...line(id, 1000, 1),
        adjustments: [
          { id: `${id}_1`, code: "A", amount: 499.5 },
          { id: `${id}_2`, code: "B", amount: 500.5 },
        ],
      }) as unknown as HttpTypes.StoreCartLineItem

    const items = buildPaymentItems([stacked("a"), stacked("b")])

    expect(items.map(payable)).toEqual([0, 0])
  })

  it("멤버십 할인과 쿠폰을 함께 써도 결제 금액이 맞는다", () => {
    const member = {
      ...line("a", 900, 3, 33.3),
      compare_at_unit_price: 1000,
    } as unknown as HttpTypes.StoreCartLineItem

    const items = buildPaymentItems([member, line("b", 5000, 1, 66.7)])

    expect(items.reduce((sum, item) => sum + payable(item), 0)).toBe(7600)
  })

  it("할인 합계가 반 원이면 할인을 내림한다", () => {
    const items = buildPaymentItems([line("a", 12345, 1, 1234.5)])

    expect(discountAmounts(items)).toEqual([1234])
  })
})
