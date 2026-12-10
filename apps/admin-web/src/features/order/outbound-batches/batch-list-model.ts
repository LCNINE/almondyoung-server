import type {
  OutboundBatchStatus,
  OutboundBatchV2ListItem,
} from '@/lib/types/dto/fulfillment';
import { PREPARATION_PERIODS } from '@/features/order/outbound-preparation/preparation-search';

export type BatchTab = 'waiting' | 'open' | 'completed' | 'canceled' | 'all';

export const BATCH_TABS: { key: BatchTab; label: string }[] = [
  { key: 'waiting', label: '시작 전' },
  { key: 'open', label: '진행 중' },
  { key: 'completed', label: '완료' },
  { key: 'canceled', label: '취소' },
  { key: 'all', label: '전체' },
];

export function batchTabOf(
  status: OutboundBatchStatus
): Exclude<BatchTab, 'all'> {
  if (status === 'completed' || status === 'canceled') return status;

  if (status === 'created') return 'waiting';

  return 'open';
}

export const BATCH_STATUS_LABELS: Record<OutboundBatchStatus, string> = {
  created: '시작 전',
  picking: '진행 중',
  completed: '완료',
  canceled: '취소',
};

export function isEmptyBatch(item: OutboundBatchV2ListItem): boolean {
  return item.status === 'created' && item.totalBoxes === 0;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dayStart(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 진행 중인데 만든 날이 오늘이 아니면 며칠째인지. 마지막 작업 시각이 응답에 없어 만든 날로 센다 */
export function stalledDays(
  item: OutboundBatchV2ListItem,
  now: Date = new Date()
): number | null {
  if (item.status !== 'picking') return null;

  const days = Math.round(
    (dayStart(now) - dayStart(new Date(item.createdAt))) / DAY_MS
  );

  return days >= 1 ? days : null;
}

export interface BatchProgress {
  done: number;
  total: number;
  picking: number;
  packing: number;
  out: number;
  percent: number;
}

export function batchProgress(item: OutboundBatchV2ListItem): BatchProgress {
  const counts = item.statusCounts ?? {};
  const count = (...statuses: string[]) =>
    statuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0);
  const total = item.totalBoxes ?? 0;
  const done = count('completed');

  return {
    done,
    total,
    picking: count('picking', 'short_pick_recovery'),
    packing: count('ready_to_pack', 'packing'),
    out: count('excluded', 'withdrawing'),
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
  };
}

export const BATCH_PERIODS = PREPARATION_PERIODS.filter(
  (period) => period.key !== 'custom'
);

export function periodRange(
  from: string,
  to: string
): { createdFrom: string; createdTo: string } {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);

  return {
    createdFrom: new Date(fromYear, fromMonth - 1, fromDay).toISOString(),
    createdTo: new Date(toYear, toMonth - 1, toDay + 1).toISOString(),
  };
}
