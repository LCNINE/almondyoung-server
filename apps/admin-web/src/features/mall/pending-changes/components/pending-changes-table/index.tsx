'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Textarea } from '@/components/ui/textarea';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  dateRange,
  type DatePreset,
} from '@/features/mall/channel-listings/components/listing-search-form/search-query';
import { kstToday } from '@/features/statistics/as-of';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  SALES_CHANNEL_SITE_OPTIONS,
  siteLabel,
} from '@/lib/api/domains/sales-channel/vocabulary';
import {
  BLOCKER_CODES,
  blockerCodes,
  isConflict,
  blockerLabel,
  resyncLabel,
  summarizeDelta,
  type AmendmentListItem,
} from '@/lib/api/domains/orders/sales-order-amendments.shape';
import {
  useChannelChanges,
  useDismissChannelChange,
  useResyncChannelChange,
} from '@/lib/services/orders';
import { cn } from '@/lib/utils/ui';
import {
  blockedDeltas,
  deltaTypeLabel,
  DELTA_TYPE_LABELS,
  filterChanges,
  type ChangeFilter,
} from '../../filter-changes';

type View = 'pending' | 'dismissed';

const DATE_PRESETS: { value: DatePreset; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'today', label: '오늘' },
  { value: 'week', label: '일주일' },
  { value: 'month', label: '한달' },
  { value: 'custom', label: '임의기간' },
];

const kstMinute = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function when(value: string | null | undefined) {
  return value ? kstMinute.format(new Date(value)) : '-';
}

function SearchForm({
  onSearch,
}: {
  onSearch: (filter: ChangeFilter) => void;
}) {
  const today = kstToday();
  const [salesChannel, setSalesChannel] = useState('');
  const [deltaType, setDeltaType] = useState('');
  const [blocker, setBlocker] = useState('');
  const [preset, setPreset] = useState<DatePreset>('all');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [orderNo, setOrderNo] = useState('');

  return (
    <form
      className="text-[12px]"
      onSubmit={(e) => {
        e.preventDefault();
        const range = dateRange(preset, from, to, today);
        onSearch({
          salesChannel: salesChannel || undefined,
          deltaType: deltaType || undefined,
          blocker: blocker || undefined,
          from: range.createdFrom,
          to: range.createdTo,
          orderNo: orderNo.trim() || undefined,
        });
      }}
    >
      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">판매 채널</th>
            <td>
              <select
                aria-label="판매 채널"
                className={LIST_INPUT}
                value={salesChannel}
                onChange={(e) => setSalesChannel(e.target.value)}
              >
                <option value="">전체 채널</option>
                {SALES_CHANNEL_SITE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </td>
            <th scope="row">변경 종류</th>
            <td>
              <select
                aria-label="변경 종류"
                className={LIST_INPUT}
                value={deltaType}
                onChange={(e) => setDeltaType(e.target.value)}
              >
                <option value="">전체</option>
                {Object.entries(DELTA_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </td>
          </tr>
          <tr>
            <th scope="row">변경일자</th>
            <td>
              <div className="flex flex-wrap items-center gap-2.5">
                {DATE_PRESETS.map((option) => (
                  <label key={option.value} className="flex items-center gap-1">
                    <input
                      type="radio"
                      name="pending-change-date"
                      checked={preset === option.value}
                      onChange={() => setPreset(option.value)}
                    />
                    {option.label}
                  </label>
                ))}
                <input
                  type="date"
                  aria-label="변경 시작일"
                  className={LIST_INPUT}
                  value={from}
                  disabled={preset !== 'custom'}
                  onChange={(e) => setFrom(e.target.value)}
                />
                ~
                <input
                  type="date"
                  aria-label="변경 종료일"
                  className={LIST_INPUT}
                  value={to}
                  disabled={preset !== 'custom'}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
            </td>
            <th scope="row">막힌 이유</th>
            <td>
              <select
                aria-label="막힌 이유"
                className={LIST_INPUT}
                value={blocker}
                onChange={(e) => setBlocker(e.target.value)}
              >
                <option value="">전체</option>
                {BLOCKER_CODES.map((code) => (
                  <option key={code} value={code}>
                    {blockerLabel(code)}
                  </option>
                ))}
              </select>
            </td>
          </tr>
          <tr>
            <th scope="row">주문번호</th>
            <td colSpan={3}>
              <input
                type="text"
                aria-label="주문번호"
                className={`${LIST_INPUT} w-[300px]`}
                value={orderNo}
                onChange={(e) => setOrderNo(e.target.value)}
              />
            </td>
          </tr>
        </tbody>
      </table>

      <div className="my-3.5 flex justify-center">
        <button type="submit" className={`${LIST_BUTTON_PRIMARY} px-6`}>
          검색
        </button>
      </div>
    </form>
  );
}

function ChangeCells({ row }: { row: AmendmentListItem }) {
  const deltas = blockedDeltas(row);

  return (
    <>
      <td className="text-center">
        {when(row.occurredAt)}
        <div className="text-[#6b7280]">{siteLabel(row.salesChannel)}</div>
      </td>
      <td className="whitespace-nowrap text-center">
        {row.displayOrderNo ?? row.channelOrderId}
      </td>
      <td className="text-center">
        {deltas.map((delta, index) => (
          <div key={index}>{deltaTypeLabel(delta.type)}</div>
        ))}
      </td>
      <td>
        {deltas.map((delta, index) => (
          <div key={index}>{summarizeDelta(delta)}</div>
        ))}
      </td>
    </>
  );
}

export function PendingChangesTable() {
  const [view, setView] = useState<View>('pending');
  const [filter, setFilter] = useState<ChangeFilter>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dismissIds, setDismissIds] = useState<string[] | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const pendingQuery = useChannelChanges('pending');
  const dismissedQuery = useChannelChanges('dismissed');
  const dismiss = useDismissChannelChange();
  const resync = useResyncChannelChange();
  const bulkDismiss = useDismissChannelChange({ quiet: true });
  const bulkResync = useResyncChannelChange({ quiet: true });
  const { canRun } = usePermissionCheck();
  const now = new Date();

  const pendingRows = filterChanges(pendingQuery.data?.items ?? [], filter);
  const dismissedRows = filterChanges(dismissedQuery.data?.items ?? [], filter);
  const query = view === 'pending' ? pendingQuery : dismissedQuery;
  const rows = view === 'pending' ? pendingRows : dismissedRows;
  const targetIds = pendingRows
    .filter((row) => selected.has(row.id))
    .map((row) => row.id);
  const allSelected =
    pendingRows.length > 0 && pendingRows.every((row) => selected.has(row.id));
  const canResync = canRun(useResyncChannelChange);
  const canDismiss = canRun(useDismissChannelChange);

  const runEach = async (
    ids: string[],
    label: string,
    run: (id: string) => Promise<unknown>
  ) => {
    setBusy(true);
    const results = await Promise.allSettled(ids.map(run));
    const done = results.filter(
      (result) => result.status === 'fulfilled'
    ).length;
    const already = results.filter(
      (result) => result.status === 'rejected' && isConflict(result.reason)
    ).length;
    const failed = ids.length - done - already;
    setBusy(false);
    setSelected(new Set());

    const summary = [
      `${done}건 ${label}`,
      already > 0 && `${already}건은 이미 처리됨`,
      failed > 0 && `${failed}건 실패`,
    ]
      .filter(Boolean)
      .join(', ');

    if (failed === 0) toast.success(summary);
    else toast.error(summary);
  };

  const requireSelection = (run: (ids: string[]) => void) => {
    if (targetIds.length === 0) {
      toast.error('변경을 선택해 주세요.');
      return;
    }

    run(targetIds);
  };

  const closeDismiss = () => {
    setDismissIds(null);
    setNote('');
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });

  const capped = (data: typeof pendingQuery.data) =>
    data?.nextCursor ? '+' : '';

  return (
    <div className="px-6 py-3.5 text-[12px]">
      <SearchForm
        onSearch={(next) => {
          setFilter(next);
          setSelected(new Set());
        }}
      />

      <div className="mb-2 flex text-[13px]">
        {(
          [
            ['pending', '대기', pendingRows.length, capped(pendingQuery.data)],
            [
              'dismissed',
              '무시함',
              dismissedRows.length,
              capped(dismissedQuery.data),
            ],
          ] as const
        ).map(([value, label, count, more]) => (
          <button
            key={value}
            type="button"
            aria-pressed={view === value}
            onClick={() => setView(value)}
            className={cn(
              '-ml-px border px-[18px] py-[7px] first:ml-0',
              view === value
                ? 'relative border-[#1e5a8a] font-bold text-[#1e5a8a]'
                : 'border-[#cfd4dc]'
            )}
          >
            {label}{' '}
            <b>
              {count.toLocaleString('ko-KR')}
              {more}
            </b>
          </button>
        ))}
      </div>

      <div className="mb-1.5 flex items-center justify-between">
        <span>
          총 <b>{rows.length.toLocaleString('ko-KR')}</b>건
          {query.data?.nextCursor && (
            <span className="ml-1.5 text-[#888]">
              (최근 {query.data.items.length}건 안에서 찾았습니다)
            </span>
          )}
        </span>
        {view === 'pending' && (
          <div className="flex gap-1.5">
            {canResync && (
              <button
                type="button"
                className={LIST_BUTTON}
                disabled={busy}
                onClick={() =>
                  requireSelection(
                    (ids) =>
                      void runEach(ids, '다시 확인 요청', (id) =>
                        bulkResync.mutateAsync(id)
                      )
                  )
                }
              >
                선택 다시 확인
              </button>
            )}
            {canDismiss && (
              <button
                type="button"
                className={LIST_BUTTON}
                disabled={busy}
                onClick={() => requireSelection(setDismissIds)}
              >
                선택 무시
              </button>
            )}
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className={LIST_TABLE}>
          <thead>
            {view === 'pending' ? (
              <tr>
                <th scope="col" className="w-[3%]">
                  <input
                    type="checkbox"
                    aria-label="전체 선택"
                    checked={allSelected}
                    disabled={pendingRows.length === 0}
                    onChange={() =>
                      setSelected(
                        allSelected
                          ? new Set()
                          : new Set(pendingRows.map((row) => row.id))
                      )
                    }
                  />
                </th>
                <th scope="col" className="w-[11%]">
                  변경시각 / 판매채널
                </th>
                <th scope="col" className="w-[13%]">
                  주문번호
                </th>
                <th scope="col" className="w-[9%]">
                  변경 종류
                </th>
                <th scope="col" className="w-[30%]">
                  바뀐 내용 (전 → 후)
                </th>
                <th scope="col" className="w-[16%]">
                  막힌 이유
                </th>
                <th scope="col" className="w-[12%]">
                  처리
                </th>
              </tr>
            ) : (
              <tr>
                <th scope="col" className="w-[11%]">
                  변경시각 / 판매채널
                </th>
                <th scope="col" className="w-[13%]">
                  주문번호
                </th>
                <th scope="col" className="w-[9%]">
                  변경 종류
                </th>
                <th scope="col" className="w-[30%]">
                  바뀐 내용 (전 → 후)
                </th>
                <th scope="col" className="w-[12%]">
                  무시한 시각
                </th>
                <th scope="col" className="w-[25%]">
                  메모
                </th>
              </tr>
            )}
          </thead>
          <tbody>
            {query.isLoading && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-[#888]">
                  불러오는 중입니다.
                </td>
              </tr>
            )}
            {query.isError && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-[#888]">
                  목록을 불러오지 못했습니다.{' '}
                  <button
                    type="button"
                    className={LIST_BUTTON}
                    onClick={() => void query.refetch()}
                  >
                    다시 시도
                  </button>
                </td>
              </tr>
            )}
            {query.isSuccess && rows.length === 0 && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-[#888]">
                  {view === 'pending'
                    ? '반영 대기 중인 변경이 없습니다.'
                    : '무시한 변경이 없습니다.'}
                </td>
              </tr>
            )}
            {view === 'pending' &&
              pendingRows.map((row) => {
                const requested = resyncLabel(row.resyncRequestedAt, now);
                const rowBusy =
                  busy ||
                  (dismiss.isPending && dismiss.variables?.id === row.id) ||
                  (resync.isPending && resync.variables === row.id);

                return (
                  <tr key={row.id}>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        aria-label="선택"
                        checked={selected.has(row.id)}
                        onChange={() => toggle(row.id)}
                      />
                    </td>
                    <ChangeCells row={row} />
                    <td>
                      {blockedDeltas(row).map((delta, index) => (
                        <div key={index} className="font-bold">
                          {blockerCodes(delta).map(blockerLabel).join(', ') ||
                            '-'}
                        </div>
                      ))}
                    </td>
                    <td className="text-center">
                      <div className="flex justify-center gap-1">
                        {canResync && (
                          <button
                            type="button"
                            className={LIST_BUTTON}
                            disabled={rowBusy}
                            onClick={() => resync.mutate(row.id)}
                          >
                            다시 확인
                          </button>
                        )}
                        {canDismiss && (
                          <button
                            type="button"
                            className={LIST_BUTTON}
                            disabled={rowBusy}
                            onClick={() => setDismissIds([row.id])}
                          >
                            무시
                          </button>
                        )}
                      </div>
                      {requested && (
                        <div className="mt-1 text-[#6b7280]">{requested}</div>
                      )}
                    </td>
                  </tr>
                );
              })}
            {view === 'dismissed' &&
              dismissedRows.map((row) => (
                <tr key={row.id}>
                  <ChangeCells row={row} />
                  <td className="text-center">{when(row.dismissedAt)}</td>
                  <td className={cn(!row.dismissNote && 'text-[#888]')}>
                    {row.dismissNote || '-'}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      <p className="mt-2.5 text-[#4b5563]">
        채널에서 바뀌었지만 자동으로 반영하지 못한 변경입니다. 막힌 이유를 풀고
        다시 확인을 누르면 반영됩니다.
      </p>

      <AlertDialog
        open={dismissIds !== null}
        onOpenChange={(open) => !open && closeDismiss()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {dismissIds && dismissIds.length > 1
                ? `변경 ${dismissIds.length}건을 무시할까요?`
                : '이 변경을 무시할까요?'}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="메모 (선택)"
            maxLength={500}
          />
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const ids = dismissIds ?? [];
                const memo = note.trim() || undefined;
                closeDismiss();
                if (ids.length === 1)
                  dismiss.mutate({ id: ids[0], note: memo });
                else
                  void runEach(ids, '무시', (id) =>
                    bulkDismiss.mutateAsync({ id, note: memo })
                  );
              }}
            >
              무시
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
