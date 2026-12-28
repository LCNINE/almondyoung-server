'use client';

import { useEffect, useState } from 'react';
import {
  MergedDataTable,
  type MergedTableColumn,
} from '@/components/common/merged-data-table';
import { SimplePagination } from '@/components/simple-pagination';
import { usePutawayPending } from '@/lib/services/inventory';
import type { PutawayPendingItemDto } from '@/lib/types/dto/inventory';
import { receiptLineName } from '../../../inbound/lib/receipt-line-cancel';
import { SOURCE_LABELS } from '../../../inbound/lib/receipt-text';
import { daysSinceText, occurredText } from '../../utils/event-row';
import { numberText } from '../../utils/stock-row';
import { LoadError } from '../load-error';
import { DetailButton } from './detail-button';

const PAGE_SIZE = 20;

export function PendingTable({
  warehouseId,
  search,
  returnLineId,
  onReturned,
  onDetail,
}: {
  warehouseId: string;
  search: string;
  returnLineId: string | null;
  onReturned: () => void;
  onDetail: (receiptId: string, lineId: string) => void;
}) {
  const pending = usePutawayPending(warehouseId);
  const [wanted, setWanted] = useState(1);
  const listKey = `${warehouseId}:${search}`;
  const [shownKey, setShownKey] = useState(listKey);

  if (shownKey !== listKey) {
    setShownKey(listKey);
    setWanted(1);
  }

  const word = search.toLowerCase();
  const rows = (pending.isError ? [] : (pending.data ?? [])).filter(
    (row) =>
      row.pendingQty > 0 &&
      (row.productName.toLowerCase().includes(word) ||
        row.skuName.toLowerCase().includes(word))
  );
  const lastPage = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(wanted, lastPage);

  const idle = pending.fetchStatus === 'idle';

  useEffect(() => {
    if (returnLineId && idle) onReturned();
  }, [returnLineId, idle, onReturned]);

  const columns: MergedTableColumn<PutawayPendingItemDto>[] = [
    {
      key: 'receivedAt',
      label: '입고일',
      width: '130px',
      render: (_, row) => occurredText(row.receivedAt),
    },
    {
      key: 'days',
      label: '지난 날',
      width: '70px',
      render: (_, row) => {
        const text = daysSinceText(row.receivedAt);

        return text === '오늘' ? text : <b>{text}</b>;
      },
    },
    { key: 'productName', label: '상품명', align: 'left' },
    { key: 'skuName', label: '옵션명', align: 'left' },
    {
      key: 'source',
      label: '들어온 곳',
      width: '110px',
      render: (_, row) => SOURCE_LABELS[row.source],
    },
    {
      key: 'pendingQty',
      label: '아직 안 넣은 수량',
      width: '130px',
      align: 'right',
      render: (_, row) => (
        <>
          <b>{numberText(row.pendingQty)}</b>
          <span className="text-[#6b7280]">
            {' '}
            / {numberText(row.receivedQty)}
          </span>
        </>
      ),
    },
    {
      key: 'usualLocationCode',
      label: '정해진 선반',
      width: '110px',
      render: (_, row) =>
        row.usualLocationCode || <span className="text-[#6b7280]">없음</span>,
    },
    {
      key: 'receiptId',
      label: '입고 상세',
      width: '76px',
      render: (_, row) => (
        <DetailButton
          name={receiptLineName({
            groupName: row.productName,
            skuName: row.skuName,
          })}
          returning={row.lineId === returnLineId}
          onReturned={onReturned}
          onOpen={() => onDetail(row.receiptId, row.lineId)}
        />
      ),
    },
  ];

  return (
    <>
      <div className="mt-3.5 mb-1.5 flex flex-wrap items-center gap-1.5 text-[13px] text-[#222]">
        <span className="inline-flex h-[30px] border border-[#ccc] leading-[28px]">
          <b className="bg-[#eee] px-2.5">총</b>
          <span className="px-2.5">{numberText(rows.length)}건</span>
        </span>
        <span className="text-[#6b7280]">
          오래된 것부터 · 선반에는 물류앱 적치에서 넣어요
        </span>
      </div>

      {pending.isError ? (
        <LoadError
          title="선반에 안 넣은 물건을 불러오지 못했어요"
          error={pending.error}
          onRetry={() => void pending.refetch()}
        />
      ) : (
        <>
          <MergedDataTable<PutawayPendingItemDto>
            data={rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)}
            columns={columns}
            rowKey="lineId"
            groupKey="lineId"
            loading={pending.isPending}
            isFetching={pending.isFetching}
            emptyMessage="선반에 안 넣은 물건이 없어요"
            onRowClick={(row) => onDetail(row.receiptId, row.lineId)}
          />
          <div className="flex justify-end px-1.5 py-3 text-[13px] text-[#222]">
            <span className="flex items-center gap-2">
              {PAGE_SIZE}개씩
              <SimplePagination
                currentPage={page}
                totalPages={lastPage}
                onPageChange={setWanted}
                disabled={pending.isFetching}
              />
            </span>
          </div>
        </>
      )}
    </>
  );
}
