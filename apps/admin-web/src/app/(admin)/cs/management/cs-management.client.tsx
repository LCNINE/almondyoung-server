'use client';

import { Suspense } from 'react';
import { usePathname } from 'next/navigation';
import { Can } from '@/components/auth/can';
import CsOrderLookup, { CsOrderSearch } from '@/features/cs/order-lookup';
import { CsCaseSearchFeed, useCsCaseSearchState } from './cs-case-search-feed';

export default function CSManagementClient() {
  const pathname = usePathname();
  const resultPath = pathname === '/cs' ? '/cs' : '/cs/management';
  const searchState = useCsCaseSearchState();
  const caseRail = (
    <Can
      anyOf={['cs.inquiry.read']}
      fallback={
        <p role="alert" className="text-sm text-red-700">
          전체 CS 기록을 보려면 CS 조회 권한이 필요합니다.
        </p>
      }
    >
      <CsCaseSearchFeed resultPath={resultPath} searchState={searchState} />
    </Can>
  );

  return (
    <main className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-4 lg:p-6">
      <header>
        <h1 className="text-xl font-semibold text-gray-900">CS 주문 작업대</h1>
        <p className="mt-1 text-sm text-gray-600">
          주문을 찾고 상품·출고 상태를 확인하면서 상담 기록을 남깁니다.
        </p>
      </header>

      <Suspense
        fallback={
          <div className="p-4 text-sm text-gray-500">검색을 준비하는 중…</div>
        }
      >
        <CsOrderSearch
          management
          resultPath={resultPath}
          rightContent={
            <Suspense
              fallback={
                <div className="p-4 text-sm text-gray-500">
                  주문을 불러오는 중…{caseRail}
                </div>
              }
            >
              <CsOrderLookup management rightRail={caseRail} />
            </Suspense>
          }
        />
      </Suspense>
    </main>
  );
}
