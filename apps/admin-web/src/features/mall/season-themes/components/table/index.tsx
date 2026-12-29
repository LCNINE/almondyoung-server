'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Can } from '@/components/auth/can';
import { DataTable } from '@/components/data-table';
import { Button } from '@/components/ui/button';
import { useSeasonThemesTableColumns } from '@/hooks/table/columns/use-season-themes-table-columns';
import { useDataTable } from '@/hooks/use-data-table';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCreateSeasonTheme,
  useDeleteSeasonTheme,
  useSeasonThemes,
  useUpdateSeasonTheme,
} from '@/lib/services/products';
import type { SeasonThemeDto } from '@/lib/types/dto/products';
import { SeasonThemeDeleteDialog } from '../delete-dialog';
import { SeasonThemeFormDialog } from '../form-dialog';

export function SeasonThemesTable() {
  const { data, isLoading, isFetching } = useSeasonThemes();
  const updateMutation = useUpdateSeasonTheme();
  const deleteMutation = useDeleteSeasonTheme();
  const { canRun } = usePermissionCheck();

  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<SeasonThemeDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SeasonThemeDto | null>(null);

  const openForm = (target: SeasonThemeDto | null) => {
    setEditTarget(target);
    setFormOpen(true);
  };

  const handleToggleActive = async (row: SeasonThemeDto, isActive: boolean) => {
    try {
      await updateMutation.mutateAsync({ id: row.id, dto: { isActive } });
      toast.success(isActive ? '노출을 켰습니다.' : '노출을 껐습니다.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '변경에 실패했습니다.');
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;

    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      toast.success('시즌 테마가 삭제되었습니다.');
      setDeleteTarget(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '삭제에 실패했습니다.');
    }
  };

  const columns = useSeasonThemesTableColumns({
    onEdit: openForm,
    onToggleActive: canRun(useUpdateSeasonTheme)
      ? handleToggleActive
      : undefined,
    onDelete: canRun(useDeleteSeasonTheme) ? setDeleteTarget : undefined,
  });

  const rows = data ?? [];
  // 서버가 전체를 한 번에 주므로 한 쪽에 모두 보여 준다
  const pageSize = Math.max(rows.length, 20);

  const { table } = useDataTable({
    data: rows,
    columns,
    count: rows.length,
    pageSize,
    getRowId: (row) => row.id,
  });

  return (
    <>
      <div className="flex items-center gap-2 px-4 pt-4">
        <Can run={useCreateSeasonTheme}>
          <Button size="sm" onClick={() => openForm(null)}>
            테마 등록
          </Button>
        </Can>
      </div>

      <DataTable
        table={table}
        isLoading={isLoading}
        isFetching={isFetching}
        count={rows.length}
        pageSize={pageSize}
        noRecords={{ message: '등록된 시즌 테마가 없습니다.' }}
      />

      <SeasonThemeFormDialog
        open={formOpen}
        target={editTarget}
        onOpenChange={setFormOpen}
      />

      <SeasonThemeDeleteDialog
        open={!!deleteTarget}
        target={deleteTarget}
        isLoading={deleteMutation.isPending}
        onConfirm={handleDeleteConfirm}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      />
    </>
  );
}
