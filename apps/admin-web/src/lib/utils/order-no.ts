const MEDUSA_ID = /^order_[0-9A-Za-z]{20,}$/;
const UUID_ID =
  /^(?:[a-z]+-)*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readableOrderNo(orderNo: string): string {
  if (!MEDUSA_ID.test(orderNo) && !UUID_ID.test(orderNo)) {
    return orderNo;
  }

  return `번호없음-${orderNo.slice(-6).toUpperCase()}`;
}

const VENDOR_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(?=.)/i;

/** 판매처 주문의 채널 주문번호 앞에 붙은 판매처 id 를 뗀다. 다른 주문은 그대로 */
export const shownChannelOrderNo = (channelOrderId: string): string =>
  channelOrderId.replace(VENDOR_ID, '');

export const isVendorOrderId = (channelOrderId: string): boolean =>
  VENDOR_ID.test(channelOrderId);

/** 자사몰 번호(숫자)에만 # 을 붙인다. 판매처 주문번호는 받은 그대로 보인다 */
export const orderNoLabel = (displayOrderNo: string): string =>
  /^\d+$/.test(displayOrderNo) ? `#${displayOrderNo}` : displayOrderNo;
