'use client';

import { useCallback, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { DataTable } from '@/components/data-table';
import { useDataTable } from '@/hooks/use-data-table';
import { useSkuGroupsTableColumns } from '@/hooks/table/columns/use-sku-groups-table-columns';
import { useCreateSkuGroup, useDeleteSkuGroup, useSkuGroups, useUpdateSkuGroup } from '@/lib/services/inventory';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { SkuGroupResponseDto } from '@/lib/types/dto/inventory';
import { GroupFormDialog } from '../group-form-dialog';
import { DeleteGroupDialog } from '../delete-group-dialog';
import { MembersDrawer } from '../members-drawer';
import { Button } from '@/components/ui/button';

const PAGE_SIZE = 50;

export function SkuGroupsTable() {
  const { data: groups, isLoading, isFetching } = useSkuGroups();

  const [editRow, setEditRow] = useState<SkuGroupResponseDto | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteRow, setDeleteRow] = useState<SkuGroupResponseDto | null>(null);
  const [membersRow, setMembersRow] = useState<SkuGroupResponseDto | null>(null);

  const handleEdit = useCallback((row: SkuGroupResponseDto) => setEditRow(row), []);
  const handleViewMembers = useCallback((row: SkuGroupResponseDto) => setMembersRow(row), []);
  const handleDelete = useCallback((row: SkuGroupResponseDto) => setDeleteRow(row), []);
  const { canRun } = usePermissionCheck();

  const columns = useSkuGroupsTableColumns({
    onEdit: canRun(useUpdateSkuGroup) ? handleEdit : undefined,
    onViewMembers: handleViewMembers,
    onDelete: canRun(useDeleteSkuGroup) ? handleDelete : undefined,
  });

  const params = useSearchParams();
  const keyword = (params.get('q') ?? '').trim().toLowerCase();
  const rows = (groups ?? []).filter(
    (group) =>
      group.name.toLowerCase().includes(keyword) ||
      group.code.toLowerCase().includes(keyword)
  );
  const start = (Math.max(1, Number(params.get('page')) || 1) - 1) * PAGE_SIZE;

  const { table } = useDataTable({
    data: rows.slice(start, start + PAGE_SIZE),
    columns,
    count: rows.length,
    pageSize: PAGE_SIZE,
    getRowId: (row) => row.id,
  });

  return (
    <div>
      <div className="flex items-center justify-between p-3 border-b">
        {canRun(useCreateSkuGroup) && (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            그룹 생성
          </Button>
        )}
      </div>

      <DataTable
        table={table}
        isLoading={isLoading}
        isFetching={isFetching}
        count={rows.length}
        pageSize={PAGE_SIZE}
        search
        noRecords={{
          message: keyword ? '검색 결과가 없어요' : 'SKU 그룹이 없습니다.',
        }}
      />

      <GroupFormDialog
        open={createOpen || !!editRow}
        group={editRow}
        onOpenChange={(open) => {
          if (!open) {
            setCreateOpen(false);
            setEditRow(null);
          }
        }}
      />

      <DeleteGroupDialog
        group={deleteRow}
        open={!!deleteRow}
        onOpenChange={(open) => { if (!open) setDeleteRow(null); }}
      />

      <MembersDrawer
        group={membersRow}
        open={!!membersRow}
        onOpenChange={(open) => { if (!open) setMembersRow(null); }}
      />
    </div>
  );
}
