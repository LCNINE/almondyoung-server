/** 정정 메일(`apps/notification/src/dispatcher/handlers/order-rejection-text.ts`)과 같은 문장이다. 한쪽을 고치면 함께 고친다. */
const TEXT: Record<string, string> = {
  COUPON: '사용하신 쿠폰의 기간이 끝났거나 사용이 중지되었습니다.',
  OUT_OF_STOCK: '주문하신 상품의 재고가 부족합니다.',
  MEMBERS_ONLY: '멤버십 회원만 구매할 수 있는 상품이 포함되어 있습니다.',
  WELCOME_LIMIT: '웰컴 멤버십 상품은 1인당 1개만 구매할 수 있습니다.',
  CUSTOMS_CODE: '해외직구 상품에 필요한 개인통관고유부호를 확인할 수 없습니다.',
  OTHER: '주문 정보를 확인하는 중 문제가 생겼습니다.',
};

/** 주문을 만들 수 없어 취소된 결제면 고객에게 보일 이유. 고객 취소·만료면 null. */
export function orderRejectionText(metadata: Record<string, unknown> | undefined): string | null {
  const reason = metadata?.orderRejection;
  if (typeof reason !== 'string') return null;
  return TEXT[reason] ?? TEXT.OTHER;
}
