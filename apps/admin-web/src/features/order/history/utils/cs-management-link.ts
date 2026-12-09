const SERVER_LINE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** 주문내역의 합성 row key는 CS의 실제 상품 ID가 아니다. */
export function csManagementLink(
  orderId: string,
  orderNo: string,
  lineId: string
): {
  href: string;
  hasLineTarget: boolean;
} {
  const hasLineTarget = SERVER_LINE_ID.test(lineId);

  return {
    href: `/cs/management?orderId=${encodeURIComponent(orderId)}&orderNo=${encodeURIComponent(orderNo)}${hasLineTarget ? `&lineId=${encodeURIComponent(lineId)}` : ''}`,
    hasLineTarget,
  };
}
