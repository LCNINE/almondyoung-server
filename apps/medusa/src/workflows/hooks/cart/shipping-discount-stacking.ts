import { ContainerRegistrationKeys, MedusaError } from '@medusajs/framework/utils';

/**
 * 배송비 할인은 배송 방법 하나에 하나만 붙을 수 있다 (#1215).
 *
 * Medusa 2.24 는 주문의 배송비 조정에 UNIQUE(version, shipping_method_id) 를 건다. 한 배송 방법에 조정이 둘인 카트는
 * 주문으로 바뀌는 순간(결제 «뒤») 그 인덱스에 걸려 실패한다. 그래서 결제 전에 두 군데서 막는다.
 *
 *  - 쿠폰을 붙일 때: 카트의 프로모션 가운데 배송비 대상이 둘 이상이면 거절한다. 배송 방법이 없는 카트에는 배송비 쿠폰이
 *    아예 붙지 않으므로(통합 스펙으로 확인) 미리 붙였다가 나중에 둘이 되는 길은 없다.
 *  - 주문 완료 훅: 실제 조정을 센다. 위를 지나친 경로(자동 적용 프로모션 등)가 있어도 인덱스 오류 대신 사유를 준다.
 */
export const SHIPPING_COUPON_STACKED = 'SHIPPING_COUPON_STACKED';

const SHIPPING_TARGET = 'shipping_methods';

type PromotionLike = { id?: string | null; application_method?: { target_type?: string | null } | null } | null;
type ShippingMethodLike = { id?: string | null; adjustments?: Array<unknown> | null } | null;

/** 배송비를 깎는 프로모션의 id. */
export function shippingTargetPromotionIds(promotions: readonly PromotionLike[] | null | undefined): string[] {
  return (promotions ?? [])
    .filter((p) => p?.application_method?.target_type === SHIPPING_TARGET)
    .flatMap((p) => (p?.id ? [p.id] : []));
}

/** 조정이 둘 이상 붙은 배송 방법의 id. */
export function stackedShippingMethodIds(methods: readonly ShippingMethodLike[] | null | undefined): string[] {
  return (methods ?? []).filter((m) => (m?.adjustments?.length ?? 0) > 1).flatMap((m) => (m?.id ? [m.id] : []));
}

export function shippingCouponStackedError(): MedusaError {
  return new MedusaError(MedusaError.Types.INVALID_DATA, SHIPPING_COUPON_STACKED);
}

async function readCart(container: any, cartId: string, fields: string[]): Promise<any | null> {
  if (!cartId) return null;
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data } = await query.graph({ entity: 'cart', fields, filters: { id: cartId } });
  return data?.[0] ?? null;
}

/** 카트에 배송비 대상 프로모션이 둘 이상 붙어 있는가. */
export async function hasStackedShippingCoupons(container: any, cartId: string): Promise<boolean> {
  const cart = await readCart(container, cartId, ['id', 'promotions.id', 'promotions.application_method.target_type']);
  return shippingTargetPromotionIds(cart?.promotions).length > 1;
}

/** 조정이 둘 이상 붙은 배송 방법이 있으면 던진다 — 주문 완료 백스톱. */
export async function assertNoStackedShippingAdjustments(container: any, cartId: string): Promise<void> {
  const cart = await readCart(container, cartId, ['id', 'shipping_methods.id', 'shipping_methods.adjustments.id']);
  if (stackedShippingMethodIds(cart?.shipping_methods).length > 0) throw shippingCouponStackedError();
}
