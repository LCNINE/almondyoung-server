'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
} from '@/components/common/list-styles';
import {
  MergedDataTable,
  type MergedTableColumn,
} from '@/components/common/merged-data-table';
import { SimplePagination } from '@/components/simple-pagination';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import {
  inventoryQueryKeys,
  useCancelStockEvent,
  useStockEvents,
} from '@/lib/services/inventory';
import type {
  StockEventRowDto,
  StockEventType,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { ReceiptDetail } from '../../../inbound/components/receipt-detail';
import { receiptLineName } from '../../../inbound/lib/receipt-line-cancel';
import { useStockWarehouse } from '../../hooks/use-stock-list';
import { useStockSave } from '../../hooks/use-stock-save';
import { doneText, runEach, type BatchResult } from '../../utils/batch';
import {
  cancelReason,
  EVENT_TYPES,
  eventMemo,
  isCancellable,
  kstToday,
  occurredText,
  rangeError,
  transitionLabel,
  typeLabel,
} from '../../utils/event-row';
import { targetName } from '../../utils/selection';
import { numberText } from '../../utils/stock-row';
import { StockError } from '../../utils/stock-write';
import { BatchResultDialog } from '../dialogs/batch-result-dialog';
import { DateRange, INPUT, Row, Select } from '../filter-box';
import { LoadError } from '../load-error';
import { DetailButton } from './detail-button';
import { PendingTable } from './pending-table';

const PAGE_SIZE = 20;

type Terms = {
  from: string;
  to: string;
  type?: StockEventType;
  search?: string;
};

type Draft = {
  from: string | undefined;
  to: string | undefined;
  type: StockEventType | '';
  search: string;
};

type Opened = { receiptId: string; lineId: string | null };

const rowName = (row: StockEventRowDto) =>
  targetName({
    group: { groupName: row.groupName ?? row.skuName },
    sku: { skuName: row.skuName },
  });

export function StockEvents() {
  const params = useSearchParams();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { warehouses, warehouseId } = useStockWarehouse(
    params.get('warehouseId')
  );
  const { canRun, can, isPermissionLoading } = usePermissionCheck();
  const canRead = can(['inventory.stock.read']);
  const [today] = useState(kstToday);
  const [draft, setDraft] = useState<Draft>({
    from: today,
    to: today,
    type: '',
    search: '',
  });
  const [terms, setTerms] = useState<Terms>({ from: today, to: today });
  const [page, setPage] = useState(1);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [formError, setFormError] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<Opened | null>(null);
  const [returnLineId, setReturnLineId] = useState<string | null>(null);
  const clearReturn = useCallback(() => setReturnLineId(null), []);
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const [result, setResult] = useState<BatchResult | null>(null);
  const cancelEvent = useCancelStockEvent({
    networkMode: 'always',
    refreshStocks: false,
  });
  const save = useStockSave('선택 취소', useCancelStockEvent);
  const events = useStockEvents(
    { warehouseId: warehouseId ?? '', ...terms, page, limit: PAGE_SIZE },
    { enabled: !!warehouseId && canRead && !pendingOnly }
  );

  const shown = !!warehouseId && canRead && !events.isError;
  const rows = shown ? (events.data?.data ?? []) : [];
  const total = shown ? (events.data?.total ?? 0) : 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const settled =
    shown &&
    events.isSuccess &&
    !events.isPlaceholderData &&
    events.fetchStatus === 'idle';
  const locked = !settled || save.busy;
  const targets = settled
    ? rows.filter((row) => picked.has(row.id) && isCancellable(row))
    : [];
  const sameTargets =
    !!confirming &&
    confirming.length === targets.length &&
    targets.every((row) => confirming.includes(row.id));
  const operatorName = useOperatorNames(
    rows.filter((row) => !row.isReversal).map((row) => row.actorId)
  );
  const warehouseName =
    warehouses.data?.find((item) => item.id === warehouseId)?.name ?? '-';
  const denied = !canRun(useCancelStockEvent);

  const set = (change: Partial<Draft>) =>
    setDraft((prev) => ({ ...prev, ...change }));

  const search = () => {
    if (save.busy || !canRead) return;

    if (pendingOnly) {
      setTerms({ ...terms, search: draft.search.trim() || undefined });
      void queryClient.invalidateQueries({
        queryKey: inventoryQueryKeys.inbounds,
      });

      return;
    }

    const from = draft.from ?? '';
    const to = draft.to ?? '';
    const error = rangeError(from, to);

    setFormError(error);

    if (error) return;

    const next: Terms = {
      from,
      to,
      type: draft.type || undefined,
      search: draft.search.trim() || undefined,
    };

    setPicked(new Set());

    if (JSON.stringify(next) === JSON.stringify(terms) && page === 1) {
      if (warehouseId) void events.refetch();

      return;
    }

    setTerms(next);
    setPage(1);
  };

  const togglePending = (next: boolean) => {
    if (save.busy) return;

    setPendingOnly(next);
    setPicked(new Set());
    setConfirming(null);
    setFormError('');
    setPage(1);
  };

  const linkedReceiptId = params.get('receiptId');
  const address = JSON.stringify([
    params.get('warehouseId'),
    linkedReceiptId,
    params.get('lineId'),
  ]);
  const [shownAddress, setShownAddress] = useState(address);

  if (shownAddress !== address) {
    setShownAddress(address);
    setOpened(null);
    setReturnLineId(null);
  }

  const detail: Opened | null =
    opened ??
    (linkedReceiptId
      ? { receiptId: linkedReceiptId, lineId: params.get('lineId') }
      : null);

  const openRow = ({ receiptId, lineId }: StockEventRowDto) => {
    if (receiptId) setOpened({ receiptId, lineId });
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
    if (!returnLineId) return;

    if (document.activeElement === document.body) listRef.current?.focus();
    if (eventsIdle) clearReturn();
  }, [returnLineId, eventsIdle, clearReturn]);

  const goPage = (next: number) => {
    if (locked) return;

    setPicked(new Set());
    setPage(next);
  };

  const cancelPicked = () => {
    if (!sameTargets) {
      toast.error('고른 기록이 바뀌었어요. 다시 골라 주세요');
      setConfirming(null);
      setPicked(new Set());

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
          await cancelEvent.mutateAsync(row.id);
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
      setPicked(new Set());

      if (missed > 0) {
        setResult(done);

        return;
      }

      toast.success(`${done.done}건을 취소했어요`);
    });
  };

  const columns: MergedTableColumn<StockEventRowDto>[] = [
    {
      key: 'occurredAt',
      label: '일자',
      width: '130px',
      render: (_, row) => occurredText(row.occurredAt),
    },
    {
      key: 'type',
      label: '구분',
      width: '60px',
      align: 'center',
      render: (_, row) => typeLabel(row.type),
    },
    {
      key: 'groupName',
      label: '상품명',
      render: (_, row) => row.groupName ?? row.skuName,
    },
    { key: 'skuName', label: '옵션명' },
    {
      key: 'warehouse',
      label: '창고명',
      width: '120px',
      render: () => warehouseName,
    },
    {
      key: 'locationName',
      label: '위치',
      width: '90px',
      render: (_, row) => row.locationName ?? row.locationCode ?? '-',
    },
    {
      key: 'transitionType',
      label: '작업구분',
      width: '84px',
      align: 'center',
      render: (_, row) => transitionLabel(row.transitionType),
    },
    {
      key: 'quantity',
      label: '수량',
      width: '70px',
      align: 'right',
      render: (_, row) => numberText(row.quantity),
    },
    {
      key: 'actorId',
      label: '작업자',
      width: '90px',
      render: (_, row) =>
        row.isReversal ? '-' : operatorName(row.actorId) || '-',
    },
    {
      key: 'reason',
      label: '메모',
      render: (_, row) => eventMemo(row),
    },
    {
      key: 'receiptId',
      label: '입고 상세',
      width: '76px',
      align: 'center',
      render: (_, row) =>
        row.receiptId && (
          <DetailButton
            name={receiptLineName(row)}
            returning={!!row.lineId && row.lineId === returnLineId}
            onReturned={clearReturn}
            onOpen={() => openRow(row)}
          />
        ),
    },
  ];

  return (
    <Container>
      <Header title="입출고 목록" />

      <div className="px-3 pb-3.5">
        <form
          className="border border-t-2 border-[#dbdbdb] border-t-[#066d9b] text-[13px] text-[#222]"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <Row label="기간">
            <DateRange
              label="기간"
              showLabel={false}
              from={draft.from}
              to={draft.to}
              disabled={pendingOnly}
              onFrom={(from) => set({ from })}
              onTo={(to) => set({ to })}
            />
            {pendingOnly && (
              <span className="text-[#6b7280]">
                날짜와 상관없이 모두 보여 줘요
              </span>
            )}
          </Row>
          <Row label="구분">
            <Select
              label="구분"
              value={pendingOnly ? 'in' : draft.type}
              disabled={pendingOnly}
              options={EVENT_TYPES}
              onChange={(type) => set({ type })}
            />
            <input
              className={cn(INPUT, 'flex-[0_1_380px]')}
              aria-label="상품명"
              placeholder="상품명"
              value={draft.search}
              onChange={(e) => set({ search: e.target.value })}
            />
            <button
              type="submit"
              className={cn(LIST_BUTTON_PRIMARY, 'h-7')}
              disabled={save.busy || !canRead}
            >
              검색
            </button>
          </Row>
          <Row label="적치">
            <label className="flex h-7 items-center gap-1.5">
              <input
                type="checkbox"
                checked={pendingOnly}
                disabled={save.busy}
                onChange={(e) => togglePending(e.target.checked)}
              />
              선반에 안 넣은 것만
            </label>
          </Row>
          {formError && (
            <p role="alert" className="px-3 py-2 text-[#a94442]">
              {formError}
            </p>
          )}
        </form>

        {!pendingOnly && (
          <div className="mt-3.5 mb-1.5 flex flex-wrap items-center gap-1.5 text-[13px] text-[#222]">
            <span className="inline-flex h-[30px] border border-[#ccc] leading-[28px]">
              <b className="bg-[#eee] px-2.5">총</b>
              <span className="px-2.5">{numberText(total)}건</span>
              {!denied && (
                <span className="bg-[#eee] px-2.5">
                  선택 {numberText(targets.length)}건
                </span>
              )}
            </span>
            {!denied && (
              <button
                type="button"
                className={LIST_BUTTON}
                disabled={targets.length === 0 || locked}
                onClick={() => setConfirming(targets.map((row) => row.id))}
              >
                선택 취소
              </button>
            )}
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
        {canRead && warehouses.isSuccess && !warehouseId && (
          <p className="py-[50px] text-center text-[13px]">
            재고 현황에서 창고를 골라 주세요
          </p>
        )}

        <div
          ref={listRef}
          tabIndex={-1}
          role="region"
          aria-label="입출고 목록"
          className="outline-none focus-visible:ring-2 focus-visible:ring-[#1c84c6]"
        >
          {warehouseId && canRead && pendingOnly && (
            <PendingTable
              warehouseId={warehouseId}
              search={terms.search ?? ''}
              returnLineId={returnLineId}
              onReturned={clearReturn}
              onDetail={(receiptId, lineId) => setOpened({ receiptId, lineId })}
            />
          )}
          {warehouseId && canRead && !pendingOnly && (
            <MergedDataTable<StockEventRowDto>
              data={rows}
              columns={columns}
              rowKey="id"
              groupKey="id"
              loading={events.isPending}
              isFetching={events.isFetching && !save.busy}
              emptyMessage="조건에 맞는 기록이 없어요"
              {...(denied
                ? { selectable: false }
                : {
                    selectable: true,
                    selectedRowKeys: picked,
                    onSelectedRowKeysChange: (keys) => {
                      if (!locked) setPicked(keys);
                    },
                    selectAllDisabled: locked,
                    isRowSelectable: (row) => isCancellable(row) && !locked,
                    unselectableLabel: (row) =>
                      row.receiptId ? '선택할 수 없음' : undefined,
                  })}
              onRowClick={openRow}
              getRowClassName={(row) =>
                row.receiptId ? 'bg-[#f9fafb]' : 'cursor-default!'
              }
            />
          )}
        </div>

        {shown && !pendingOnly && events.data && (
          <div className="flex justify-end px-1.5 py-3 text-[13px] text-[#222]">
            <span className="flex items-center gap-2">
              {PAGE_SIZE}개씩
              <SimplePagination
                currentPage={page}
                totalPages={lastPage}
                onPageChange={goPage}
                disabled={locked}
              />
            </span>
          </div>
        )}
      </div>

      {detail && warehouseId && canRead && (
        <ReceiptDetail
          key={`${warehouseId}:${detail.receiptId}`}
          warehouseId={warehouseId}
          receiptId={detail.receiptId}
          lineId={detail.lineId}
          onClose={closeDetail}
        />
      )}
      {confirming && canRead && (
        <ListDialog
          title="선택 취소"
          onClose={() => setConfirming(null)}
          locked={save.busy}
          className="sm:max-w-[420px]"
          footer={
            <>
              <button
                type="button"
                className={LIST_BUTTON_PRIMARY}
                disabled={save.busy || denied || targets.length === 0}
                onClick={cancelPicked}
              >
                취소하기
              </button>
              <button
                type="button"
                className={LIST_BUTTON}
                disabled={save.busy}
                autoFocus
                onClick={() => setConfirming(null)}
              >
                닫기
              </button>
            </>
          }
        >
          <p className="px-1 py-4 text-center text-[13px]">
            {`${confirming.length}건을 취소할까요? 반대 기록이 남아요`}
          </p>
          {save.error && (
            <p role="alert" className="pb-2 text-center text-[#a94442]">
              {save.error}
            </p>
          )}
        </ListDialog>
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
