'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  CS_TITLE,
  LIST_FORM_TABLE,
  LIST_SMALL,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCancelInbound,
  useCancelPurchaseOrderReceiptLine,
  useInboundLineState,
  useInboundReceipts,
  useInboundWorkLogs,
  useReturnInbound,
  useUpdateInboundLineMemo,
} from '@/lib/services/inventory';
import type {
  InboundReceiptHistoryDto,
  InboundReceiptHistoryLineDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { LoadError } from '../../../status/components/load-error';
import { occurredText } from '../../../status/utils/event-row';
import {
  INBOUND_SHIPMENT_CANCEL_NOTICE,
  receiptLineCancelRoute,
  receiptLineName,
  type LineLimit,
} from '../../lib/receipt-line-cancel';
import {
  isCanceledLine,
  lineStateText,
  pendingText,
  SOURCE_LABELS,
  workLogRows,
} from '../../lib/receipt-text';
import { CancelDialog } from '../line-action-menu/cancel-dialog';
import { MemoDialog } from '../line-action-menu/memo-dialog';
import { ReturnDialog } from '../line-action-menu/return-dialog';

const LOG_LIMIT = 100;

const ACTION = cn(
  LIST_SMALL,
  'aria-disabled:cursor-not-allowed aria-disabled:text-[#aaa] aria-disabled:hover:bg-white'
);

type LineAction = 'return' | 'cancel' | 'memo';
type OnAction = (lineId: string, action: LineAction) => void;

type Props = {
  warehouseId: string;
  receiptId: string;
  lineId?: string | null;
  onClose: () => void;
};

export function ReceiptDetail({
  warehouseId,
  receiptId,
  lineId = null,
  onClose,
}: Props) {
  const [active, setActive] = useState<{
    lineId: string;
    action: LineAction;
  } | null>(null);
  const { blockedReason } = usePermissionCheck();
  const missingNotified = useRef<string | null>(null);

  const receipts = useInboundReceipts({
    warehouseId,
    receiptId,
    status: 'all',
    limit: 1,
  });
  const receipt = receipts.data?.items[0] ?? null;
  const refreshing = receipts.fetchStatus !== 'idle' || receipts.isError;
  const missing = receipts.isSuccess && !receipt && !refreshing;

  useEffect(() => {
    if (!missing || missingNotified.current === receiptId) return;

    missingNotified.current = receiptId;
    toast.error('입고 기록을 찾지 못했어요');
    onClose();
  }, [missing, receiptId, onClose]);

  const activeLine =
    receipt?.lines.find((line) => line.id === active?.lineId) ?? null;

  const limited = active && active.action !== 'memo' ? activeLine : null;
  const state = useInboundLineState(limited?.id ?? null, warehouseId);
  const limitOf = (max: number | undefined): LineLimit | null =>
    limited && state.data && max !== undefined
      ? {
          max,
          onShelf: !limited.isStagingOrigin,
          heldBy: state.data.cancelReservations?.heldBy ?? [],
        }
      : null;
  const limitProps = {
    limitError: state.error,
    onRetryLimit: () => void state.refetch(),
    refreshing: refreshing || state.fetchStatus !== 'idle' || state.isError,
  };

  const cancelDenied = blockedReason(
    receiptLineCancelRoute(activeLine?.source) === 'purchase_order'
      ? useCancelPurchaseOrderReceiptLine
      : useCancelInbound
  );

  const closeAction = (open: boolean) => {
    if (!open) setActive(null);
  };

  if (missing) return null;

  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <SheetContent
          aria-describedby={undefined}
          className="w-full gap-0 overflow-y-auto text-[13px] text-[#222] sm:max-w-[620px]"
        >
          <SheetHeader className="border-b border-[#dbdbdb] px-4 py-3">
            <SheetTitle>입고 상세</SheetTitle>
          </SheetHeader>

          <div className="flex flex-col gap-4 p-4">
            {receipts.isError && (
              <LoadError
                title="입고 기록을 불러오지 못했어요"
                error={receipts.error}
                onRetry={() => void receipts.refetch()}
              />
            )}
            {!receipt && receipts.isFetching && (
              <p className="text-[#6b7280]">불러오는 중이에요</p>
            )}
            {receipt && (
              <>
                <Summary receipt={receipt} />
                <Lines
                  lines={receipt.lines}
                  focusLineId={lineId}
                  refreshing={refreshing}
                  onAction={(id, action) => setActive({ lineId: id, action })}
                />
                <WorkLogs
                  warehouseId={warehouseId}
                  receiptId={receiptId}
                  lines={receipt.lines}
                />
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <ReturnDialog
        {...limitProps}
        line={
          activeLine && { id: activeLine.id, name: receiptLineName(activeLine) }
        }
        limit={limitOf(state.data?.returnableQty)}
        denied={blockedReason(useReturnInbound)}
        open={active?.action === 'return'}
        onOpenChange={closeAction}
      />
      <CancelDialog
        {...limitProps}
        line={activeLine}
        limit={limitOf(state.data?.cancelableQty)}
        denied={cancelDenied}
        open={active?.action === 'cancel'}
        onOpenChange={closeAction}
      />
      <MemoDialog
        line={activeLine}
        refreshing={refreshing}
        denied={blockedReason(useUpdateInboundLineMemo)}
        open={active?.action === 'memo'}
        onOpenChange={closeAction}
      />
    </>
  );
}

function Summary({ receipt }: { receipt: InboundReceiptHistoryDto }) {
  const operatorName = useOperatorNames([receipt.actorId]);
  const source = receipt.lines[0]?.source;
  const totalQuantity = receipt.lines.reduce(
    (sum, line) => sum + line.quantity,
    0
  );

  return (
    <table
      className={cn(LIST_FORM_TABLE, '[&_td]:px-3 [&_th]:w-[88px] [&_th]:px-3')}
    >
      <tbody>
        <tr>
          <th scope="row">입고 일시</th>
          <td>{occurredText(receipt.occurredAt)}</td>
        </tr>
        <tr>
          <th scope="row">들어온 곳</th>
          <td>{source ? SOURCE_LABELS[source] : '-'}</td>
        </tr>
        <tr>
          <th scope="row">작업자</th>
          <td>{operatorName(receipt.actorId) || '-'}</td>
        </tr>
        <tr>
          <th scope="row">총 수량</th>
          <td>{totalQuantity.toLocaleString('ko-KR')}개</td>
        </tr>
      </tbody>
    </table>
  );
}

function Lines({
  lines,
  focusLineId,
  refreshing,
  onAction,
}: {
  lines: InboundReceiptHistoryLineDto[];
  focusLineId: string | null;
  refreshing: boolean;
  onAction: OnAction;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className={CS_TITLE}>함께 입고한 상품 {lines.length}개</h3>
      <ul aria-label="함께 입고한 상품" className="flex flex-col gap-2">
        {lines.map((line) => (
          <LineItem
            key={line.id}
            line={line}
            focused={line.id === focusLineId}
            refreshing={refreshing}
            onAction={onAction}
          />
        ))}
      </ul>
    </section>
  );
}

function LineItem({
  line,
  focused,
  refreshing,
  onAction,
}: {
  line: InboundReceiptHistoryLineDto;
  focused: boolean;
  refreshing: boolean;
  onAction: OnAction;
}) {
  const { canRun } = usePermissionCheck();
  const route = receiptLineCancelRoute(line.source);
  const fromShipment = route === 'inbound_shipment';
  const canCancel = canRun(
    route === 'purchase_order'
      ? useCancelPurchaseOrderReceiptLine
      : useCancelInbound
  );
  const canceled = isCanceledLine(line);

  const run = (action: LineAction) => {
    if (!refreshing) onAction(line.id, action);
  };

  const optionName = line.skuName ?? `${line.skuId.slice(0, 8)}…`;
  const productName = line.groupName || optionName;
  const fullName = receiptLineName(line) ?? optionName;
  const state = lineStateText(line);
  const pending = pendingText(line);

  return (
    <li
      aria-current={focused || undefined}
      className={cn(
        'flex items-start justify-between gap-2.5 border border-[#cecece] px-3 py-2.5',
        focused && 'border-2 border-[#1c84c6] px-[11px] py-[9px]'
      )}
    >
      <div className="flex min-w-0 flex-col">
        <strong className="text-[14px]">{productName}</strong>
        {optionName !== productName && <span>{optionName}</span>}
        <span>
          {pending ? state.slice(0, -pending.length) : state}
          {pending && <b>{pending}</b>}
        </span>
        {line.memo && <span className="text-[#6b7280]">메모: {line.memo}</span>}
        {fromShipment && (
          <span className="text-[#6b7280]">
            {INBOUND_SHIPMENT_CANCEL_NOTICE}
          </span>
        )}
      </div>

      <div className="flex shrink-0 gap-1">
        {canRun(useReturnInbound) && (
          <button
            type="button"
            className={ACTION}
            disabled={canceled}
            aria-disabled={refreshing || undefined}
            aria-label={`${fullName} 회송`}
            onClick={() => run('return')}
          >
            회송
          </button>
        )}
        {!fromShipment && canCancel && (
          <button
            type="button"
            className={ACTION}
            disabled={canceled}
            aria-disabled={refreshing || undefined}
            aria-label={`${fullName} 취소`}
            onClick={() => run('cancel')}
          >
            취소
          </button>
        )}
        {canRun(useUpdateInboundLineMemo) && (
          <button
            type="button"
            className={ACTION}
            disabled={canceled}
            aria-disabled={refreshing || undefined}
            aria-label={`${fullName} 메모`}
            onClick={() => run('memo')}
          >
            메모
          </button>
        )}
      </div>
    </li>
  );
}

function WorkLogs({
  warehouseId,
  receiptId,
  lines,
}: {
  warehouseId: string;
  receiptId: string;
  lines: InboundReceiptHistoryLineDto[];
}) {
  const logs = useInboundWorkLogs({ warehouseId, receiptId, limit: LOG_LIMIT });
  const empty = logs.data?.items.length === 0;

  return (
    <section className="flex flex-col gap-2">
      <h3 className={CS_TITLE}>작업 로그</h3>
      {logs.isError && (
        <LoadError
          title="작업 로그를 불러오지 못했어요"
          error={logs.error}
          onRetry={() => void logs.refetch()}
        />
      )}
      {logs.isLoading && <p className="text-[#6b7280]">불러오는 중이에요</p>}
      {empty && <p className="text-[#6b7280]">작업 로그가 없어요</p>}
      {logs.data && logs.data.items.length >= LOG_LIMIT && (
        <p className="text-[#6b7280]">최근 {LOG_LIMIT}건만 보여요</p>
      )}
      {logs.data && !empty && (
        <table aria-label="작업 로그" className={LIST_TABLE}>
          <thead>
            <tr>
              <th scope="col">일시</th>
              <th scope="col">작업</th>
              <th scope="col">옵션명</th>
              <th scope="col">수량</th>
              <th scope="col">선반</th>
            </tr>
          </thead>
          <tbody>
            {workLogRows(logs.data.items, lines).map((row) => (
              <tr key={row.id}>
                <td className="whitespace-nowrap text-center">{row.at}</td>
                <td className="whitespace-nowrap text-center">{row.work}</td>
                <td>{row.name}</td>
                <td className="text-right">
                  {row.quantity?.toLocaleString('ko-KR') ?? '-'}
                </td>
                <td className="text-center">{row.shelf}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
