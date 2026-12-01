'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  salesOrderExportsClient,
  type CreateSalesOrderExport,
  type SalesOrderExportRow,
} from '@/lib/api/domains/orders/sales-order-exports.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

const KEY = ['sales-order-exports'] as const;

export function useSalesOrderExports(enabled: boolean) {
  return useQuery({
    queryKey: KEY,
    queryFn: salesOrderExportsClient.list,
    enabled,
  });
}

export class MaskedExportError extends Error {}

export type DownloadSalesOrderExport = {
  /** 새로 만들 작업 또는 이미 만든 작업 */
  source: CreateSalesOrderExport | { jobId: string };
  reason: string;
  onProgress: (done: number, total: number) => void;
  /** 파일 저장. 저장까지 끝나야 받은 것으로 적는다 */
  save: (rows: SalesOrderExportRow[]) => void;
};

export const useDownloadSalesOrderExport = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      source,
      reason,
      onProgress,
      save,
    }: DownloadSalesOrderExport) => {
      const id =
        'jobId' in source
          ? source.jobId
          : (await salesOrderExportsClient.create(source)).id;
      const rows: SalesOrderExportRow[] = [];
      let page = 1;
      let totalPages = 1;

      do {
        const { data, pii } = await salesOrderExportsClient.rows(id, page, reason);

        if (pii) {
          throw new MaskedExportError(
            pii.reason === 'record-failed' || pii.reason === 'unavailable'
              ? '개인정보 접속기록을 남기지 못해 파일을 만들지 않았습니다. 잠시 뒤 다시 받아 주세요.'
              : '고객 정보를 볼 권한이 없어 파일을 만들지 않았습니다.'
          );
        }

        rows.push(...data.rows);
        totalPages = data.totalPages;
        onProgress(page, totalPages);
        page += 1;
      } while (page <= totalPages);

      save(rows);
      await salesOrderExportsClient.markDownloaded(id).catch(() => undefined);

      return rows.length;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
};
useDownloadSalesOrderExport.permission = [
  'order.order.export',
] as const satisfies PermissionRequirement;
