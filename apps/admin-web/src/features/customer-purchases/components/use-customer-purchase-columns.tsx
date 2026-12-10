'use client';

import { createColumnHelper } from '@tanstack/react-table';
import { useMemo } from 'react';
import type { CustomerPurchaseRow } from '@/lib/api/domains/analytics/customer-purchases';
import { CopyableTextCell, PlaceholderCell } from '@/components/table/table-cells/common';
import { formatPhoneNumber } from '@/lib/utils/phone';

const columnHelper = createColumnHelper<CustomerPurchaseRow>();

const won = (value: number) => `${value.toLocaleString('ko-KR')}원`;

export function useCustomerPurchaseColumns() {
  return useMemo(
    () => [
      columnHelper.accessor('username', { header: '이름' }),
      columnHelper.accessor('loginId', {
        header: '로그인ID',
        cell: ({ getValue }) => <CopyableTextCell value={getValue()} />,
      }),
      columnHelper.accessor('phoneNumber', {
        header: '휴대전화',
        cell: ({ getValue }) => {
          const value = formatPhoneNumber(getValue());
          return value ? <span>{value}</span> : <PlaceholderCell />;
        },
      }),
      columnHelper.accessor('netAmount', {
        header: '순구매액',
        cell: ({ getValue }) => <span className="font-medium tabular-nums">{won(getValue())}</span>,
      }),
      columnHelper.accessor('grossAmount', {
        header: '누적구매액',
        cell: ({ getValue }) => <span className="tabular-nums">{won(getValue())}</span>,
      }),
      columnHelper.accessor('refundedAmount', {
        header: '환불액',
        cell: ({ getValue }) =>
          getValue() > 0 ? <span className="tabular-nums text-red-600">{won(getValue())}</span> : <PlaceholderCell />,
      }),
      columnHelper.accessor('orderCount', {
        header: '구매횟수',
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.orderCount}회
            {row.original.purchaseDays !== row.original.orderCount && (
              <span className="text-muted-foreground"> ({row.original.purchaseDays}일)</span>
            )}
          </span>
        ),
      }),
      columnHelper.accessor('averageOrderValue', {
        header: '객단가',
        cell: ({ getValue }) => <span className="tabular-nums">{won(getValue())}</span>,
      }),
      columnHelper.accessor('lastPurchaseOn', {
        header: '마지막 구매',
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.lastPurchaseOn}
            <span className="text-muted-foreground"> · {row.original.daysSinceLastPurchase}일 전</span>
          </span>
        ),
      }),
      columnHelper.accessor('averageRepurchaseCycleDays', {
        header: '재구매 주기',
        cell: ({ getValue }) => {
          const value = getValue();
          return value === null ? <PlaceholderCell /> : <span className="tabular-nums">{value}일</span>;
        },
      }),
      columnHelper.accessor('marketingConsent', {
        header: '마케팅 동의',
        cell: ({ getValue }) => (getValue() ? <span>동의</span> : <span className="text-muted-foreground">미동의</span>),
      }),
    ],
    [],
  );
}
