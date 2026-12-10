'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import type { Filter } from '@/components/data-table';
import { DataTable } from '@/components/data-table';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { useDataTable } from '@/hooks/use-data-table';
import { useQueryParams } from '@/hooks/use-query-params';
import { downloadCsv } from '@/lib/csv/build-csv';
import { useCustomerPurchases, useExportCustomerPurchases } from '@/lib/services/analytics/customer-purchases';
import { ExportReasonDialog } from '@/features/order/history/components/list/export-reason-dialog';
import { customerPurchaseCsv } from '../lib/customer-purchase-csv';
import {
  filterFromParams,
  listQueryFromParams,
  NET_OPTIONS,
  ORDER_COUNT_OPTIONS,
  RECENCY_OPTIONS,
} from '../lib/customer-purchase-query';
import { useCustomerPurchaseColumns } from './use-customer-purchase-columns';

const PAGE_SIZE = 50;
const PARAM_KEYS = ['page', 'q', 'sort', 'order', 'net', 'orders', 'recency', 'repeat', 'marketing'];

const FILTERS: Filter[] = [
  { key: 'net', label: '순구매액', type: 'select', options: [...NET_OPTIONS] },
  { key: 'orders', label: '구매횟수', type: 'select', options: [...ORDER_COUNT_OPTIONS] },
  { key: 'recency', label: '마지막 구매', type: 'select', options: RECENCY_OPTIONS },
  {
    key: 'repeat',
    label: '재구매',
    type: 'select',
    options: [
      { value: 'true', label: '재구매 고객' },
      { value: 'false', label: '한 번만 산 고객' },
    ],
  },
  { key: 'marketing', label: '마케팅 동의', type: 'select', options: [{ value: 'true', label: '동의한 고객만' }] },
];

const ORDER_BY = [
  { key: 'netAmount', label: '순구매액' },
  { key: 'grossAmount', label: '누적구매액' },
  { key: 'refundedAmount', label: '환불액' },
  { key: 'orderCount', label: '구매횟수' },
  { key: 'averageOrderValue', label: '객단가' },
  { key: 'lastPurchaseOn', label: '마지막 구매일' },
  { key: 'firstPurchaseOn', label: '첫 구매일' },
  { key: 'averageRepurchaseCycleDays', label: '재구매 주기' },
];

function todayStamp(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
}

export function CustomerPurchaseTable() {
  const params = useQueryParams(PARAM_KEYS);
  const query = listQueryFromParams(params, PAGE_SIZE);
  const { data, isLoading, isFetching, isError } = useCustomerPurchases(query);
  const columns = useCustomerPurchaseColumns();
  const exportRows = useExportCustomerPurchases();
  const [reasonOpen, setReasonOpen] = useState(false);

  const { table } = useDataTable({
    data: data?.data ?? [],
    columns,
    count: data?.total,
    pageSize: PAGE_SIZE,
    getRowId: (row) => row.userId,
  });

  const download = (reason: string) => {
    exportRows.mutate(
      { filter: filterFromParams(params), reason },
      {
        onSuccess: (rows) => {
          downloadCsv(`고객별_누적구매_${todayStamp()}.csv`, customerPurchaseCsv(rows));
          setReasonOpen(false);
          toast.success(`${rows.length.toLocaleString('ko-KR')}명을 파일로 받았습니다.`);
        },
        onError: (error) => toast.error(error.message || '파일을 만들지 못했습니다.'),
      },
    );
  };

  return (
    <>
      <DataTable
        table={table}
        isLoading={isLoading}
        isFetching={isFetching}
        count={data?.total ?? 0}
        pageSize={PAGE_SIZE}
        filters={FILTERS}
        orderBy={ORDER_BY}
        search
        searchPlaceholder="로그인ID 또는 이름"
        navigateTo={(row) => `/customer-window/${row.original.userId}`}
        openInNewWindow
        toolbar={
          <div className="flex items-center justify-between gap-2 px-6 py-2 text-xs text-muted-foreground">
            <span>
              {data ? `구매 고객 ${data.total.toLocaleString('ko-KR')}명` : ''} · 순구매액 = 최초 주문금액 − 환불, 취소 주문 제외,
              같은 날 여러 번은 구매일 하루
            </span>
            <Can run={useExportCustomerPurchases}>
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1 text-xs"
                disabled={!data || data.total === 0 || exportRows.isPending}
                onClick={() => setReasonOpen(true)}
              >
                <Download className="h-3.5 w-3.5" />
                CSV 받기
              </Button>
            </Can>
          </div>
        }
        noRecords={{
          message: isError ? '구매 지표를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.' : '조건에 맞는 구매 고객이 없습니다.',
        }}
      />
      <ExportReasonDialog
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        title="고객 구매 지표 CSV 받기"
        confirmLabel={exportRows.isPending ? '만드는 중…' : '받기'}
        pending={exportRows.isPending}
        placeholder="우수고객 감사 문자 대상 추출"
        onConfirm={download}
      />
    </>
  );
}
