/**
 * 쿠폰 할인 표기·정렬의 공통 판정 (#488 A4).
 *
 * 라벨 자체는 화면마다 i18n 네임스페이스가 달라(`mypage.coupon` · `checkout.discount` ·
 * `couponClaim`) 여기서 만들지 않는다. **번역이 필요 없는 판정만** 여기 둔다 — 그래야
 * vitest 가 닿는다(`.tsx` 안의 삼항 연산자는 어떤 러너도 안 본다).
 */

export type CouponDiscountLike = {
  type: string
  value: number
}

/**
 * 「최대 N원」을 붙여야 하는가.
 *
 * 정액 쿠폰의 상한은 할인액 자신이라 표기가 중복이다. 정률일 때만 의미가 있다.
 * `0` 도 상한이므로 falsy 판정으로 흘리지 않는다.
 */
export function shouldShowCap(
  discount: CouponDiscountLike | null | undefined,
  maxDiscountAmount: number | null | undefined
): boolean {
  if (!discount || discount.type !== "percentage") return false
  return maxDiscountAmount != null && Number.isFinite(maxDiscountAmount)
}

/**
 * 「이 쿠폰이 낼 수 있는 최대 할인액」 — 서로 다른 종류의 쿠폰을 한 줄에 세우는 유일한 기준.
 *
 * 옛 정렬은 정률을 무조건 정액 위로 올리고 raw `value` 로 비교해서, 「10% 최대 3천원」이
 * 「5만원 정액」보다 위에 왔다(#488 A4 표시 목록의 «진짜 버그»). 상한 없는 정률만 무한이다.
 */
export function maxPossibleDiscount(
  discount: CouponDiscountLike | null | undefined,
  maxDiscountAmount: number | null | undefined
): number {
  if (!discount) return 0
  if (discount.type !== "percentage") return discount.value
  if (maxDiscountAmount != null && Number.isFinite(maxDiscountAmount)) {
    return maxDiscountAmount
  }
  return Number.POSITIVE_INFINITY
}

/**
 * 어드민이 붙인 「쿠폰 이름」 (#789). 쓸 수 있는 이름이 없으면 `null`.
 *
 * 호출부는 `couponName(promo.name) ?? promo.code` 로 제목을 정한다 — **폴백은 화면의 일**이고
 * 서버는 이름이 없으면 `null` 을 그대로 내려보낸다. 서버가 코드로 대신 채우면 화면이
 * 「이름 없음」과 「이름이 코드와 같음」을 구분하지 못해 제목·부제가 같은 문자열로 두 번 찍힌다.
 *
 * 🔴 서버가 이미 trim 하는데도(`resolveCouponName`) 여기서 또 하는 이유: medusa 와
 * storefront 는 한 SST 스택이라 **배포 순서를 정할 수단이 없다.** 옛 medusa 가 도는 동안
 * 이 키는 아예 없고(`undefined`), 그때 화면이 코드로 돌아가는 것이 유일한 안전장치다.
 */
export function couponName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed === "" ? null : trimmed
}

/**
 * 최소 주문 금액까지 더 담아야 하는 상품 금액. 이미 채웠으면 0.
 *
 * 충족 여부는 Medusa 와 같은 배송비 포함 금액(cart.subtotal)으로 보고, 남은 금액은 상품 금액으로 센다.
 * 더 담다가 무료배송이 되면 배송비 몫이 사라지기 때문이다.
 */
export function minOrderRemaining(
  minOrderAmount: number | null | undefined,
  itemSubtotal: number,
  orderSubtotal: number
): number {
  if (!minOrderAmount || orderSubtotal >= minOrderAmount) return 0
  return minOrderAmount - itemSubtotal
}

type CheckoutCoupon = {
  application_method?: CouponDiscountLike | null
  max_discount_amount?: number | null
  min_order_amount?: number | null
}

/** 결제 화면 쿠폰 순서. 쓸 수 있는 쿠폰을 할인 큰 순으로, 그다음 모자란 쿠폰을 남은 금액이 적은 순으로 둔다. */
export function sortCheckoutCoupons<T extends CheckoutCoupon>(
  coupons: readonly T[],
  itemSubtotal: number,
  orderSubtotal: number
): T[] {
  const remaining = (coupon: T) =>
    minOrderRemaining(coupon.min_order_amount, itemSubtotal, orderSubtotal)
  const discount = ({ application_method, max_discount_amount }: T) => {
    if (!application_method) return 0
    if (application_method.type !== "percentage") return application_method.value

    return Math.min(
      (itemSubtotal * application_method.value) / 100,
      max_discount_amount ?? Number.POSITIVE_INFINITY
    )
  }

  return [...coupons].sort(
    (a, b) => remaining(a) - remaining(b) || discount(b) - discount(a)
  )
}
