'use client';

import { useOrderContacts } from '@/lib/services/orders/order-cs';
import { outcomeLabel } from '@/lib/api/domains/orders/order-cs.shape';

/** CS 주문조회는 연락 이력을 읽기만 한다. 기록 작성은 기존 전용 화면에서 한다. */
export function ReadOnlyContactLog({ salesOrderId }: { salesOrderId: string }) {
  const contacts = useOrderContacts(salesOrderId);

  if (contacts.data === undefined) {
    return (
      <p className="text-sm text-gray-500">
        {contacts.isError
          ? '연락 기록을 읽지 못했습니다.'
          : '연락 기록을 불러오는 중…'}
      </p>
    );
  }

  return (
    <div>
      {contacts.isError && (
        <p role="alert" className="text-sm text-red-700">
          새 연락 기록을 확인하지 못했습니다. 아래는 이전 조회 결과입니다.
        </p>
      )}
      {contacts.data.length === 0 ? (
        <p className="text-sm text-gray-500">연락 기록이 없습니다.</p>
      ) : (
        <ul aria-label="연락 기록 목록" className="space-y-1 text-sm">
          {contacts.data.map((contact) => (
            <li key={contact.id} className="flex flex-wrap gap-x-2">
              <time dateTime={contact.at}>
                {new Date(contact.at).toLocaleString('ko-KR', {
                  timeZone: 'Asia/Seoul',
                })}
              </time>
              <span>{outcomeLabel(contact.outcome)}</span>
              {contact.body && (
                <span className="break-words">{contact.body}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
