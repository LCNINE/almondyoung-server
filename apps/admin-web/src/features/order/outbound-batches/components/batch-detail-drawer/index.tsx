'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { format } from 'date-fns';
import { CircleHelp, MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import { toast } from 'sonner';
import { type ParsedServerError } from '@/lib/api/server-error';
import { BatchBlockerPanel } from '../batch-blocker-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  getServerDenyMessage,
  parseServerError,
  useAddShipmentToBatch,
  useClaimBatchPacker,
  useClaimBatchPicker,
  useExcludeShipmentFromBatch,
  useFollowBatchScanRejections,
  useHandoffBatchWorkItem,
  useOutboundBatchEligibleShipments,
  useOutboundBatchV2,
  usePickingHandoff,
} from '@/lib/services/orders';
import type { OutboundBatchV2 } from '@/lib/types/dto/fulfillment';
import { cn } from '@/lib/utils';
import {
  ExcludeShipmentDialog,
  type ExcludeShipmentBox,
} from '../exclude-shipment-dialog';
import { pendingCancellationItems } from '@/lib/api/domains/orders/pending-cancellation.shape';
import type {
  PendingCancellation,
  ScanRejection,
} from '@/lib/types/dto/fulfillment';
import { BatchStatusBadge } from '../batch-status-badge';
import { useWarehouseCommandRetry } from '../../warehouse-command-retry';
import { PICKING_METHOD_LABELS } from '@/lib/utils/picking-method';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { ScanRejectionNotice } from '@/features/order/fulfillments/detail/scan-rejection-notice';
import {
  HandoffDialog,
  type HandoffClaim,
  type HandoffTarget,
} from './handoff-dialog';
import { orderNoLabel } from '@/lib/utils/order-no';
import { storedReasonText } from '@/features/order/fulfillments/detail/operation-reasons';

interface Props {
  batchId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function BatchDetailDrawer({ batchId, open, onOpenChange }: Props) {
  const { canRun } = usePermissionCheck();
  const {
    data: batch,
    dataUpdatedAt: batchUpdatedAt,
    isLoading,
    error: batchError,
    refetch,
  } = useOutboundBatchV2(batchId);
  const batchDenied = batchError ? parseServerError(batchError).denied : false;
  useFollowBatchScanRejections(batchId, batch, batchUpdatedAt);
  const closed = !!batch && isClosed(batch);
  const joinBlocked = batch ? joinBlockedReason(batch) : null;
  const acceptsShipments = !!batch && !closed && !joinBlocked;
  // 상자를 받는 배치에만, 받은 배치 시점마다 한 번 묻는다(서버가 창고의 상자를 하나씩 검사하는 조회다)
  const { data: candidates = [], isPending: eligiblePending } =
    useOutboundBatchEligibleShipments(batchId, {
      enabled: acceptsShipments,
      snapshotAt: batchUpdatedAt,
    });
  // 새 후보가 오기 전에는 앞 후보를 보여 주므로, 그사이 이 배치에 들어간 상자는 뺀다
  const inBatch = new Set(
    (batch?.workItems ?? [])
      .filter((item) => item.status !== 'completed' && item.status !== 'excluded')
      .map((item) => item.shipmentId)
  );
  const eligible = candidates.filter((item) => !inBatch.has(item.shipmentId));
  const addShipment = useAddShipmentToBatch();
  const excludeShipment = useExcludeShipmentFromBatch();
  const claimPicker = useClaimBatchPicker();
  const claimPacker = useClaimBatchPacker();
  const handoff = useHandoffBatchWorkItem();
  const pickingHandoff = usePickingHandoff();
  const [excluding, setExcluding] = useState<{
    id: string;
    shipmentId: string;
    trackingNo?: string | null;
    pendingCancellation?: PendingCancellation | null;
    box?: ExcludeShipmentBox;
  } | null>(null);
  const [handingOff, setHandingOff] = useState<{
    claim: HandoffClaim;
    itemId: string;
  } | null>(null);
  const [handoffSubmitting, setHandoffSubmitting] = useState(false);
  const retry = useWarehouseCommandRetry();
  const [blockerError, setBlockerError] = useState<ParsedServerError | null>(
    null
  );
  const noticeRequest = useRef(0);
  const canShowBlockerPanel = useRef(false);
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);
  const [addOpen, setAddOpen] = useState(false);
  const heldTotes = (batch?.toteAssignments ?? []).filter(
    (tote) => !tote.releasedAt
  );
  const [stageFilter, setStageFilter] = useState('전체');
  const visibleItems = (batch?.workItems ?? [])
    .filter(
      (item) =>
        WORK_ITEM_STAGES.find((stage) => stage.label === stageFilter)?.matches(
          item.status
        ) ?? true
    )
    .sort((a, b) => rowRank(a) - rowRank(b));

  useEffect(() => {
    canShowBlockerPanel.current = open && !!batch && !closed && addOpen;
  }, [open, batch, closed, addOpen]);

  useEffect(() => {
    setBlockerError(null);
    setAdding(false);
    addingRef.current = false;
    setAddOpen(false);
    setStageFilter('전체');

    return () => {
      noticeRequest.current += 1;
    };
  }, [batchId, open]);

  const workerName = useOperatorNames(
    (batch?.workItems ?? []).flatMap((item) => [
      item.pickerClaim.workerId,
      item.packerClaim.workerId,
      item.scanRejection?.actorId,
      item.scanRejection?.handedOff?.workerId,
    ])
  );
  const canAdd = canRun(useAddShipmentToBatch);
  const canClaimPicker = canRun(useClaimBatchPicker);
  const canClaimPacker = canRun(useClaimBatchPacker);
  const canHandoff = canRun(useHandoffBatchWorkItem);
  const canHandoffPicker = canRun(usePickingHandoff);
  // 창을 연 뒤 상자가 바뀔 수 있어 언제나 서버가 마지막으로 준 상태로 넘긴다
  const handoffItem = handingOff
    ? batch?.workItems.find((item) => item.id === handingOff.itemId)
    : undefined;
  const handoffOwner =
    handingOff && handoffItem
      ? handoffOwnerOf(handingOff.claim, handoffItem, !!batch?.inventorySession)
      : null;
  // 담당 때문에 막혔고 아직 넘기지 않았으면 막힌 그 작업자가 받을 사람일 때가 많다
  const handoffSuggestion =
    handoffItem?.scanRejection?.action === 'handoff_worker' &&
    !handoffItem.scanRejection.handedOff
      ? handoffItem.scanRejection.actorId
      : null;
  useEffect(() => {
    if (handingOff && batch && !handoffOwner) setHandingOff(null);
  }, [handingOff, batch, handoffOwner]);
  const canExclude = canRun(useExcludeShipmentFromBatch);
  const canWorkItemAction =
    canClaimPicker ||
    canClaimPacker ||
    canHandoff ||
    canHandoffPicker ||
    canExclude;

  const command = async <T,>(
    action: string,
    payload: T,
    run: (payload: T, key: string) => Promise<unknown>,
    successMessage = '명령을 접수했습니다. 서버 상태를 다시 확인합니다.'
  ): Promise<boolean> => {
    const handlesBlockers = action.startsWith('add:');
    if (handlesBlockers && addingRef.current) return false;

    const batchLabel = batch?.name || batch?.batchNumber || batchId;
    const requestedBatchId = batchId;
    const request = handlesBlockers ? ++noticeRequest.current : null;
    const excludeRequest = action.startsWith('exclude:') ? noticeRequest.current : null;

    if (handlesBlockers) {
      addingRef.current = true;
      setAdding(true);
    }

    try {
      await retry.execute(action, payload, run);

      if (request === noticeRequest.current || excludeRequest === noticeRequest.current) {
        setBlockerError(null);
      }

      if (handlesBlockers) {
        const { data: refreshedBatch } = await refetch();
        const stale = request !== noticeRequest.current;
        const started =
          (refreshedBatch?.id === requestedBatchId && refreshedBatch.startedAt) ||
          batch?.startedAt;
        const message = started
          ? '배치에 넣었어요. 송장 출력이 필요한 상자는 창고 담당자에게 프린터가 있는 창고 앱에서 송장을 출력한 뒤 피킹하도록 안내해 주세요.'
          : successMessage;

        toast.success(stale ? `요청 배치 ${batchLabel}: ${message}` : message);
      } else {
        toast.success(successMessage);
        await refetch();
      }

      return true;
    } catch (error) {
      if (request === noticeRequest.current) setBlockerError(null);

      const parsed = parseServerError(error);
      const { code, status } = parsed;
      const showBlockedToast = () => toast.error(`요청 배치 ${batchLabel}: ${getServerDenyMessage(error)}`, {
          duration: Infinity,
          closeButton: true,
          style: {
            maxHeight: '70vh',
            overflowY: 'auto',
            whiteSpace: 'pre-line',
          },
        });
      let blockerShownInPanel = false;

      if (
        handlesBlockers &&
        code === 'BATCH_JOIN_BLOCKED' &&
        request === noticeRequest.current &&
        canShowBlockerPanel.current
      ) {
        setBlockerError(parsed);
        blockerShownInPanel = true;
      } else if (handlesBlockers && code === 'BATCH_JOIN_BLOCKED') {
        showBlockedToast();
      } else {
        toast.error(
          status === 404
            ? '이미 끝났거나 배치에서 빠진 상자예요. 목록을 다시 불러왔어요.'
            : ((code && COMMAND_ERROR_MESSAGE[code]) ??
                getServerDenyMessage(error))
        );
      }

      const { data: refreshedBatch } = await refetch();
      if (
        blockerShownInPanel &&
        (request !== noticeRequest.current ||
          !canShowBlockerPanel.current ||
          (refreshedBatch && isClosed(refreshedBatch)))
      ) {
        if (request === noticeRequest.current) setBlockerError(null);
        showBlockedToast();
      }
      return false;
    } finally {
      if (request === noticeRequest.current) {
        addingRef.current = false;
        setAdding(false);
      }
    }
  };

  const handOff = async (target: HandoffTarget, reason: string) => {
    if (!handingOff || !handoffItem) return;
    const { claim } = handingOff;
    const item = handoffItem;
    const sessionId = batch?.inventorySession?.id;
    const word = claim === 'picker' ? '피킹' : '포장';
    // 상자 버전·받는 사람·사유가 다르면 다른 명령이다 — 거절된 앞 명령의 내용을 다시 보내지 않게 키에 넣는다
    const action = `handoff:${claim}:${item.id}:${item.leaseVersion}:${target.id}:${reason}`;
    const message = `${target.label}에게 ${word}을 넘겼어요.`;
    setHandoffSubmitting(true);
    const done =
      claim === 'picker' && sessionId
        ? await command(
            action,
            {
              batchId,
              sessionId,
              workItemId: item.id,
              shipmentId: item.shipmentId,
              targetWorkerId: target.id,
              expectedLeaseVersion: item.leaseVersion,
              reason,
            },
            (data, idempotencyKey) =>
              pickingHandoff.mutateAsync({ data, idempotencyKey }),
            message
          )
        : await command(
            action,
            {
              batchId,
              workItemId: item.id,
              data: {
                expectedLeaseVersion: item.leaseVersion,
                claimType: 'packer' as const,
                targetWorkerId: target.id,
                reason,
              },
            },
            (payload, idempotencyKey) =>
              handoff.mutateAsync({ ...payload, idempotencyKey }),
            message
          );
    setHandoffSubmitting(false);
    if (done) setHandingOff(null);
  };

  if (!open) return null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {excluding && (
        <ExcludeShipmentDialog
          trackingNo={excluding.trackingNo}
          box={excluding.box}
          defaultVoidWaybill={false}
          onClose={() => setExcluding(null)}
          onConfirm={(voidWaybill) =>
            void command(
              `exclude:${excluding.id}`,
              {
                batchId,
                shipmentId: excluding.shipmentId,
                reason: excluding.pendingCancellation
                  ? CANCEL_WAITING_EXIT_REASON
                  : WRONG_BOX_EXIT_REASON,
                voidWaybill,
              },
              (payload, idempotencyKey) =>
                excludeShipment.mutateAsync({ ...payload, idempotencyKey })
            )
          }
        />
      )}
      {handingOff && handoffItem && handoffOwner && (
        <HandoffDialog
          claim={handingOff.claim}
          itemLabel={orderLabel(handoffItem)}
          ownerId={handoffOwner}
          ownerName={workerName(handoffOwner) || '이름을 모르는 작업자'}
          suggestedWorkerId={handoffSuggestion}
          submitting={handoffSubmitting}
          onClose={() => setHandingOff(null)}
          onConfirm={(target, reason) => void handOff(target, reason)}
        />
      )}
      <SheetContent className="w-full overflow-auto sm:max-w-[1040px]">
        <SheetHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-2 pr-10">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <SheetTitle className="text-lg">
                {batch ? batch.name || batch.batchNumber : '배치 상세'}
              </SheetTitle>
              {batch && <BatchStatusBadge status={batch.status} />}
            </div>
            {batch && (
              <p className="mt-1.5 text-[13px] text-gray-600">
                {batchMetaText(batch)} ·{' '}
                <span className="font-mono text-xs text-muted-foreground">
                  {batch.batchNumber}
                </span>
              </p>
            )}
          </div>
          {batch && !closed && (
            <Button
              size="sm"
              variant="outline"
              aria-expanded={addOpen}
              onClick={() => setAddOpen((value) => !value)}
            >
              상자 추가
            </Button>
          )}
        </SheetHeader>
        {batchError && !batch ? (
          <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
            <p className="text-base font-bold">
              {batchDenied ? '이 배치를 볼 권한이 없어요' : '배치를 찾을 수 없어요'}
            </p>
            <p className="text-[13px] text-gray-600">
              {batchDenied
                ? '관리자에게 출고 배치 보기 권한을 요청해 주세요.'
                : '주소의 배치가 없거나 이미 지워졌어요.'}
            </p>
            <Button size="sm" className="mt-2" onClick={() => onOpenChange(false)}>
              목록으로
            </Button>
          </div>
        ) : isLoading || !batch ? (
          <p className="px-4 text-sm text-muted-foreground">
            배치를 불러오는 중…
          </p>
        ) : (
          <div className="flex flex-col gap-4 px-4 pb-6">
            {!closed && addOpen && (
              <>
                <section className="space-y-3 rounded-md border p-3">
                  <h3 className="font-medium">추가할 수 있는 상자</h3>
                  {blockerError && (
                    <BatchBlockerPanel error={blockerError} title="넣지 못했어요" />
                  )}
                  {joinBlocked ? (
                    <p className="text-sm text-muted-foreground">{joinBlocked}</p>
                  ) : eligiblePending ? (
                    <p className="text-sm text-muted-foreground">
                      추가할 수 있는 상자를 확인하는 중…
                    </p>
                  ) : eligible.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      추가할 수 있는 상자가 없습니다. 상자 찾기에서 계획 확정과 운송장 발급을 마친 상자만 나와요.
                    </p>
                  ) : (
                    <div className="max-h-48 overflow-auto rounded border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>주문 · 상품</TableHead>
                            <TableHead>운송장</TableHead>
                            <TableHead className="text-right">수량</TableHead>
                            {canAdd && <TableHead />}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {eligible.map((item) => (
                            <TableRow key={item.shipmentId}>
                              <TableCell>
                                <Link
                                  className="font-medium hover:underline"
                                  href={`/order/fulfillments?shipmentId=${item.shipmentId}`}
                                  title={`상자 ${item.shipmentId} · manifest v${item.manifestVersion} / reservation v${item.reservationVersion}`}
                                >
                                  {item.displayOrderNo ? orderNoLabel(item.displayOrderNo) : '주문번호 없음'}
                                </Link>
                                <p className="text-xs text-muted-foreground">
                                  {item.itemSummary}
                                </p>
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {item.trackingNo}
                              </TableCell>
                              <TableCell className="text-right">
                                {item.totalQty}
                              </TableCell>
                              {canAdd && (
                                <TableCell>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={adding}
                                    onClick={() =>
                                      command(
                                        `add:${item.shipmentId}`,
                                        { batchId, shipmentId: item.shipmentId },
                                        (data, idempotencyKey) =>
                                          addShipment.mutateAsync({
                                            ...data,
                                            idempotencyKey,
                                          })
                                      )
                                    }
                                  >
                                    {adding ? '처리 중…' : '추가'}
                                  </Button>
                                </TableCell>
                              )}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </section>
              </>
            )}

            <section className="space-y-3">
              <div className="grid grid-cols-4 overflow-hidden rounded-md border sm:grid-cols-7">
                {WORK_ITEM_STAGES.map((stage) => (
                  <button
                    key={stage.label}
                    type="button"
                    aria-pressed={stageFilter === stage.label}
                    onClick={() => setStageFilter(stage.label)}
                    className={cn(
                      'border-r bg-white px-3 py-2 text-left last:border-r-0',
                      stageFilter === stage.label && 'shadow-[inset_0_-3px_0_#374151]'
                    )}
                  >
                    <span className="block text-xs text-gray-500">{stage.label}</span>
                    <span className="block text-lg font-bold text-gray-900">
                      {' '}
                      {batch.workItems.filter((item) => stage.matches(item.status)).length}
                    </span>
                  </button>
                ))}
              </div>
              <div className="overflow-auto rounded border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>주문번호</TableHead>
                      <TableHead>상품</TableHead>
                      <TableHead className="text-right">수량</TableHead>
                      <TableHead>송장번호</TableHead>
                      <TableHead>상태</TableHead>
                      <TableHead>피킹</TableHead>
                      <TableHead>포장</TableHead>
                      {canWorkItemAction && (
                        <TableHead>
                          <span className="flex items-center gap-1">
                            작업
                            <HelpTip label="작업 버튼 안내">
                              <p>보통은 창고 앱에서 송장을 찍으면 담당이 자동으로 정해져요.</p>
                              <p>맡기 버튼은 앱을 못 쓸 때만 눌러요.</p>
                              <p>넘기기는 근무 교대처럼 맡은 사람이 끝까지 못 할 때 다른 작업자에게 넘기는 거예요.</p>
                              <p>배치에서 빼기는 상자를 잘못 넣었을 때 써요.</p>
                              <p>부분 취소를 기다리는 상자는 빼는 것 말고 할 일이 없어 «배치에서 빼기»만 보여요.</p>
                            </HelpTip>
                          </span>
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleItems.map((item) => (
                      <TableRow
                        key={item.id}
                        className={cn(item.recoveryReason && 'bg-red-50/60')}
                      >
                        <TableCell>
                          <Link
                            className="font-semibold text-[#1c84c6] hover:underline"
                            href={`/order/fulfillments?shipmentId=${item.shipmentId}`}
                          >
                            {item.displayOrderNo ? orderNoLabel(item.displayOrderNo) : '주문번호 없음'}
                          </Link>
                        </TableCell>
                        <TableCell className="max-w-48 truncate" title={item.itemSummary}>
                          {item.itemSummary}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {item.totalQty ?? '-'}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {item.trackingNo ?? '-'}
                        </TableCell>
                        <TableCell>
                          <span
                            className={cn(
                              'whitespace-nowrap',
                              item.recoveryReason
                                ? 'font-semibold text-red-600'
                                : (STATUS_TONE[item.status] ?? 'text-gray-500')
                            )}
                          >
                            {item.recoveryReason
                              ? '복구 필요'
                              : (WORK_ITEM_STATUS_LABEL[item.status] ?? item.status)}
                          </span>
                          {(item.exclusionReason || item.recoveryReason) && (
                            <p className="mt-0.5 text-[11px] text-gray-500">
                              {item.exclusionReason ? storedReasonText(item.exclusionReason) : item.recoveryReason}
                            </p>
                          )}
                          {item.pendingCancellation && (
                            <div className="mt-1 max-w-60 space-y-0.5">
                              <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">
                                취소 대기
                              </Badge>
                              <p className="text-xs text-amber-800 whitespace-normal break-keep">
                                {pendingCancellationItems(item.pendingCancellation)} 취소 —{' '}
                                {item.status === 'withdrawing'
                                  ? '빼는 중이에요. 물류앱에서 송장을 찍고 꺼낸 상품을 되돌림 바구니에 넣으면 끝나요'
                                  : '현장에서 빼야 끝나요. 물류앱 F11 또는 «배치에서 빼기»'}
                              </p>
                            </div>
                          )}
                          {item.scanRejection && (
                            <ScanRejectionNotice
                              compact
                              rejection={item.scanRejection}
                              workerName={workerName(item.scanRejection.actorId)}
                              handoffWorkerName={workerName(
                                item.scanRejection.handedOff?.workerId
                              )}
                            >
                              <ScanRejectionBatchStep
                                rejection={item.scanRejection}
                                shipmentId={item.shipmentId}
                                tote={
                                  batch.toteAssignments.find(
                                    (tote) =>
                                      tote.shipmentId === item.shipmentId &&
                                      !tote.releasedAt
                                  )?.toteBarcode
                                }
                                canHandoff={
                                  canWorkItemAction &&
                                  !item.pendingCancellation &&
                                  ((canHandoffPicker &&
                                    !!handoffOwnerOf(
                                      'picker',
                                      item,
                                      !!batch.inventorySession
                                    )) ||
                                  (canHandoff &&
                                    !!handoffOwnerOf(
                                      'packer',
                                      item,
                                      !!batch.inventorySession
                                    )))
                                }
                              />
                            </ScanRejectionNotice>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          <ClaimCell claim={item.pickerClaim} workerName={workerName} />
                        </TableCell>
                        <TableCell className="text-xs">
                          <ClaimCell claim={item.packerClaim} workerName={workerName} />
                        </TableCell>
                        {canWorkItemAction && (
                          <TableCell>
                            <div className="flex items-center justify-end gap-1">
                              {!item.pendingCancellation &&
                                !hasWorkItemAction(item.status) && (
                                <span className="text-muted-foreground">-</span>
                              )}
                              {item.pendingCancellation &&
                                !(canExclude && EXCLUDABLE.includes(item.status)) && (
                                  <span className="text-xs text-muted-foreground">
                                    {cancelWaitingIdleText(item.status)}
                                  </span>
                                )}
                              {!item.pendingCancellation &&
                                canClaimPicker &&
                                PICKER_CLAIMABLE.includes(item.status) && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-xs"
                                onClick={() =>
                                  command(
                                    `picker:${item.id}`,
                                    {
                                      batchId,
                                      workItemId: item.id,
                                      data: {
                                        expectedLeaseVersion: item.leaseVersion,
                                      },
                                    },
                                    (payload, idempotencyKey) =>
                                      claimPicker.mutateAsync({
                                        ...payload,
                                        idempotencyKey,
                                      })
                                  )
                                }
                              >
                                내가 피킹 맡기
                              </Button>
                              )}
                              {!item.pendingCancellation &&
                                canClaimPacker &&
                                PACKER_CLAIMABLE.includes(item.status) && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-xs"
                                onClick={() =>
                                  command(
                                    `packer:${item.id}`,
                                    {
                                      batchId,
                                      workItemId: item.id,
                                      data: {
                                        expectedLeaseVersion: item.leaseVersion,
                                      },
                                    },
                                    (payload, idempotencyKey) =>
                                      claimPacker.mutateAsync({
                                        ...payload,
                                        idempotencyKey,
                                      })
                                  )
                                }
                              >
                                내가 포장 맡기
                              </Button>
                              )}
                              {canExclude &&
                                EXCLUDABLE.includes(item.status) &&
                                item.pendingCancellation && (
                                  <Button size="sm" onClick={() => setExcluding({ ...item, box: excludeBoxOf(item) })}>
                                    배치에서 빼기
                                  </Button>
                                )}
                              {(!item.pendingCancellation &&
                                ((canHandoffPicker &&
                                  !!handoffOwnerOf('picker', item, !!batch.inventorySession)) ||
                                  (canHandoff &&
                                    !!handoffOwnerOf('packer', item, !!batch.inventorySession)) ||
                                  (canExclude && EXCLUDABLE.includes(item.status)))) && (
                                <RowMenu>
                              {!item.pendingCancellation &&
                                canHandoffPicker &&
                                handoffOwnerOf(
                                  'picker',
                                  item,
                                  !!batch.inventorySession
                                ) && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="justify-start"
                                    onClick={() =>
                                      setHandingOff({
                                        claim: 'picker',
                                        itemId: item.id,
                                      })
                                    }
                                  >
                                    피킹 넘기기
                                  </Button>
                                )}
                              {!item.pendingCancellation &&
                                canHandoff &&
                                handoffOwnerOf(
                                  'packer',
                                  item,
                                  !!batch.inventorySession
                                ) && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="justify-start"
                                    onClick={() =>
                                      setHandingOff({
                                        claim: 'packer',
                                        itemId: item.id,
                                      })
                                    }
                                  >
                                    포장 넘기기
                                  </Button>
                                )}
                              {canExclude &&
                                EXCLUDABLE.includes(item.status) && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="justify-start text-red-600 hover:text-red-700"
                                    onClick={() => setExcluding({ ...item, box: excludeBoxOf(item) })}
                                  >
                                    배치에서 빼기
                                  </Button>
                                )}
                                </RowMenu>
                              )}
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>

            {(batch.inventorySession || heldTotes.length > 0) && (
              <section className="space-y-2">
                <div className="flex items-baseline gap-2.5">
                  <h3 className="text-[15px] font-semibold">현장 바구니</h3>
                  {batch.inventorySession && (
                  <span className="text-xs text-gray-500">
                    꺼낸 수량 {batch.inventorySession.handedInQty} · 포장 끝{' '}
                    {batch.inventorySession.settledQty} · 되돌림{' '}
                    {batch.inventorySession.returnedQty} · 부족{' '}
                    {batch.inventorySession.shortageQty}
                  </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {heldTotes.map((tote) => {
                      const item = batch.workItems.find(
                        (entry) => entry.shipmentId === tote.shipmentId
                      );

                      return (
                        <div
                          key={tote.id}
                          className="min-w-36 rounded-md border px-3 py-2 text-[13px]"
                        >
                          <p className="font-mono font-semibold">{tote.toteBarcode}</p>
                          <p className="mt-0.5 text-xs text-gray-600">
                            {item ? orderLabel(item) : '주문번호 없음'}
                            {item &&
                              ` · ${WORK_ITEM_STATUS_LABEL[item.status] ?? item.status}`}
                          </p>
                        </div>
                      );
                    })}
                </div>
              </section>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** 누르면 열리고(폰) 마우스를 올려도 열린다(PC) */
function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={label}
        className="text-muted-foreground hover:text-foreground"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        // 올려서 이미 열린 걸 클릭이 다시 닫지 않게 — 닫기는 바깥을 누르면 된다
        onClick={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
      >
        <CircleHelp className="size-4" />
      </PopoverTrigger>
      <PopoverContent side="top" className="w-72 space-y-1 text-sm leading-relaxed">
        {children}
      </PopoverContent>
    </Popover>
  );
}

const WORK_ITEM_STAGES: { label: string; matches: (status: string) => boolean }[] = [
  { label: '전체', matches: () => true },
  { label: '대기', matches: (status) => status === 'queued' },
  {
    label: '피킹 중',
    matches: (status) => status === 'picking' || status === 'short_pick_recovery',
  },
  { label: '포장 대기', matches: (status) => status === 'ready_to_pack' },
  { label: '검수 중', matches: (status) => status === 'packing' },
  { label: '완료', matches: (status) => status === 'completed' },
  {
    label: '빠짐',
    matches: (status) => status === 'excluded' || status === 'withdrawing',
  },
];

const STATUS_TONE: Record<string, string> = {
  queued: 'text-gray-500',
  picking: 'font-semibold text-gray-900',
  short_pick_recovery: 'font-semibold text-red-600',
  ready_to_pack: 'font-semibold text-gray-900',
  packing: 'font-semibold text-gray-900',
  completed: 'text-gray-500',
  withdrawing: 'text-gray-400',
  excluded: 'text-gray-400 line-through',
};

const ROW_ORDER = [
  'short_pick_recovery',
  'picking',
  'ready_to_pack',
  'packing',
  'queued',
  'completed',
  'withdrawing',
  'excluded',
];

/** 손봐야 할 상자가 위로 오게 단계 순으로 줄을 세운다 */
function rowRank(item: WorkItem): number {
  if (item.recoveryReason) return -1;
  const rank = ROW_ORDER.indexOf(item.status);

  return rank === -1 ? ROW_ORDER.length : rank;
}

function batchMetaText(batch: OutboundBatchV2): string {
  const parts = [
    batch.warehouse?.name || batch.warehouseId,
    PICKING_METHOD_LABELS[batch.pickingMethod],
  ];
  if (batch.cartCapacity !== null) parts.push(`바구니 ${batch.cartCapacity}개`);

  parts.push(
    batch.startedAt
      ? `피킹 시작 ${format(new Date(batch.startedAt), 'MM/dd HH:mm')}`
      : '피킹 시작 전'
  );

  return parts.join(' · ');
}

const WORK_ITEM_STATUS_LABEL: Record<string, string> = {
  queued: '대기',
  picking: '피킹 중',
  ready_to_pack: '포장 대기',
  packing: '검수 중',
  completed: '완료',
  short_pick_recovery: '결품 처리 중',
  excluded: '빠짐',
  withdrawing: '빠지는 중',
};

// 서버 판정(core outbound-batch-orchestrator 의 assertClaimable·handoff, WITHDRAWABLE_WORK_ITEM_STATUSES)과 같은 범위
const PICKER_CLAIMABLE = ['queued', 'picking'];
const PACKER_CLAIMABLE = ['ready_to_pack', 'packing'];
// 출고 준비가 «배치에서 빠져 돌아온 상자»의 뺀 곳·사유를 이 고정 문구로 읽는다
const WRONG_BOX_EXIT_REASON = '잘못 넣은 상자';
const CANCEL_WAITING_EXIT_REASON = '부분 취소로 뺌';

const EXCLUDABLE = ['queued', 'picking', 'ready_to_pack', 'packing'];

function hasWorkItemAction(status: string): boolean {
  return [...PICKER_CLAIMABLE, ...PACKER_CLAIMABLE].includes(status);
}

// 취소를 기다리는 상자는 빼기만 남기므로, 빼기를 못 할 때 그 까닭을 말한다
function cancelWaitingIdleText(status: string): string {
  if (status === 'withdrawing') return '빼는 중이라 할 작업이 없어요';
  if (EXCLUDABLE.includes(status)) return '배치에서 빼기 권한이 없어요';
  return '지금은 할 수 있는 작업이 없어요';
}

type WorkItem = OutboundBatchV2['workItems'][number];

function isClosed(batch: OutboundBatchV2): boolean {
  return batch.status === 'completed' || batch.status === 'canceled';
}

/**
 * 아직 열린 배치가 지금 상자를 받지 못하면 그 이유. 서버 판정(core outbound-batch-orchestrator 의 addShipment)과 같다 —
 * 시작된 배치는 재고 작업이 진행 중일 때만, 바구니 정원이 있는 배치는 남은 바구니가 있을 때만 받는다.
 * 끝났거나 취소된 배치는 이 절을 아예 보이지 않는다.
 */
function joinBlockedReason(batch: OutboundBatchV2): string | null {
  if (batch.startedAt && batch.inventorySession?.status !== 'active') {
    return batch.inventorySession?.status === 'recovery_required'
      ? '재고 작업 복구가 끝나야 상자를 더 넣을 수 있어요.'
      : '지금은 상자를 더 넣을 수 없어요.';
  }
  if (batch.pickingMethod === 'multi_order' && batch.cartCapacity !== null) {
    const holding = batch.workItems.filter(
      (item) => item.status !== 'completed' && item.status !== 'excluded'
    ).length;
    if (holding >= batch.cartCapacity) {
      return `바구니 ${batch.cartCapacity}개가 모두 차서 상자를 더 넣을 수 없어요.`;
    }
  }
  return null;
}

function excludeBoxOf(item: WorkItem): ExcludeShipmentBox {
  return {
    orderLabel: orderLabel(item),
    itemSummary: item.itemSummary ?? '',
    totalQty: item.totalQty,
    stageLabel: item.recoveryReason
      ? '복구 필요'
      : (WORK_ITEM_STATUS_LABEL[item.status] ?? item.status),
    started: item.status !== 'queued',
  };
}

function orderLabel(item: WorkItem): string {
  return item.displayOrderNo ? orderNoLabel(item.displayOrderNo) : '주문번호 없음';
}

/**
 * 넘길 수 있으면 지금 맡은 사람. 피킹은 들고 있는 재고도 함께 옮기므로 재고 작업이 시작된 배치에서만 넘긴다
 * (서버: 피킹은 picking 상태, 포장은 packing 상태에서 맡은 사람이 있을 때만).
 */
function handoffOwnerOf(
  claim: HandoffClaim,
  item: WorkItem,
  hasInventorySession: boolean
): string | null {
  if (claim === 'picker') {
    return item.status === 'picking' && hasInventorySession
      ? item.pickerClaim.workerId
      : null;
  }
  return item.status === 'packing' ? item.packerClaim.workerId : null;
}

/** 자주 안 쓰는 일(넘기기·빼기)은 줄마다 버튼을 쌓지 않고 ⋯ 안에 둔다 */
function RowMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className="h-7 w-7 p-0" aria-label="더 할 일">
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-auto min-w-36 flex-col p-1"
        onClickCapture={() => setOpen(false)}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** 맡은 사람 이름과 맡은 시각. 이름을 모르면(직원 목록을 볼 권한이 없으면) 상태만 */
function ClaimCell({
  claim,
  workerName,
}: {
  claim: WorkItem['pickerClaim'];
  workerName: (id: string | null | undefined) => string;
}) {
  const name = workerName(claim.workerId);
  if (claim.state === 'unclaimed') return <span className="text-gray-400">-</span>;
  if (!name) return <>{CLAIM_STATE_LABEL[claim.state] ?? claim.state}</>;

  return (
    <span className="whitespace-nowrap">
      {name}
      {claim.claimedAt && (
        <span className="ml-1 text-gray-400">{clockText(claim.claimedAt)}</span>
      )}
      {claim.state === 'expired' && (
        <span className="ml-1 text-[11px] text-gray-500">응답 없음</span>
      )}
    </span>
  );
}

function clockText(at: string): string {
  return format(new Date(at), 'HH:mm');
}

const COMMAND_ERROR_MESSAGE: Record<string, string> = {
  WORK_ITEM_NOT_CLAIMABLE: '지금 단계에서는 맡을 수 없는 상자예요. 목록을 다시 불러왔어요.',
  WORK_ITEM_HANDOFF_REQUIRED: '다른 작업자가 맡고 있어요. 그 작업자에게 넘겨받아 주세요.',
  WORK_ITEM_CLAIM_NOT_ACTIVE: '포장 중인 담당자가 없어서 넘길 수 없어요.',
  WORK_ITEM_STALE_LEASE_VERSION: '그사이 상자 상태가 바뀌었어요. 목록을 다시 불러왔어요.',
  WORKER_ACTIVE_CLAIM_EXISTS: '받을 작업자가 다른 상자를 맡고 있어요. 그 상자를 끝내거나 넘긴 뒤 다시 해 주세요.',
  PICKING_HANDOFF_NOT_ACTIVE: '피킹 중인 담당자가 없어서 넘길 수 없어요. 목록을 다시 불러왔어요.',
  PICKING_HANDOFF_STALE: '그사이 상자 상태가 바뀌었어요. 목록을 다시 불러왔어요.',
};

const CLAIM_STATE_LABEL: Record<string, string> = {
  unclaimed: '아직 없음',
  active: '맡음',
  expired: '응답 없음',
  released: '이전 담당',
};

/** 배치 상세에서 물류앱 막힘을 푸는 곳 — 담당은 이 줄의 넘기기, 바구니는 아래 바구니 목록, 나머지는 상자 상세 */
function ScanRejectionBatchStep({
  rejection,
  shipmentId,
  tote,
  canHandoff,
}: {
  rejection: ScanRejection;
  shipmentId: string;
  tote?: string;
  canHandoff: boolean;
}) {
  if (rejection.action === 'release_tote' && tote) {
    return (
      <p className="break-keep">
        아래 바구니 목록에서 <span className="font-mono">{tote}</span> 를
        확인해 주세요.
      </p>
    );
  }
  if (rejection.action === 'handoff_worker' && canHandoff) {
    return <p className="break-keep">이 줄의 «넘기기»로 담당을 바꿔 주세요.</p>;
  }
  return (
    <Link
      className="whitespace-nowrap underline underline-offset-2"
      href={`/order/fulfillments?shipmentId=${encodeURIComponent(shipmentId)}`}
    >
      상자 상세에서 확인
    </Link>
  );
}
