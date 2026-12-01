const ADDED = 'order-added';

/** 추가주문생성 창. 창 하나를 돌려 쓴다. 연 화면은 message 이벤트를 addedOrderNoOf 로 읽어 목록을 새로 고친다 */
export function openOrderAddWindow(orderId: string, lineId: string) {
  const query = new URLSearchParams({ line: lineId });

  window
    .open(
      `/order-add-window/${encodeURIComponent(orderId)}?${query}`,
      'orderAddWindow',
      'width=1400,height=889,scrollbars=yes,resizable=yes'
    )
    ?.focus();
}

/** 저장한 것을 창을 연 주문내역에 알린다 */
export function notifyOrderAdded(orderNo: string) {
  window.opener?.postMessage({ type: ADDED, orderNo }, window.location.origin);
}

export function addedOrderNoOf(event: MessageEvent): string | null {
  const data: unknown = event.data;

  if (
    event.origin !== window.location.origin ||
    typeof data !== 'object' ||
    data === null ||
    Reflect.get(data, 'type') !== ADDED
  ) {
    return null;
  }

  const orderNo: unknown = Reflect.get(data, 'orderNo');

  return typeof orderNo === 'string' ? orderNo : null;
}
