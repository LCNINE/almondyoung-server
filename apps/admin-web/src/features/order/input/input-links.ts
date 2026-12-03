/** 판매처가 없는 수기·사유 주문 */
export const NO_VENDOR = 'none';

export const todayKst = (now: Date = new Date()): string =>
  now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

/** 하루치 주문. 취소한 주문까지 센 건수와 같게 구분을 전체로 연다 */
export function historyHref(filter: {
  date?: string;
  channel?: string;
  vendorId?: string | null;
  batchId?: string | null;
}): string {
  const params = new URLSearchParams({ type: 'all', terminal: 'include' });

  if (filter.date) {
    params.set('from', filter.date);
    params.set('to', filter.date);
  }

  if (filter.channel) {
    params.set('channels', filter.channel);
  }

  if (filter.vendorId) {
    params.set('manualVendorId', filter.vendorId);
  }

  if (filter.batchId) {
    params.set('manualInputBatchId', filter.batchId);
  }

  return `/order/history?${params}`;
}

export const uploadHref = (vendorId: string): string =>
  `/order/input/upload?${new URLSearchParams({ vendor: vendorId })}`;

export const kstClock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('sv-SE', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
  });

/** 오늘이면 시각만, 아니면 날짜까지 (KST) */
export function clockText(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = kstClock(iso);
  const day = todayKst(at);

  return day === todayKst(now) ? time : `${day.slice(5)} ${time}`;
}
