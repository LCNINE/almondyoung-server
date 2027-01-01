import { describe, expect, it } from "vitest"

import {
  CHECKOUT_ERROR_CODES,
  toCheckoutErrorCode,
} from "./checkout-error-code"

describe("toCheckoutErrorCode", () => {
  it("배송비 그룹이 덜 붙은 에러를 잡는다", () => {
    const raw =
      "The cart items require shipping profiles that are not satisfied by the current shipping methods"
    expect(toCheckoutErrorCode(new Error(raw))).toBe(
      CHECKOUT_ERROR_CODES.shippingMethodMissing
    )
    expect(toCheckoutErrorCode(raw)).toBe(
      CHECKOUT_ERROR_CODES.shippingMethodMissing
    )
  })

  it("배송수단이 아예 없는 에러를 잡는다", () => {
    expect(
      toCheckoutErrorCode(
        new Error(
          "No shipping method selected but the cart contains items that require shipping."
        )
      )
    ).toBe(CHECKOUT_ERROR_CODES.shippingMethodNone)
  })

  // 매핑 안 된 에러는 기존처럼 원문이 노출된다. 잘못 뭉뚱그리면 원인을 못 찾는다.
  it("모르는 에러는 null", () => {
    expect(toCheckoutErrorCode(new Error("Insufficient inventory"))).toBeNull()
    expect(toCheckoutErrorCode(null)).toBeNull()
    expect(toCheckoutErrorCode("")).toBeNull()
  })
})

describe("재고 관련 실패", () => {
  it("재고 부족은 코드로 잡는다", () => {
    expect(
      toCheckoutErrorCode(
        new Error("Some variant does not have the required inventory")
      )
    ).toBe(CHECKOUT_ERROR_CODES.insufficientInventory)
  })

  it("판매중단된 variant 는 코드로 잡는다", () => {
    expect(
      toCheckoutErrorCode(
        "Variants with IDs variant_01 do not exist or belong to a product that is not published"
      )
    ).toBe(CHECKOUT_ERROR_CODES.variantUnavailable)
  })

  it("모르는 에러는 그대로 null 을 돌려준다", () => {
    expect(toCheckoutErrorCode(new Error("payment declined"))).toBeNull()
  })
})

describe("쿠폰 관련 실패", () => {
  it("만료된 쿠폰은 코드로 잡는다", () => {
    expect(toCheckoutErrorCode(new Error("COUPON_EXPIRED"))).toBe(
      CHECKOUT_ERROR_CODES.couponExpired
    )
  })

  // Medusa 2.24 는 꺼진 프로모션이 붙은 카트를 주문으로 바꾸지 않는다(원문은 Medusa 의 것).
  it("결제 도중 꺼진 쿠폰은 코드로 잡는다", () => {
    expect(
      toCheckoutErrorCode(new Error("Promotion SUMMER-10 is not active."))
    ).toBe(CHECKOUT_ERROR_CODES.couponInactive)
  })

  it("배송비 쿠폰이 겹친 카트는 코드로 잡는다", () => {
    expect(toCheckoutErrorCode("SHIPPING_COUPON_STACKED")).toBe(
      CHECKOUT_ERROR_CODES.shippingCouponStacked
    )
  })
})

describe("평생 구매 한도 관련 실패", () => {
  it("평생 구매 한도 초과를 결제 오류로 인식한다", () => {
    expect(toCheckoutErrorCode(new Error("PURCHASE_LIMIT_EXCEEDED."))).toBe(
      "PURCHASE_LIMIT_EXCEEDED"
    )
    expect(toCheckoutErrorCode("PURCHASE_LIMIT_EXCEEDED")).toBe(
      "PURCHASE_LIMIT_EXCEEDED"
    )
  })

  it.each([
    "PURCHASE_LIMIT_UNRESOLVED",
    "PURCHASE_LIMIT_CONFLICT.",
    "PURCHASE_LIMIT_CART_RESERVED",
  ])("재시도가 필요한 %s를 같은 고객 안내로 연결한다", (message) => {
    expect(toCheckoutErrorCode(message)).toBe("PURCHASE_LIMIT_UNAVAILABLE")
  })
})
