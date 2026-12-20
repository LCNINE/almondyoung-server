'use client';

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { SERIES_COLORS } from '@/features/statistics/shared';
import {
  ledgerApi,
  type LedgerGroup,
  type LedgerResult,
  type LedgerSpecView,
  type LedgerZoom,
} from '@/lib/api/domains/analytics/ledger';
import { downloadCsv } from '@/lib/csv/build-csv';
import type { LedgerRun } from '@/lib/services/analytics/ledger';
import { cn } from '@/lib/utils/ui';
import { formatScalar, won } from '../lib/format';
import { heatScale, type HeatLevel } from '../lib/heat';
import { ledgerListCsv, ledgerListFileName } from '../lib/ledger-csv';
import { gridRange, periodsBetween } from '../lib/periods';
import { screenMessage } from '../lib/screen-state';
import { CellDetails, type CellTarget } from './cell-details';

const ZOOMS: { value: LedgerZoom; label: string }[] = [
  { value: 'y', label: '연' },
  { value: 'q', label: '분기' },
  { value: 'm', label: '월' },
];

const KEY_WIDTH = 150;
const VALUE_WIDTH = 110;
const PERIOD_WIDTH: Record<LedgerZoom, number> = { y: 84, q: 68, m: 22 };
const HOVER_DELAY_MS = 150;

/** 시리즈 1번 색의 농도 7단계 — 통계 탭의 코호트 표와 같은 방식. */
const HEAT_ALPHA: Record<HeatLevel, string> = {
  0: '26',
  1: '47',
  2: '66',
  3: '87',
  4: 'ab',
  5: 'd1',
  6: 'ff',
};

function cellKey(customer: string, period: string): string {
  return `${period}|${customer}`;
}

function isGroup(entry: LedgerResult['answer'][number]): entry is LedgerGroup {
  return typeof entry === 'object' && entry !== null;
}

/** 줄 300 × 칸 수십이라, 칸에 마우스가 오갈 때 다시 그리지 않게 따로 둔다. */
const GridTable = memo(function GridTable({
  result,
  zoom,
}: {
  result: LedgerResult;
  zoom: LedgerZoom;
}) {
  const { periods, amounts, levelOf } = useMemo(() => {
    const range = gridRange(result);
    return {
      periods: range ? periodsBetween(range.first, range.last, zoom) : [],
      amounts: new Map(
        result.cells.map(([key, period, amount]) => [
          cellKey(key, period),
          amount,
        ])
      ),
      levelOf: heatScale(result.cells.map(([, , amount]) => amount)),
    };
  }, [result, zoom]);

  const years = useMemo(() => {
    const spans: { year: number; count: number }[] = [];
    for (const period of periods) {
      const current = spans.at(-1);
      if (current?.year === period.year) current.count += 1;
      else spans.push({ year: period.year, count: 1 });
    }
    return spans;
  }, [periods]);

  const width = PERIOD_WIDTH[zoom];
  const frozen = KEY_WIDTH + VALUE_WIDTH * result.columns.length;
  // 가로로 밀어도 고객 키와 값 칸은 남는다.
  const stick = 'sticky bg-white';
  const lastFrozen = 'border-r border-gray-300';
  const headRows = zoom === 'y' ? 1 : 2;

  return (
    <table
      className="border-separate border-spacing-0 text-sm"
      style={{ tableLayout: 'fixed', width: frozen + width * periods.length }}
    >
      <colgroup>
        <col style={{ width: KEY_WIDTH }} />
        {result.columns.map((column) => (
          <col key={column.name} style={{ width: VALUE_WIDTH }} />
        ))}
        {periods.map((period) => (
          <col key={period.key} style={{ width }} />
        ))}
      </colgroup>
      <thead className="sticky top-0 z-20 bg-white text-gray-500">
        <tr>
          <th
            rowSpan={headRows}
            className={cn(
              stick,
              'left-0 z-10 border-b border-gray-200 px-2 py-1 text-left align-bottom font-medium',
              result.columns.length === 0 && lastFrozen
            )}
          >
            고객
          </th>
          {result.columns.map((column, i) => (
            <th
              key={column.name}
              rowSpan={headRows}
              style={{ left: KEY_WIDTH + VALUE_WIDTH * i }}
              className={cn(
                stick,
                'z-10 border-b border-gray-200 px-2 py-1 text-right align-bottom font-medium',
                i === result.columns.length - 1 && lastFrozen
              )}
            >
              {column.label}
            </th>
          ))}
          {zoom === 'y'
            ? periods.map((period) => (
                <th
                  key={period.key}
                  className="border-b border-gray-200 px-1 py-1 text-center font-medium"
                >
                  {period.label}
                </th>
              ))
            : years.map((span) => (
                <th
                  key={span.year}
                  colSpan={span.count}
                  className="whitespace-nowrap border-l border-gray-300 px-1 pt-1 text-left font-medium"
                >
                  {span.year}
                </th>
              ))}
        </tr>
        {zoom !== 'y' && (
          <tr>
            {periods.map((period) => (
              <th
                key={period.key}
                className={cn(
                  'border-b border-gray-200 pb-1 text-center text-xs font-normal',
                  period.startsYear && 'border-l border-l-gray-300'
                )}
              >
                {period.label}
              </th>
            ))}
          </tr>
        )}
      </thead>
      <tbody>
        {result.rows.map((row) => (
          <tr key={row.key}>
            <td
              title={row.key}
              className={cn(
                stick,
                'left-0 z-10 truncate px-2 py-0.5 text-gray-900',
                result.columns.length === 0 && lastFrozen
              )}
            >
              {row.key}
            </td>
            {result.columns.map((column, i) => (
              <td
                key={column.name}
                style={{ left: KEY_WIDTH + VALUE_WIDTH * i }}
                className={cn(
                  stick,
                  'z-10 truncate px-2 py-0.5 text-right tabular-nums text-gray-900',
                  i === result.columns.length - 1 && lastFrozen
                )}
              >
                {formatScalar(row.cols[i] ?? null, { money: column.money })}
              </td>
            ))}
            {periods.map((period) => {
              const amount = amounts.get(cellKey(row.key, period.key));
              if (amount === undefined)
                return (
                  <td
                    key={period.key}
                    className="h-6 border border-white bg-gray-100"
                  />
                );
              const level = levelOf(amount);
              return (
                <td
                  key={period.key}
                  data-customer={row.key}
                  data-period={period.key}
                  data-amount={amount}
                  style={{
                    backgroundColor: `${SERIES_COLORS[0]}${HEAT_ALPHA[level]}`,
                  }}
                  className={cn(
                    'h-6 border border-white px-1 text-right text-xs tabular-nums',
                    level === 6 ? 'text-white' : 'text-gray-900'
                  )}
                >
                  {zoom === 'm' ? null : won(amount)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
});

function ZoomButtons({
  zoom,
  onChange,
}: {
  zoom: LedgerZoom;
  onChange: (zoom: LedgerZoom) => void;
}) {
  return (
    <div className="flex overflow-hidden rounded-md border border-gray-300">
      {ZOOMS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={zoom === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-8 cursor-pointer px-3 text-sm',
            zoom === option.value
              ? 'bg-orange-500 text-white'
              : 'bg-white text-gray-700 hover:bg-gray-50'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function EvidenceGrid({
  spec,
  run,
  zoom,
  onZoomChange,
}: {
  spec: LedgerSpecView;
  /** 그릴 답 — 단위를 바꾸는 중이면 앞 단위의 답이다 */
  run: LedgerRun;
  /** 고른 단위 */
  zoom: LedgerZoom;
  onZoomChange: (zoom: LedgerZoom) => void;
}) {
  const { result } = run;
  const [queryOpen, setQueryOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [target, setTarget] = useState<CellTarget | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const scroller = useRef<HTMLDivElement>(null);

  // 최근이 오른쪽 끝이다 — 새 격자를 그릴 때 거기부터 보인다.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollLeft = element.scrollWidth;
  }, [result]);

  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setTarget(null);
  }, []);
  useEffect(() => hide, [hide, result]);

  const hover = (event: MouseEvent<HTMLDivElement>) => {
    const cell =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('td[data-period]')
        : null;
    hide();
    if (!cell) return;
    const { customer, period, amount } = cell.dataset;
    if (!customer || !period) return;
    timer.current = window.setTimeout(() => {
      const { left, top, bottom } = cell.getBoundingClientRect();
      setTarget({
        key: customer,
        period,
        amount: Number(amount),
        rect: { left, top, bottom },
      });
    }, HOVER_DELAY_MS);
  };

  const download = async () => {
    setDownloading(true);
    try {
      const list = await ledgerApi.list(spec, run.bin);
      downloadCsv(ledgerListFileName(result.today), ledgerListCsv(list));
    } catch (error) {
      const message = screenMessage(error);
      if (message) toast.error(message);
    } finally {
      setDownloading(false);
    }
  };

  const group =
    run.bin === null
      ? undefined
      : [...result.answer].filter(isGroup).find((g) => g.bin === run.bin);
  const total = result.total.toLocaleString('ko-KR');

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium text-gray-900">
          {group && `${group.label} · `}
          {result.total > result.rows.length
            ? `고객 ${total} 중 위 ${result.rows.length}`
            : `고객 ${total}`}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <ZoomButtons zoom={zoom} onChange={onZoomChange} />
          <Button
            variant="outline"
            size="sm"
            disabled={downloading || result.total === 0}
            title="고객 키 명단입니다. 연락처는 로컬 추출기로 붙입니다"
            onClick={download}
          >
            <Download />
            {downloading ? '받는 중…' : '명단 내려받기'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={queryOpen}
            onClick={() => setQueryOpen(!queryOpen)}
          >
            쿼리 보기
          </Button>
        </div>
      </div>
      {queryOpen && (
        <pre className="max-h-80 overflow-auto rounded bg-gray-50 p-3 text-xs text-gray-800">
          {result.query}
        </pre>
      )}
      {result.rows.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-500">
          조건에 맞는 고객이 없습니다
        </p>
      ) : (
        <div
          ref={scroller}
          className="max-h-[70vh] overflow-auto"
          onMouseOver={hover}
          onMouseLeave={hide}
          onScroll={hide}
        >
          <GridTable result={result} zoom={run.zoom} />
        </div>
      )}
      {target && <CellDetails target={target} zoom={run.zoom} />}
    </section>
  );
}
