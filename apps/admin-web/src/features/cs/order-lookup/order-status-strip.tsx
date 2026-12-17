'use client';

import type { SalesOrderDto } from '@/lib/types/dto/orders';
import { useReadGate } from '@/features/main/read-gate';
import { useFulfillmentShipments } from '@/lib/services/orders/queries';
import { paymentStatusLabel } from '@/features/customers/detail-window/lib/order-labels';
import {
  shipmentPhaseLabel,
  toShipmentPhase,
} from '@/lib/api/domains/orders/shipment-phase.shape';
import { salesOrderStatusLabel } from './order-status-label';

function StatusStep({ label, value }: { label: string; value: string }) {
  return (
    <li className="min-w-0 rounded-md border border-gray-200 bg-gray-50 px-3 py-2">
      <span className="block text-xs text-gray-500">{label}</span>
      <span className="mt-1 block break-words text-sm font-medium text-gray-900">
        {value}
      </span>
    </li>
  );
}

export function OrderStatusStrip({
  order,
  paymentStatus,
  paymentPending,
  paymentFailed,
  confirmedAt,
  stale,
  refreshing,
  onRefresh,
}: {
  order: SalesOrderDto;
  paymentStatus?: string;
  paymentPending: boolean;
  paymentFailed: boolean;
  confirmedAt: number;
  stale: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const gate = useReadGate(['fulfillment.shipment.read']);
  const fo = order.fulfillmentOrder;
  const boxes = useFulfillmentShipments(fo?.id ?? '', {
    enabled: !!fo && gate.enabled,
  });
  const activeBoxes = boxes.data?.filter(
    (box) => box.status !== 'superseded' && box.status !== 'canceled'
  );
  const phase = shipmentPhaseLabel(toShipmentPhase(order.shipmentPhase));

  const boxStatus = gate.pending
    ? '권한 확인 중'
    : gate.failed
      ? '권한 확인 실패'
      : !gate.enabled
        ? '권한 필요: 출고 작업 조회'
        : fo === undefined
          ? '현재 응답에서 확인 불가'
          : fo === null
            ? '출고주문 없음 · 인쇄·디지털 상품은 별도 확인'
            : boxes.isError
              ? '조회 실패 · 아래 출고에서 다시 시도'
              : boxes.isPending
                ? '상자 조회 중'
                : `${activeBoxes?.length ?? 0}개 · 출고 상세에서 상태 확인`;

  const payment = paymentStatus
    ? paymentStatusLabel(paymentStatus)
    : paymentFailed
      ? '조회 실패 · 결제 화면에서 다시 확인'
      : paymentPending
        ? '확인 중'
        : '확인 불가 · 결제 화면에서 확인';

  return (
    <section
      aria-label="선택 주문 상태"
      className="rounded-md border border-gray-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900">지금 주문 상태</h3>
        <button
          type="button"
          className="text-sm text-primary underline disabled:text-gray-400"
          disabled={refreshing}
          onClick={onRefresh}
        >
          {refreshing ? '다시 불러오는 중…' : '다시 불러오기'}
        </button>
      </div>

      <p className="mt-1 text-xs text-gray-600">
        마지막 확인{' '}
        {confirmedAt
          ? new Date(confirmedAt).toLocaleString('ko-KR')
          : '확인 전'}
        {stale ? ' · 최근 조회 실패, 아래는 마지막 성공 값입니다.' : ''}
      </p>

      <ol className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3">
        <StatusStep label="결제" value={payment} />
        <StatusStep label="주문" value={salesOrderStatusLabel(order.status)} />
        <StatusStep
          label="배정·보류"
          value="주문 단위 사유 확인 불가 · 출고 상세에서 확인"
        />
        <StatusStep label="상자" value={boxStatus} />
        <StatusStep label="송장" value="상자별 송장 영역에서 확인" />
        <StatusStep
          label="출고·배송"
          value={phase || '확인 불가 · 출고 상세에서 확인'}
        />
      </ol>
      <p className="mt-2 text-xs text-gray-500">
        배송 중 단계는 택배사 접수 완료를 뜻하지 않습니다. 환불·정산 완료도
        별도로 확인하세요.
      </p>
    </section>
  );
}
