'use client';

import { useRef, useState } from 'react';
import { DataTable } from '@/components/data-table';
import { useDataTable } from '@/hooks/use-data-table';
import { useLocationsTableColumns } from '@/hooks/table/columns/use-locations-table-columns';
import { useLocationsTableFilters } from '@/hooks/table/filters/use-locations-table-filters';
import { useLocationsTableQuery } from '@/hooks/table/query/use-locations-table-query';
import {
  useAddCustomBin,
  useCreateRack,
  useCreateZoneLocation,
  useLocationLabelImages,
  useLocations,
} from '@/lib/services/inventory';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { LocationDto } from '@/lib/types/dto/inventory';
import { Button } from '@/components/ui/button';
import { LocationDetailDrawer } from '../location-detail-drawer';
import { RackFormDialog } from '../rack-form-dialog';
import { ZoneFormDialog } from '../zone-form-dialog';
import { CustomBinFormDialog } from '../custom-bin-form-dialog';
import { ColumnsManagementDialog } from '../columns-management-dialog';
import { LocationLabelDialog } from '../../../labels/components/location-label-dialog';
import {
  offPageSelectionText,
  selectionScope,
} from '../../../labels/lib/selection-scope';
import { focusSearchOnClose } from '../../../labels/lib/search-focus';

const PAGE_SIZE = 20;

type Props = {
  warehouseId: string;
};

export function LocationsTable({ warehouseId }: Props) {
  const { searchParams: query } = useLocationsTableQuery({
    pageSize: PAGE_SIZE,
  });
  const { data, isLoading, isFetching } = useLocations(warehouseId, query);
  const filters = useLocationsTableFilters({ warehouseId });

  const [detailRow, setDetailRow] = useState<LocationDto | null>(null);
  const [rackOpen, setRackOpen] = useState(false);
  const [zoneOpen, setZoneOpen] = useState(false);
  const [customBinOpen, setCustomBinOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [labelMode, setLabelMode] = useState<'selected' | 'rack' | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const { canRun } = usePermissionCheck();
  const canPrintLabels = canRun(useLocationLabelImages);

  const columns = useLocationsTableColumns({
    onDetail: setDetailRow,
    selectable: canPrintLabels,
  });

  const rows = data?.items ?? [];
  const total = data?.total ?? 0;

  const { table } = useDataTable({
    data: rows,
    columns,
    count: total,
    pageSize: PAGE_SIZE,
    getRowId: (row) => row.id,
    enableRowSelection: canPrintLabels,
  });

  const selectedRows = table.getSelectedRowModel().rows;
  const scope = selectionScope(
    table.getState().rowSelection,
    selectedRows.length
  );
  const offPageText = offPageSelectionText(scope);
  const returnToSearch = focusSearchOnClose(searchInputRef);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-4">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setColumnsOpen(true)}
        >
          열 관리
        </Button>
        {canRun(useCreateRack) && (
          <Button size="sm" onClick={() => setRackOpen(true)}>
            새 랙
          </Button>
        )}
        {canRun(useCreateZoneLocation) && (
          <Button size="sm" onClick={() => setZoneOpen(true)}>
            새 구역
          </Button>
        )}
        {canRun(useAddCustomBin) && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setCustomBinOpen(true)}
          >
            커스텀 빈 추가
          </Button>
        )}
        {canPrintLabels && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setLabelMode('rack')}
          >
            랙 라벨 출력
          </Button>
        )}
      </div>

      {scope.total > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-y bg-muted/50 p-3">
          <span className="text-sm text-muted-foreground">
            {selectedRows.length}개 선택됨
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setLabelMode('selected')}
            disabled={selectedRows.length === 0}
          >
            라벨 출력
          </Button>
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
        searchPlaceholder="로케이션 코드 검색"
        searchSubmitOnEnter
        searchInputRef={searchInputRef}
        noRecords={{
          message: query.search
            ? `'${query.search}' 코드의 로케이션을 찾지 못했어요. 바코드를 다시 찍거나 선택한 창고를 확인하세요.`
            : '로케이션이 없습니다. 창고를 선택하거나 열/랙을 먼저 생성하세요.',
        }}
      />

      <LocationDetailDrawer
        row={detailRow}
        open={!!detailRow}
        onOpenChange={(open) => {
          if (!open) setDetailRow(null);
        }}
      />

      {labelMode === 'rack' ? (
        <LocationLabelDialog
          key="rack"
          mode="rack"
          warehouseId={warehouseId}
          open
          onOpenChange={(open) => {
            if (!open) setLabelMode(null);
          }}
          onCloseAutoFocus={returnToSearch}
        />
      ) : (
        <LocationLabelDialog
          key="selected"
          mode="selected"
          locations={selectedRows.map((r) => ({
            id: r.original.id,
            code: r.original.code,
          }))}
          open={labelMode === 'selected'}
          onOpenChange={(open) => {
            if (!open) setLabelMode(null);
          }}
          onCloseAutoFocus={returnToSearch}
        />
      )}

      <RackFormDialog
        open={rackOpen}
        onOpenChange={setRackOpen}
        warehouseId={warehouseId}
      />
      <ZoneFormDialog
        open={zoneOpen}
        onOpenChange={setZoneOpen}
        warehouseId={warehouseId}
      />
      <CustomBinFormDialog
        open={customBinOpen}
        onOpenChange={setCustomBinOpen}
        warehouseId={warehouseId}
      />
      <ColumnsManagementDialog
        open={columnsOpen}
        onOpenChange={setColumnsOpen}
        warehouseId={warehouseId}
      />
    </>
  );
}
