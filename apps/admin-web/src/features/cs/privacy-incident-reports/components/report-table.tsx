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
import { useExportPrivacyIncidentReports, usePrivacyIncidentReports } from '@/lib/services/privacy-incident-reports';
import { ExportReasonDialog } from '@/features/order/history/components/list/export-reason-dialog';
import { privacyIncidentReportCsv } from '../lib/report-csv';
import { listQueryFromParams } from '../lib/report-query';
import { useReportColumns } from './use-report-columns';

const PAGE_SIZE = 50;
const PARAM_KEYS = ['page', 'q', 'damage'];

const FILTERS: Filter[] = [
  { key: 'damage', label: '피해 내용', type: 'select', options: [{ value: 'true', label: '피해 내용 있음' }] },
];

function todayStamp(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()).replaceAll('-', '');
}

export function ReportTable() {
  const params = useQueryParams(PARAM_KEYS);
  const query = listQueryFromParams(params, PAGE_SIZE);
  const { data, isLoading, isFetching, isError } = usePrivacyIncidentReports(query);
  const columns = useReportColumns();
  const exportRows = useExportPrivacyIncidentReports();
  const [reasonOpen, setReasonOpen] = useState(false);

  const { table } = useDataTable({
    data: data?.data ?? [],
    columns,
    count: data?.total,
    pageSize: PAGE_SIZE,
    getRowId: (row) => row.id,
  });

  const download = (reason: string) => {
    exportRows.mutate(reason, {
      onSuccess: (rows) => {
        downloadCsv(`유출-피해제보-${todayStamp()}.csv`, privacyIncidentReportCsv(rows));
        setReasonOpen(false);
        toast.success(`${rows.length.toLocaleString('ko-KR')}건을 파일로 받았습니다.`);
      },
      onError: (error) => toast.error(error.message || '파일을 만들지 못했습니다.'),
    });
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
        search
        searchPlaceholder="이름 또는 휴대폰 번호"
        navigateTo={(row) => `/cs/privacy-incident-reports/${row.original.id}`}
        toolbar={
          <div className="flex items-center justify-between gap-2 px-6 py-2 text-xs text-muted-foreground">
            <span>{data ? `제보 ${data.total.toLocaleString('ko-KR')}건` : ''}</span>
            <Can run={useExportPrivacyIncidentReports}>
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1 text-xs"
                disabled={!data || data.total === 0 || exportRows.isPending}
                onClick={() => setReasonOpen(true)}
              >
                <Download className="h-3.5 w-3.5" />
                엑셀(CSV) 받기
              </Button>
            </Can>
          </div>
        }
        noRecords={{
          message: isError ? '제보를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.' : '접수된 제보가 없습니다.',
        }}
      />
      <ExportReasonDialog
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        title="유출 피해제보 받기"
        confirmLabel={exportRows.isPending ? '만드는 중…' : '받기'}
        pending={exportRows.isPending}
        placeholder="결제 대행사 보상 협의용 취합"
        onConfirm={download}
      />
    </>
  );
}
