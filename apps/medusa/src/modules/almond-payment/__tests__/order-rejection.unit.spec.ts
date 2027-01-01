import { MedusaError } from '@medusajs/framework/utils';
import {
  CUSTOMS_CODE_MESSAGE,
  MEMBERS_ONLY_MESSAGE,
  orderRejectionReason,
  WELCOME_LIMIT_MESSAGE,
} from '../order-rejection';

const { INVALID_DATA, NOT_ALLOWED, CONFLICT, DB_ERROR, PAYMENT_AUTHORIZATION_ERROR } = MedusaError.Types;

describe('orderRejectionReason', () => {
  it.each([
    [INVALID_DATA, 'COUPON_EXPIRED', 'COUPON'],
    [INVALID_DATA, '이 쿠폰은 발급된 고객만 사용할 수 있습니다.', 'COUPON'],
    [INVALID_DATA, 'SHIPPING_COUPON_STACKED', 'COUPON'],
    [NOT_ALLOWED, 'Promotion WELCOME10 is not active.', 'COUPON'],
    [NOT_ALLOWED, 'Not enough stock available for item iitem_1 at location sloc_1', 'OUT_OF_STOCK'],
    [NOT_ALLOWED, 'Some variant does not have the required inventory', 'OUT_OF_STOCK'],
    [NOT_ALLOWED, MEMBERS_ONLY_MESSAGE, 'MEMBERS_ONLY'],
    [NOT_ALLOWED, WELCOME_LIMIT_MESSAGE, 'WELCOME_LIMIT'],
    [INVALID_DATA, CUSTOMS_CODE_MESSAGE, 'CUSTOMS_CODE'],
    [INVALID_DATA, 'No shipping method selected but the cart contains items that require shipping.', 'OTHER'],
  ])('%s «%s» → %s', (type, message, reason) => {
    expect(orderRejectionReason(new MedusaError(type, message))).toBe(reason);
  });

  it.each([
    ['잠금 충돌', new MedusaError(CONFLICT, 'Failed to acquire lock for key "cart_1"')],
    ['DB 장애', new MedusaError(DB_ERROR, 'connection terminated')],
    ['결제 승인 실패', new MedusaError(PAYMENT_AUTHORIZATION_ERROR, 'Payment authorization failed')],
    ['wallet 호출 실패', new TypeError('fetch failed')],
    ['알 수 없는 값', undefined],
  ])('%s 는 거절이 아니다 — 다시 시도한다', (_name, error) => {
    expect(orderRejectionReason(error)).toBeNull();
  });
});
