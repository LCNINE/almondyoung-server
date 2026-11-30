const MEDUSA_ID = /^order_[0-9A-Za-z]{20,}$/;
const UUID_ID =
  /^(?:[a-z]+-)*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readableOrderNo(orderNo: string): string {
  if (!MEDUSA_ID.test(orderNo) && !UUID_ID.test(orderNo)) {
    return orderNo;
  }

  return `번호없음-${orderNo.slice(-6).toUpperCase()}`;
}
