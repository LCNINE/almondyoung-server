import { arrivalItems, type ParcelCounts } from './parcel';
import type { ReturnItem, ReturnView } from './types';

export type Mark = 'good' | 'rejected' | 'held';

type Marks = ReadonlyMap<string, { rejected: number; held: number }>;

type HistoryEntry =
  | { kind: 'scan'; itemId: string }
  | { kind: 'mark'; itemId: string; from: Mark; to: Mark };

/** 반품 한 화면의 초안. counts 는 이번에 새로 센 수, 찍은 수 = 이미 도착 + counts */
export interface Tally {
  counts: ParcelCounts;
  marks: Marks;
  history: readonly HistoryEntry[];
  current: string | null;
}

export interface TallyRow {
  item: ReturnItem;
  counted: number;
  expected: number;
  good: number;
  rejected: number;
  held: number;
}

function allItems(view: ReturnView): ReturnItem[] {
  return view.lines.flatMap((l) => l.items);
}

function isClosed(view: ReturnView): boolean {
  return view.csResolution?.missing != null;
}

function countedOf(item: ReturnItem, t: Tally): number {
  return item.arrivedQty + (t.counts.get(item.id) ?? 0);
}

function markOf(t: Tally, itemId: string) {
  return t.marks.get(itemId) ?? { rejected: 0, held: 0 };
}

function amountOf(item: ReturnItem, t: Tally, mark: Mark): number {
  const m = markOf(t, item.id);

  return mark === 'good' ? countedOf(item, t) - m.rejected - m.held : m[mark];
}

function withCount(counts: ParcelCounts, itemId: string, qty: number) {
  const next = new Map(counts);
  if (qty > 0) next.set(itemId, qty);
  else next.delete(itemId);

  return next;
}

function moveMark(marks: Marks, itemId: string, from: Mark, to: Mark): Marks {
  const cur = marks.get(itemId) ?? { rejected: 0, held: 0 };
  const next = { ...cur };
  if (from !== 'good') next[from] -= 1;
  if (to !== 'good') next[to] += 1;

  const map = new Map(marks);
  map.set(itemId, next);

  return map;
}

export function startTally(view: ReturnView, firstScan?: string): Tally {
  const empty: Tally = {
    counts: new Map(),
    marks: new Map(),
    history: [],
    current: null,
  };
  if (firstScan === undefined) return empty;

  const result = scanTally(view, empty, firstScan);

  return result.kind === 'unknown' ? empty : result.tally;
}

/** 남은 수가 있는 항목이면 새로 하나 센다. 남은 수가 없거나 미도착으로 닫혔으면 고르기만 한다 */
export function scanTally(
  view: ReturnView,
  t: Tally,
  code: string
):
  | { kind: 'counted'; tally: Tally }
  | { kind: 'selected'; tally: Tally }
  | { kind: 'unknown' } {
  const matches = allItems(view).filter((i) => i.barcodes.includes(code));
  if (matches.length === 0) return { kind: 'unknown' };

  const target = isClosed(view)
    ? undefined
    : matches.find((i) => i.expectedQty - countedOf(i, t) > 0);
  if (!target)
    return { kind: 'selected', tally: { ...t, current: matches[0].id } };

  return {
    kind: 'counted',
    tally: {
      ...t,
      counts: withCount(t.counts, target.id, (t.counts.get(target.id) ?? 0) + 1),
      history: [...t.history, { kind: 'scan', itemId: target.id }],
      current: target.id,
    },
  };
}

export function selectItem(t: Tally, itemId: string): Tally {
  return { ...t, current: itemId };
}

/** 방금 찍은(고른) 상품 한 개를 from 에서 to 로. 옮길 것이 없으면 null */
export function markCurrent(
  view: ReturnView,
  t: Tally,
  from: Mark,
  to: Mark
): Tally | null {
  const target = allItems(view).find((i) => i.id === t.current);
  if (!target || from === to || amountOf(target, t, from) <= 0) return null;

  return {
    ...t,
    marks: moveMark(t.marks, target.id, from, to),
    history: [...t.history, { kind: 'mark', itemId: target.id, from, to }],
  };
}

/** 마지막 기록 하나를 되돌린다. 찍기를 빼서 찍은 수가 불량 + 보류보다 적어지면 그 항목의 표시도 줄인다 */
export function undoLast(view: ReturnView, t: Tally): Tally | null {
  const last = t.history[t.history.length - 1];
  if (!last) return null;

  let history = t.history.slice(0, -1);
  if (last.kind === 'mark') {
    return {
      ...t,
      marks: moveMark(t.marks, last.itemId, last.to, last.from),
      history,
      current: last.itemId,
    };
  }

  const target = allItems(view).find((i) => i.id === last.itemId);
  if (!target) return null;

  let next: Tally = {
    ...t,
    counts: withCount(t.counts, last.itemId, (t.counts.get(last.itemId) ?? 0) - 1),
    history,
    current: last.itemId,
  };

  while (amountOf(target, next, 'good') < 0) {
    const kind: Mark = markOf(next, last.itemId).held > 0 ? 'held' : 'rejected';
    const index = history.findLastIndex(
      (h) => h.kind === 'mark' && h.itemId === last.itemId && h.to === kind
    );
    history = history.filter((_, n) => n !== index);
    next = {
      ...next,
      marks: moveMark(next.marks, last.itemId, kind, 'good'),
      history,
    };
  }

  return next;
}

/** 숫자로 친 값은 줄의 찍은 수 누계다. 이미 도착·불량 + 보류보다 적게, 기대(닫혔으면 이미 도착)보다 많이 칠 수 없다 */
export function setTypedCount(
  view: ReturnView,
  t: Tally,
  itemId: string,
  total: number
): { kind: 'ok'; tally: Tally } | { kind: 'over' } {
  const target = allItems(view).find((i) => i.id === itemId);
  if (!target) return { kind: 'over' };

  const m = markOf(t, itemId);
  const min = Math.max(target.arrivedQty, m.rejected + m.held);
  const max = isClosed(view) ? target.arrivedQty : target.expectedQty;
  if (!Number.isInteger(total) || total < min || total > max)
    return { kind: 'over' };

  return {
    kind: 'ok',
    tally: {
      ...t,
      counts: withCount(t.counts, itemId, total - target.arrivedQty),
      history: t.history.filter(
        (h) => !(h.kind === 'scan' && h.itemId === itemId)
      ),
      current: itemId,
    },
  };
}

export function tallyRows(view: ReturnView, t: Tally): TallyRow[] {
  return allItems(view).map((item) => {
    const m = markOf(t, item.id);

    return {
      item,
      counted: countedOf(item, t),
      expected: item.expectedQty,
      good: amountOf(item, t, 'good'),
      rejected: m.rejected,
      held: m.held,
    };
  });
}

export function tallyTotals(view: ReturnView, t: Tally) {
  const sum = { counted: 0, expected: 0, good: 0, rejected: 0, held: 0 };
  for (const r of tallyRows(view, t)) {
    sum.counted += r.counted;
    sum.expected += r.expected;
    sum.good += r.good;
    sum.rejected += r.rejected;
    sum.held += r.held;
  }

  return sum;
}

export function isComplete(view: ReturnView, t: Tally): boolean {
  if (isClosed(view)) return true;

  return allItems(view).every((i) => countedOf(i, t) === i.expectedQty);
}

export function arrivalBody(t: Tally) {
  return arrivalItems(t.counts);
}

/** 서버는 모든 항목 한 번씩, 합 = 도착을 요구한다 */
export function inspectionBody(view: ReturnView, t: Tally) {
  return allItems(view).map((item) => {
    const m = markOf(t, item.id);

    return {
      customerReturnItemId: item.id,
      accepted: amountOf(item, t, 'good'),
      rejected: m.rejected,
      held: m.held,
    };
  });
}

/** 도착 응답 뷰의 이미 도착에 들어갔으니 새로 센 수와 그 찍기 기록을 비운다. 표시는 남긴다 */
export function afterArrival(t: Tally): Tally {
  return {
    ...t,
    counts: new Map(),
    history: t.history.filter((h) => h.kind === 'mark'),
  };
}
