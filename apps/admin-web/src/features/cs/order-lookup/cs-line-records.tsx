'use client';

import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { CS_TYPE_LABEL } from '@/features/order/history/utils/cs-lines';
import { useReadGate } from '@/features/main/read-gate';
import { extraSendNote } from './extra-send-note';

export function CsLineRecords({
  orderId,
  lineId,
  lineName,
  onClose,
}: {
  orderId: string;
  lineId: string;
  lineName: string;
  onClose: () => void;
}) {
  const gate = useReadGate(['order.order.read']);
  const { works, ready, failed, refetch } = useOrderWorkView([orderId], {
    enabled: gate.enabled,
  });
  const records = works
    .get(orderId)
    ?.csRecords.filter(
      (record) =>
        record.salesOrderLineId === lineId || record.salesOrderLineId === null
    );

  return (
    <section
      aria-label="이 줄 기록"
      className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-semibold">{lineName} 기록</h4>
        <button
          type="button"
          className="text-primary underline"
          onClick={onClose}
        >
          기록 닫기
        </button>
      </div>

      {gate.pending ? (
        <p className="mt-2">권한 확인 중</p>
      ) : gate.failed ? (
        <p role="alert" className="mt-2">
          권한 확인 실패
        </p>
      ) : !gate.enabled ? (
        <p className="mt-2">권한 필요: 주문 조회</p>
      ) : failed ? (
        <p role="alert" className="mt-2">
          기록을 읽지 못했습니다.{' '}
          <button
            type="button"
            className="text-primary underline"
            onClick={() => void refetch()}
          >
            다시 시도
          </button>
        </p>
      ) : !ready ? (
        <p className="mt-2">기록을 읽는 중…</p>
      ) : records?.length ? (
        <ul className="mt-2 space-y-1">
          {records.map((record) => {
            const note = extraSendNote(record);

            return (
              <li key={record.key}>
                {record.salesOrderLineId === null ? '주문 전체 · ' : ''}
                {CS_TYPE_LABEL[record.type]} ·{' '}
                {record.done ? '완료' : '진행 중'}
                {note ? ` · ${note}` : ''}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2">이 줄의 기록이 없습니다.</p>
      )}
    </section>
  );
}
