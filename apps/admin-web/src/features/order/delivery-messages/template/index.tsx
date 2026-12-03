'use client';

import { useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { kstToday } from '@/features/order/matching/lib/date-key';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  getServerDenyMessage,
  useDeliveryMessages,
} from '@/lib/services/orders';
import { MessageTable } from '../components/message-table';
import { PhraseDialog } from '../components/phrase-dialog';
import { SearchForm } from '../components/search-form';
import {
  deliveryMessageParams,
  deliveryMessageStateFromParams,
  type DeliveryMessageFilter,
} from '../lib/delivery-message-url';

const PAGE_SIZE = 50;

function emptyText(highlightedOnly: boolean, matchedTotal: number): string {
  if (matchedTotal > 0) {
    return '이 쪽에는 주문이 없습니다.';
  }

  return highlightedOnly
    ? '강조 문구가 있는 주문이 없습니다.'
    : '상세요구사항이 입력된 주문이 없습니다.';
}

export default function DeliveryMessagesTemplate() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { can } = usePermissionCheck();
  const canSearchRecipient = can(['fulfillment.recipient.read']);
  const incoming = searchParams.toString();
  const [applied, setApplied] = useState(() =>
    deliveryMessageStateFromParams(searchParams, kstToday())
  );
  const [seenQuery, setSeenQuery] = useState(incoming);
  const [written, setWritten] = useState<string[]>([]);

  if (seenQuery !== incoming) {
    const mine = written.lastIndexOf(incoming);

    setSeenQuery(incoming);

    if (mine >= 0) {
      setWritten(written.slice(mine + 1));
    } else {
      const next = deliveryMessageStateFromParams(searchParams, kstToday());

      setWritten([]);
      setApplied({
        ...next,
        filter: { ...next.filter, keyword: applied.filter.keyword },
      });
    }
  }

  const { filter: requested, page } = applied;
  const filter: DeliveryMessageFilter =
    requested.keywordType === 'recipient' && !canSearchRecipient
      ? { ...requested, keywordType: 'all' }
      : requested;

  const { keyword, keywordType, ...conditions } = filter;
  const list = useDeliveryMessages({
    ...conditions,
    keywordType: keyword ? keywordType : undefined,
    keyword: keyword || undefined,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });

  const show = (next: DeliveryMessageFilter, nextPage: number) => {
    const query = deliveryMessageParams(next, nextPage).toString();

    if (
      query === deliveryMessageParams(filter, page).toString() &&
      next.keyword === filter.keyword
    ) {
      list.refetch();
    }

    setApplied({ filter: next, page: nextPage });

    if (window.location.search.slice(1) === query) {
      return;
    }

    setWritten([...written, query]);
    router.replace(`${pathname}?${query}`, { scroll: false });
  };

  const { data } = list;
  const totalPages = Math.max(
    1,
    Math.ceil((data?.matchedTotal ?? 0) / PAGE_SIZE)
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3.5 px-4 text-[12px] text-[#333]">
      <div className="flex flex-wrap items-center gap-1 border-b border-[#e5e5e5] pb-3 text-[12px] text-[#555]">
        <span>홈 / 주문관리 / STEP 2. 추가 확인 단계 /</span>
        <b className="text-[#333]">배송메시지 확인</b>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">2-1 배송메시지 확인</h2>
        <PhraseDialog />
      </div>

      <SearchForm
        applied={filter}
        canSearchRecipient={canSearchRecipient}
        onSearch={(next) => show(next, 1)}
      />

      {list.isLoading ? (
        <p className="px-4 py-8 text-center text-muted-foreground">
          배송메시지를 불러오는 중입니다.
        </p>
      ) : list.isError || !data ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {getServerDenyMessage(
                list.error,
                '배송메시지를 불러오지 못했습니다.'
              )}
            </span>
            <Button
              size="sm"
              variant="outline"
              className="max-md:h-10"
              onClick={() => list.refetch()}
            >
              다시 불러오기
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="-mb-2.5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <b>상세요구사항이 입력된 주문 {data.total.toLocaleString()}건</b>
              {' · '}
              <span className="font-semibold text-[#dc2626]">
                강조 {data.highlightedTotal.toLocaleString()}건
              </span>
            </div>
            <span className="text-muted-foreground">
              {data.highlightPhrases.length > 0
                ? `강조 문구: ${data.highlightPhrases.join(', ')}`
                : '강조 문구 없음'}
            </span>
          </div>

          <div className="overflow-x-auto border-b-2 border-b-[#b2b2b2]">
            {data.items.length > 0 ? (
              <MessageTable data={data} />
            ) : (
              <p className="px-4 py-8 text-center text-muted-foreground">
                {emptyText(filter.highlightedOnly, data.matchedTotal)}
              </p>
            )}
          </div>

          {(totalPages > 1 || page > 1) && (
            <div className="flex items-center justify-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="max-md:h-10"
                disabled={page === 1}
                onClick={() => show(filter, Math.min(page - 1, totalPages))}
              >
                이전
              </Button>
              <span className="text-muted-foreground">
                {page} / {totalPages}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="max-md:h-10"
                disabled={page >= totalPages}
                onClick={() => show(filter, page + 1)}
              >
                다음
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
