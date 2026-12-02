'use client';

import { createColumnHelper } from '@tanstack/react-table';
import { useMemo } from 'react';
import type { LocationDto } from '@/lib/types/dto/inventory';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

const columnHelper = createColumnHelper<LocationDto>();

type RowActions = {
  onDetail: (row: LocationDto) => void;
  /** 행 선택 칸을 보일지(라벨 출력 권한이 있을 때만 고를 이유가 있다). */
  selectable?: boolean;
};

const selectColumn = columnHelper.display({
  id: 'select',
  meta: { clickTogglesRowSelection: true },
  header: ({ table }) => (
    <Checkbox
      checked={table.getIsAllPageRowsSelected() || (table.getIsSomePageRowsSelected() && 'indeterminate')}
      onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
      aria-label="전체 선택"
      onClick={(event) => event.stopPropagation()}
    />
  ),
  cell: ({ row }) => <Checkbox checked={row.getIsSelected()} aria-label="행 선택" className="pointer-events-none" />,
});

export const useLocationsTableColumns = (actions: RowActions) => {
  return useMemo(
    () => [
      ...(actions.selectable ? [selectColumn] : []),
      columnHelper.accessor('code', {
        header: '코드',
        cell: ({ getValue }) => <span className="font-mono text-sm">{getValue()}</span>,
      }),
      columnHelper.accessor('displayName', {
        header: '표시명',
        cell: ({ getValue }) => <span className="font-medium">{getValue()}</span>,
      }),
      columnHelper.accessor('locationType', {
        header: '타입',
        cell: ({ getValue }) =>
          getValue() === 'standard' ? (
            <Badge variant="outline">표준</Badge>
          ) : (
            <Badge variant="secondary">구역</Badge>
          ),
      }),
      columnHelper.display({
        id: 'columnName',
        header: '열',
        cell: ({ row }) => {
          const loc = row.original;
          if (loc.locationType !== 'standard') return <span className="text-xs text-muted-foreground/40">—</span>;
          return <span className="text-sm">{loc.columnName ?? '—'}</span>;
        },
      }),
      columnHelper.display({
        id: 'rackNumber',
        header: '랙',
        cell: ({ row }) => {
          const loc = row.original;
          if (loc.locationType !== 'standard') return <span className="text-xs text-muted-foreground/40">—</span>;
          return <span className="text-sm">{loc.rackNumber !== undefined ? `R${loc.rackNumber}` : '—'}</span>;
        },
      }),
      columnHelper.display({
        id: 'binIdentifier',
        header: '빈',
        cell: ({ row }) => {
          const loc = row.original;
          if (loc.locationType !== 'standard') return <span className="text-xs text-muted-foreground/40">—</span>;
          return <span className="text-sm">{loc.binIdentifier ?? '—'}</span>;
        },
      }),
      columnHelper.accessor('capacityLimit', {
        header: '용량',
        cell: ({ getValue }) => {
          const v = getValue();
          return v !== null ? <span className="text-sm">{v}</span> : <span className="text-xs text-muted-foreground/40">—</span>;
        },
      }),
      columnHelper.accessor('isActive', {
        header: '상태',
        cell: ({ getValue }) =>
          getValue() ? (
            <Badge variant="default">활성</Badge>
          ) : (
            <Badge variant="destructive">비활성</Badge>
          ),
      }),
      columnHelper.display({
        id: 'actions',
        header: '관리',
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <Button variant="outline" size="sm" onClick={() => actions.onDetail(row.original)}>
              상세
            </Button>
          </div>
        ),
      }),
    ],
    [actions]
  );
};
