'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { DataTable } from '@/components/data-table';
import { useDataTable } from '@/hooks/use-data-table';
import { useInboundHistoryTableColumns } from '@/hooks/table/columns/use-inbound-history-table-columns';
import { useInboundHistoryTableFilters } from '@/hooks/table/filters/use-inbound-history-table-filters';
import { useInboundHistoryTableQuery } from '@/hooks/table/query/use-inbound-history-table-query';
import { useInboundReceipts } from '@/lib/services/inventory';
import { selectReceiptById } from '../detail-selection-model';
import { ReceiptDetailDrawer } from './receipt-detail-drawer';

const PAGE_SIZE = 20;

export function HistoryTab() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { searchParams } = useInboundHistoryTableQuery();
  const { data, isLoading, isFetching } = useInboundReceipts(searchParams);

  const rows = data?.items ?? [];
  const total = data?.total ?? 0;
  const [detailId, setDetailId] = useState<string | null>(null);

  const linkedReceiptId = params.get('receiptId');
  const linkedLineId = params.get('lineId');
  const linkedWarehouseId = params.get('warehouseId');
  const linkedQuery = !!linkedReceiptId && !!linkedWarehouseId;
  const linked = useInboundReceipts(
    {
      warehouseId: linkedWarehouseId ?? undefined,
      receiptId: linkedReceiptId ?? undefined,
      status: 'all',
      limit: 1,
    },
    { enabled: linkedQuery }
  );
  const linkedRow = linkedQuery
    ? selectReceiptById(linked.data?.items ?? [], linkedReceiptId)
    : null;
  const linkedMissing =
    !!linkedReceiptId && (!linkedQuery || (linked.isSuccess && !linkedRow));
  const linkedFailed = linkedQuery && linked.isError;
  const detailRow = linkedRow ?? selectReceiptById(rows, detailId);
  const query = params.toString();

  const clearLinked = useCallback(() => {
    const next = new URLSearchParams(query);

    next.delete('receiptId');
    next.delete('lineId');
    router.replace(`${pathname}?${next.toString()}`);
  }, [query, router, pathname]);

  useEffect(() => {
    if (!linkedMissing) return;

    toast.error('입고 기록을 찾지 못했어요');
    clearLinked();
  }, [linkedMissing, clearLinked]);

  useEffect(() => {
    if (linkedFailed) toast.error('입고 기록을 불러오지 못했어요');
  }, [linkedFailed]);

  const columns = useInboundHistoryTableColumns({
    onDetail: (row) => setDetailId(row.id),
  });
  const filters = useInboundHistoryTableFilters();

  const { table } = useDataTable({
    data: rows,
    columns,
    count: total,
    pageSize: PAGE_SIZE,
    getRowId: (row) => row.id,
  });

  return (
    <>
      <DataTable
        table={table}
        isLoading={isLoading}
        isFetching={isFetching}
        count={total}
        pageSize={PAGE_SIZE}
        filters={filters}
        noRecords={{ message: '입고 이력이 없습니다.' }}
      />

      <ReceiptDetailDrawer
        key={detailRow?.id ?? 'none'}
        row={detailRow}
        focusLineId={linkedRow ? linkedLineId : null}
        open={!!detailRow}
        onOpenChange={(open) => {
          if (open) return;

          setDetailId(null);

          if (linkedReceiptId) clearLinked();
        }}
      />
    </>
  );
}
