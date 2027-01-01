'use client';

import { useEffect, useState } from 'react';
import { useCan } from '@/hooks/use-permission';
import {
  followUpText,
  isMaskedFreeText,
} from '@/lib/api/domains/orders/order-cs.shape';
import { useOrderContacts } from '@/lib/services/orders/order-cs';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import type { SalesOrderBusinessTimelineItemDto } from '@/lib/types/dto/orders';
import { permissionLabel } from '@/lib/auth/permission-labels';
import { kstToday } from '@/features/order/matching/lib/date-key';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { extraSendNote } from './extra-send-note';
import { csRecordRows } from './cs-record-rows';
import { LinkedCsCasePanel } from './linked-cs-case-panel';

const timeText = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'short',
  timeStyle: 'short',
});

export function CsRecordTimeline({
  orderId,
  memo,
  timeline,
  requestedCaseId,
  onRefresh,
}: {
  orderId: string;
  memo: string | null | undefined;
  timeline: SalesOrderBusinessTimelineItemDto[] | undefined;
  requestedCaseId?: string | null;
  onRefresh?: () => Promise<unknown> | unknown;
}) {
  const contactPermission = useCan([
    'cs.inquiry.read',
    'fulfillment.order.read',
  ]);
  const casePermission = useCan(['cs.inquiry.read']);
  const canReadContacts =
    contactPermission.status === 'ready' && contactPermission.allowed;
  const canReadCases =
    casePermission.status === 'ready' && casePermission.allowed;
  const contacts = useOrderContacts(orderId, canReadContacts);
  const workView = useOrderWorkView([orderId]);
  const work = workView.ready ? workView.works.get(orderId) : undefined;
  const workMissing = workView.ready && work === undefined;
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedCaseId(requestedCaseId ?? null);
  }, [orderId, requestedCaseId]);

  const rows = csRecordRows({
    orderId,
    contacts: canReadContacts ? contacts.data : undefined,
    workRecords: work?.csRecords,
    timeline,
  }).filter((row) => row.kind !== 'case' || canReadCases);
  const names = useOperatorNames(
    rows.map((row) => row.contact?.authorId ?? row.work?.actorId)
  );
  const latestContactId = contacts.data?.[0]?.id;
  const permissionLoading =
    contactPermission.status === 'loading' ||
    casePermission.status === 'loading';
  const permissionError =
    contactPermission.status === 'error' || casePermission.status === 'error';
  const incomplete =
    permissionLoading ||
    !workView.ready ||
    workMissing ||
    (canReadContacts && contacts.data === undefined) ||
    timeline === undefined;
  const failed =
    workView.failed ||
    workMissing ||
    contacts.isError ||
    timeline === undefined;
  const denied =
    (contactPermission.status === 'ready' && !canReadContacts) ||
    (casePermission.status === 'ready' && !canReadCases);

  return (
    <section
      aria-label="이 주문의 기록"
      className="mt-4 border-t border-gray-100 pt-4"
    >
      <h3 className="text-sm font-semibold">이 주문의 기록</h3>

      {permissionError && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          권한을 확인하지 못했습니다. 화면을 다시 불러온 뒤에도 같으면 권한
          담당자에게 문의하세요.
        </p>
      )}
      {failed && (
        <div role="alert" className="mt-2 text-sm text-red-700">
          일부 기록을 읽지 못했습니다. 아래 목록은 확인된 기록만 보여 줍니다.
          {contacts.isError && canReadContacts && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => void contacts.refetch()}
            >
              연락 다시 읽기
            </button>
          )}
          {(workView.failed || workMissing) && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => void workView.refetch()}
            >
              처리 기록 다시 읽기
            </button>
          )}
          {workMissing && (
            <span className="ml-2">처리 기록 응답에 이 주문이 없습니다.</span>
          )}
          {timeline === undefined && onRefresh && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => void onRefresh()}
            >
              주문 기록 다시 읽기
            </button>
          )}
        </div>
      )}
      {incomplete && !failed && (
        <p role="status" className="mt-2 text-sm text-gray-600">
          아직 불러오는 기록이 있습니다.
        </p>
      )}
      {denied && (
        <div className="mt-2 text-sm text-amber-800">
          {contactPermission.status === 'ready' && !canReadContacts && (
            <p>
              필요한 권한: {permissionLabel('cs.inquiry.read')} 또는{' '}
              {permissionLabel('fulfillment.order.read')}. 권한 있는 CS·출고
              담당자에게 연락 내용을 확인해 달라고 전하세요.
            </p>
          )}
          {casePermission.status === 'ready' && !canReadCases && (
            <p>
              필요한 권한: {permissionLabel('cs.inquiry.read')}. 권한 있는 CS
              담당자에게 연결된 건을 확인해 달라고 전하세요.
            </p>
          )}
        </div>
      )}

      {rows.length === 0 &&
        !memo &&
        !incomplete &&
        !denied &&
        !failed &&
        !permissionError && (
          <p className="mt-2 text-sm text-gray-500">기록이 없습니다.</p>
        )}
      {memo && (
        <div className="mt-2 rounded-md border border-gray-200 bg-gray-50 p-2 text-sm">
          <span className="font-medium">현재 주문 메모 · 시각 없음</span>
          <p className="mt-1 whitespace-pre-wrap break-words">
            {isMaskedFreeText(memo) ? '가려진 메모' : memo}
          </p>
        </div>
      )}
      {rows.length > 0 && (
        <ol
          aria-label="이 주문의 기록 목록"
          tabIndex={0}
          className="mt-2 max-h-80 divide-y divide-gray-100 overflow-y-auto focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          {rows.map((row) => {
            const follow =
              row.contact && row.contact.id === latestContactId
                ? followUpText(row.contact.followUpOn, kstToday())
                : null;
            const note = row.work ? extraSendNote(row.work) : null;
            const actorName = names(row.contact?.authorId ?? row.work?.actorId);

            return (
              <li key={row.key} className="py-2 text-sm">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium">{row.label}</span>
                  {actorName && <span>{actorName}</span>}
                  {row.work && (
                    <span
                      className={
                        row.work.done
                          ? 'text-gray-600'
                          : 'font-medium text-red-700'
                      }
                    >
                      {row.work.done ? '처리완료' : '미처리'}
                    </span>
                  )}
                  {row.caseId && (
                    <button
                      type="button"
                      aria-pressed={selectedCaseId === row.caseId}
                      className="underline focus-visible:ring-2 focus-visible:ring-primary"
                      onClick={() => setSelectedCaseId(row.caseId ?? null)}
                    >
                      이 CS 건 열기
                    </button>
                  )}
                  {row.at ? (
                    <time className="text-xs text-gray-500" dateTime={row.at}>
                      {timeText.format(new Date(row.at))}
                      {row.kind === 'case' ? ' 연결' : ''}
                    </time>
                  ) : (
                    <span className="text-xs text-gray-500">
                      일시 확인 필요
                    </span>
                  )}
                </div>
                {row.contact?.body && (
                  <p className="mt-1 whitespace-pre-wrap break-words">
                    {row.contact.body}
                  </p>
                )}
                {note && <p className="mt-1 text-gray-600">{note}</p>}
                {follow && (
                  <p
                    className={
                      follow.due
                        ? 'mt-1 font-semibold text-red-600'
                        : 'mt-1 text-gray-600'
                    }
                  >
                    {follow.text}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {canReadCases && selectedCaseId && (
        <LinkedCsCasePanel
          orderId={orderId}
          timeline={timeline}
          requestedCaseId={selectedCaseId}
          showPicker={false}
        />
      )}
    </section>
  );
}
