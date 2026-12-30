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
  PreparationKind,
  PreparationBucket,
} from '@/lib/types/dto/fulfillment';
import { cn } from '@/lib/utils/ui';

import { BUCKET_LABELS, type PreparationView } from '../preparation-model';

export { BUCKET_LABELS, type PreparationView };

const COLUMNS = ['구분', '인쇄대기송장수', '기능'];

const PRINT_ROWS = ['ready', 'partial', 'unavailable'] as const;

const SECTIONS = [
  { title: '전체', rows: ['all'] },
  {
    title: '출고가능여부별',
    rows: ['ready', 'partial', 'unavailable', 'matching'],
  },
  {
    title: '확인이 필요한 상자',
    rows: ['mergeable', 'resume', 'needs_info', 'held'],
  },
] as const;

type RowKey = (typeof SECTIONS)[number]['rows'][number];

const ROW_LABELS: Record<RowKey, string> = {
  ...BUCKET_LABELS,
  all: '전체',
  matching: '미할당(미매칭)',
};

function sectionsOf(kind: PreparationKind) {
  if (kind === 'general') {
    return SECTIONS;
  }

  return SECTIONS.slice(0, 2).map((section) => ({
    ...section,
    rows: section.rows.filter((key) => key !== 'matching'),
  }));
}

const CELL =
  'border-r border-[#e6e8ec] px-2.5 py-1.5 align-middle last:border-r-0 max-md:border-r-0 max-md:p-0';

const SMALL = 'h-7 px-2.5 text-xs max-md:h-10 max-md:text-sm';

export function BucketTable({
  summary,
  busy,
  canPrepare,
  selectedCount,
  onView,
  onPrepare,
  onSplit,
  search = {},
  kind = 'general',
}: {
  summary: OutboundPreparationSummary;
  busy: boolean;
  canPrepare: boolean;
  selectedCount: (bucket: PreparationBucket) => number;
  onView: (view: PreparationView) => void;
  onPrepare: (bucket: 'ready' | 'resume') => void;
  onSplit: () => void;
  search?: OutboundPreparationSearch;
  // 별도인쇄건은 송장 출력 대상만 보인다. 확인이 필요한 상자는 일반건 탭에서 한꺼번에 본다
  kind?: PreparationKind;
}) {
  const loadMore = useLoadMoreOutboundPreparation(summary.warehouseId, search);
  const printBuckets = summary.buckets.filter((entry) =>
    PRINT_ROWS.some((key) => key === entry.bucket)
  );
  const total = {
    count: printBuckets.reduce((sum, entry) => sum + entry.count, 0),
    single: printBuckets.reduce((sum, entry) => sum + entry.singleCount, 0),
    multi: printBuckets.reduce((sum, entry) => sum + entry.multiCount, 0),
  };

  return (
    <div className="overflow-x-auto border-t-2 border-b border-t-primary border-b-[#c9ced6]">
      <table className="w-full border-collapse text-sm max-md:block">
        <thead className="max-md:sr-only">
          <tr className="border-b">
            {COLUMNS.map((column) => (
              <th
                key={column}
                className="h-9 border-r border-[#dfe2e7] bg-[#f5f6f8] px-2 text-center font-semibold whitespace-nowrap last:border-r-0"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        {sectionsOf(kind).map((section) => (
          <tbody key={section.title} className="not-last:border-b max-md:block">
            <tr className="border-b border-[#c9ced6] max-md:block">
              <td
                colSpan={COLUMNS.length}
                className="bg-white px-2.5 py-2 font-semibold max-md:block"
              >
                ● {section.title}
              </td>
            </tr>
            {section.rows.map((key: RowKey) => {
              const bucket =
                key === 'all' || key === 'matching'
                  ? undefined
                  : summary.buckets.find((entry) => entry.bucket === key);
              const count =
                key === 'all'
                  ? total.count
                  : key === 'matching'
                    ? summary.awaitingMatchingCount
                    : (bucket?.count ?? 0);
              const single = key === 'all' ? total.single : bucket?.singleCount;
              const multi = key === 'all' ? total.multi : bucket?.multiCount;
              const disabled = busy || count === 0;
              const chosen =
                key === 'ready' || key === 'partial' || key === 'resume'
                  ? count > 0 && <span>{selectedCount(key)}건 선택</span>
                  : null;

              return (
                <tr
                  key={key}
                  className="hover:bg-muted/50 not-last:border-b max-md:grid max-md:gap-2 max-md:px-3.5 max-md:py-3"
                >
                  <th
                    scope="row"
                    className={cn(
                      CELL,
                      'w-[18%] bg-[#f5f6f8] text-center font-semibold max-md:w-auto max-md:bg-transparent max-md:text-left'
                    )}
                  >
                    {ROW_LABELS[key]}
                  </th>
                  <td
                    data-l="인쇄대기송장수"
                    className={cn(
                      CELL,
                      'w-[42%] tabular-nums max-md:w-auto max-md:before:shrink-0 max-md:before:text-muted-foreground max-md:before:content-[attr(data-l)]'
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 max-md:justify-between">
                      <div className="w-[200px] text-right max-md:w-auto">
                        <b className={cn(count > 0 && 'text-[#dc2626]')}>
                          {count}장
                        </b>
                        <div className="flex flex-wrap justify-end gap-x-2 text-xs text-muted-foreground empty:hidden">
                          {(key === 'ready' || key === 'all') && (
                            <span>
                              단일 : {single ?? 0}장 / 합포 : {multi ?? 0}장
                            </span>
                          )}
                          {chosen}
                          {key === 'matching' && (
                            <span>
                              {search.keyword
                                ? '검색과 상관없는 전 창고 전체'
                                : '전 창고'}
                            </span>
                          )}
                        </div>
                      </div>
                      {key !== 'matching' && (
                        <Button
                          size="sm"
                          className={SMALL}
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
                            className={SMALL}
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
                  <td className={CELL}>
                    <div className="flex flex-wrap gap-1.5">
                      {(key === 'ready' || key === 'resume') && (
                        <Can run={useRunOutboundPreparation}>
                          <Button
                            size="sm"
                            className={SMALL}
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
                            className={SMALL}
                            variant="outline"
                            disabled={disabled || selectedCount(key) === 0}
                            onClick={onSplit}
                          >
                            있는 것만 먼저 보내기
                          </Button>
                        </Can>
                      )}
                      {key === 'matching' &&
                        (disabled ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className={SMALL}
                            disabled
                          >
                            매칭하러 가기
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className={SMALL}
                            asChild
                          >
                            <Link href="/order/matching">매칭하러 가기</Link>
                          </Button>
                        ))}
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
