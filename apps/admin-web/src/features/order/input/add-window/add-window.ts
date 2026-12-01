const ADDED = 'order-added';
const INPUT_PATH = '/order-add-window';
const FEATURES = 'width=1400,height=889,scrollbars=yes,resizable=yes';

/** 추가주문생성 창. 창 하나를 돌려 쓴다. 연 화면은 message 이벤트를 addedOrderNoOf 로 읽어 목록을 새로 고친다 */
export function openOrderAddWindow(orderId: string, lineId: string) {
  const query = new URLSearchParams({ line: lineId });

  window
    .open(
      `/order-add-window/${encodeURIComponent(orderId)}?${query}`,
      'orderAddWindow',
      FEATURES
    )
    ?.focus();
}

/** 개별주문입력 창. 이미 열려 있으면 입력하던 내용을 두고 앞으로만 가져온다 */
export function openOrderInputWindow() {
  const opened = window.open('', 'orderInputWindow', FEATURES);

  if (!opened) {
    return;
  }

  if (pathOf(opened) !== INPUT_PATH) {
    opened.location.href = INPUT_PATH;
  }

  opened.focus();
}

function pathOf(opened: Window): string | null {
  try {
    return opened.location.pathname;
  } catch {
    // 로그인하러 다른 주소에 가 있으면 읽지 못한다
    return null;
  }
}

/** 저장한 것을 창을 연 화면에 알린다 */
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
