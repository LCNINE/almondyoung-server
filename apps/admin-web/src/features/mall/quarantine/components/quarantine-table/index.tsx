'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { LIST_BUTTON, LIST_TABLE } from '@/components/common/list-styles';
import { SimplePagination } from '@/components/simple-pagination';
import { usePermissionCheck } from '@/hooks/use-permission';
import { channelListingsClient } from '@/lib/api/domains/products/channel-listings.client';
import { siteLabel } from '@/lib/api/domains/sales-channel/vocabulary';
import type { OrderCollectionFailureDto } from '@/lib/api/domains/channel/order-collection-failures.client';
import { useReplayFailure } from '@/lib/services/channel/mutations';
import {
  useQuarantineCount,
  useQuarantinedFailures,
} from '@/lib/services/channel/queries';
import {
  useActivateChannelListing,
  useActiveChannels,
  useCreateChannelListing,
} from '@/lib/services/products';
import { cn } from '@/lib/utils/ui';
import { ChannelListingFormDialog } from '@/features/mall/channel-listings/components/channel-listing-form-dialog';
import {
  actionForCause,
  canReplay,
  reasonLabel,
  replayResultMessage,
  retryProgressLabel,
  stageLabel,
} from '../../guidance';
import { QuarantineDetailDialog } from '../quarantine-detail-dialog';
import { QuarantineSearchForm } from '../quarantine-search-form';
import {
  effectiveReasons,
  toLineRows,
  type QuarantineSearch,
  type QuarantineView,
} from './quarantine-rows';

const PAGE_SIZE = 50;

const CONNECT_BUTTON =
  'h-[23px] whitespace-nowrap rounded-[3px] border border-[#1c84c6] bg-[#1c84c6] px-2 text-[12px] text-white hover:bg-[#1a75b0]';

const VIEWS: { value: QuarantineView; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'need', label: '해소 필요' },
  { value: 'cs', label: 'CS 처리 필요' },
];

type ConnectTarget = {
  failure: OrderCollectionFailureDto;
  channelProductId: string;
};

function viewFilter(search: QuarantineSearch, view: QuarantineView) {
  const reasons = effectiveReasons(view, search.reason);
  const { reason: _reason, ...rest } = search;

  return {
    filter: { ...rest, reasons: reasons.join(',') },
    empty: reasons.length === 0,
  };
}

function useViewCount(search: QuarantineSearch, view: QuarantineView) {
  const { filter, empty } = viewFilter(search, view);
  const count = useQuarantineCount(filter, !empty);

  return {
    total: empty ? 0 : count.isSuccess ? count.data : null,
    retry: () => void count.refetch(),
  };
}

export function QuarantineTable() {
  const [search, setSearch] = useState<QuarantineSearch>({});
  const [view, setView] = useState<QuarantineView>('need');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<OrderCollectionFailureDto | null>(null);
  const [connect, setConnect] = useState<ConnectTarget | null>(null);
  const { canRun } = usePermissionCheck();
  const replay = useReplayFailure();
  const activate = useActivateChannelListing();
  const channels = useActiveChannels().data ?? [];

  const counts: Record<
    QuarantineView,
    { total: number | null; retry: () => void }
  > = {
    all: useViewCount(search, 'all'),
    need: useViewCount(search, 'need'),
    cs: useViewCount(search, 'cs'),
  };
  const { filter, empty } = viewFilter(search, view);
  const list = useQuarantinedFailures(
    { ...filter, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
    !empty
  );
  const rows = empty ? [] : toLineRows(list.data?.data ?? []);
  const viewTotal = counts[view].total;
  const totalPages = Math.max(1, Math.ceil((viewTotal ?? 0) / PAGE_SIZE));
  const canConnect = canRun(useCreateChannelListing, useReplayFailure);

  useEffect(() => {
    if (viewTotal !== null && page > totalPages) setPage(totalPages);
  }, [viewTotal, page, totalPages]);

  const runReplay = async (failure: OrderCollectionFailureDto) => {
    try {
      const result = await replay.mutateAsync(failure.id);
      toast(replayResultMessage(result?.status ?? ''));
    } catch {
      toast.error('다시 수집하지 못했습니다. 잠시 후 다시 시도하세요.');
    }
  };

  const reactivate = async (
    failure: OrderCollectionFailureDto,
    channelProductId: string
  ) => {
    const salesChannelId = channels.find(
      (channel) => channel.site === failure.channel
    )?.id;
    if (!salesChannelId) {
      toast.error('활성 판매 채널을 찾지 못했습니다.');
      return;
    }

    try {
      const found = await channelListingsClient.listVariants({
        salesChannelId,
        keywordType: 'channel_item_id',
        keyword: channelProductId,
        exposure: 'inactive',
        limit: 10,
      });
      const listingId = found.items.find((row) => row.listing)?.listing?.id;
      if (!listingId) {
        toast.error(
          '판매 중인 품목에서 노출 중지된 리스팅을 찾지 못했습니다. 품목·상품 상태를 확인하세요.'
        );
        return;
      }

      await activate.mutateAsync(listingId);
      toast.success('노출을 다시 켰습니다. 다시 수집을 눌러 주문을 만드세요.');
    } catch {
      toast.error('노출을 다시 켜지 못했습니다.');
    }
  };

  return (
    <div className="px-6 py-3.5 text-[12px]">
      <QuarantineSearchForm
        onSearch={(next) => {
          setSearch(next);
          setPage(1);
        }}
      />

      <div className="mb-2 flex text-[13px]">
        {VIEWS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={view === item.value}
            onClick={() => {
              setView(item.value);
              setPage(1);
            }}
            className={cn(
              '-ml-px border px-[18px] py-[7px] first:ml-0',
              view === item.value
                ? 'relative border-[#1e5a8a] font-bold text-[#1e5a8a]'
                : 'border-[#cfd4dc]'
            )}
          >
            {item.label}{' '}
            <b>{counts[item.value].total?.toLocaleString('ko-KR') ?? '-'}</b>
          </button>
        ))}
      </div>

      <div className="mb-1.5">
        총 <b>{viewTotal?.toLocaleString('ko-KR') ?? '-'}</b>건
        {viewTotal === null && !empty && (
          <button
            type="button"
            className={`${LIST_BUTTON} ml-1.5`}
            onClick={counts[view].retry}
          >
            건수 다시 불러오기
          </button>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className={LIST_TABLE}>
          <thead>
            <tr>
              <th scope="col" className="w-[10%]">
                수집일 / 판매채널
              </th>
              <th scope="col" className="w-[12%]">
                외부주문번호
              </th>
              <th scope="col" className="w-[26%]">
                채널 상품명
              </th>
              <th scope="col" className="w-[5%]">
                수량
              </th>
              <th scope="col" className="w-[22%]">
                막힌 이유
              </th>
              <th scope="col" className="w-[15%]">
                우리 상품 연결
              </th>
              <th scope="col" className="w-[10%]">
                처리
              </th>
            </tr>
          </thead>
          <tbody>
            {list.isError && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-[#888]">
                  목록을 불러오지 못했습니다.{' '}
                  <button
                    type="button"
                    className={LIST_BUTTON}
                    onClick={() => void list.refetch()}
                  >
                    다시 시도
                  </button>
                </td>
              </tr>
            )}
            {list.isLoading && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-[#888]">
                  불러오는 중입니다.
                </td>
              </tr>
            )}
            {(empty || (list.isSuccess && rows.length === 0)) && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-[#888]">
                  막힌 주문이 없습니다.
                </td>
              </tr>
            )}
            {rows.map(({ failure, line, span, collectedOn }) => {
              const guidance = line ? actionForCause(line.cause) : null;
              const stage = [
                stageLabel(failure.failedStage),
                retryProgressLabel(failure),
              ]
                .filter(Boolean)
                .join(' · ');
              const replayable = canReplay(failure.status, failure.reason);

              return (
                <tr key={`${failure.id}:${line?.lineId ?? 'order'}`}>
                  {span > 0 && (
                    <>
                      <td rowSpan={span} className="text-center">
                        {collectedOn}
                        <div className="text-[#6b7280]">
                          {siteLabel(failure.channel)}
                        </div>
                      </td>
                      <td
                        rowSpan={span}
                        className="whitespace-nowrap text-center"
                      >
                        <button
                          type="button"
                          className="text-[#1e5a8a] hover:underline"
                          onClick={() => setDetail(failure)}
                        >
                          {failure.externalOrderId}
                        </button>
                      </td>
                    </>
                  )}
                  <td>
                    <div>{line?.productName ?? '-'}</div>
                    {line?.channelProductId && (
                      <div className="text-[#6b7280]">
                        상품 ID {line.channelProductId}
                      </div>
                    )}
                  </td>
                  <td className="text-center">{line?.quantity ?? '-'}</td>
                  <td>
                    <div className="font-bold">
                      {guidance?.label ?? reasonLabel(failure.reason)}
                    </div>
                    <div className="text-[#6b7280]">
                      {guidance?.description ?? stage}
                    </div>
                  </td>
                  <td className="text-center">
                    {line?.cause === 'listing_not_found' &&
                      replayable &&
                      canConnect && (
                        <button
                          type="button"
                          className={CONNECT_BUTTON}
                          onClick={() =>
                            setConnect({
                              failure,
                              channelProductId: line?.channelProductId ?? '',
                            })
                          }
                        >
                          연결하기
                        </button>
                      )}
                    {guidance?.action === 'activate-listing' &&
                      line?.channelProductId &&
                      canRun(useActivateChannelListing) && (
                        <button
                          type="button"
                          className={LIST_BUTTON}
                          disabled={activate.isPending}
                          onClick={() =>
                            void reactivate(
                              failure,
                              line.channelProductId ?? ''
                            )
                          }
                        >
                          노출 다시 켜기
                        </button>
                      )}
                    {line?.cause !== 'listing_not_found' &&
                      guidance?.action !== 'activate-listing' && (
                        <span className="text-[#888]">-</span>
                      )}
                  </td>
                  {span > 0 && (
                    <td rowSpan={span} className="text-center">
                      {replayable ? (
                        canRun(useReplayFailure) && (
                          <button
                            type="button"
                            className={LIST_BUTTON}
                            disabled={replay.isPending}
                            onClick={() => void runReplay(failure)}
                          >
                            다시 수집
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          className={LIST_BUTTON}
                          onClick={() => setDetail(failure)}
                        >
                          CS로 처리
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex justify-center">
          <SimplePagination
            currentPage={page}
            totalPages={totalPages}
            onPageChange={setPage}
          />
        </div>
      )}

      <p className="mt-2.5 text-[#4b5563]">
        연결을 마친 줄은 다시 수집을 누르면 판매주문이 만들어지고 목록에서
        빠집니다.
      </p>

      <QuarantineDetailDialog
        failure={detail}
        onClose={() => setDetail(null)}
      />

      {connect && (
        <ChannelListingFormDialog
          open
          onOpenChange={(open) => !open && setConnect(null)}
          defaultChannelCode={connect.failure.channel}
          defaultChannelItemId={connect.channelProductId}
          onCreated={() => {
            const target = connect.failure;
            setConnect(null);
            void runReplay(target);
          }}
        />
      )}
    </div>
  );
}
