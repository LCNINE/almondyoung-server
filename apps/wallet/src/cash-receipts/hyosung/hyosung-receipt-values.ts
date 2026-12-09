import { formatYyyymmdd } from '../../cms/cms-date.util';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function splitVat(total: number): {
  supplyAmount: number;
  vatAmount: number;
  serviceAmount: 0;
  totalAmount: number;
} {
  const vatAmount = Math.round(total / 11);

  return { supplyAmount: total - vatAmount, vatAmount, serviceAmount: 0, totalAmount: total };
}

export function newHyosungReceiptId(rowId: string, now: Date): string {
  const kstDate = formatYyyymmdd(new Date(now.getTime() + KST_OFFSET_MS));

  return `${kstDate}${rowId.replace(/-/g, '').slice(0, 12)}`;
}

export function receiptTypeFromNumber(n: string): '소득공제' | '지출증빙' {
  return /^\d{10}$/.test(n) ? '지출증빙' : '소득공제';
}
