import type {
  LedgerResult,
  LedgerZoom,
} from '@/lib/api/domains/analytics/ledger';

export interface LedgerPeriod {
  /** 기간 시작일 — 서버가 준 칸·추이의 기간과 같은 글자 */
  key: string;
  year: number;
  label: string;
  /** 축에서 그 해의 첫 칸 — 머리줄이 여기에 해를 적는다 */
  startsYear: boolean;
}

/** 해 이름 둘이 겹치지 않으려면 떨어져야 하는 칸 수. */
const MIN_TICK_GAP = 4;

const MONTHS: Record<LedgerZoom, number> = { y: 12, q: 3, m: 1 };

/** 날짜가 든 기간의 시작 달을 0년 1월부터 센 달 수로. */
function startMonth(date: string, zoom: LedgerZoom): number {
  const months = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
  return months - (months % MONTHS[zoom]);
}

function labelOf(year: number, month: number, zoom: LedgerZoom): string {
  if (zoom === 'y') return String(year);
  if (zoom === 'q') return `Q${month / 3 + 1}`;
  return String(month + 1);
}

/** `first` 가 든 기간부터 `last` 가 든 기간까지 빠짐없이 — 값이 없는 기간도 축에 있다. */
export function periodsBetween(
  first: string,
  last: string,
  zoom: LedgerZoom
): LedgerPeriod[] {
  const periods: LedgerPeriod[] = [];
  const end = startMonth(last, zoom);
  for (let at = startMonth(first, zoom); at <= end; at += MONTHS[zoom]) {
    const year = Math.floor(at / 12);
    const month = at % 12;
    periods.push({
      key: `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-01`,
      year,
      label: labelOf(year, month, zoom),
      startsYear: periods.at(-1)?.year !== year,
    });
  }
  return periods;
}

/** 격자·추이의 축 범위: 가장 이른 기간부터 오늘까지. 그릴 것이 없으면 null. */
export function gridRange(
  result: Pick<LedgerResult, 'trend' | 'cells' | 'today'>
): { first: string; last: string } | null {
  let first: string | null = null;
  const see = (period: string) => {
    if (first === null || period < first) first = period;
  };
  for (const [period] of result.trend) see(period);
  for (const [, period] of result.cells) see(period);
  return first === null ? null : { first, last: result.today };
}

/** 기간 시작일을 사람이 읽는 이름으로: 2026년 3월 · 2026년 4분기 · 2026년 */
export function periodTitle(key: string, zoom: LedgerZoom): string {
  const year = `${Number(key.slice(0, 4))}년`;
  const month = Number(key.slice(5, 7));
  if (zoom === 'y') return year;
  if (zoom === 'q') return `${year} ${(month - 1) / 3 + 1}분기`;
  return `${year} ${month}월`;
}

/** 추이 축의 눈금(기간 시작일) — 해가 시작하는 칸. 첫 칸이 다음 해에 바짝 붙어 글자가 겹치면 첫 칸은 뺀다. */
export function yearTicks(periods: readonly LedgerPeriod[]): string[] {
  const starts = periods.flatMap((period, i) => (period.startsYear ? [i] : []));
  const crowded =
    periods[0] !== undefined &&
    !periods[0].key.endsWith('-01-01') &&
    starts.length > 1 &&
    starts[1] < MIN_TICK_GAP;
  return (crowded ? starts.slice(1) : starts).map((i) => periods[i].key);
}
