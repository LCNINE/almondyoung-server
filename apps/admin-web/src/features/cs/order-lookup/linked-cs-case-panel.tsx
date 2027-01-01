'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SalesOrderBusinessTimelineItemDto } from '@/lib/types/dto/orders';
import { isMaskedFreeText } from '@/lib/api/domains/orders/order-cs.shape';
import { getCsCaseBrief } from './cs-case.client';
import { contactReasonLabel } from './contact-reason';
import { linkedCsCaseIds } from './linked-cs-cases';

const statusLabel = {
  open: '처리 중',
  pending: '대기',
  closed: '완료',
} as const;

export function LinkedCsCasePanel({
  orderId,
  timeline,
  requestedCaseId,
  showPicker = true,
}: {
  orderId: string;
  timeline: SalesOrderBusinessTimelineItemDto[] | undefined;
  requestedCaseId?: string | null;
  showPicker?: boolean;
}) {
  const caseIds = linkedCsCaseIds(orderId, timeline);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (requestedCaseId) setSelectedId(requestedCaseId);
  }, [requestedCaseId]);

  const activeId =
    selectedId && caseIds.includes(selectedId) ? selectedId : null;
  const detail = useQuery({
    queryKey: ['cs', 'case', activeId],
    queryFn: () => getCsCaseBrief(activeId!),
    enabled: activeId !== null,
  });

  return (
    <section
      aria-label="연결된 CS 건"
      className="mt-4 border-t border-gray-100 pt-4"
    >
      {showPicker && <h3 className="text-sm font-semibold">연결된 CS 건</h3>}
      {showPicker &&
        (timeline === undefined ? (
          <p className="mt-1 text-sm text-gray-500">
            연결된 CS 건 정보를 확인할 수 없습니다.
          </p>
        ) : caseIds.length === 0 ? (
          <p className="mt-1 text-sm text-gray-500">연결된 CS 건이 없습니다.</p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-2">
            {caseIds.map((id, index) => {
              const subject =
                detail.data?.id === id ? detail.data.subject : null;
              const visibleSubject =
                subject && !isMaskedFreeText(subject) ? subject : null;

              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={activeId === id}
                  className="inline-flex max-w-full items-center rounded-md border border-gray-300 px-3 py-1 text-sm hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 aria-pressed:border-primary"
                  onClick={() => setSelectedId(id)}
                >
                  <span
                    className="min-w-0 max-w-64 truncate"
                    title={visibleSubject ?? undefined}
                  >
                    {visibleSubject ?? `CS 건 ${index + 1}`}
                  </span>
                  {detail.data?.id === id &&
                    ['high', 'urgent'].includes(detail.data.priority) && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">
                        중요
                      </span>
                    )}
                </button>
              );
            })}
          </div>
        ))}

      {activeId && detail.isPending && (
        <p className="mt-2 text-sm text-gray-500">CS 건을 불러오는 중…</p>
      )}
      {activeId && detail.isError && (
        <div role="alert" className="mt-2 text-sm text-red-700">
          CS 건을 읽지 못했습니다.
          <button
            type="button"
            className="ml-2 underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            onClick={() => void detail.refetch()}
          >
            다시 시도
          </button>
        </div>
      )}
      {activeId && detail.data && detail.data.id === activeId && (
        <div className="mt-3 rounded-md bg-gray-50 p-3 text-sm">
          <p className="break-words font-medium">{detail.data.subject}</p>
          {!showPicker && ['high', 'urgent'].includes(detail.data.priority) && (
            <span className="mt-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">
              중요
            </span>
          )}
          <p className="mt-1 text-gray-600">
            상태: {statusLabel[detail.data.status]}
          </p>
          <p className="mt-1 text-gray-600">
            문의 사유: {contactReasonLabel(detail.data.contactReason)}
          </p>
          {detail.data.description && (
            <p className="mt-2 whitespace-pre-wrap break-words">
              {detail.data.description}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
