import type {
  BatchLabelState,
  BatchWorkItem,
} from '../../domains/outbound/waybillLabel';
import type { PutawayPendingItem } from '../../domains/inbound/types';
import type { ReceivingItem } from '../../domains/customer-returns/types';

export interface BatchRow {
  id: string;
  done: number;
  total: number;
  status: '검수 대기' | '검수 중' | '출고 완료';
}

export function batchRowOf(
  id: string,
  items: readonly BatchWorkItem[]
): BatchRow {
  const live = items.filter((item) => item.status !== 'excluded');
  const done = live.filter((item) => item.status === 'completed').length;
  const status =
    done === live.length ? '출고 완료' : done === 0 ? '검수 대기' : '검수 중';

  return { id, done, total: live.length, status };
}

export function outboundTotals(rows: readonly BatchRow[]) {
  const shipped = rows.reduce((sum, row) => sum + row.done, 0);
  const planned = rows.reduce((sum, row) => sum + row.total, 0);

  return {
    shipped,
    planned,
    pct: planned === 0 ? 0 : Math.round((shipped / planned) * 100),
  };
}

export function cancelWaitCount(states: readonly BatchLabelState[]): number {
  return states.filter((state) => state.cancelPending === true).length;
}

export function putawayTotals(items: readonly PutawayPendingItem[]) {
  return {
    qty: items.reduce((sum, item) => sum + item.pendingQty, 0),
    kinds: new Set(items.map((item) => item.skuId)).size,
  };
}

export function returnTotals(items: readonly ReceivingItem[]) {
  const ready = items.filter((item) => item.stage === 'ready').length;

  return { arrive: items.length - ready, inspect: ready };
}
