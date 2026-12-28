'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { hashKey } from '@tanstack/react-query';
import { BODY_CELL, HEAD_CELL } from '@/components/common/merged-data-table';
import { SimplePagination } from '@/components/simple-pagination';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useStockEventEdits } from '@/lib/services/inventory';
import type {
  StockEventEditRowDto,
  StockEventEditSideDto,
  StockEventEditsQuery,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import {
  kstToday,
  occurredText,
  rangeError,
  typeLabel,
} from '../../utils/event-row';
import {
  OFFLINE_NOTICE,
  pickPeriod,
  type Period,
  type PeriodKind,
} from '../../utils/event-search';
import { numberText } from '../../utils/stock-row';
import { SIGN_COLORS } from '../events/event-columns';
import { RED_NOTE } from '../events/event-window';
import {
  CONTROL,
  FIND_BUTTON,
  Line,
  PeriodPicker,
} from '../events/search-form';
import { LoadError } from '../load-error';
import { EDIT_LIST_NAMES, REFRESH_EDITS, type EditKind } from './open-window';

const PAGE_SIZE = 20;
const SEARCH_HINT = '상품명, 옵션명, 공급처';

const PERIODS: { kind: PeriodKind; label: string }[] = [
  { kind: 'none', label: '전체' },
  { kind: 'today', label: '오늘' },
  { kind: 'week', label: '일주일' },
  { kind: 'month', label: '한달' },
  { kind: 'custom', label: '임의기간' },
];

const NOTES: Record<EditKind, string> = {
  edit: '수량, 원가, 창고, 공급처를 고친 기록이에요. 재고는 고치기 전 창고의 수량이에요.',
  delete: '전부 취소한 입출고 기록이에요. 취소한 기록은 되살릴 수 없어요.',
};

const HEAD = cn(HEAD_CELL, 'h-8 p-1 last:border-r-0');
const CELL = cn(
  BODY_CELL,
  'h-11 border-[#d4d4d4] py-[5px] text-center last:border-r-0'
);
const NAME = cn(CELL, 'text-[#1b4f8f]');
const ROW = 'hover:[&>td]:bg-[#fee]';

type Terms = Pick<StockEventEditsQuery, 'from' | 'to' | 'search'>;

const toTerms = ({ kind, from, to }: Period, word: string): Terms => ({
  ...(kind !== 'none' && { from, to }),
  ...(word.trim() && { search: word.trim() }),
});

export function StockEventEdits({ kind }: { kind: EditKind }) {
  const { can, isPermissionLoading } = usePermissionCheck();
  const canRead = can(['inventory.stock.read']);
  const showCost = can(['inventory.cost.read']);
  const [period, setPeriod] = useState<Period>(() => {
    const today = kstToday();

    return { kind: 'today', from: today, to: today };
  });
  const [word, setWord] = useState('');
  const [terms, setTerms] = useState<Terms>(() => toTerms(period, word));
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');

  const edits = useStockEventEdits(
    { kind, ...terms, page, limit: PAGE_SIZE },
    { enabled: canRead }
  );
  const { refetch } = edits;

  useEffect(() => {
    if (!canRead) return;

    const listen = ({ origin, data }: MessageEvent<unknown>) => {
      if (origin === window.location.origin && data === REFRESH_EDITS) {
        void refetch();
      }
    };

    window.addEventListener('message', listen);

    return () => window.removeEventListener('message', listen);
  }, [canRead, refetch]);

  const shown = canRead && !edits.isError;
  const paused = edits.fetchStatus === 'paused';
  const settled =
    shown &&
    edits.isSuccess &&
    !edits.isPlaceholderData &&
    edits.fetchStatus === 'idle';
  const rows = settled ? edits.data.data : [];
  const lastPage = Math.max(1, Math.ceil((edits.data?.total ?? 0) / PAGE_SIZE));
  const operatorName = useOperatorNames(rows.map((row) => row.actorId));
  const dayLabel = kind === 'edit' ? '수정일' : '삭제일';
  const columns = columnsOf(kind, showCost);
  const emptyText = settled
    ? '기록이 없어요'
    : paused
      ? OFFLINE_NOTICE
      : '불러오는 중이에요';

  if (settled && page > lastPage) setPage(lastPage);

  const search = () => {
    if (!canRead) return;

    // 창을 켜 둔 채 날이 바뀌었을 수 있다
    const fresh = pickPeriod(period, period.kind);
    const problem =
      fresh.kind === 'none' ? '' : rangeError(fresh.from, fresh.to);

    setPeriod(fresh);
    setError(problem);

    if (problem) return;

    const next = toTerms(fresh, word);

    if (hashKey([next]) === hashKey([terms]) && page === 1) {
      void edits.refetch();

      return;
    }

    setTerms(next);
    setPage(1);
  };

  return (
    <main className="min-h-screen bg-white p-3.5 text-[13px] leading-[1.45] text-[#222]">
      <h1 className="flex h-[42px] items-center justify-center bg-[#00325c] text-[14px] font-bold text-white">
        {EDIT_LIST_NAMES[kind]}
      </h1>
      <p
        className={cn(
          RED_NOTE,
          kind === 'edit' && 'border-[#b9dcef] bg-[#d9ecf8] text-[#222]'
        )}
      >
        {NOTES[kind]}
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <div className="border-t-2 border-t-[#066d9b]">
          <Line label={dayLabel}>
            <PeriodPicker
              label={dayLabel}
              periods={PERIODS}
              period={period}
              onChange={setPeriod}
            />
          </Line>
          <Line label="검색">
            <input
              className={cn(CONTROL, 'w-[400px] max-w-full')}
              aria-label={SEARCH_HINT}
              placeholder={SEARCH_HINT}
              value={word}
              onChange={(e) => setWord(e.target.value)}
            />
          </Line>
          {error && (
            <p role="alert" className="px-5 py-2 text-[#a94442]">
              {error}
            </p>
          )}
        </div>
        <p className="mt-4 mb-[13px] text-center">
          <button type="submit" className={FIND_BUTTON} disabled={!canRead}>
            검색
          </button>
        </p>
      </form>

      {!canRead && (
        <p className="py-[50px] text-center">
          {isPermissionLoading
            ? '권한을 아직 확인하지 못했어요'
            : '재고를 볼 권한이 없어요'}
        </p>
      )}
      {canRead && edits.isError && (
        <LoadError
          title="목록을 불러오지 못했어요"
          error={edits.error}
          onRetry={() => void edits.refetch()}
        />
      )}
      {shown && (
        <p className="mb-[13px]">
          총 {settled ? numberText(edits.data.total) : '-'}건
        </p>
      )}

      {shown && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1080px] table-fixed border-separate border-spacing-0 text-[12.5px]">
            <thead>
              <tr>
                {columns.map(({ label, width }) => (
                  <th key={label} className={HEAD} style={{ width }}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    className={cn(CELL, 'h-[150px] text-[15px] text-[#777]')}
                    colSpan={columns.length}
                  >
                    {emptyText}
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <Fragment key={row.id}>
                    <tr className={ROW}>
                      {columns.map(({ label, className = CELL, render }) => (
                        <td key={label} className={className}>
                          {render(row, operatorName)}
                        </td>
                      ))}
                    </tr>
                    {kind === 'delete' && (
                      <tr className={ROW}>
                        <td
                          className={cn(CELL, 'h-[26px] p-[3px]')}
                          colSpan={columns.length}
                        >
                          취소한 사람 : {operatorName(row.actorId) || '-'} /
                          취소 시간 :{' '}
                          <span className="text-[#e3231b]">
                            {occurredText(row.createdAt)}
                          </span>{' '}
                          / 작업 : {row.work}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {shown && !paused && edits.data && (
        <div className="flex items-center justify-end gap-2 px-1.5 py-3">
          {PAGE_SIZE}개씩
          <SimplePagination
            currentPage={page}
            totalPages={lastPage}
            onPageChange={setPage}
            disabled={!settled}
          />
        </div>
      )}
    </main>
  );
}

type Column = {
  label: string;
  width?: string;
  className?: string;
  render: (
    row: StockEventEditRowDto,
    operatorName: (id: string | null) => string
  ) => ReactNode;
};

function columnsOf(kind: EditKind, showCost: boolean): Column[] {
  const deleted = kind === 'delete';

  // 삭제된 기록의 수량은 늘 0이 되므로 취소하기 전 값만 보여 준다
  const kept = ({ before, after }: StockEventEditRowDto) =>
    deleted ? before : after;

  return [
    {
      label: '창고',
      render: ({ before, after }) =>
        change(
          before.warehouseName,
          after.warehouseName,
          '',
          before.warehouseId !== after.warehouseId
        ),
    },
    {
      label: '공급처',
      className: NAME,
      render: ({ before, after }) =>
        change(
          before.supplierName,
          after.supplierName,
          '',
          before.supplierId !== after.supplierId
        ),
    },
    {
      label: '상품명',
      width: '170px',
      className: NAME,
      render: (row) => row.groupName ?? row.skuName,
    },
    {
      label: '옵션명',
      width: '130px',
      className: NAME,
      render: (row) => row.skuName,
    },
    {
      label: '구분',
      width: '56px',
      render: ({ type }) => (type ? typeLabel(type) : '-'),
    },
    {
      label: '입출고수량',
      render: (row) =>
        change(numeric(row.before.quantity), numeric(kept(row).quantity), '개'),
    },
    ...(showCost
      ? [
          {
            label: '금액',
            width: '160px',
            render: (row: StockEventEditRowDto) =>
              row.type === 'move'
                ? '-'
                : change(
                    numeric(amountOf(row.before)),
                    numeric(amountOf(kept(row))),
                    '원'
                  ),
          },
          {
            label: '원가',
            width: '120px',
            render: (row: StockEventEditRowDto) =>
              change(
                numeric(row.before.unitCost),
                numeric(kept(row).unitCost),
                '원'
              ),
          },
        ]
      : []),
    {
      label: '재고',
      render: ({ before, after }) =>
        change(numeric(before.stockQty), numeric(after.stockQty), '개'),
    },
    ...(deleted
      ? [
          {
            label: '일자',
            render: (row: StockEventEditRowDto) => dayAndTime(row.occurredAt),
          },
        ]
      : [
          {
            label: '수정한 사람',
            render: (
              row: StockEventEditRowDto,
              operatorName: (id: string | null) => string
            ) => operatorName(row.actorId) || '-',
          },
          {
            label: '수정 시간',
            render: (row: StockEventEditRowDto) => dayAndTime(row.createdAt),
          },
        ]),
  ];
}

const numeric = (value: number | null | undefined) =>
  typeof value === 'number' ? numberText(value) : null;

const amountOf = ({ quantity, unitCost }: StockEventEditSideDto) =>
  typeof unitCost === 'number' ? quantity * unitCost : null;

function change(
  before: string | null,
  after: string | null,
  unit = '',
  /** 이름이 같아도 다른 것일 수 있는 칸은 id 로 견준 값을 넘긴다 */
  changed = before !== after
): ReactNode {
  const tail = after ? unit : '';

  if (!changed) return `${after ?? '-'}${tail}`;

  return (
    <>
      <span className={SIGN_COLORS['+']}>
        {`${before ?? '-'} >> ${after ?? '-'}`}
      </span>
      {tail}
    </>
  );
}

function dayAndTime(iso: string): ReactNode {
  const [day, time] = occurredText(iso).split(' ');

  return (
    <>
      {day}
      <br />
      {time}
    </>
  );
}
