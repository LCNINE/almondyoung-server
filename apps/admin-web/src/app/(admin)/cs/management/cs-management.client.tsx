'use client';

import { Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { Can } from '@/components/auth/can';
import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import CsOrderLookup, { CsOrderSearch } from '@/features/cs/order-lookup';
import { client } from '@/lib/api/client';
import {
  contactReasonLabel,
  displayContactReason,
  type DisplayContactReason,
} from '@/features/cs/order-lookup/contact-reason';

interface RecentCsCase {
  id: string;
  status: 'open' | 'pending' | 'closed';
  subject: string;
  contactReason: DisplayContactReason;
  createdAt: string;
}

const CASE_STATUS: Record<RecentCsCase['status'], string> = {
  open: '처리 중',
  pending: '대기',
  closed: '완료',
};

function isRecentCsCase(
  item: unknown
): item is Omit<RecentCsCase, 'contactReason'> & { contactReason?: unknown } {
  if (typeof item !== 'object' || item === null) return false;
  const value = item as Partial<RecentCsCase>;

  return (
    typeof value.id === 'string' &&
    typeof value.subject === 'string' &&
    typeof value.createdAt === 'string' &&
    (value.status === 'open' ||
      value.status === 'pending' ||
      value.status === 'closed')
  );
}

type RecentCsState = 'all' | 'unresolved' | 'closed';

async function recentCsCases(state: RecentCsState): Promise<RecentCsCase[]> {
  const query = new URLSearchParams({ limit: '20' });
  if (state !== 'all') query.set('state', state);

  const response = await client.get(
    `${ALMONDYOUNG_API_BASE_URL}/cs-cases?${query}`
  );
  if (!Array.isArray(response.data) || !response.data.every(isRecentCsCase)) {
    throw new Error('Invalid CS case list');
  }

  return response.data.map((item) => ({
    ...item,
    contactReason: displayContactReason(item.contactReason),
  }));
}

function RecentCsFeed() {
  const [state, setState] = useState<RecentCsState>('all');
  const cases = useQuery({
    queryKey: ['cs', 'recent-cases', 20, state],
    queryFn: () => recentCsCases(state),
    staleTime: 60_000,
  });

  return (
    <aside
      className="min-w-0 rounded-md border border-gray-200 bg-white p-4"
      aria-label="최근 CS 사례"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-gray-900">최근 CS 사례</h2>
        <button
          type="button"
          className="rounded-md border border-gray-300 px-3 py-1 text-sm text-gray-800 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          onClick={() => void cases.refetch()}
          disabled={cases.isFetching}
        >
          새로 고침
        </button>
      </div>
      <p className="mt-1 text-xs text-gray-600">
        최근 20건 이내입니다. 오늘 전체 작업이나 선택 주문의 기록과 다를 수
        있습니다.
      </p>
      <label className="mt-3 flex items-center gap-2 text-sm text-gray-700">
        처리상태
        <select
          aria-label="CS 처리상태"
          className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-900 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          value={state}
          onChange={(event) => setState(event.target.value as RecentCsState)}
        >
          <option value="all">전체</option>
          <option value="unresolved">미처리</option>
          <option value="closed">완료</option>
        </select>
      </label>

      {cases.isPending && (
        <p className="mt-4 text-sm text-gray-500">CS 사례를 불러오는 중…</p>
      )}
      {cases.isError && (
        <div role="alert" className="mt-4 text-sm text-red-700">
          {cases.data
            ? '새 사례를 확인하지 못했습니다. 아래는 이전 조회 결과입니다.'
            : '최근 사례를 읽지 못했습니다.'}
          <button
            type="button"
            className="ml-2 underline focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            onClick={() => void cases.refetch()}
          >
            다시 시도
          </button>
        </div>
      )}
      {cases.data?.length === 0 && (
        <p className="mt-4 text-sm text-gray-500">표시할 사례가 없습니다.</p>
      )}
      {cases.data && cases.data.length > 0 && (
        <ol className="mt-3 divide-y divide-gray-100">
          {cases.data.map((item) => (
            <li key={item.id} className="py-3 text-sm">
              <div className="flex items-center justify-between gap-2 text-xs text-gray-600">
                <span>{CASE_STATUS[item.status]}</span>
                <time dateTime={item.createdAt}>
                  {new Date(item.createdAt).toLocaleString('ko-KR', {
                    timeZone: 'Asia/Seoul',
                  })}
                </time>
              </div>
              <p className="mt-1 break-words font-medium text-gray-900">
                {item.subject}
              </p>
              <p className="mt-1 text-xs text-gray-600">
                문의 사유: {contactReasonLabel(item.contactReason)}
              </p>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

export default function CSManagementClient() {
  const pathname = usePathname();
  const resultPath = pathname === '/cs' ? '/cs' : '/cs/management';

  return (
    <main className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-4 lg:p-6">
      <header>
        <h1 className="text-xl font-semibold text-gray-900">CS 주문 작업대</h1>
        <p className="mt-1 text-sm text-gray-600">
          주문을 찾고 상품·출고 상태를 확인하면서 상담 기록을 남깁니다.
        </p>
      </header>

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(14rem,16rem)_minmax(0,1fr)] xl:grid-cols-[minmax(15rem,17rem)_minmax(0,1fr)]">
        <section
          aria-label="주문 검색과 결과"
          className="min-w-0 lg:sticky lg:top-16 lg:max-h-[calc(100vh-5rem)] lg:overflow-y-auto"
        >
          <Suspense
            fallback={
              <div className="p-4 text-sm text-gray-500">
                검색을 준비하는 중…
              </div>
            }
          >
            <CsOrderSearch management resultPath={resultPath} />
          </Suspense>
        </section>

        <div className="min-w-0">
          <Suspense
            fallback={
              <div className="p-4 text-sm text-gray-500">
                주문을 불러오는 중…
              </div>
            }
          >
            <CsOrderLookup
              management
              rightRail={
                <Can anyOf={['cs.inquiry.read']}>
                  <RecentCsFeed />
                </Can>
              }
            />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
