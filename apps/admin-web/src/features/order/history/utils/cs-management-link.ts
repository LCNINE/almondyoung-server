const SERVER_LINE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type CsWorkAction = 'cancel_line';

/** 주문내역의 합성 row key는 CS의 실제 상품 ID가 아니다. */
export function csManagementLink(
  orderId: string,
  lineId: string,
  action?: CsWorkAction
): {
  href: string;
  hasLineTarget: boolean;
} {
  const hasLineTarget = SERVER_LINE_ID.test(lineId);
  const lineTarget = hasLineTarget
    ? `&lineId=${encodeURIComponent(lineId)}`
    : '';
  const actionHint = hasLineTarget && action ? `&action=${action}` : '';

  return {
    href: `/cs/management?orderId=${encodeURIComponent(orderId)}${lineTarget}${actionHint}`,
    hasLineTarget,
  };
}
