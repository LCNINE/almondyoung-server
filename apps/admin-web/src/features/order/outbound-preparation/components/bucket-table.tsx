'use client';

import Link from 'next/link';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import {
  useRunOutboundPreparation,
  useLoadMoreOutboundPreparation,
  useSplitUnreservedMany,
} from '@/lib/services/orders';
import type {
  OutboundPreparationSearch,
  OutboundPreparationSummary,
  PreparationBucket,
} from '@/lib/types/dto/fulfillment';
import { cn } from '@/lib/utils/ui';

export const BUCKET_LABELS: Record<PreparationBucket, string> = {
  ready: '완전출고',
  partial: '부분출고',
  unavailable: '출고불가',
  mergeable: '합칠 주문 있음',
  resume: '이어서 처리',
  needs_info: '정보 부족',
  held: '배정 제외·발송 보류',
};

const COLUMNS = ['구분', '인쇄대기송장수', '기능'];

const SECTIONS = [
  {
    title: '출고가능여부별',
    rows: ['ready', 'partial', 'unavailable', 'matching'],
  },
  {
    title: '확인이 필요한 상자',
    rows: ['mergeable', 'resume', 'needs_info', 'held'],
  },
] as const;

const CELL =
  'border-r border-[#e6e8ec] p-2.5 align-middle last:border-r-0 max-md:border-r-0 max-md:p-0';

export function BucketTable({
  summary,
  busy,
  canPrepare,
  selectedCount,
  onView,
  onPrepare,
  onSplit,
  search = {},
}: {
  summary: OutboundPreparationSummary;
  busy: boolean;
  canPrepare: boolean;
  selectedCount: (bucket: PreparationBucket) => number;
  onView: (bucket: PreparationBucket) => void;
  onPrepare: (bucket: 'ready' | 'resume') => void;
  onSplit: () => void;
  search?: OutboundPreparationSearch;
}) {
  const loadMore = useLoadMoreOutboundPreparation(summary.warehouseId, search);

  return (
    <div className="overflow-x-auto border-t-2 border-b border-t-primary border-b-[#c9ced6]">
      <table className="w-full border-collapse text-sm max-md:block">
        <thead className="max-md:sr-only">
          <tr className="border-b">
            {COLUMNS.map((column) => (
              <th
                key={column}
                className="h-10 border-r border-[#dfe2e7] bg-[#f5f6f8] px-2 text-center font-semibold whitespace-nowrap last:border-r-0"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        {SECTIONS.map((section) => (
          <tbody key={section.title} className="not-last:border-b max-md:block">
            <tr className="border-b max-md:block">
              <td
                colSpan={COLUMNS.length}
                className="bg-white px-2.5 py-3 font-semibold max-md:block"
              >
                ● {section.title}
              </td>
            </tr>
            {section.rows.map((key) => {
              const bucket = summary.buckets.find(
                (entry) => entry.bucket === key
              );
              const count =
                key === 'matching'
                  ? summary.awaitingMatchingCount
                  : (bucket?.count ?? 0);
              const disabled = busy || count === 0;

              return (
                <tr
                  key={key}
                  className="hover:bg-muted/50 not-last:border-b max-md:grid max-md:gap-2 max-md:px-3.5 max-md:py-3"
                >
                  <th
                    scope="row"
                    className={cn(
                      CELL,
                      'bg-[#f5f6f8] text-center font-semibold max-md:bg-transparent max-md:text-left'
                    )}
                  >
                    {key === 'matching' ? '미할당(미매칭)' : BUCKET_LABELS[key]}
                  </th>
                  <td
                    data-l="인쇄대기송장수"
                    className={cn(
                      CELL,
                      'text-center tabular-nums max-md:flex max-md:justify-between max-md:gap-3 max-md:text-right max-md:before:shrink-0 max-md:before:text-muted-foreground max-md:before:content-[attr(data-l)]'
                    )}
                  >
                    <div>
                      <b className={cn(count > 0 && 'text-[#dc2626]')}>
                        {count}장
                      </b>
                      <div className="flex flex-wrap justify-center gap-x-3 text-xs text-muted-foreground empty:hidden max-md:justify-end">
                        {key === 'ready' && (
                          <span>
                            단일 : {bucket?.singleCount ?? 0}장 / 합포 :{' '}
                            {bucket?.multiCount ?? 0}장
                          </span>
                        )}
                        {(key === 'ready' ||
                          key === 'partial' ||
                          key === 'resume') &&
                          count > 0 && <span>{selectedCount(key)}건 선택</span>}
                        {key === 'matching' && <span>전 창고</span>}
                      </div>
                    </div>
                  </td>
                  <td className={CELL}>
                    <div className="flex flex-wrap gap-2">
                      {(key === 'ready' || key === 'resume') && (
                        <Can run={useRunOutboundPreparation}>
                          <Button
                            size="sm"
                            className="max-md:h-10"
                            disabled={
                              disabled ||
                              !canPrepare ||
                              selectedCount(key) === 0
                            }
                            onClick={() => onPrepare(key)}
                          >
                            {key === 'resume'
                              ? '이어서 송장 발급'
                              : '송장 발급'}
                          </Button>
                        </Can>
                      )}
                      {key === 'partial' && (
                        <Can run={useSplitUnreservedMany}>
                          <Button
                            size="sm"
                            className="max-md:h-10"
                            disabled={disabled || selectedCount(key) === 0}
                            onClick={onSplit}
                          >
                            있는 것만 먼저 보내기
                          </Button>
                        </Can>
                      )}
                      {key === 'matching' ? (
                        disabled ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="max-md:h-10"
                            disabled
                          >
                            매칭하러 가기
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="max-md:h-10"
                            asChild
                          >
                            <Link href="/order/matching">매칭하러 가기</Link>
                          </Button>
                        )
                      ) : (
                        <Button
                          size="sm"
                          className="max-md:h-10"
                          variant="outline"
                          disabled={disabled}
                          onClick={() => onView(key)}
                        >
                          내역보기
                        </Button>
                      )}
                      {bucket && bucket.shipments.length < bucket.count && (
                        <Can run={useLoadMoreOutboundPreparation}>
                          <Button
                            size="sm"
                            className="max-md:h-10"
                            variant="outline"
                            disabled={busy || loadMore.isPending}
                            onClick={() =>
                              loadMore.mutate(bucket.bucket, {
                                onSuccess: () => onView(bucket.bucket),
                              })
                            }
                          >
                            {loadMore.isPending &&
                            loadMore.variables === bucket.bucket
                              ? '불러오는 중…'
                              : '더 보기'}
                          </Button>
                        </Can>
                      )}
                      {loadMore.isError && loadMore.variables === key && (
                        <span role="alert" className="text-sm text-destructive">
                          목록을 불러오지 못했습니다. 다시 시도하십시오.
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}
