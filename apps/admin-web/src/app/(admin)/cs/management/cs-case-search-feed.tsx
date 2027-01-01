'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '@/lib/api/client';
import { parseServerError } from '@/lib/api/server-error';
import { useMe } from '@/lib/services/auth/queries';
import { useCan } from '@/hooks/use-permission';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import {
  CONTACT_REASON_OPTIONS,
  contactReasonLabel,
  displayContactReason,
} from '@/features/cs/order-lookup/contact-reason';
import { buildCsCaseSearchQuery } from './cs-case-search-query';

type CaseStatus = 'open' | 'pending' | 'closed';
type SearchRow = {
  id: string;
  status: CaseStatus;
  subject: string;
  contactReason: string | null;
  createdAt: string;
  createdBy: string | null;
  linkedOrders: { id: string; orderNo: string }[];
};
type SearchResult = {
  data: SearchRow[];
  total: number;
  nextCursor: string | null;
  createdByOptions: string[];
  orderLinksAvailable: boolean;
};

const STATUS_LABEL: Record<CaseStatus, string> = {
  open: '처리 중',
  pending: '대기',
  closed: '완료',
};

function kstDay(offset = 0): string {
  return new Date(Date.now() + (9 * 60 * 60 + offset * 24 * 60 * 60) * 1000)
    .toISOString()
    .slice(0, 10);
}

function isSearchResult(value: unknown): value is SearchResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<SearchResult>;

  return (
    Array.isArray(result.data) &&
    result.data.every(
      (row) =>
        typeof row === 'object' &&
        row !== null &&
        typeof row.id === 'string' &&
        typeof row.subject === 'string' &&
        typeof row.createdAt === 'string' &&
        Number.isFinite(Date.parse(row.createdAt)) &&
        (row.status === 'open' ||
          row.status === 'pending' ||
          row.status === 'closed') &&
        (row.createdBy === null || typeof row.createdBy === 'string') &&
        (row.contactReason === null || typeof row.contactReason === 'string') &&
        Array.isArray(row.linkedOrders) &&
        row.linkedOrders.every(
          (order) =>
            typeof order === 'object' &&
            order !== null &&
            typeof order.id === 'string' &&
            typeof order.orderNo === 'string'
        )
    ) &&
    typeof result.total === 'number' &&
    Number.isSafeInteger(result.total) &&
    result.total >= 0 &&
    (result.nextCursor === null || typeof result.nextCursor === 'string') &&
    Array.isArray(result.createdByOptions) &&
    result.createdByOptions.every((id) => typeof id === 'string') &&
    typeof result.orderLinksAvailable === 'boolean'
  );
}

async function searchCases(query: string): Promise<SearchResult> {
  const response = await client.get<unknown>(
    `${ALMONDYOUNG_API_BASE_URL}/cs-cases/search?${query}`
  );

  if (!isSearchResult(response.data))
    throw new Error('CS 기록 목록을 읽지 못했습니다.');

  return response.data;
}

function orderHref(
  path: '/cs' | '/cs/management',
  orderId: string,
  caseId: string
): string {
  const query = new URLSearchParams({ orderId, csCaseId: caseId });

  return `${path}?${query}`;
}

export function useCsCaseSearchState() {
  const [from, setFrom] = useState(() => kstDay(-29));
  const [to, setTo] = useState(() => kstDay());
  const [createdBy, setCreatedBy] = useState('');
  const [contactReason, setContactReason] = useState('');
  const [status, setStatus] = useState('');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [page, setPage] = useState(0);

  return {
    from,
    setFrom,
    to,
    setTo,
    createdBy,
    setCreatedBy,
    contactReason,
    setContactReason,
    status,
    setStatus,
    cursors,
    setCursors,
    page,
    setPage,
  };
}

export function CsCaseSearchFeed({
  resultPath,
  searchState,
}: {
  resultPath: '/cs' | '/cs/management';
  searchState: ReturnType<typeof useCsCaseSearchState>;
}) {
  const {
    from,
    setFrom,
    to,
    setTo,
    createdBy,
    setCreatedBy,
    contactReason,
    setContactReason,
    status,
    setStatus,
    cursors,
    setCursors,
    page,
    setPage,
  } = searchState;
  const [choosingCase, setChoosingCase] = useState<string | null>(null);
  const me = useMe();
  const profile = useCan(['customer.profile.read']);
  const cursor = cursors[page];
  const queryString = buildCsCaseSearchQuery({
    from,
    to,
    createdBy,
    contactReason,
    status,
    cursor,
  });
  const validDates = from !== '' && to !== '' && from <= to;
  const cases = useQuery({
    queryKey: ['cs', 'case-search', queryString],
    queryFn: () => searchCases(queryString),
    enabled: validDates,
    staleTime: 60_000,
  });
  const names = useOperatorNames(cases.data?.createdByOptions ?? []);
  const showOthers = profile.status === 'ready' && profile.allowed;

  const resetPage = () => {
    setCursors([null]);
    setPage(0);
    setChoosingCase(null);
  };

  return (
    <aside
      aria-label="전체 CS 기록"
      className="min-w-0 rounded-md border border-gray-200 bg-white p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-gray-900">전체 CS 기록</h2>
        <button
          type="button"
          className="rounded-md border px-3 py-1 text-sm"
          onClick={() => void cases.refetch()}
          disabled={cases.isFetching}
        >
          새로 고침
        </button>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <label>
          시작일
          <input
            aria-label="CS 시작일"
            type="date"
            value={from}
            className="mt-1 w-full rounded border px-2 py-1"
            onChange={(event) => {
              setFrom(event.target.value);
              resetPage();
            }}
          />
        </label>
        <label>
          마지막일
          <input
            aria-label="CS 마지막일"
            type="date"
            value={to}
            className="mt-1 w-full rounded border px-2 py-1"
            onChange={(event) => {
              setTo(event.target.value);
              resetPage();
            }}
          />
        </label>
        <label>
          기록한 작업자
          <select
            aria-label="기록한 작업자"
            value={createdBy}
            className="mt-1 w-full rounded border px-2 py-1"
            onChange={(event) => {
              setCreatedBy(event.target.value);
              resetPage();
            }}
          >
            <option value="">전체</option>
            {me.data?.id && <option value={me.data.id}>내가 남긴 것</option>}
            {showOthers &&
              cases.data?.createdByOptions
                .filter((id) => id !== me.data?.id)
                .map((id) => (
                  <option key={id} value={id}>
                    {names(id) || '이름 확인 불가'}
                  </option>
                ))}
          </select>
        </label>
        <label>
          문의 유형
          <select
            aria-label="문의 유형"
            value={contactReason}
            className="mt-1 w-full rounded border px-2 py-1"
            onChange={(event) => {
              setContactReason(event.target.value);
              resetPage();
            }}
          >
            <option value="">전체</option>
            {CONTACT_REASON_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            <option value="unclassified">미분류</option>
          </select>
        </label>
        <label>
          처리 상태
          <select
            aria-label="CS 처리 상태"
            value={status}
            className="mt-1 w-full rounded border px-2 py-1"
            onChange={(event) => {
              setStatus(event.target.value);
              resetPage();
            }}
          >
            <option value="">전체</option>
            <option value="open">처리 중</option>
            <option value="pending">대기</option>
            <option value="closed">완료</option>
          </select>
        </label>
      </div>
      {!showOthers && (
        <p className="mt-2 text-xs text-gray-600">
          다른 작업자를 고르려면 고객 프로필 조회 권한이 필요합니다.
        </p>
      )}
      {!validDates && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          시작일과 마지막일을 바르게 입력해 주세요.
        </p>
      )}
      {cases.isPending && validDates && (
        <p className="mt-3 text-sm text-gray-600">CS 기록을 불러오는 중…</p>
      )}
      {cases.isError && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {parseServerError(cases.error).denied
            ? '전체 CS 기록을 읽으려면 CS 조회 권한이 필요합니다.'
            : 'CS 기록을 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요.'}
          {cases.data && ' 아래는 마지막으로 읽은 목록입니다.'}
        </p>
      )}
      {cases.data && (
        <>
          <p className="mt-3 text-sm text-gray-700">
            총 {cases.data.total.toLocaleString('ko-KR')}건
          </p>
          {!cases.data.orderLinksAvailable && (
            <p role="alert" className="mt-1 text-xs text-red-700">
              주문을 열려면 주문 조회 권한이 필요합니다.
            </p>
          )}
          {cases.data.data.length === 0 && (
            <p className="mt-3 text-sm text-gray-600">
              조건에 맞는 기록이 없습니다.
            </p>
          )}
          <ol className="mt-2 divide-y divide-gray-100">
            {cases.data.data.map((item) => {
              const order = item.linkedOrders[0];
              const canOpen = cases.data.orderLinksAvailable;
              return (
                <li key={item.id} className="py-3 text-sm">
                  <p className="flex justify-between gap-2 text-xs text-gray-600">
                    <span>{STATUS_LABEL[item.status] ?? '상태 확인 필요'}</span>
                    <time dateTime={item.createdAt}>
                      {new Date(item.createdAt).toLocaleString('ko-KR', {
                        timeZone: 'Asia/Seoul',
                      })}
                    </time>
                  </p>
                  {canOpen && item.linkedOrders.length === 1 ? (
                    <Link
                      className="mt-1 block break-words font-medium text-primary underline"
                      href={orderHref(resultPath, order.id, item.id)}
                    >
                      {item.subject}
                    </Link>
                  ) : (
                    <p className="mt-1 break-words font-medium">
                      {item.subject}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-gray-600">
                    문의 사유:{' '}
                    {item.contactReason === null
                      ? '미분류'
                      : contactReasonLabel(
                          displayContactReason(item.contactReason)
                        )}
                  </p>
                  <p className="mt-1 text-xs text-gray-600">
                    기록한 작업자: {names(item.createdBy) || '이름 확인 불가'}
                  </p>
                  {!canOpen ? null : item.linkedOrders.length === 0 ? (
                    <p className="mt-1 text-xs text-gray-600">연결 주문 없음</p>
                  ) : item.linkedOrders.length === 1 ? (
                    <Link
                      className="mt-2 inline-block text-primary underline"
                      href={orderHref(resultPath, order.id, item.id)}
                    >
                      주문 {order.orderNo} 열기
                    </Link>
                  ) : (
                    <div className="mt-2">
                      <button
                        type="button"
                        className="text-primary underline"
                        onClick={() =>
                          setChoosingCase(
                            choosingCase === item.id ? null : item.id
                          )
                        }
                      >
                        연결 주문 {item.linkedOrders.length}개 중 고르기
                      </button>
                      {choosingCase === item.id && (
                        <ul className="mt-1 space-y-1">
                          {item.linkedOrders.map((linked) => (
                            <li key={linked.id}>
                              <Link
                                className="text-primary underline"
                                href={orderHref(resultPath, linked.id, item.id)}
                              >
                                {linked.orderNo} 열기
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="mt-3 flex items-center justify-end gap-2 text-sm">
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              이전 쪽
            </button>
            <span>{page + 1}쪽</span>
            <button
              type="button"
              disabled={!cases.data.nextCursor}
              onClick={() => {
                const nextCursor = cases.data?.nextCursor;
                if (!nextCursor) return;
                setCursors((current) => [
                  ...current.slice(0, page + 1),
                  nextCursor,
                ]);
                setPage(page + 1);
              }}
            >
              다음 쪽
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
