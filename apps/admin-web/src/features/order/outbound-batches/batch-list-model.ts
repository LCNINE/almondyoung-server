import type {
  OutboundBatchStatus,
  OutboundBatchV2ListItem,
} from '@/lib/types/dto/fulfillment';
import { PREPARATION_PERIODS } from '@/features/order/outbound-preparation/preparation-search';

export type BatchTab = 'open' | 'completed' | 'canceled' | 'all';

export const BATCH_TABS: { key: BatchTab; label: string }[] = [
  { key: 'open', label: '진행 중' },
  { key: 'completed', label: '완료' },
  { key: 'canceled', label: '취소' },
  { key: 'all', label: '전체' },
];

export function batchTabOf(
  status: OutboundBatchStatus
): Exclude<BatchTab, 'all'> {
  if (status === 'completed' || status === 'canceled') return status;

  return 'open';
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
