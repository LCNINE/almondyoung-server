import type { OrderInputRound } from '@/lib/api/domains/orders/order-inputs.client';

const KST_AT = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export const roundAtText = (at: string): string => KST_AT.format(new Date(at));

/** who 는 all, 채널, 판매처 id. 수기·사유 주문(3pl)은 판매처가 없는 것만 */
export const isRoundOf = (round: OrderInputRound, who: string): boolean =>
  who === 'all' ||
  round.vendorId === who ||
  (round.vendorId === null && round.channel === who);

export const unsavedCount = (round: OrderInputRound): number =>
  round.kind === 'excel'
    ? Math.max(0, (round.totalCount ?? 0) - round.orderCount)
    : 0;
