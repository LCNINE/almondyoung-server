'use client';

import type * as React from 'react';
import { type Row, type RowData, type Table } from '@tanstack/react-table';
import { DataTableQuery } from './data-table-query';
import { DataTableRoot } from './data-table-root';
import type { Filter } from './data-table-filter/types';
import { DataTableTabs, type DataTableTabsConfig } from './data-table-tabs';

type DataTableProps<TData extends RowData> = {
  table: Table<TData>;
  isLoading?: boolean;
  isFetching?: boolean;
  count?: number;
  pageSize?: number;
  filters?: Filter[];
  orderBy?: { key: string; label: string }[];
  orderByPresetOnly?: boolean;
  search?: boolean;
  searchPlaceholder?: string;
  /** 검색창에서 Enter 로 바로 검색한다(스캐너 입력) */
  searchSubmitOnEnter?: boolean;
  /** 라벨 창 등을 닫은 뒤 검색창으로 커서를 돌려줄 때 쓴다 */
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  navigateTo?: (row: Row<TData>) => string;
  /** navigateTo 경로를 같은 창 이동(router.push) 대신 새 팝업 창으로 연다 */
  openInNewWindow?: boolean;
  noRecords?: { message: string };
  prefix?: string;
  variant?: 'plain' | 'grid';
  rowClassName?: (row: Row<TData>) => string | undefined;
  toolbar?: React.ReactNode;
  /** 필터 줄 위에 놓는 상태 탭. URL 파라미터로 동작한다 */
  tabs?: DataTableTabsConfig;
};

export function DataTable<TData extends RowData>({
  table,
  isLoading,
  isFetching,
  count = 0,
  pageSize = 20,
  filters,
  orderBy,
  orderByPresetOnly,
  search,
  searchPlaceholder,
  searchSubmitOnEnter,
  searchInputRef,
  navigateTo,
  openInNewWindow,
  noRecords,
  prefix,
  variant,
  rowClassName,
  toolbar,
  tabs,
}: DataTableProps<TData>) {
  return (
    <div>
      {tabs && <DataTableTabs tabs={tabs} prefix={prefix} />}
      <DataTableQuery
        filters={filters}
        orderBy={orderBy}
        orderByPresetOnly={orderByPresetOnly}
        search={search}
        searchPlaceholder={searchPlaceholder}
        searchSubmitOnEnter={searchSubmitOnEnter}
        searchInputRef={searchInputRef}
        prefix={prefix}
      />
      {toolbar}
      <DataTableRoot
        table={table}
        isLoading={isLoading}
        isFetching={isFetching}
        noRecords={noRecords}
        navigateTo={navigateTo}
        openInNewWindow={openInNewWindow}
        pageSize={pageSize}
        count={count}
        variant={variant}
        rowClassName={rowClassName}
      />
    </div>
  );
}
