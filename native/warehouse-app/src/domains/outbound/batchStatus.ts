import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import type { OutboundBatchSummary } from './types';
import {
  fetchBatchWorkItems,
  type BatchLabelState,
  type BatchWorkItem,
} from './waybillLabel';

/** GET /outbound-batches/:id/work-items — 스테이션 상태바의 배치 진행·F2 건수. 출고 뒤 무효화된다(mutations.ts) */
export function useBatchWorkItems(batchId: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['batch-work-items', batchId],
    enabled: batchId !== null,
    refetchInterval: 10_000,
    queryFn: () => fetchBatchWorkItems(api, batchId ?? ''),
  });
}

/** «B-1002 13/40»(스펙 §5.5) — 출고된 박스 / 빠진 박스를 뺀 전체 */
export function batchProgressOf(
  batchNumber: string,
  items: readonly BatchWorkItem[]
): { code: string; done: number; total: number } {
  const live = items.filter((item) => item.status !== 'excluded');
  return {
    code: batchNumber,
    done: live.filter((item) => item.status === 'completed').length,
    total: live.length,
  };
}

/** 관리자 화면이 붙인 배치 이름. 이름 없이 만든 배치는 코드에서 나온 «Batch …» 라 코드만 보인다 */
export function batchNameOf(
  batch: Pick<OutboundBatchSummary, 'batchNumber' | 'name'>
): string | null {
  const name = batch.name?.trim() ?? '';
  if (!name || name === `Batch ${batch.batchNumber.replace(/^OB-/, '')}`)
    return null;
  return name;
}

export interface BoxCounts {
  done: number;
  working: number;
  waiting: number;
  withdrawing: number;
}

/** 작업 중으로 세는 작업 항목 상태 — 결품 처리 중(short_pick_recovery)도 손이 닿은 박스다 */
const WORKING_STATUSES: ReadonlySet<string> = new Set([
  'picking',
  'ready_to_pack',
  'packing',
  'short_pick_recovery',
]);

/** 배치 현황의 «완료 · 검수 중 · 대기 · 빠지는 중»(목업 ⑤). 빠진 박스(excluded)는 세지 않는다 */
export function boxCountsOf(items: readonly BatchWorkItem[]): BoxCounts {
  const counts: BoxCounts = { done: 0, working: 0, waiting: 0, withdrawing: 0 };
  for (const item of items) {
    if (item.status === 'completed') counts.done += 1;
    else if (item.status === 'withdrawing') counts.withdrawing += 1;
    else if (item.status === 'queued') counts.waiting += 1;
    else if (WORKING_STATUSES.has(item.status)) counts.working += 1;
  }
  return counts;
}

/** 진행 중(picking) 먼저, 시작 전(created) 다음. 두 조회 사이에 상태가 바뀐 배치는 한 번만(OutboundQueueScreen 과 같은 규칙) */
export function mergeBatches(
  picking: readonly OutboundBatchSummary[] | undefined,
  created: readonly OutboundBatchSummary[] | undefined
): OutboundBatchSummary[] {
  const seen = new Set<string>();
  return [...(picking ?? []), ...(created ?? [])].filter((batch) => {
    if (seen.has(batch.id)) return false;
    seen.add(batch.id);
    return true;
  });
}

type BatchSize = Pick<OutboundBatchSummary, 'totalItems' | 'totalBoxes'>;

/** 상자가 있는가 — 옛 core 는 상자 수가 없어 줄 수로 본다(둘 다 빠진 상자는 세지 않는다) */
const hasBoxes = (batch: BatchSize) =>
  (batch.totalBoxes ?? batch.totalItems) > 0;

/** 시작하지 않았고 상자가 있는 배치 — 현장이 이어서 시작해야 하는 일이다 */
export function isNewBatch(
  batch: Pick<OutboundBatchSummary, 'startedAt'> & BatchSize
): boolean {
  return batch.startedAt === null && hasBoxes(batch);
}

export interface ArrangedBatches {
  /** 새 배치(최근 것 먼저) → 진행 중 → 시작했지만 아직 손대지 않은 배치 */
  active: OutboundBatchSummary[];
  /** 상자가 하나도 없는 시작 전 배치 — 기본 목록에서 내려 접어 둔다 */
  empty: OutboundBatchSummary[];
}

/** 배치 현황 목록 순서. 서버는 상태마다 만든 시각 역순으로 준다 */
export function arrangeBatches(
  picking: readonly OutboundBatchSummary[] | undefined,
  created: readonly OutboundBatchSummary[] | undefined
): ArrangedBatches {
  const all = mergeBatches(picking, created);
  const empty = all.filter(
    (batch) => batch.startedAt === null && !hasBoxes(batch)
  );
  const rest = all.filter((batch) => !empty.includes(batch));
  return {
    active: [
      ...rest.filter(isNewBatch),
      ...rest.filter((batch) => !isNewBatch(batch)),
    ],
    empty,
  };
}

/** 상단 알림의 «시작 전 배치 N개 · M상자». 옛 core 면 상자 수를 모른다(null) */
export function newBatchSummary(
  created: readonly OutboundBatchSummary[] | undefined
): {
  batches: number;
  boxes: number | null;
} {
  const fresh = (created ?? []).filter(isNewBatch);
  const boxes = fresh.every((batch) => batch.totalBoxes !== undefined)
    ? fresh.reduce((sum, batch) => sum + (batch.totalBoxes ?? 0), 0)
    : null;
  return { batches: fresh.length, boxes };
}

export interface BoxRow {
  shipmentId: string;
  trackingNo: string;
  recipient: string;
  orderNos: string[];
  carrier: string | null;
  skuKinds: number | null;
  status: string;
  /** alert = 송장 손볼 것, warn = 빠지는 중·결품 처리, work = 검수 중, idle = 대기 */
  tone: 'alert' | 'warn' | 'work' | 'idle' | 'off';
  action: 'open' | 'print' | null;
}

const IN_WORK_STATUSES: ReadonlySet<string> = new Set([
  'picking',
  'ready_to_pack',
  'packing',
]);

/**
 * 배치 현황 박스 한 줄(스펙 §8 F2, 목업 ⑤). 송장번호 칸이 없으면(옛 core) null, 송장이 없으면 «송장 필요».
 * 취소 대기 박스는 송장이 없어도 그린다 — 빼기 전까지 취소가 끝나지 않는데 목록에서 안 보이면 «대기» 숫자만 남는다
 */
export function boxRowOf(state: BatchLabelState): BoxRow | null {
  const base = {
    shipmentId: state.shipmentId,
    trackingNo: state.trackingNo ?? '',
    recipient: state.recipientMasked ?? '',
    orderNos: state.orderNos ?? [],
    carrier: state.carrier ?? null,
    skuKinds: state.skuKinds ?? null,
  };

  if (state.cancelPending)
    return { ...base, status: '취소 대기', tone: 'alert', action: null };

  if (state.trackingNo === undefined) return null;
  // 송장을 무효로 한 상자는 배치 시작을 막는다 — 목록에서 사라지면 요약 숫자와 어긋나 어느 상자인지 모른다
  if (!state.trackingNo)
    return { ...base, status: '송장 필요', tone: 'alert', action: null };

  if (state.state === 'not_started')
    return { ...base, status: '시작 전', tone: 'off', action: null };
  if (state.state === 'withdrawing' || state.workItemStatus === 'withdrawing')
    return { ...base, status: '빠지는 중', tone: 'warn', action: 'open' };
  if (state.state === 'never_printed')
    return { ...base, status: '미출력', tone: 'alert', action: 'print' };
  if (state.state === 'reprint_required')
    return { ...base, status: '재출력', tone: 'alert', action: 'print' };
  if (state.state === 'unavailable')
    return { ...base, status: '송장 확인', tone: 'alert', action: null };
  if (state.workItemStatus === 'short_pick_recovery')
    return { ...base, status: '결품 처리 중', tone: 'warn', action: 'open' };
  if (state.workItemStatus && IN_WORK_STATUSES.has(state.workItemStatus))
    return { ...base, status: '검수 중', tone: 'work', action: 'open' };

  return { ...base, status: '검수 대기', tone: 'idle', action: 'open' };
}

export function withRefillPending(
  rows: readonly BoxRow[],
  pending: ReadonlySet<string>
): BoxRow[] {
  return rows.map((row) =>
    pending.has(row.shipmentId) && (row.tone === 'work' || row.tone === 'idle')
      ? { ...row, status: '보충 대기', tone: 'warn' }
      : row
  );
}

export function refillCountOf(
  items: readonly BatchWorkItem[],
  pending: ReadonlySet<string>
): number {
  return items.filter(
    (item) =>
      item.status !== 'completed' &&
      item.status !== 'excluded' &&
      pending.has(item.shipmentId)
  ).length;
}

export function attentionCountOf(rows: readonly BoxRow[]): number {
  return rows.filter((row) => row.tone === 'alert').length;
}

const seoulDay = (date: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(date);

export function seoulDayStart(now: Date): string {
  return new Date(`${seoulDay(now)}T00:00:00+09:00`).toISOString();
}

export function todayBatchCount(
  batches: readonly Pick<OutboundBatchSummary, 'createdAt' | 'status'>[],
  now: Date
): number | null {
  if (
    batches.length > 0 &&
    batches.every((batch) => batch.createdAt === undefined)
  )
    return null;

  const today = seoulDay(now);

  return batches.filter(
    (batch) =>
      batch.status !== 'canceled' &&
      batch.createdAt !== undefined &&
      seoulDay(new Date(batch.createdAt)) === today
  ).length;
}

/** 배치에서 빼야 끝나는 취소가 있는가 — 배치 현황이 빼기 안내를 띄운다 */
export function hasCancelPending(states: readonly BatchLabelState[]): boolean {
  return states.some((state) => state.cancelPending === true);
}

const TONE_ORDER: Record<BoxRow['tone'], number> = {
  alert: 0,
  warn: 1,
  work: 2,
  idle: 3,
  off: 4,
};

/** 손이 가야 하는 박스가 위로 — 같은 무리 안에서는 송장번호 순 */
export function sortBoxRows(rows: readonly BoxRow[]): BoxRow[] {
  return [...rows].sort(
    (a, b) =>
      TONE_ORDER[a.tone] - TONE_ORDER[b.tone] ||
      (a.trackingNo < b.trackingNo ? -1 : a.trackingNo > b.trackingNo ? 1 : 0)
  );
}
