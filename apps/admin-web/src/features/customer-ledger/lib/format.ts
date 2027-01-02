import type { LedgerScalar } from '@/lib/api/domains/analytics/ledger';

const NONE = '–';
const EOK = 1e8;
const MAN = 1e4;

function grouped(value: number, maximumFractionDigits: number): string {
  return value.toLocaleString('ko-KR', { maximumFractionDigits });
}

/** 금액을 억·만으로 줄여 쓴다. */
export function won(amount: LedgerScalar): string {
  if (amount === null) return NONE;
  if (typeof amount === 'string') return amount;
  const man = Math.round(amount / MAN);
  // 만 단위로 반올림해 «10,000만» 이 되는 값도 억으로 쓴다.
  if (Math.abs(man) >= EOK / MAN) return `${grouped(amount / EOK, 1)}억`;
  if (Math.abs(amount) >= MAN) return `${grouped(man, 0)}만`;
  return grouped(amount, 0);
}

export function formatScalar(
  value: LedgerScalar,
  { money, unit }: { money?: boolean; unit?: string }
): string {
  if (value === null) return NONE;
  if (typeof value === 'string') return value;
  if (money) return `${won(value)}원`;
  return `${grouped(value, 3)}${unit ?? ''}`;
}

export function withToday(text: string, today: string): string {
  return text.replaceAll('{today}', today);
}
