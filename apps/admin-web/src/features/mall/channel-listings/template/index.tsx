'use client';

import { useCallback, useEffect, useState } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { SimplePagination } from '@/components/simple-pagination';
import { cn } from '@/lib/utils/ui';
import {
  useActiveChannels,
  useChannelVariantList,
} from '@/lib/services/products';
import type { ChannelVariantListQuery } from '@/lib/types/dto/products';
import {
  useMarketStockIssues,
  useQuarantineCount,
} from '@/lib/services/channel/queries';
import { useChannelChanges } from '@/lib/services/orders';
import { usePermissionCheck } from '@/hooks/use-permission';
import { kstToday } from '@/features/statistics/as-of';
import { ListingSearchForm } from '../components/listing-search-form';
import {
  draftToQuery,
  itemDraft,
  type SearchDraft,
} from '../components/listing-search-form/search-query';
import { issuesOfSite } from '../components/stock-issues/display';
import { ChannelVariantTable } from '../components/channel-variant-table';
import {
  downloadXlsx,
  fetchAllRows,
} from '../components/channel-variant-table/export-xlsx';
import { channelListingsClient } from '@/lib/api/domains/products/channel-listings.client';
import { toast } from 'sonner';
import { QuarantineTable } from '@/features/mall/quarantine/components/quarantine-table';
import { PendingChangesTable } from '@/features/mall/pending-changes/components/pending-changes-table';

type Tab = 'listings' | 'quarantine' | 'pending-changes';
type SearchQuery = Omit<ChannelVariantListQuery, 'sort' | 'limit' | 'offset'>;
type Sort = NonNullable<ChannelVariantListQuery['sort']>;

const PAGE_SIZE = 50;

const TABS: { value: Tab; label: string }[] = [
  { value: 'listings', label: '채널 리스팅' },
  { value: 'quarantine', label: '미매핑 주문' },
  { value: 'pending-changes', label: '반영 대기 변경' },
];

export default function ChannelListingsTemplate() {
  const [tab, setTab] = useState<Tab>('listings');
  const [search, setSearch] = useState<SearchQuery>({ salesChannelId: '' });
  const [sort, setSort] = useState<Sort>('product_name');
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<{ draft: SearchDraft; seq: number }>();
  const channels = useActiveChannels().data ?? [];

  const query = {
    ...search,
    sort,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  };
  const list = useChannelVariantList(query);
  const [exporting, setExporting] = useState(false);

  const exportAll = async () => {
    if (exporting) return;
    setExporting(true);

    try {
      const rows = await fetchAllRows(
        { ...search, sort },
        channelListingsClient.listVariants
      );
      await downloadXlsx(rows, channelName);
    } catch {
      toast.error('엑셀을 받지 못했습니다.');
    } finally {
      setExporting(false);
    }
  };
  const totalPages = Math.max(
    1,
    Math.ceil((list.data?.total ?? 0) / PAGE_SIZE)
  );

  useEffect(() => {
    if (list.data && page > totalPages) setPage(totalPages);
  }, [list.data, page, totalPages]);

  const { can } = usePermissionCheck();
  const canSeeQuarantine = can(['channel.account.read']);
  const canSeeChanges = can(['order.order.read']);
  const quarantineCount = useQuarantineCount({}, canSeeQuarantine).data;
  const stockIssues = useMarketStockIssues(canSeeQuarantine);
  const pending = useChannelChanges('pending', canSeeChanges).data;
  const tabCounts: Record<Tab, string | null> = {
    listings: list.data ? list.data.total.toLocaleString('ko-KR') : null,
    quarantine:
      quarantineCount === undefined
        ? null
        : quarantineCount.toLocaleString('ko-KR'),
    'pending-changes': pending
      ? `${pending.items.length}${pending.nextCursor ? '+' : ''}`
      : null,
  };

  const channel = channels.find((item) => item.id === search.salesChannelId);
  const channelName = channel?.name ?? '';

  const handleSearch = useCallback((query: SearchQuery) => {
    setSearch(query);
    setPage(1);
  }, []);

  const showItem = (channelItemId: string) => {
    const today = kstToday();
    const draft = itemDraft(search.salesChannelId, channelItemId, today);
    setPicked((prev) => ({ draft, seq: (prev?.seq ?? 0) + 1 }));
    handleSearch(draftToQuery(draft, today));
  };

  return (
    <Container>
      <Header title="채널 노출 관리" />

      <nav className="mx-6 mt-3.5 flex border-b border-[#cfd4dc] text-[14px]">
        {TABS.filter(
          (item) =>
            (item.value !== 'quarantine' || canSeeQuarantine) &&
            (item.value !== 'pending-changes' || canSeeChanges)
        ).map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={tab === item.value}
            onClick={() => setTab(item.value)}
            className={cn(
              '-mb-px px-[22px] py-[9px]',
              tab === item.value
                ? 'border border-[#cfd4dc] border-b-white bg-white font-bold text-[#1e5a8a]'
                : 'text-[#4b5563]'
            )}
          >
            {item.label}
            {tabCounts[item.value] !== null && (
              <b className="ml-1 text-[#111]">{tabCounts[item.value]}</b>
            )}
          </button>
        ))}
      </nav>

      {tab === 'listings' ? (
        <div className="px-6 py-3.5">
          <ListingSearchForm
            key={picked?.seq ?? 0}
            onSearch={handleSearch}
            initialDraft={picked?.draft}
          />
          <ChannelVariantTable
            key={JSON.stringify(query)}
            data={list.data}
            isLoading={list.isLoading}
            isError={list.isError}
            onRetry={() => void list.refetch()}
            stockIssues={issuesOfSite(stockIssues.data, channel?.site)}
            stockIssuesFailed={stockIssues.isError}
            onShowItem={showItem}
            salesChannelId={search.salesChannelId}
            exporting={exporting}
            onExport={() => void exportAll()}
            channelName={channelName}
            sort={sort}
            onSortChange={(next) => {
              setSort(next);
              setPage(1);
            }}
          />
          {totalPages > 1 && (
            <div className="mt-4 flex justify-center">
              <SimplePagination
                currentPage={page}
                totalPages={totalPages}
                onPageChange={setPage}
              />
            </div>
          )}
        </div>
      ) : tab === 'quarantine' ? (
        <QuarantineTable />
      ) : (
        <PendingChangesTable />
      )}
    </Container>
  );
}
