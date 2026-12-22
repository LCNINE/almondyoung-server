import type { HttpTypes } from "@medusajs/types"

export interface PaymentItemDiscount {
  kind: "ITEM_PER_UNIT" | "ITEM_FLAT"
  amount: number
  discountRefId: string
  name?: string
}

export interface PaymentItem {
  lineId: string
  name: string
  itemType: "PRODUCT" | "SHIPPING_FEE"
  itemRefId?: string
  unitPrice: number
  quantity: number
  discounts?: PaymentItemDiscount[]
}

const sumOf = (amounts: number[]) =>
  Number(amounts.reduce((total, amount) => total + amount, 0).toFixed(6))

/** 내림한 뒤 남는 금액을 소수부가 큰 순서로 1원씩 나눠, 합계가 target 인 정수들로 만든다. */
function splitToIntegers(amounts: number[], target: number): number[] {
  const cleaned = amounts.map((amount) => Number(amount.toFixed(6)))
  const result = cleaned.map(Math.floor)
  const remaining = target - sumOf(result)

  cleaned
    .map((amount, index) => ({ index, fraction: amount - result[index] }))
    .sort((a, b) => b.fraction - a.fraction)
    .slice(0, remaining)
    .forEach(({ index }) => {
      result[index] += 1
    })

  return result
}

export function buildPaymentItems(
  cartItems: HttpTypes.StoreCartLineItem[],
  shippingMethods?: HttpTypes.StoreCartShippingMethod[]
): PaymentItem[] {
  const items: PaymentItem[] = []

  // 쿠폰 할인은 상품별로 나뉘며 소수가 되는데 wallet 은 정수만 받는다.
  // 상품별 합계를 먼저 정수로 정해야 쿠폰이 겹쳐도 할인이 상품 금액을 넘지 않는다.
  const discountsByLine = [
    ...cartItems.map((item) => item.adjustments ?? []),
    ...(shippingMethods ?? []).map((method) => method.adjustments ?? []),
  ].map((adjustments) =>
    adjustments
      .filter((adj) => adj.amount > 0)
      .map((adj) => ({ adj, amount: Number(adj.amount) }))
  )
  const lineTotals = discountsByLine.map((line) =>
    sumOf(line.map(({ amount }) => amount))
  )
  // 결제 금액(정가 - 할인)을 반올림한 값에 맞춘다
  const integerLineTotals = splitToIntegers(
    lineTotals,
    -Math.round(-sumOf(lineTotals))
  )

  const integerAmountOf = new Map<object, number>()
  discountsByLine.forEach((line, lineIndex) => {
    const amounts = splitToIntegers(
      line.map(({ amount }) => amount),
      integerLineTotals[lineIndex]
    )

    line.forEach(({ adj }, index) => integerAmountOf.set(adj, amounts[index]))
  })

  for (const item of cartItems) {
    const compareAt = item.compare_at_unit_price ?? item.unit_price
    const unitPrice =
      compareAt > item.unit_price ? compareAt : item.unit_price

    const discounts: PaymentItemDiscount[] = []

    // 멤버십 할인: compare_at > unit_price일 때만
    if (compareAt > item.unit_price) {
      discounts.push({
        kind: "ITEM_PER_UNIT",
        amount: compareAt - item.unit_price,
        discountRefId: "membership",
        name: "멤버십 할인",
      })
    }

    // 프로모션 할인: adjustments
    if (item.adjustments) {
      for (const adj of item.adjustments) {
        const amount = integerAmountOf.get(adj)
        if (!amount) continue

        discounts.push({
          kind: "ITEM_FLAT",
          amount,
          discountRefId: adj.code ?? adj.id,
        })
      }
    }

    items.push({
      lineId: item.id,
      name: item.product_title ?? item.title,
      itemType: "PRODUCT",
      itemRefId: item.variant_id ?? undefined,
      unitPrice,
      quantity: item.quantity,
      ...(discounts.length > 0 ? { discounts } : {}),
    })
  }

  // 배송비
  if (shippingMethods) {
    for (const shipping of shippingMethods) {
      const discounts: PaymentItemDiscount[] = []

      if (shipping.adjustments) {
        for (const adj of shipping.adjustments) {
          const amount = integerAmountOf.get(adj)
          if (!amount) continue

          discounts.push({
            kind: "ITEM_FLAT",
            amount,
            discountRefId: adj.code ?? adj.id,
          })
        }
      }

      items.push({
        lineId: shipping.id,
        name: shipping.name ?? "배송비",
        itemType: "SHIPPING_FEE",
        unitPrice: shipping.amount,
        quantity: 1,
        ...(discounts.length > 0 ? { discounts } : {}),
      })
    }
  }

  return items
}
