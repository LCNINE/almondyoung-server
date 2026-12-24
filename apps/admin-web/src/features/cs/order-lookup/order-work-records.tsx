'use client';

import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { CS_TYPE_LABEL } from '@/features/order/history/utils/cs-lines';
import { extraSendNote } from './extra-send-note';

const RECORD_TIME_FORMAT = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'short',
  timeStyle: 'short',
});

export function OrderWorkRecords({ orderId }: { orderId: string }) {
  const { works, ready, failed, refetch } = useOrderWorkView([orderId]);
  const work = ready ? works.get(orderId) : undefined;
  const records = work?.csRecords;

  return (
    <section
      aria-label="주문 처리 기록"
      className="mt-4 border-t border-gray-100 pt-4"
    >
      <h3 className="text-sm font-semibold">주문 처리 기록</h3>
      <p className="mt-1 text-xs text-gray-500">
        연락 내용·주문 메모·CS 사례와 별개의 처리 이력입니다.
      </p>

      {!ready && !failed && (
        <p role="status" className="mt-2 text-sm text-gray-500">
          처리 기록을 불러오는 중…
        </p>
      )}
      {failed && (
        <div role="alert" className="mt-2 text-sm text-red-700">
          처리 기록을 읽지 못했습니다.
          <button
            type="button"
            className="ml-2 underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            onClick={() => void refetch()}
          >
            다시 시도
          </button>
        </div>
      )}
      {ready && !records && (
        <p className="mt-2 text-sm text-gray-500">
          이 주문의 처리 기록을 확인할 수 없습니다.
        </p>
      )}
      {ready && records?.length === 0 && (
        <p className="mt-2 text-sm text-gray-500">처리 기록이 없습니다.</p>
      )}
      {ready && records && records.length > 0 && (
        <ol
          aria-label="주문 처리 기록 목록"
          tabIndex={0}
          className="mt-2 max-h-56 divide-y divide-gray-100 overflow-y-auto focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          {[...records].reverse().map((record) => {
            const occurredAt = new Date(record.at);
            const validTime = !Number.isNaN(occurredAt.getTime());
            const typeLabel = CS_TYPE_LABEL[record.type] ?? '유형 확인 필요';
            const note = extraSendNote(record);

            return (
              <li
                key={record.key}
                className="flex flex-wrap gap-x-2 py-2 text-sm"
              >
                <span className="font-medium text-gray-900">{typeLabel}</span>
                <span
                  className={
                    record.done ? 'text-gray-600' : 'font-medium text-red-700'
                  }
                >
                  {record.done ? '처리완료' : '미처리'}
                </span>
                {note && <span className="text-gray-600">{note}</span>}
                {validTime ? (
                  <time
                    dateTime={occurredAt.toISOString()}
                    className="w-full text-xs text-gray-500"
                  >
                    {RECORD_TIME_FORMAT.format(occurredAt)}
                  </time>
                ) : (
                  <span className="w-full text-xs text-gray-500">
                    일시 확인 필요
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
