import { formatYyyymmdd } from '../../cms/cms-date.util';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const CANCEL_MARKER = 'hyosungCancel';
export const RECONCILE_MARKER = 'hyosungReconcile';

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
  return `${kstYmd(now)}${rowId.replace(/-/g, '').slice(0, 12)}`;
}

export function receiptTypeFromNumber(n: string): '소득공제' | '지출증빙' {
  return /^\d{10}$/.test(n) ? '지출증빙' : '소득공제';
}

export type CancelMarker = { requestedAt: string; since: string };

// since 는 처음 표식을 찍은 시각이다 — 이어받을 때마다 새로 찍는 requestedAt 과 달리 그대로 간다
export function cancelMarkerOf(payload: Record<string, unknown> | null): CancelMarker | null {
  const marker = payload?.[CANCEL_MARKER];
  if (typeof marker !== 'object' || marker === null || !('requestedAt' in marker)) return null;
  if (typeof marker.requestedAt !== 'string') return null;

  const since = 'since' in marker && typeof marker.since === 'string' ? marker.since : marker.requestedAt;

  return { requestedAt: marker.requestedAt, since };
}

export function kstYmd(at: Date): string {
  return formatYyyymmdd(new Date(at.getTime() + KST_OFFSET_MS));
}

// 오늘을 포함한 KST 14일
export function auditWindow(now: Date): { fromYmd: string; toYmd: string } {
  return { fromYmd: kstYmd(new Date(now.getTime() - 13 * DAY_MS)), toYmd: kstYmd(now) };
}
