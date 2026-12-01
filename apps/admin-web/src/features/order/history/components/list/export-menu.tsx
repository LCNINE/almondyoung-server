'use client';

import { useState } from 'react';
import dayjs from 'dayjs';
import { FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';
import { ExportReasonDialog } from '@/features/order/direct-ship/components/export-reason-dialog';
import type { CreateSalesOrderExport } from '@/lib/api/domains/orders/sales-order-exports.client';
import { getServerDenyMessage } from '@/lib/api/server-error';
import {
  MaskedExportError,
  useDownloadSalesOrderExport,
  useSalesOrderExports,
} from '@/lib/services/orders/sales-order-exports';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { saveOrderWorkbook } from '../../utils/order-export';
import { LIST_BUTTON } from './list-dialog';

type Source = CreateSalesOrderExport | { jobId: string };

const RECENT = 5;

export function ExportMenu({
  selected,
  filter,
}: {
  /** 고른 주문과 줄. 파일에는 고른 줄만 담는다 */
  selected: { orderIds: string[]; lineIds: string[] };
  filter: Extract<CreateSalesOrderExport, { scope: 'filter' }>['filter'];
}) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const download = useDownloadSalesOrderExport();
  const jobs = useSalesOrderExports(open);

  const run = async (reason: string) => {
    if (!source) {
      return;
    }

    setSource(null);
    setProgress('준비 중');

    try {
      const count = await download.mutateAsync({
        source,
        reason,
        onProgress: (done, total) =>
          setProgress(`${Math.round((done / total) * 100)}%`),
        save: (rows) => saveOrderWorkbook(rows, dayjs().format('YYYY-MM-DD')),
      });
      toast.success(`${count.toLocaleString()}줄을 내려받았습니다.`);
    } catch (error) {
      toast.error(
        error instanceof MaskedExportError
          ? error.message
          : getServerDenyMessage(
              error,
              '엑셀을 내려받지 못했습니다. 다운로드 기록에서 다시 받아 주세요.'
            )
      );
    } finally {
      setProgress(null);
    }
  };

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={progress !== null}
          >
            <FileSpreadsheet className="size-4" />
            {progress ? `엑셀 만드는 중 ${progress}` : '엑셀다운로드 ▾'}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuItem
            disabled={selected.orderIds.length === 0}
            onSelect={() =>
              setSource({
                scope: 'selected',
                salesOrderIds: selected.orderIds,
                salesOrderLineIds: selected.lineIds,
              })
            }
          >
            선택 항목
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => setSource({ scope: 'filter', filter })}
          >
            검색결과 전체
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-gray-500">
            다운로드 기록
          </DropdownMenuLabel>
          {jobs.isError && (
            <p className="px-2 py-1 text-xs text-red-600">
              기록을 불러오지 못했습니다.
            </p>
          )}
          {jobs.data?.length === 0 && (
            <p className="px-2 py-1 text-xs text-gray-500">기록 없음</p>
          )}
          {jobs.data?.slice(0, RECENT).map((job) => (
            <DropdownMenuItem
              key={job.id}
              onSelect={() => setSource({ jobId: job.id })}
            >
              <span className="flex w-full justify-between gap-2 text-xs">
                <span>
                  {dayjs(job.createdAt).format('MM-DD HH:mm')}{' '}
                  {job.scope === 'selected' ? '선택' : '검색결과'}{' '}
                  {job.orderCount.toLocaleString()}주문
                </span>
                <span className="text-gray-500">
                  {job.status === 'downloaded' ? '다시 받기' : '받기 전'}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <ExportReasonDialog
        open={source !== null}
        onOpenChange={(next) => !next && setSource(null)}
        title="주문 엑셀 다운로드"
        confirmLabel="다운로드"
        pending={download.isPending}
        onConfirm={(reason) => void run(reason)}
      />
    </>
  );
}
