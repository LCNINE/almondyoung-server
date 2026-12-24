'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Can } from '@/components/auth/can';
import { useReadGate } from '@/features/main/read-gate';
import { usePermissions } from '@/hooks/use-permission';
import { getServerDenyMessage } from '@/lib/services/orders';
import {
  useConsolidationProgress,
  useShipmentDetail,
} from '@/lib/services/orders/queries';
import { fulfillmentDetailHref } from '@/features/order/fulfillments/template/detail-href';
import { shipmentStatusLabel } from '@/features/order/fulfillments/detail/fulfillment-labels';
import { ShipmentActions } from '@/features/order/fulfillments/detail/shipment-actions';
import { ConsolidationSheet } from '@/features/order/fulfillments/detail/consolidation-sheet';
import { WaybillActions } from '@/features/order/fulfillments/detail/waybill-actions';
import { waybillVoidLockReason } from '@/features/order/fulfillments/detail/waybill-void-lock';
import { DirectDeliveryDialog } from '@/features/order/one-order-direct/direct-delivery-dialog';
import {
  useCreateShipmentConsolidation,
  useRecallShipment,
  useSplitShipment,
  useVoidWaybill,
} from '@/lib/services/orders/mutations';
import { useDirectDeliveryTakeover } from '@/lib/services/orders/direct-delivery';
import type { FulfillmentWorkAction } from './order-fulfillment-section';
import { canStartFulfillmentWork } from './fulfillment-work-policy';

export type FulfillmentWorkRequest = {
  action: FulfillmentWorkAction;
  shipmentId: string;
  requestId: number;
  replacingPendingKey?: string;
};

const LABEL: Record<FulfillmentWorkAction, string> = {
  split: '분할',
  consolidate: '묶음',
  direct_delivery: '공급처 직배송',
  recall: '출고 되돌리기',
  void: '송장 무효',
};

const WRITE: Record<FulfillmentWorkAction, { key: string; label: string }> = {
  split: { key: 'fulfillment.warehouse.operate', label: '창고 출고 작업' },
  consolidate: { key: 'fulfillment.shipment.consolidate', label: '상자 묶음' },
  direct_delivery: { key: 'fulfillment.order.write', label: '출고주문 변경' },
  recall: { key: 'fulfillment.dispatch.recall', label: '출고 되돌리기' },
  void: { key: 'fulfillment.shipment.reopen', label: '송장 무효' },
};

export function CsFulfillmentWorkPanel({
  foId,
  orderNo,
  request,
  onReadinessChanged,
  onPendingKeyChange,
}: {
  foId: string;
  orderNo: string;
  request: FulfillmentWorkRequest;
  onReadinessChanged?: () => void;
  onPendingKeyChange?: (key: string | null) => void;
}) {
  const read = useReadGate(['fulfillment.shipment.read']);
  const access = usePermissions();
  const detail = useShipmentDetail(read.enabled ? request.shipmentId : '');
  const consolidation = useConsolidationProgress(
    read.enabled && request.action === 'void' ? request.shipmentId : ''
  );
  const [closedRequestId, setClosedRequestId] = useState<number | null>(null);
  const [completed, setCompleted] = useState<{
    requestId: number;
    action: FulfillmentWorkAction;
  } | null>(null);
  const href = fulfillmentDetailHref(foId, request.shipmentId);

  if (read.pending) return <p>상자 조회 권한을 확인하는 중이에요.</p>;
  if (read.failed)
    return <p>상자 조회 권한을 확인하지 못했어요. 새로고침해 주세요.</p>;
  if (!read.enabled)
    return <p>필요한 권한: 상자 조회. 출고 담당에게 넘기세요.</p>;
  if (access.status === 'loading') return <p>권한을 확인하는 중이에요.</p>;
  if (access.status === 'error') {
    return <p>권한을 확인하지 못했어요. 새로고침해 주세요.</p>;
  }
  if (detail.isPending) return <p>상자를 불러오는 중이에요.</p>;
  if (detail.isError) {
    return (
      <p role="alert">
        {getServerDenyMessage(
          detail.error,
          '상자를 불러오지 못했어요. 다시 시도해 주세요.'
        )}{' '}
        <button
          type="button"
          onClick={() => void detail.refetch()}
          className="text-primary underline"
        >
          다시 시도
        </button>
      </p>
    );
  }

  const box = detail.data;
  if (
    !box ||
    box.id !== request.shipmentId ||
    !box.lines.some((line) => line.fulfillmentOrderId === foId)
  ) {
    return (
      <p role="alert">
        이 주문의 상자를 찾지 못했어요. 출고 목록을 다시 확인하세요.
      </p>
    );
  }

  const title =
    request.action === 'direct_delivery' && box.supplierId
      ? '송장 넣기·창고로 되돌리기'
      : LABEL[request.action];
  const permission = WRITE[request.action];
  const canWrite =
    access.status === 'ready' && access.permissions.has(permission.key);
  const missingPermissions = [
    !canWrite ? permission.label : null,
    request.action === 'consolidate' &&
    box.status !== 'draft' &&
    !access.permissions.has('fulfillment.shipment.reopen')
      ? '출고 재개방'
      : null,
  ].filter(Boolean);
  const voidLockedReason = waybillVoidLockReason(consolidation, box.id);
  const available = canStartFulfillmentWork(
    request.action,
    box,
    voidLockedReason
  );
  const justCompleted =
    completed?.requestId === request.requestId &&
    completed.action === request.action;

  return (
    <section
      aria-label={`${title} 작업`}
      className="space-y-2 rounded-md border border-gray-200 bg-white p-4"
    >
      <h3 className="font-semibold">
        {title} · 상자 {box.id.slice(0, 8)}
      </h3>
      <p className="text-sm">상태: {shipmentStatusLabel(box.status)}</p>
      {justCompleted ? (
        <p role="status">
          {request.action === 'void'
            ? '송장을 무효로 했어요. 새 송장은 출고 준비에서 발급해요.'
            : request.action === 'split'
              ? '상자를 나눴어요. 출고 구역에서 새 상자를 확인하세요.'
              : '출고를 되돌렸어요. 출고 준비에서 다시 진행하세요.'}
        </p>
      ) : missingPermissions.length > 0 ? (
        <p>
          필요한 권한: {missingPermissions.join(', ')}. 출고 담당에게 넘기세요.
        </p>
      ) : !available ? (
        <p>
          {request.action === 'void' && voidLockedReason
            ? voidLockedReason
            : `지금 이 상자에서 ${title} 작업을 할 수 없어요. 상자 상태를 다시 확인하세요.`}
        </p>
      ) : (
        <>
          {request.action === 'split' && (
            <Can run={useSplitShipment}>
              <ShipmentActions
                key={box.id}
                shipment={box}
                requestedAction={{
                  kind: 'split',
                  requestId: request.requestId,
                  shipmentId: box.id,
                  replacingPendingKey: request.replacingPendingKey,
                }}
                onPendingKeyChange={onPendingKeyChange}
                onCompleted={() => {
                  setCompleted({
                    requestId: request.requestId,
                    action: 'split',
                  });
                  onReadinessChanged?.();
                }}
                onConflict={onReadinessChanged}
                dialogOnly
              />
            </Can>
          )}
          {request.action === 'recall' && (
            <Can run={useRecallShipment}>
              <ShipmentActions
                key={box.id}
                shipment={box}
                requestedAction={{
                  kind: 'recall',
                  requestId: request.requestId,
                  shipmentId: box.id,
                  replacingPendingKey: request.replacingPendingKey,
                }}
                onPendingKeyChange={onPendingKeyChange}
                onCompleted={() => {
                  setCompleted({
                    requestId: request.requestId,
                    action: 'recall',
                  });
                  onReadinessChanged?.();
                }}
                onConflict={onReadinessChanged}
                dialogOnly
              />
            </Can>
          )}
          {request.action === 'consolidate' && (
            <Can run={useCreateShipmentConsolidation}>
              <ConsolidationSheet
                shipmentId={box.id}
                open={closedRequestId !== request.requestId}
                onOpenChange={(open) => {
                  if (!open && closedRequestId !== request.requestId) {
                    setClosedRequestId(request.requestId);
                    onReadinessChanged?.();
                  }
                }}
              />
            </Can>
          )}
          {request.action === 'direct_delivery' &&
            closedRequestId !== request.requestId && (
              <Can run={useDirectDeliveryTakeover}>
                <DirectDeliveryDialog
                  shipmentId={box.id}
                  orderText={orderNo}
                  onClose={() => {
                    if (closedRequestId !== request.requestId) {
                      setClosedRequestId(request.requestId);
                      onReadinessChanged?.();
                    }
                  }}
                  stayOnBoxList
                />
              </Can>
            )}
          {request.action === 'void' && (
            <Can run={useVoidWaybill}>
              <WaybillActions
                key={box.id}
                shipment={box}
                voidLockedReason={voidLockedReason}
                requestedAction={{
                  kind: 'void',
                  requestId: request.requestId,
                  shipmentId: box.id,
                  replacingPendingKey: request.replacingPendingKey,
                }}
                onPendingKeyChange={onPendingKeyChange}
                onVoidCompleted={() => {
                  setCompleted({
                    requestId: request.requestId,
                    action: 'void',
                  });
                  onReadinessChanged?.();
                }}
                onVoidConflict={onReadinessChanged}
                dialogOnly
              />
            </Can>
          )}
        </>
      )}
      <Link href={href} className="text-sm text-primary underline">
        상자 상세 보기
      </Link>
    </section>
  );
}
