import type {
  StockEventNoteStatus,
  StockEventSearchBy,
  StockEventsQuery,
  StockEventType,
} from '@/lib/types/dto/inventory';
import { kstToday, rangeError } from './event-row';

const DAY_MS = 24 * 60 * 60 * 1000;

/** back 은 오늘에서 며칠 전부터 며칠 전까지인지. 날짜를 정하지 않는 것은 null */
export const PERIODS = [
  { kind: 'none', label: '미지정', back: null },
  { kind: 'yesterday', label: '어제', back: [1, 1] },
  { kind: 'today', label: '오늘', back: [0, 0] },
  { kind: 'week', label: '일주일', back: [6, 0] },
  { kind: 'month', label: '한달', back: [29, 0] },
  { kind: 'custom', label: '임의기간 (최대3개월)', back: null },
] as const;

export type PeriodKind = (typeof PERIODS)[number]['kind'];
export type Period = { kind: PeriodKind; from: string; to: string };

export type EventDraft = {
  searchBy: StockEventSearchBy;
  search: string;
  occurred: Period;
  recorded: Period;
  warehouseId: string;
  supplierId: string;
  actorId: string;
  type: StockEventType | '';
  noteStatus: StockEventNoteStatus | '';
};

export type EventTerms = Omit<StockEventsQuery, 'page' | 'limit'>;

const daysBefore = (today: string, days: number) =>
  new Date(Date.parse(today) - days * DAY_MS).toISOString().slice(0, 10);

export function pickPeriod(
  period: Period,
  kind: PeriodKind,
  today = kstToday()
): Period {
  const back = PERIODS.find((item) => item.kind === kind)?.back;

  if (!back) return { ...period, kind };

  return {
    kind,
    from: daysBefore(today, back[0]),
    to: daysBefore(today, back[1]),
  };
}

export function newDraft(warehouseId: string, today = kstToday()): EventDraft {
  const day: Period = { kind: 'today', from: today, to: today };

  return {
    searchBy: 'all',
    search: '',
    occurred: day,
    recorded: { ...pickPeriod(day, 'week', today), kind: 'none' },
    warehouseId,
    supplierId: '',
    actorId: '',
    type: '',
    noteStatus: '',
  };
}

/** 화면을 켜 둔 채 날이 바뀌었을 수 있어 검색할 때 날짜를 다시 센다 */
export const freshDraft = (
  draft: EventDraft,
  today = kstToday()
): EventDraft => ({
  ...draft,
  occurred: pickPeriod(draft.occurred, draft.occurred.kind, today),
  recorded: pickPeriod(draft.recorded, draft.recorded.kind, today),
});

export function draftError({ occurred, recorded }: EventDraft): string {
  const chosen = [occurred, recorded].filter(({ kind }) => kind !== 'none');

  if (chosen.length === 0) return '입출고일이나 입력일시 중 하나는 골라 주세요';

  return chosen.map(({ from, to }) => rangeError(from, to)).find(Boolean) ?? '';
}

export function toTerms(draft: EventDraft): EventTerms {
  const { occurred, recorded } = draft;
  const search = draft.search.trim();

  return {
    ...(occurred.kind !== 'none' && { from: occurred.from, to: occurred.to }),
    ...(recorded.kind !== 'none' && {
      recordedFrom: recorded.from,
      recordedTo: recorded.to,
    }),
    ...(search && { search }),
    ...(search && draft.searchBy !== 'all' && { searchBy: draft.searchBy }),
    ...(draft.warehouseId && { warehouseId: draft.warehouseId }),
    ...(draft.supplierId && { supplierId: draft.supplierId }),
    ...(draft.actorId && { actorId: draft.actorId }),
    ...(draft.type && { type: draft.type }),
    ...(draft.noteStatus && { noteStatus: draft.noteStatus }),
  };
}

export const OFFLINE_NOTICE =
  '인터넷 연결을 확인해 주세요. 연결되면 이어서 불러와요';
