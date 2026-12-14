'use client';

import { createColumnHelper } from '@tanstack/react-table';
import { useMemo } from 'react';
import type { PrivacyIncidentReportListItem } from '@/lib/api/domains/privacy-incident-reports';
import { PlaceholderCell } from '@/components/table/table-cells/common';
import { displayReportPhone, formatReportTime } from '../lib/report-csv';

const columnHelper = createColumnHelper<PrivacyIncidentReportListItem>();

export function useReportColumns() {
  return useMemo(
    () => [
      columnHelper.accessor('createdAt', {
        header: '접수 시각',
        cell: ({ getValue }) => <span className="tabular-nums">{formatReportTime(getValue())}</span>,
      }),
      columnHelper.accessor('name', { header: '이름' }),
      columnHelper.accessor('phoneNumber', {
        header: '휴대폰 번호',
        cell: ({ getValue }) => <span className="tabular-nums">{displayReportPhone(getValue())}</span>,
      }),
      columnHelper.accessor('hasDamage', {
        header: '피해 내용',
        cell: ({ getValue }) => (getValue() ? <span className="font-medium text-red-600">있음</span> : <PlaceholderCell />),
      }),
      columnHelper.accessor('imageCount', {
        header: '캡처',
        cell: ({ getValue }) => <span className="tabular-nums">{getValue()}장</span>,
      }),
      columnHelper.accessor('samePhoneCount', {
        header: '같은 번호 제보',
        // 한 건뿐이면(정상) 비워 둔다
        cell: ({ getValue }) => (getValue() > 1 ? <span className="tabular-nums">{getValue()}건</span> : <PlaceholderCell />),
      }),
    ],
    [],
  );
}
