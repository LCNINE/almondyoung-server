'use client';

import { Fragment, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_INPUT,
  LIST_TABLE,
} from '@/components/common/list-styles';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCreateChannelListing,
  useDeactivateChannelListing,
  useDeleteChannelListing,
  useUpdateChannelListing,
} from '@/lib/services/products';
import type { MarketStockIssue } from '@/lib/api/domains/channel/market-stock-issues.shape';
import type {
  ChannelVariantListResponseDto,
  ChannelVariantRowDto,
  ChannelVariantListQuery,
} from '@/lib/types/dto/products';
import { cn } from '@/lib/utils/ui';
import { ChannelListingFormDialog } from '../channel-listing-form-dialog';
import { StockIssues } from '../stock-issues';
import { issueLines } from '../stock-issues/display';
import { groupRows } from './group-rows';

const CONNECT_BUTTON =
  'h-[23px] whitespace-nowrap rounded-[3px] border border-[#1c84c6] bg-[#1c84c6] px-2 text-[12px] text-white hover:bg-[#1a75b0]';

type Sort = NonNullable<ChannelVariantListQuery['sort']>;

type Props = {
  data: ChannelVariantListResponseDto | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  /** 고른 채널의 재고 전송 문제 */
  stockIssues: MarketStockIssue[];
  stockIssuesFailed: boolean;
  onShowItem: (channelItemId: string) => void;
  salesChannelId: string;
  exporting: boolean;
  onExport: () => void;
  channelName: string;
  sort: Sort;
  onSortChange: (sort: Sort) => void;
};

type DialogState =
  | { mode: 'connect'; row: ChannelVariantRowDto }
  | { mode: 'edit'; row: ChannelVariantRowDto }
  | null;

function won(value: number | null | undefined) {
  return value === null || value === undefined
    ? '-'
    : value.toLocaleString('ko-KR');
}

async function runEach(
  ids: string[],
  run: (id: string) => Promise<unknown>,
  label: string
) {
  const results = await Promise.allSettled(ids.map(run));
  const failed = results.filter((r) => r.status === 'rejected').length;

  if (failed === 0) toast.success(`${ids.length}건 ${label}했습니다.`);
  else
    toast.error(`${ids.length - failed}건 ${label}, ${failed}건 실패했습니다.`);
}

export function ChannelVariantTable({
  data,
  isLoading,
  isError,
  onRetry,
  stockIssues,
  stockIssuesFailed,
  onShowItem,
  salesChannelId,
  exporting,
  onExport,
  channelName,
  sort,
  onSortChange,
}: Props) {
  const { canRun } = usePermissionCheck();
  const deactivate = useDeactivateChannelListing();
  const remove = useDeleteChannelListing();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<DialogState>(null);
  const [busy, setBusy] = useState(false);

  const items = data?.items ?? [];
  const rows = useMemo(() => groupRows(items), [items]);
  const issueByItem = useMemo(
    () => new Map(stockIssues.map((issue) => [issue.channelItemId, issue])),
    [stockIssues]
  );
  const listingIds = items.flatMap((row) =>
    row.listing ? [row.listing.id] : []
  );
  const allSelected =
    listingIds.length > 0 && listingIds.every((id) => selected.has(id));
  const canWrite = canRun(useUpdateChannelListing);
  const canConnect = canRun(useCreateChannelListing);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });

  const targetIds = () => {
    const ids = listingIds.filter((id) => selected.has(id));
    if (ids.length === 0) toast.error('연결된 옵션을 선택해 주세요.');

    return ids;
  };

  const bulk = async (
    ids: string[],
    label: string,
    run: (id: string) => Promise<unknown>
  ) => {
    if (ids.length === 0) return;

    setBusy(true);
    await runEach(ids, run, label);
    setBusy(false);
    setSelected(new Set());
  };

  const deactivateSelected = () =>
    bulk(targetIds(), '노출 중지', (id) => deactivate.mutateAsync(id));

  const unlinkSelected = () => {
    const ids = targetIds();
    if (
      ids.length === 0 ||
      !window.confirm(`선택한 ${ids.length}개 옵션의 채널 연결을 해제할까요?`)
    )
      return;

    void bulk(ids, '연결 해제', (id) => remove.mutateAsync(id));
  };

  const editingListing = useMemo(
    () =>
      dialog?.mode === 'edit' && dialog.row.listing
        ? { ...dialog.row.listing, salesChannelId }
        : null,
    [dialog, salesChannelId]
  );

  return (
    <div className="text-[12px]">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          {canWrite && (
            <>
              <button
                type="button"
                className={LIST_BUTTON}
                disabled={busy}
                onClick={deactivateSelected}
              >
                선택 노출 중지
              </button>
              <button
                type="button"
                className={LIST_BUTTON}
                disabled={busy}
                onClick={unlinkSelected}
              >
                선택 연결 해제
              </button>
            </>
          )}
          <span className="ml-1.5">
            총 <b>{(data?.total ?? 0).toLocaleString('ko-KR')}</b>개 옵션 · 연결
            안 됨 <b>{(data?.unlinkedCount ?? 0).toLocaleString('ko-KR')}</b>
          </span>
          {stockIssuesFailed ? (
            <span className="ml-1.5 text-[#c20000]">
              재고 전송 문제를 불러오지 못했습니다.
            </span>
          ) : (
            <StockIssues issues={stockIssues} onSelect={onShowItem} />
          )}
        </div>
        <div className="flex gap-1.5">
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={items.length === 0 || exporting}
            onClick={onExport}
          >
            {exporting ? '받는 중...' : '엑셀 다운로드'}
          </button>
          <select
            className={cn(LIST_INPUT, 'h-8')}
            value={sort}
            onChange={(e) => onSortChange(e.target.value as Sort)}
          >
            <option value="product_name">상품명순</option>
            <option value="recent">최근 등록순</option>
          </select>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className={LIST_TABLE}>
          <thead>
            <tr>
              <th scope="col" className="w-[3%]">
                <input
                  type="checkbox"
                  aria-label="전체 선택"
                  checked={allSelected}
                  disabled={listingIds.length === 0}
                  onChange={() =>
                    setSelected(allSelected ? new Set() : new Set(listingIds))
                  }
                />
              </th>
              <th scope="col" className="w-[20%]">
                상품명
              </th>
              <th scope="col" className="w-[9%]">
                옵션
              </th>
              <th scope="col" className="w-[10%]">
                SKU
              </th>
              <th scope="col" className="w-[12%]">
                채널 상품 ID
              </th>
              <th scope="col" className="w-[16%]">
                채널 상품명 / 옵션명
              </th>
              <th scope="col" className="w-[7%]">
                우리 판매가
              </th>
              <th scope="col" className="w-[7%]">
                채널 판매가
              </th>
              <th scope="col" className="w-[5%]">
                재고
              </th>
              <th scope="col" className="w-[5%]">
                상태
              </th>
              <th scope="col" className="w-[6%]">
                관리
              </th>
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr>
                <td colSpan={11} className="py-8 text-center text-[#888]">
                  불러오는 중입니다.
                </td>
              </tr>
            )}
            {isError && (
              <tr>
                <td colSpan={11} className="py-8 text-center text-[#888]">
                  목록을 불러오지 못했습니다.{' '}
                  <button
                    type="button"
                    className={LIST_BUTTON}
                    onClick={onRetry}
                  >
                    다시 시도
                  </button>
                </td>
              </tr>
            )}
            {!isLoading && !isError && rows.length === 0 && (
              <tr>
                <td colSpan={11} className="py-8 text-center text-[#888]">
                  조건에 맞는 옵션이 없습니다.
                </td>
              </tr>
            )}
            {rows.map((row) => {
              const listing = row.listing;
              const issue = listing && issueByItem.get(listing.channelItemId);
              const channelLabel = [
                listing?.channelItemName,
                listing?.channelOptionName,
              ]
                .filter(Boolean)
                .join(' / ');

              return (
                <Fragment key={`${row.variantId}:${listing?.id ?? 'none'}`}>
                  <tr className="text-center">
                    <td>
                      {listing && (
                        <input
                          type="checkbox"
                          aria-label="선택"
                          checked={selected.has(listing.id)}
                          onChange={() => toggle(listing.id)}
                        />
                      )}
                    </td>
                    <td
                      className={cn(
                        'text-left',
                        !row.isGroupEnd && 'border-b-white'
                      )}
                    >
                      {row.showProductName && (
                        <Link
                          href={`/mall/products-list/${row.masterId}`}
                          className="text-[#1e5a8a] hover:underline"
                        >
                          {row.productName}
                        </Link>
                      )}
                    </td>
                    <td className="text-[#1e5a8a]">
                      {row.optionName ?? '단일상품'}
                    </td>
                    <td className="whitespace-nowrap">
                      {row.variantCode ?? '-'}
                    </td>
                    <td className="whitespace-nowrap">
                      {listing ? (
                        listing.channelItemId
                      ) : (
                        <span className="text-[#888]">연결 안 됨</span>
                      )}
                    </td>
                    <td className="text-left">
                      {listing
                        ? channelLabel || '-'
                        : canConnect && (
                            <button
                              type="button"
                              className={CONNECT_BUTTON}
                              onClick={() =>
                                setDialog({ mode: 'connect', row })
                              }
                            >
                              연결하기
                            </button>
                          )}
                    </td>
                    <td className="text-right">{won(row.basePrice)}</td>
                    <td className={cn('text-right', !listing && 'text-[#888]')}>
                      {won(listing?.channelPrice)}
                    </td>
                    <td className={cn(row.soldOut && 'text-[#888]')}>
                      {row.soldOut ? '품절' : won(row.sellableQuantity)}
                    </td>
                    <td
                      className={cn(
                        'whitespace-nowrap',
                        (!listing || !listing.isActive) && 'text-[#888]'
                      )}
                    >
                      {listing
                        ? listing.isActive
                          ? '노출 중'
                          : '노출 중지'
                        : '-'}
                    </td>
                    <td>
                      {listing && canWrite && (
                        <button
                          type="button"
                          className={LIST_BUTTON}
                          onClick={() => setDialog({ mode: 'edit', row })}
                        >
                          수정
                        </button>
                      )}
                    </td>
                  </tr>
                  {issue && (
                    <tr>
                      <td colSpan={11} className="bg-[#fff3f3] text-[#c20000]">
                        {issueLines(issue).map((line) => (
                          <div key={line}>{line}</div>
                        ))}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {dialog && (
        <ChannelListingFormDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          variantId={dialog.row.variantId}
          defaultSalesChannelId={salesChannelId}
          listing={editingListing}
        />
      )}
    </div>
  );
}
