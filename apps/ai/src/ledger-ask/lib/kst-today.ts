import { SHOP_TIME_ZONE } from '../../assistant/lib/chat-datetime';

const KST_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: SHOP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * 한국 날짜 'YYYY-MM-DD'. 「올해」「지난달」을 읽는 기준이라 UTC 날짜를 쓰면 00~09시 KST 에 하루 어긋난다.
 * 로캘의 날짜 꼴에 기대지 않으려고 조각으로 받아 잇는다.
 */
export function kstToday(now: Date): string {
  const parts = Object.fromEntries(KST_DATE.formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
