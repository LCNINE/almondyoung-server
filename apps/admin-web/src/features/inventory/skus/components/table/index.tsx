'use client';

import { useCallback, useRef, useState } from 'react';
import { DataTable } from '@/components/data-table';
import { useDataTable } from '@/hooks/use-data-table';
import { useSkusTableColumns } from '@/hooks/table/columns/use-skus-table-columns';
import { useSkusTableFilters } from '@/hooks/table/filters/use-skus-table-filters';
import { useSkusTableQuery } from '@/hooks/table/query/use-skus-table-query';
import {
  useAddSkuToGroup,
  useBulkAddSkusToGroup,
  useCreateSku,
  useDeleteSku,
  useRemoveSkuFromGroup,
  useSkuLabelImages,
  useSkuList,
  useUpdateSku,
} from '@/lib/services/inventory';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { SkuFormDialog } from '../sku-form-dialog';
import { ChangeGroupDialog } from '../change-group-dialog';
import { DeleteSkuDialog } from '../delete-sku-dialog';
import { BulkAddToGroupDialog } from '../bulk-add-to-group-dialog';
import { SkuLabelDialog } from '../../../labels/components/sku-label-dialog';
import {
  offPageSelectionText,
  selectionScope,
} from '../../../labels/lib/selection-scope';
import { focusSearchOnClose } from '../../../labels/lib/search-focus';
import { Button } from '@/components/ui/button';
import {
  SKU_SEARCH_IGNORED_MESSAGE,
  skuSearchEmptyMessage,
  skuSearchIgnored,
} from '../../lib/sku-search';

const PAGE_SIZE = 20;

export function SkusTable() {
  const { searchParams: query } = useSkusTableQuery({ pageSize: PAGE_SIZE });
  const { data, isLoading, isFetching } = useSkuList(query);
  const filters = useSkusTableFilters();

  const [editRow, setEditRow] = useState<SkuResponseDto | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [changeGroupRow, setChangeGroupRow] = useState<SkuResponseDto | null>(
    null
  );
  const [deleteRow, setDeleteRow] = useState<SkuResponseDto | null>(null);
  const [bulkGroupOpen, setBulkGroupOpen] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const handleEdit = useCallback((row: SkuResponseDto) => setEditRow(row), []);
  const handleChangeGroup = useCallback(
    (row: SkuResponseDto) => setChangeGroupRow(row),
    []
  );
  const handleDelete = useCallback(
    (row: SkuResponseDto) => setDeleteRow(row),
    []
  );

  const { canRun } = usePermissionCheck();

  const columns = useSkusTableColumns({
    onEdit: canRun(useUpdateSku) ? handleEdit : undefined,
    onChangeGroup: canRun(useAddSkuToGroup, useRemoveSkuFromGroup)
      ? handleChangeGroup
      : undefined,
    onDelete: canRun(useDeleteSku) ? handleDelete : undefined,
  });

  const searchIgnored = skuSearchIgnored(query.q, data);

  const rows = searchIgnored ? [] : (data?.items ?? []);
  const total = searchIgnored ? 0 : (data?.total ?? 0);

  const { table } = useDataTable({
    data: rows,
    columns,
    count: total,
    pageSize: PAGE_SIZE,
    getRowId: (row) => row.id,
    enableRowSelection: true,
  });

  const selectedRows = table.getSelectedRowModel().rows;
  const scope = selectionScope(
    table.getState().rowSelection,
    selectedRows.length
  );
  const offPageText = offPageSelectionText(scope);

  return (
    <div>
      <div className="flex items-center justify-between p-3 border-b">
        <div className="flex items-center gap-2">
          {canRun(useCreateSku) && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              SKU 생성
            </Button>
          )}
        </div>
      </div>

      {scope.total > 0 && (
        <div className="flex flex-wrap items-center gap-2 p-3 bg-muted/50 border-b">
          <span className="text-sm text-muted-foreground">
            {selectedRows.length}개 선택됨
          </span>
          {canRun(useSkuLabelImages) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setLabelOpen(true)}
              disabled={selectedRows.length === 0}
            >
              라벨 출력
            </Button>
          )}
          {canRun(useBulkAddSkusToGroup) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setBulkGroupOpen(true)}
              disabled={selectedRows.length === 0}
            >
              그룹 일괄 추가
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => table.resetRowSelection()}
          >
            선택 해제
          </Button>
          {offPageText ? (
            <p role="status" className="basis-full text-sm text-amber-700">
              {offPageText}
            </p>
          ) : null}
        </div>
      )}

      <DataTable
        table={table}
        isLoading={isLoading}
        isFetching={isFetching}
        count={total}
        pageSize={PAGE_SIZE}
        filters={filters}
        search
        searchPlaceholder="SKU명·SKU 코드·바코드 검색"
        searchSubmitOnEnter
        searchInputRef={searchInputRef}
        noRecords={{
          message: searchIgnored
            ? SKU_SEARCH_IGNORED_MESSAGE
            : skuSearchEmptyMessage(query.q),
        }}
      />

      <SkuFormDialog
        open={createOpen || !!editRow}
        sku={editRow}
        onOpenChange={(open) => {
          if (!open) {
            setCreateOpen(false);
            setEditRow(null);
          }
        }}
      />

      <ChangeGroupDialog
        sku={changeGroupRow}
        open={!!changeGroupRow}
        onOpenChange={(open) => {
          if (!open) setChangeGroupRow(null);
        }}
      />

      <DeleteSkuDialog
        sku={deleteRow}
        open={!!deleteRow}
        onOpenChange={(open) => {
          if (!open) setDeleteRow(null);
        }}
      />

      <SkuLabelDialog
        skus={selectedRows.map(({ original: r }) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          barcode:
            (r.barcodes.find((b) => b.isPrimary) ?? r.barcodes[0])?.barcode ??
            null,
        }))}
        open={labelOpen}
        onOpenChange={setLabelOpen}
        onCloseAutoFocus={focusSearchOnClose(searchInputRef)}
      />

      <BulkAddToGroupDialog
        skuIds={selectedRows.map((r) => r.original.id)}
        open={bulkGroupOpen}
        onOpenChange={(open) => {
          setBulkGroupOpen(open);
          if (!open) table.resetRowSelection();
        }}
      />
    </div>
  );
}
