'use client';

import {
  carrierLabel,
  shipmentStatusLabel,
  waybillStatusLabel,
} from '@/features/order/fulfillments/detail/fulfillment-labels';
import { Button } from '@/components/ui/button';
import { useReadGate } from '@/features/main/read-gate';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { useLatestPrintRequests } from '@/lib/services/orders/waybill-print-requests';
import { BoxPrintRequest } from './box-print-request';

const TERMINAL_WAYBILLS = new Set(['voided', 'failed', 'abandoned']);
const INACTIVE_BOXES = new Set(['superseded', 'canceled']);
const PRINTABLE_WAYBILLS = new Set(['registered', 'used']);

export function OrderBoxWaybills({ orderId }: { orderId: string }) {
  const { works, ready, failed, refetch } = useOrderWorkView([orderId]);
  const work = ready ? works.get(orderId) : undefined;
  const boxes = work?.boxes.filter((box) => !INACTIVE_BOXES.has(box.status));
  const uploaded = work?.uploadedWaybills ?? [];
  // 입점사가 보내는 상자는 우리 창고에서 뽑지 않는다
  const warehouseBoxIds = (boxes ?? [])
    .filter((box) => !box.supplierBox)
    .map((box) => box.shipmentId);
  const printGate = useReadGate([
    'fulfillment.shipment.read',
    'cs.inquiry.write',
  ]);
  const prints = useLatestPrintRequests(warehouseBoxIds, printGate.enabled);
  const printRequests = prints.data;

  return (
    <section
      aria-label="상자별 송장"
      className="rounded-md border border-gray-200 bg-white p-4"
    >
      <h3 className="text-sm font-semibold text-gray-700">상자별 송장</h3>
      <p className="mt-1 text-xs text-gray-500">
        상자가 여러 개면 송장과 상태를 상자별로 확인해 주세요.
      </p>

      {!ready && !failed && (
        <p role="status" className="mt-3 text-sm text-gray-500">
          상자 송장을 불러오는 중…
        </p>
      )}
      {failed && (
        <div role="alert" className="mt-3 text-sm text-red-700">
          상자 송장을 읽지 못했습니다.
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-2"
            onClick={() => void refetch()}
          >
            다시 시도
          </Button>
        </div>
      )}
      {ready && !work && (
        <p className="mt-3 text-sm text-gray-500">
          이 주문의 상자 송장을 확인할 수 없습니다.
        </p>
      )}
      {ready && boxes?.length === 0 && uploaded.length === 0 && (
        <p className="mt-3 text-sm text-gray-500">현재 상자가 없습니다.</p>
      )}
      {warehouseBoxIds.length > 0 && printGate.hiddenReason && (
        <p className="mt-3 text-xs text-gray-500">
          창고 출력 요청: {printGate.hiddenReason}
        </p>
      )}
      {warehouseBoxIds.length > 0 && prints.isError && (
        <div role="alert" className="mt-3 text-sm text-red-700">
          {printRequests
            ? '출력 요청의 지금 상태를 읽지 못했어요. 아래는 앞서 읽은 상태예요.'
            : '출력 요청 상태를 읽지 못했어요.'}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-2"
            onClick={() => void prints.refetch()}
          >
            상태 다시 읽기
          </Button>
        </div>
      )}
      {ready && boxes && boxes.length > 0 && (
        <ol
          aria-label="현재 상자별 송장 목록"
          className="mt-3 divide-y divide-gray-100"
        >
          {boxes.map((box, index) => {
            const waybill =
              box.waybill && !TERMINAL_WAYBILLS.has(box.waybill.status)
                ? box.waybill
                : null;
            const trackingNo = waybill?.trackingNo?.trim();

            return (
              <li key={box.shipmentId} className="py-2 text-sm">
                <p className="font-medium text-gray-900">
                  상자 {index + 1} · {shipmentStatusLabel(box.status)}
                </p>
                {waybill ? (
                  <p className="mt-1 break-all text-gray-700">
                    {trackingNo ? `송장 ${trackingNo}` : '송장번호 발급 전'} ·{' '}
                    {carrierLabel(waybill.carrier)} ·{' '}
                    {waybillStatusLabel(waybill.status)}
                  </p>
                ) : (
                  <p className="mt-1 text-gray-500">현재 송장 없음</p>
                )}
                {box.otherOrders && (
                  <p className="mt-1 text-xs text-gray-500">
                    다른 주문과 함께 포장된 상자입니다.
                  </p>
                )}
                {!box.supplierBox && printRequests && (
                  <BoxPrintRequest
                    shipmentId={box.shipmentId}
                    boxLabel={`상자 ${index + 1}`}
                    latest={
                      printRequests.find(
                        (request) => request.shipmentId === box.shipmentId
                      ) ?? null
                    }
                    canAsk={
                      Boolean(trackingNo) &&
                      PRINTABLE_WAYBILLS.has(waybill?.status ?? '')
                    }
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}
      {ready && uploaded.length > 0 && (
        <div className="mt-3 border-t border-gray-100 pt-3">
          <h4 className="text-xs font-semibold text-gray-600">셀메이트 송장</h4>
          <ul
            aria-label="셀메이트 송장 목록"
            className="divide-y divide-gray-100"
          >
            {uploaded.map((waybill) => (
              <li
                key={waybill.trackingNo}
                className="break-all py-2 text-sm text-gray-700"
              >
                송장 {waybill.trackingNo} · {carrierLabel(waybill.carrier)}
                {waybill.trackingUrl && (
                  <a
                    href={waybill.trackingUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-2 text-primary underline"
                  >
                    배송조회
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
