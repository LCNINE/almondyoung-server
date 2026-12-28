'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { MergedDataTable } from '@/components/common/merged-data-table';
import { SimplePagination } from '@/components/simple-pagination';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import {
  inventoryQueryKeys,
  useCancelStockEvent,
  useStockEvents,
  useUpdateStockEvent,
} from '@/lib/services/inventory';
import type { StockEventRowDto } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { ReceiptDetail } from '../../../inbound/components/receipt-detail';
import { receiptLineName } from '../../../inbound/lib/receipt-line-cancel';
import { useStockWarehouse } from '../../hooks/use-stock-list';
import { useStockSave } from '../../hooks/use-stock-save';
import { doneText, runEach, type BatchResult } from '../../utils/batch';
import {
  cancelBlock,
  cancelReason,
  isCancellable,
} from '../../utils/event-row';
import {
  draftError,
  freshDraft,
  newDraft,
  OFFLINE_NOTICE,
  toTerms,
  type EventDraft,
  type EventTerms,
} from '../../utils/event-search';
import { targetName } from '../../utils/selection';
import { StockError } from '../../utils/stock-write';
import { BatchResultDialog } from '../dialogs/batch-result-dialog';
import {
  EDIT_LIST_NAMES,
  openStockEventEdits,
} from '../event-edits/open-window';
import { LoadError } from '../load-error';
import { EditDialog } from './edit-dialog';
import { eventColumns, type EventWindow } from './event-columns';
import { NoteDialog } from './note-dialog';
import { PendingTable } from './pending-table';
import { SearchForm } from './search-form';
import { TotalsBar } from './totals-bar';

const PAGE_SIZE = 20;

const TOOL =
  'inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#ccc] bg-white px-[9px] text-[12px] hover:bg-[#f3f3f3] disabled:cursor-not-allowed disabled:text-[#aaa] disabled:hover:bg-white';

const TABLE = cn(
  'overflow-x-auto [&_table]:min-w-[1420px] [&_table]:text-[12.5px] [&_table]:text-[#222]',
  '[&_th]:h-8 [&_td]:h-11 [&_td]:border-[#d4d4d4] [&_td]:py-[5px]',
  '[&_td:first-child]:border-l-0 [&_td:last-child]:border-r-0 [&_th:first-child]:border-l-0 [&_th:last-child]:border-r-0',
  '[&_td[colspan]]:h-[150px] [&_td[colspan]]:text-[15px] [&_td[colspan]]:text-[#777]'
);

const EDIT_KINDS = ['edit', 'delete'] as const;

type Opened = {
  warehouseId: string;
  receiptId: string;
  lineId: string | null;
};

const rowName = (row: StockEventRowDto) =>
  targetName({
    group: { groupName: row.groupName ?? row.skuName },
    sku: { skuName: row.skuName },
  });

export function StockEvents() {
  const params = useSearchParams();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const addressWarehouse = params.get('warehouseId') ?? '';
  const { canRun, can, isPermissionLoading } = usePermissionCheck();
  const canRead = can(['inventory.stock.read']);
  const showCost = can(['inventory.cost.read']);
  const [draft, setDraft] = useState<EventDraft>(() =>
    newDraft(addressWarehouse)
  );
  const [terms, setTerms] = useState<EventTerms>(() => toTerms(draft));
  const [page, setPage] = useState(1);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [formError, setFormError] = useState('');
  // 고른 때의 수정 번호. 그 뒤에 목록을 다시 읽어도 바꾸지 않아야 본 것만 취소한다
  const [picked, setPicked] = useState<Map<string, string | null>>(new Map());
  const pickedKeys = useMemo(() => new Set(picked.keys()), [picked]);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [returnLineId, setReturnLineId] = useState<string | null>(null);
  const [returnWindow, setReturnWindow] = useState<EventWindow | null>(null);
  const clearReturn = useCallback(() => {
    setReturnLineId(null);
    setReturnWindow(null);
  }, []);
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const [result, setResult] = useState<BatchResult | null>(null);
  const [eventWindow, setEventWindow] = useState<EventWindow | null>(null);
  const [onlyEventId, setOnlyEventId] = useState<string | null>(null);
  const cancelEvent = useCancelStockEvent({
    networkMode: 'always',
    refreshStocks: false,
  });
  const save = useStockSave('선택 취소', useCancelStockEvent);
  const { warehouses, warehouseId: linkedWarehouseId } = useStockWarehouse(
    addressWarehouse || null
  );
  const { warehouseId: pendingWarehouseId } = useStockWarehouse(
    terms.warehouseId
  );

  // 없는 창고를 가리키는 주소는 창고를 안 고른 것으로 본다
  const known = (id: string | undefined) =>
    !warehouses.isSuccess || warehouses.data.some((item) => item.id === id)
      ? (id ?? '')
      : '';
  const warehouseId = known(terms.warehouseId);

  const events = useStockEvents(
    onlyEventId
      ? { eventId: onlyEventId, page: 1, limit: PAGE_SIZE }
      : {
          ...terms,
          warehouseId: warehouseId || undefined,
          page,
          limit: PAGE_SIZE,
        },
    { enabled: canRead && !pendingOnly }
  );

  const shown = canRead && !events.isError;
  const paused = events.fetchStatus === 'paused';
  const rows = shown && !paused ? (events.data?.data ?? []) : [];
  const total = shown ? (events.data?.total ?? 0) : 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const settled =
    shown &&
    events.isSuccess &&
    !events.isPlaceholderData &&
    events.fetchStatus === 'idle';
  const locked = !settled || save.busy;

  // 마지막 쪽의 기록을 모두 취소하면 그 쪽이 없어진다
  if (settled && !onlyEventId && page > lastPage) setPage(lastPage);

  const targets = settled
    ? rows.filter((row) => picked.has(row.id) && isCancellable(row))
    : [];
  const sameTargets =
    !!confirming &&
    confirming.length === targets.length &&
    targets.every((row) => confirming.includes(row.id));
  const operatorName = useOperatorNames(rows.map((row) => row.actorId));
  const pendingWarehouseName = warehouses.data?.find(
    (item) => item.id === pendingWarehouseId
  )?.name;
  const denied = !canRun(useCancelStockEvent);

  const search = () => {
    if (save.busy || !canRead) return;

    if (pendingOnly) {
      const { search, searchBy, warehouseId } = toTerms(draft);

      setTerms({ ...terms, search, searchBy, warehouseId });
      void queryClient.invalidateQueries({
        queryKey: inventoryQueryKeys.inbounds,
      });

      return;
    }

    const fresh = freshDraft(draft);
    const error = draftError(fresh);

    setDraft(fresh);
    setFormError(error);

    if (error) return;

    const next = toTerms(fresh);

    setPicked(new Map());
    setOnlyEventId(null);

    if (!onlyEventId && hashKey([next]) === hashKey([terms]) && page === 1) {
      void events.refetch();

      return;
    }

    setTerms(next);
    setPage(1);
  };

  const togglePending = (next: boolean) => {
    if (save.busy) return;

    setPendingOnly(next);
    setPicked(new Map());
    setConfirming(null);
    setFormError('');
    setOnlyEventId(null);
    setPage(1);
  };

  const closeWindow = () => {
    setReturnWindow(eventWindow);
    setEventWindow(null);
  };

  const showOnly = (eventId: string | null) => {
    setOnlyEventId(eventId);
    closeWindow();
    setPicked(new Map());
  };

  const linkedReceiptId = params.get('receiptId');
  const address = JSON.stringify([
    addressWarehouse,
    linkedReceiptId,
    params.get('lineId'),
  ]);
  const [shownAddress, setShownAddress] = useState(address);

  if (shownAddress !== address) {
    setShownAddress(address);
    setOpened(null);
    clearReturn();
    setEventWindow(null);
    setOnlyEventId(null);
  }

  const [shownWarehouse, setShownWarehouse] = useState(addressWarehouse);

  if (shownWarehouse !== addressWarehouse) {
    setShownWarehouse(addressWarehouse);
    setDraft({ ...draft, warehouseId: addressWarehouse });
    setTerms({ ...terms, warehouseId: addressWarehouse || undefined });
    setPicked(new Map());
    setPage(1);
  }

  const detail: Opened | null =
    opened ??
    (linkedReceiptId && linkedWarehouseId
      ? {
          warehouseId: linkedWarehouseId,
          receiptId: linkedReceiptId,
          lineId: params.get('lineId'),
        }
      : null);

  const openRow = ({ warehouseId, receiptId, lineId }: StockEventRowDto) => {
    if (receiptId) setOpened({ warehouseId, receiptId, lineId });
  };

  const closeDetail = () => {
    setReturnLineId(opened?.lineId ?? null);
    setOpened(null);

    if (!linkedReceiptId) return;

    const next = new URLSearchParams(params.toString());

    next.delete('receiptId');
    next.delete('lineId');

    const query = next.toString();

    window.history.replaceState(
      null,
      '',
      `${pathname}${query && `?${query}`}${window.location.hash}`
    );
  };

  const listRef = useRef<HTMLDivElement>(null);
  const eventsIdle = !pendingOnly && events.fetchStatus === 'idle';

  useEffect(() => {
    if (!returnLineId && !returnWindow) return;

    if (document.activeElement === document.body) listRef.current?.focus();
    if (eventsIdle) clearReturn();
  }, [returnLineId, returnWindow, eventsIdle, clearReturn]);

  const goPage = (next: number) => {
    if (locked) return;

    setPicked(new Map());
    setPage(next);
  };

  const pick = (keys: Set<string>) =>
    setPicked(
      new Map(
        rows
          .filter((row) => keys.has(row.id))
          .map(({ id, lastEditId }) => {
            const seen = picked.get(id);

            return [id, seen === undefined ? lastEditId : seen];
          })
      )
    );

  const cancelPicked = () => {
    if (!sameTargets) {
      toast.error('고른 기록이 바뀌었어요. 다시 골라 주세요');
      setConfirming(null);
      setPicked(new Map());

      return;
    }

    void save.run(async () => {
      let refused = false;

      const done = await runEach(targets, rowName, async (row) => {
        if (refused) throw new StockError('권한이 없어 취소하지 않았어요');

        try {
          save.assertOpen();
        } catch {
          throw new StockError(
            save.isOpen()
              ? '권한이 바뀌어 취소하지 않았어요'
              : '화면을 떠나 취소하지 않았어요'
          );
        }

        save.markStale();

        try {
          await cancelEvent.mutateAsync({
            eventId: row.id,
            lastEditId: picked.get(row.id) ?? null,
          });
        } catch (err) {
          refused = parseServerError(err).status === 403;

          throw new StockError(cancelReason(err));
        }

        return 'done';
      });

      const missed = done.failed.length + done.skipped.length;

      if (!save.isOpen()) {
        const text = `선택 취소: ${done.done}건을 취소했어요`;

        if (missed > 0) {
          toast.error(`${text}. ${missed}건은 끝내지 못했어요`);
        } else {
          toast.success(text);
        }

        return;
      }

      setConfirming(null);
      setPicked(new Map());

      if (missed > 0) {
        setResult(done);

        return;
      }

      toast.success(`${done.done}건을 취소했어요. 삭제된 입출고목록에 남아요`);
    });
  };

  const columns = eventColumns({
    showCost,
    canEdit: canRun(useUpdateStockEvent),
    returnLineId,
    returnWindow: eventsIdle ? returnWindow : null,
    operatorName,
    onReturned: clearReturn,
    onDetail: openRow,
    onEdit: ({ id }) => setEventWindow({ kind: 'edit', eventId: id }),
    onNote: ({ id }) => setEventWindow({ kind: 'note', eventId: id }),
  });

  return (
    <Container>
      <Header title="입출고 목록" />

      <div className="px-3 pb-3.5">
        <SearchForm
          draft={{ ...draft, warehouseId: known(draft.warehouseId) }}
          warehouses={warehouses.data ?? []}
          pendingOnly={pendingOnly}
          pendingHint={
            !warehouseId && pendingWarehouseName
              ? `${pendingWarehouseName}의 물건을 날짜와 상관없이 모두 보여 줘요`
              : '날짜와 상관없이 모두 보여 줘요'
          }
          error={formError}
          busy={save.busy}
          canRead={canRead}
          onChange={(change) => setDraft((prev) => ({ ...prev, ...change }))}
          onPendingOnly={togglePending}
          onSearch={search}
        />

        {!pendingOnly && (
          <div className="mb-2 flex flex-wrap justify-between gap-1.5 text-[13px] text-[#222]">
            <span className="inline-flex flex-wrap gap-1">
              <TotalsBar
                total={total}
                totals={shown ? events.data?.totals : undefined}
                showCost={showCost}
                unknown={paused}
              />
              {onlyEventId && (
                <button
                  type="button"
                  className={TOOL}
                  disabled={save.busy}
                  onClick={() => showOnly(null)}
                >
                  전체 목록 보기
                </button>
              )}
            </span>
            <span className="flex flex-wrap gap-1">
              {!denied && (
                <button
                  type="button"
                  className={cn(
                    TOOL,
                    'enabled:border-[#c22] enabled:text-[#c22]'
                  )}
                  disabled={targets.length === 0 || locked}
                  onClick={() => setConfirming(targets.map((row) => row.id))}
                >
                  선택 취소
                </button>
              )}
              {EDIT_KINDS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={TOOL}
                  disabled={!canRead}
                  onClick={() => openStockEventEdits(kind)}
                >
                  <ListIcon />
                  {EDIT_LIST_NAMES[kind]}
                </button>
              ))}
            </span>
          </div>
        )}

        {warehouses.isError && (
          <LoadError
            title="창고를 불러오지 못했어요"
            error={warehouses.error}
            onRetry={() => void warehouses.refetch()}
          />
        )}
        {canRead && !pendingOnly && events.isError && (
          <LoadError
            title="목록을 불러오지 못했어요"
            error={events.error}
            onRetry={() => void events.refetch()}
          />
        )}
        {!canRead && (
          <p className="py-[50px] text-center text-[13px]">
            {isPermissionLoading
              ? '권한을 아직 확인하지 못했어요'
              : '재고를 볼 권한이 없어요'}
          </p>
        )}
        {canRead &&
          pendingOnly &&
          warehouses.isSuccess &&
          !pendingWarehouseId && (
            <p className="py-[50px] text-center text-[13px]">
              확장필터에서 창고를 골라 주세요
            </p>
          )}

        <div
          ref={listRef}
          tabIndex={-1}
          role="region"
          aria-label="입출고 목록"
          className="outline-none focus-visible:ring-2 focus-visible:ring-[#1c84c6]"
        >
          {pendingWarehouseId && canRead && pendingOnly && (
            <PendingTable
              warehouseId={pendingWarehouseId}
              search={terms.search ?? ''}
              returnLineId={returnLineId}
              onReturned={clearReturn}
              onDetail={(receiptId, lineId) =>
                setOpened({
                  warehouseId: pendingWarehouseId,
                  receiptId,
                  lineId,
                })
              }
            />
          )}
          {canRead && !pendingOnly && (
            <MergedDataTable<StockEventRowDto>
              className={TABLE}
              data={rows}
              columns={columns}
              rowKey="id"
              groupKey="id"
              loading={events.isPending && !paused}
              isFetching={events.isFetching && !save.busy}
              emptyMessage={
                paused ? OFFLINE_NOTICE : '조건에 맞는 기록이 없어요'
              }
              {...(denied
                ? { selectable: false }
                : {
                    selectable: true,
                    selectedRowKeys: pickedKeys,
                    onSelectedRowKeysChange: (keys) => {
                      if (!locked) pick(keys);
                    },
                    selectAllDisabled: locked,
                    isRowSelectable: (row) => isCancellable(row) && !locked,
                    rowLabel: (row) => receiptLineName(row) ?? '',
                    unselectableLabel: (row) => cancelBlock(row) ?? undefined,
                  })}
              onRowClick={openRow}
              getRowClassName={(row) =>
                row.receiptId ? '' : 'cursor-default!'
              }
            />
          )}
        </div>

        {shown && !paused && !pendingOnly && events.data && (
          <div className="flex justify-end px-1.5 py-3 text-[13px] text-[#222]">
            <span className="flex items-center gap-2">
              {PAGE_SIZE}개씩
              <SimplePagination
                currentPage={onlyEventId ? 1 : page}
                totalPages={lastPage}
                onPageChange={goPage}
                disabled={locked}
              />
            </span>
          </div>
        )}
      </div>

      {detail && canRead && (
        <ReceiptDetail
          key={`${detail.warehouseId}:${detail.receiptId}`}
          warehouseId={detail.warehouseId}
          receiptId={detail.receiptId}
          lineId={detail.lineId}
          onClose={closeDetail}
        />
      )}
      {eventWindow?.kind === 'edit' && canRead && (
        <EditDialog
          eventId={eventWindow.eventId}
          onClose={closeWindow}
          onOnly={showOnly}
        />
      )}
      {eventWindow?.kind === 'note' && canRead && (
        <NoteDialog eventId={eventWindow.eventId} onClose={closeWindow} />
      )}
      {confirming && canRead && (
        <Dialog
          open
          onOpenChange={(open) => !open && !save.busy && setConfirming(null)}
        >
          <DialogContent
            aria-describedby={undefined}
            className="rounded-lg text-[14px] text-[#222]"
          >
            <DialogHeader>
              <DialogTitle>선택 취소</DialogTitle>
            </DialogHeader>
            <p>고른 기록 {confirming.length}건을 취소할까요?</p>
            <p className="rounded-md bg-[#f4f4f5] px-3 py-2.5">
              취소하면 목록에서 빠지고 삭제된 입출고목록에 남아요.
            </p>
            {save.error && (
              <p role="alert" className="text-[#b42318]">
                {save.error}
              </p>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={save.busy}
                autoFocus
                onClick={() => setConfirming(null)}
              >
                닫기
              </Button>
              <Button
                disabled={save.busy || denied || targets.length === 0}
                onClick={cancelPicked}
              >
                선택 취소
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {result && canRead && (
        <BatchResultDialog
          title="선택 취소"
          doneText={doneText(result, '건')}
          result={result}
          unit="건"
          onClose={() => setResult(null)}
        />
      )}
    </Container>
  );
}

function ListIcon() {
  return (
    <svg viewBox="0 0 12 12" className="size-3" aria-hidden>
      <path
        fill="#333"
        d="M1 0h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H1a1 1 0 0 1-1-1V1a1 1 0 0 1 1-1Z"
      />
      <path
        stroke="#fff"
        d="M2 3.5h1.5M5 3.5h5M2 6h1.5M5 6h5M2 8.5h1.5M5 8.5h5"
      />
    </svg>
  );
}
