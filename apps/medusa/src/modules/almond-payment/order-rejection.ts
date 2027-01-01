import { MedusaErrorTypes } from '@medusajs/framework/utils';

/**
 * 주문 완료 훅(`workflows/hooks/cart/complete-cart.ts`)이 던지는 거절 문구. 아래 분류가 같은 값을 보므로
 * 훅은 문구를 직접 적지 않고 여기서 가져다 쓴다.
 */
export const MEMBERS_ONLY_MESSAGE = '멤버십 회원만 구매할 수 있는 상품입니다.';
export const WELCOME_LIMIT_MESSAGE =
  '이미 웰컴 멤버십 상품을 주문하셨습니다. 웰컴 상품은 1인당 1개만 구매 가능합니다.';
export const CUSTOMS_CODE_MESSAGE = '해외직구 상품이 포함되어 있어 개인통관고유부호가 필요합니다.';

/** 값의 정본은 `packages/event-contracts` 의 `ORDER_REJECTION_REASONS`. Medusa 는 그 패키지를 런타임에 쓸 수 없다. */
export type OrderRejectionReason =
  | 'COUPON'
  | 'OUT_OF_STOCK'
  | 'MEMBERS_ONLY'
  | 'WELCOME_LIMIT'
  | 'CUSTOMS_CODE'
  | 'OTHER';

/** 같은 카트로 다시 시도해도 주문을 만들 수 없다. */
export class OrderRejectedError extends Error {
  constructor(
    readonly reason: OrderRejectionReason,
    message: string,
  ) {
    super(message);
    this.name = 'OrderRejectedError';
  }
}

/**
 * 재시도해도 결과가 같은 거절이면 이유를, 일시적인 실패면 null 을 돌려준다.
 * Medusa 는 잠금 충돌을 `conflict`, DB 장애를 `database_error`, 결제 승인 실패를 `payment_authorization_error` 로
 * 던지고 wallet 호출 실패는 type 없는 Error 다 — 카트 내용 때문에 거절할 때만 아래 둘을 쓴다.
 */
export function orderRejectionReason(error: unknown): OrderRejectionReason | null {
  const { type, message = '' } = (error ?? {}) as { type?: string; message?: string };
  if (type !== MedusaErrorTypes.INVALID_DATA && type !== MedusaErrorTypes.NOT_ALLOWED) return null;

  if (message === MEMBERS_ONLY_MESSAGE) return 'MEMBERS_ONLY';
  if (message === WELCOME_LIMIT_MESSAGE) return 'WELCOME_LIMIT';
  if (message === CUSTOMS_CODE_MESSAGE) return 'CUSTOMS_CODE';
  if (/^(SHIPPING_)?COUPON_|쿠폰|^Promotion .+ is not active/.test(message)) return 'COUPON';
  if (/not enough stock|required inventory/i.test(message)) return 'OUT_OF_STOCK';
  return 'OTHER';
}
