'use client';

import { useState } from 'react';
import dayjs from 'dayjs';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import {
  cancelRequestFromAmendment,
  cancelRequestLine,
} from '@/lib/api/domains/orders/cancel-request.shape';
import {
  blockerCodes,
  blockerLabel,
  dismissedLabel,
  summarizeDelta,
} from '@/lib/api/domains/orders/sales-order-amendments.shape';
import {
  useSalesOrder,
  useSalesOrderAmendments,
  useSalesOrderShipmentOperations,
} from '@/lib/services/orders';
import type { SalesOrderBusinessTimelineItemDto } from '@/lib/types/dto/orders';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { OrderLineRow } from '../../hooks/use-order-rows';
import {
  EFFECT_STATUS_LABELS,
  ENTITY_TYPE_LABELS,
  RELATION_LABELS,
} from '../../utils/timeline-labels';
import { ShipmentOperationItem } from '../shipment-operation-item';

function TimelineItem({ item }: { item: SalesOrderBusinessTimelineItemDto }) {
  const [showRaw, setShowRaw] = useState(false);

  const metaEvent =
    typeof item.metadata?.event === 'string' ? item.metadata.event : null;
  const mapping = RELATION_LABELS[item.relationName] ?? {
    label: item.relationName,
    color: 'bg-gray-100 text-gray-600',
    icon: '•',
  };

  const entityLabel =
    ENTITY_TYPE_LABELS[item.linkedEntity.type] ?? item.linkedEntity.type;
  const ref = item.linkedEntity.id
    ? item.linkedEntity.id.slice(0, 8) + '…'
    : (item.linkedEntity.externalRef ?? '-');

  // 운영에 중요한 메타데이터 필드 추출
  const metaRefundStatus =
    typeof item.metadata?.refundStatus === 'string'
      ? item.metadata.refundStatus
      : null;
  const metaNote =
    typeof item.metadata?.note === 'string' ? item.metadata.note : null;
  const metaAdminNote =
    typeof item.metadata?.adminNote === 'string'
      ? item.metadata.adminNote
      : null;
  const displayNote = metaAdminNote ?? metaNote;

  // 상태 판정 (refundStatus 또는 lifecycle event 이름 기준)
  const statusValue = metaRefundStatus ?? metaEvent ?? null;
  const isFailed = Boolean(
    statusValue &&
    (statusValue === 'failed' ||
      statusValue === 'FAILED' ||
      statusValue.includes('rejected'))
  );
  const isPending = Boolean(
    statusValue &&
    (statusValue === 'pending' ||
      statusValue === 'manual_pending' ||
      statusValue === 'MANUAL_PENDING' ||
      statusValue === 'PENDING')
  );
  const isSucceeded = Boolean(
    statusValue &&
    (statusValue === 'succeeded' ||
      statusValue === 'SUCCEEDED' ||
      statusValue.includes('completed'))
  );

  const statusBadgeColor = isFailed
    ? 'bg-red-100 text-red-700'
    : isPending
      ? 'bg-amber-100 text-amber-700'
      : isSucceeded
        ? 'bg-green-100 text-green-700'
        : null;
  const statusLabel = metaRefundStatus
    ? (EFFECT_STATUS_LABELS[metaRefundStatus] ?? metaRefundStatus)
    : null;

  // 실패/대기 상태는 좌측 경계선으로 강조
  const leftBorder = isFailed
    ? 'border-l-2 border-red-400 pl-2'
    : isPending
      ? 'border-l-2 border-amber-400 pl-2'
      : '';

  const hasMetadata = Object.keys(item.metadata).length > 0;

  return (
    <div className={`flex gap-3 py-2.5 border-b last:border-0 ${leftBorder}`}>
      <div className="flex w-8 shrink-0 items-start justify-center pt-0.5 text-base">
        {mapping.icon}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${mapping.color}`}
            >
              {mapping.label}
            </span>
            {statusLabel && statusBadgeColor && (
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeColor}`}
              >
                {statusLabel}
              </span>
            )}
            {isFailed && (
              <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold bg-red-50 text-red-600 ring-1 ring-inset ring-red-300">
                조치 필요
              </span>
            )}
            {isPending && !isFailed && (
              <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-300">
                처리 대기
              </span>
            )}
          </div>
          <span className="shrink-0 text-xs text-muted-foreground whitespace-nowrap">
            {dayjs(item.occurredAt).format('MM/DD HH:mm')}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-gray-500">{entityLabel}</span>
          <span className="font-mono">{ref}</span>
        </div>
        {displayNote && (
          <p
            className={`mt-1 text-xs break-words ${isFailed ? 'text-red-600 font-medium' : 'text-gray-600'}`}
          >
            {displayNote}
          </p>
        )}
        {hasMetadata && (
          <button
            className="mt-1 text-xs text-muted-foreground hover:text-gray-700 underline"
            onClick={() => setShowRaw((v) => !v)}
          >
            {showRaw ? '상세 닫기' : '상세 보기'}
          </button>
        )}
        {showRaw && (
          <pre className="mt-1 rounded bg-gray-50 p-2 text-xs text-gray-600 overflow-x-auto whitespace-pre-wrap max-h-40">
            {JSON.stringify(item.metadata, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}

export function BusinessTimelineModal({
  order,
  open,
  onOpenChange,
}: {
  order: Pick<OrderLineRow, 'orderId' | 'orderNo'> | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data, isLoading } = useSalesOrder(open && order ? order.orderId : '');
  const {
    data: boxOperations,
    isLoading: boxOperationsLoading,
    isError: boxOperationsFailed,
    refetch: refetchBoxOperations,
  } = useSalesOrderShipmentOperations(
    order?.orderId ?? '',
    { enabled: open }
  );
  const operatorName = useOperatorNames(
    (boxOperations?.items ?? []).map((item) => item.operatorId)
  );
  const timeline = [
    ...(data?.businessTimeline ?? []).map((item) => ({
      kind: 'link' as const,
      at: item.occurredAt,
      item,
    })),
    ...(boxOperations?.items ?? []).map((item) => ({
      kind: 'operation' as const,
      at: item.createdAt,
      item,
    })),
  ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const { data: amendments, isError: amendmentsFailed } = useSalesOrderAmendments(
    open && order ? order.orderId : ''
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>주문 이력 타임라인</DialogTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            주문번호: {order?.orderNo ?? '-'}
          </p>
        </DialogHeader>

        <div className="flex max-h-[60vh] flex-col overflow-y-auto">
          {isLoading || boxOperationsLoading ? (
            <div className="p-4 text-sm text-muted-foreground">
              불러오는 중...
            </div>
          ) : timeline.length === 0 && !boxOperationsFailed ? (
            <div className="p-4 text-sm text-muted-foreground">
              아직 기록된 업무 이력이 없습니다.
            </div>
          ) : (
            <div className="px-1">
              {timeline.map((entry) =>
                entry.kind === 'link' ? (
                  <TimelineItem key={entry.item.id} item={entry.item} />
                ) : (
                  <ShipmentOperationItem
                    key={`operation-${entry.item.operationId}`}
                    item={entry.item}
                    operatorName={operatorName(entry.item.operatorId)}
                  />
                )
              )}
            </div>
          )}
          {boxOperationsFailed && !boxOperationsLoading && (
            <div className="flex items-center gap-2 px-1 py-3 text-sm text-destructive">
              <p>상자 작업 기록을 불러오지 못했어요.</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void refetchBoxOperations()}
              >
                다시 불러오기
              </Button>
            </div>
          )}
          {amendmentsFailed && (
            <p className="mt-4 border-t px-1 pt-3 text-sm text-destructive">
              채널 변경 기록을 불러오지 못했습니다.
            </p>
          )}
          {(() => {
            const requests = (amendments ?? []).flatMap((a) => {
              const view = cancelRequestFromAmendment(a);
              return view ? [view] : [];
            });
            return requests.length > 0 ? (
              <div className="mt-4 border-t px-1 pt-3">
                <p className="mb-2 text-sm font-medium">취소 요청</p>
                {requests.map((view) => (
                  <div key={view.id} className="mb-1 text-sm text-muted-foreground">
                    {cancelRequestLine(view)}
                  </div>
                ))}
              </div>
            ) : null;
          })()}
          {(amendments ?? []).some((amendment) => amendment.origin === 'channel') && (
            <div className="mt-4 border-t px-1 pt-3">
              <p className="mb-2 text-sm font-medium">채널 변경</p>
              {(amendments ?? [])
                .filter((amendment) => amendment.origin === 'channel' && amendment.status !== 'superseded')
                .map((amendment) => (
                  <div key={amendment.id} className="mb-2 text-sm">
                    {amendment.status === 'dismissed' && (
                      <div className="text-xs text-muted-foreground">{dismissedLabel(amendment)}</div>
                    )}
                    {amendment.deltas.map((delta, index) => (
                      <div key={index} className={delta.outcome === 'pending' && amendment.status === 'pending' ? 'text-amber-700' : 'text-muted-foreground'}>
                        {summarizeDelta(delta)}
                        {delta.outcome === 'pending' && ` · ${blockerCodes(delta).map(blockerLabel).join(', ')}`}
                      </div>
                    ))}
                  </div>
                ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
