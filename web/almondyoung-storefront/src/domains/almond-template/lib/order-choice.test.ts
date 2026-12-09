import { expect, it } from "vitest"
import { orderChoiceOf } from "./order-choice"

const variant = (id: string, option: string, amount: number | null) => ({
  id,
  title: option,
  options: [{ value: option }],
  calculated_price:
    amount === null
      ? undefined
      : { calculated_amount: amount, currency_code: "krw" },
})

it("고른 variant 의 옵션 이름과 서버가 준 가격을 돌려준다", () => {
  const choice = orderChoiceOf(
    { variants: [variant("a", "90x50", 1000), variant("b", "100x60", 2500)] },
    "b"
  )

  expect(choice?.optionName).toBe("100x60")
  expect(choice?.price).toContain("2,500")
})

it("옵션이 둘이면 / 로 잇는다", () => {
  const choice = orderChoiceOf(
    {
      variants: [
        {
          id: "a",
          options: [{ value: "90x50" }, { value: "양면" }],
          calculated_price: { calculated_amount: 1000, currency_code: "krw" },
        },
      ],
    },
    "a"
  )

  expect(choice?.optionName).toBe("90x50 / 양면")
})

it("상품·variant 가 없거나 가격이 없으면 그 부분이 빠진다", () => {
  expect(orderChoiceOf(null, "a")).toBeUndefined()
  expect(
    orderChoiceOf({ variants: [variant("a", "x", 1)] }, "z")
  ).toBeUndefined()
  expect(orderChoiceOf({ variants: [variant("a", "x", null)] }, "a")).toEqual({
    optionName: "x",
  })
})
