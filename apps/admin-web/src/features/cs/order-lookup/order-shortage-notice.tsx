'use client';

import { useEffect, useRef } from 'react';
import { Can } from '@/components/auth/can';
import { ShortageCell } from '@/features/order/stall-board/components/shortage-cell';
import { ShortageSplitAction } from '@/features/order/stall-board/components/shortage-split-action';
import { shortageActionKind } from '@/lib/api/domains/orders/order-progress.shape';
import { useSplitUnreservedShipment } from '@/lib/services/orders/mutations';
import { useOrderShortage } from '@/lib/services/orders/queries';
import type { ShipmentAdminSummary } from '@/lib/types/dto/fulfillment';

/** 창고가 재고를 기다리는 상자. 배정에서 뺀 상자는 재고를 잡지 않으므로 기다리지 않는다 */
function waitsForStock(box: ShipmentAdminSummary): boolean {
  return (
    box.status === 'draft' &&
    !box.recoveryCode &&
    !box.supplierId &&
    box.allocationTier !== 'hold' &&
    box.reservedQty < box.totalQty
  );
}

/** 재고를 덜 잡은 상자가 있을 때만 정체 보드와 같은 부족 값과 조치를 보인다 */
export function OrderShortageNotice({
  orderId,
  fulfillmentOrderId,
  boxes,
  onReloadBoxes,
}: {
  orderId: string;
  fulfillmentOrderId: string;
  boxes: ShipmentAdminSummary[];
  onReloadBoxes: () => void;
}) {
  const waiting = boxes.filter(waitsForStock);
  const boxState = waiting
    .map((b) => `${b.id}:${b.manifestVersion}:${b.reservedQty}/${b.totalQty}`)
    .join(',');
  const query = useOrderShortage(orderId, waiting.length > 0);
  const { refetch } = query;

  // 상자가 바뀌면 부족도 다시 읽는다. 값은 새것이 올 때까지 남긴다 — 비우면 열어 둔 «있는 것 먼저» 창과 그 요청 키가 사라진다
  const readFor = useRef(boxState);
  useEffect(() => {
    if (readFor.current === boxState) return;
    const wasWaiting = readFor.current !== '';
    readFor.current = boxState;
    // 기다리는 상자가 새로 생기면 조회가 켜지며 스스로 읽는다
    if (wasWaiting && boxState) void refetch();
  }, [boxState, refetch]);

  if (waiting.length === 0) return null;

  const shortage = query.data;
  const retry = (text: string, onRetry: () => void) => (
    <p className="flex flex-wrap items-center gap-2 text-red-600">
      <span>{text}</span>
      <button
        type="button"
        className="text-primary underline"
        onClick={onRetry}
      >
        다시 확인
      </button>
    </p>
  );
  const held =
    !!shortage &&
    boxes.some(
      (b) => b.id === shortage.shipmentId && b.allocationTier === 'hold'
    );

  return (
    <section
      aria-label="모자란 상품"
      className="mt-2 flex flex-col gap-2 rounded border border-gray-200 bg-gray-50 p-3 text-xs"
    >
      {query.isError &&
        retry(
          shortage
            ? '모자란 상품을 새로 확인하지 못했어요. 아래는 조금 전 값이에요.'
            : '모자란 상품을 확인하지 못했어요.',
          () => void query.refetch()
        )}
      {query.isPending && (
        <p role="status" className="text-gray-500">
          모자란 상품을 확인하는 중…
        </p>
      )}
      {shortage === null &&
        !query.isError &&
        retry('그 사이 상자나 재고가 바뀌었어요.', onReloadBoxes)}
      {shortage && (
        <>
          {waiting.length > 1 && (
            <p className="text-gray-700">
              재고를 기다리는 상자가 {waiting.length}개예요. 아래는 그중 상자{' '}
              <span className="font-mono">
                {shortage.shipmentId.slice(0, 8)}
              </span>
              예요.
            </p>
          )}
          <ShortageCell shortage={shortage} now={new Date()} />
          {held ? (
            <p className="text-gray-700">
              재고 배정에서 뺀 상자예요. 위 «순위 바꾸기»로 다시 넣으면 재고를
              잡아요.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {shortageActionKind(shortage) === 'split' ? (
                <Can
                  run={useSplitUnreservedShipment}
                  fallback={
                    <span className="text-gray-500">
                      있는 것 먼저 보내려면 창고 출고 작업 권한이 필요해요. 출고
                      담당에게 넘기세요.
                    </span>
                  }
                >
                  <ShortageSplitAction
                    key={shortage.shipmentId}
                    shortage={shortage}
                    fulfillmentOrderId={fulfillmentOrderId}
                  />
                </Can>
              ) : (
                <ShortageSplitAction
                  key={shortage.shipmentId}
                  shortage={shortage}
                  fulfillmentOrderId={fulfillmentOrderId}
                />
              )}
              <span className="text-gray-600">
                그대로 두면 재고가 들어올 때 배정 순서대로 잡아요. 기다리지 않을
                상품은 «할 수 있는 일»에서 바꾸거나 취소하세요.
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}
