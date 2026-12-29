'use client';

import { createColumnHelper } from '@tanstack/react-table';
import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  intensityLabel,
  seasonThemeDisplayState,
  THEME_NAME,
} from '@/features/mall/season-themes/form';
import type { SeasonThemeDto } from '@/lib/types/dto/products';

const columnHelper = createColumnHelper<SeasonThemeDto>();

type RowActions = {
  onEdit: (row: SeasonThemeDto) => void;
  /** 넘기지 않으면 노출 토글을 잠근다(권한 없음) */
  onToggleActive?: (row: SeasonThemeDto, isActive: boolean) => void;
  /** 넘기지 않으면 삭제 버튼을 그리지 않는다(권한 없음) */
  onDelete?: (row: SeasonThemeDto) => void;
};

export const useSeasonThemesTableColumns = (actions: RowActions) => {
  return useMemo(
    () => [
      columnHelper.accessor('kind', {
        header: '테마',
        cell: ({ getValue }) => (
          <span className="text-sm font-medium">{THEME_NAME[getValue()]}</span>
        ),
      }),
      columnHelper.display({
        id: 'state',
        header: '상태',
        cell: ({ row }) => {
          const state = seasonThemeDisplayState(row.original);

          return <Badge variant={state.variant}>{state.label}</Badge>;
        },
      }),
      columnHelper.display({
        id: 'period',
        header: '게시 기간',
        cell: ({ row }) => (
          <span className="text-xs">
            {formatDateTime(row.original.displayStartAt)} ~{' '}
            {formatDateTime(row.original.displayEndAt)}
          </span>
        ),
      }),
      columnHelper.accessor('intensity', {
        header: '눈의 양',
        cell: ({ getValue }) => (
          <span className="text-sm">{intensityLabel(getValue())}</span>
        ),
      }),
      columnHelper.accessor('isActive', {
        header: '노출 사용',
        cell: ({ row }) => (
          <Switch
            aria-label="노출 사용"
            checked={row.original.isActive}
            disabled={!actions.onToggleActive}
            onCheckedChange={(checked) =>
              actions.onToggleActive?.(row.original, checked)
            }
          />
        ),
      }),
      columnHelper.display({
        id: 'actions',
        header: '관리',
        cell: ({ row }) => (
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => actions.onEdit(row.original)}
            >
              수정
            </Button>
            {actions.onDelete && (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => actions.onDelete?.(row.original)}
              >
                삭제
              </Button>
            )}
          </div>
        ),
      }),
    ],
    [actions]
  );
};

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('ko-KR', {
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
