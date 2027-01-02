import type { InspectionReason, ShortReason } from './inspectionState';
import type { ExpectedArrivalLine } from './types';

export type PoTally = {
  counts: Readonly<Record<string, number>>;
  reasons: Readonly<Record<string, ShortReason>>;
  history: readonly string[];
  current: string | null;
};

export const MAX_COUNT = 999_999;

export function emptyTally(): PoTally {
  return { counts: {}, reasons: {}, history: [], current: null };
}

export function scanSku(
  lines: readonly ExpectedArrivalLine[],
  t: PoTally,
  skuId: string
): { tally: PoTally; outcome: 'counted' | 'not-in-order' | 'full' } {
  if (!lines.some((line) => line.skuId === skuId))
    return { tally: t, outcome: 'not-in-order' };

  const next = (t.counts[skuId] ?? 0) + 1;
  if (next > MAX_COUNT) return { tally: t, outcome: 'full' };

  return {
    tally: {
      ...t,
      counts: { ...t.counts, [skuId]: next },
      history: [...t.history, skuId],
      current: skuId,
    },
    outcome: 'counted',
  };
}

export function setCount(
  lines: readonly ExpectedArrivalLine[],
  t: PoTally,
  skuId: string,
  total: number
): PoTally {
  if (!lines.some((line) => line.skuId === skuId)) return t;

  return {
    ...t,
    counts: {
      ...t.counts,
      [skuId]: Math.max(0, Math.min(MAX_COUNT, Math.trunc(total))),
    },
    history: t.history.filter((id) => id !== skuId),
    current: skuId,
  };
}

export function undoLast(t: PoTally): PoTally {
  const skuId = t.history[t.history.length - 1];
  if (skuId === undefined) return t;

  return {
    ...t,
    counts: { ...t.counts, [skuId]: Math.max(0, (t.counts[skuId] ?? 0) - 1) },
    history: t.history.slice(0, -1),
    current: skuId,
  };
}

export function setReason(
  t: PoTally,
  skuId: string,
  reason: ShortReason
): PoTally {
  return { ...t, reasons: { ...t.reasons, [skuId]: reason } };
}

function rowState(
  received: number,
  expected: number
): 'open' | 'done' | 'over' {
  if (received === expected) return 'done';

  return received > expected ? 'over' : 'open';
}

export function poRows(lines: readonly ExpectedArrivalLine[], t: PoTally) {
  return lines.map((line) => {
    const received = t.counts[line.skuId] ?? 0;
    const expected = line.outstandingQty;

    return {
      line,
      received,
      expected,
      state: rowState(received, expected),
      reason: received < expected ? (t.reasons[line.skuId] ?? null) : null,
    };
  });
}

export function poTotals(lines: readonly ExpectedArrivalLine[], t: PoTally) {
  const rows = poRows(lines, t);

  return {
    received: rows.reduce((sum, row) => sum + row.received, 0),
    expected: rows.reduce((sum, row) => sum + row.expected, 0),
    complete: rows.length > 0 && rows.every((row) => row.state === 'done'),
    shortKinds: rows.filter((row) => row.received < row.expected).length,
  };
}

export function inspectionLines(
  lines: readonly ExpectedArrivalLine[],
  t: PoTally
): Array<{ skuId: string; countedQty: number; reason?: InspectionReason }> {
  return poRows(lines, t).map((row) => {
    const base = { skuId: row.line.skuId, countedQty: row.received };
    if (row.state === 'done') return base;

    if (row.state === 'over') return { ...base, reason: 'extra' };

    return { ...base, reason: row.reason ?? 'not_arrived' };
  });
}
