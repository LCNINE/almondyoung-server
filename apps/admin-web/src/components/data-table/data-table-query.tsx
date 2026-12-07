'use client';

import type { RefObject } from 'react';
import { DataTableFilter } from './data-table-filter/data-table-filter';
import { DataTableOrderBy } from './data-table-order-by';
import { DataTableSearch } from './data-table-search';
import type { Filter } from './data-table-filter/types';

type DataTableQueryProps = {
  filters?: Filter[];
  orderBy?: { key: string; label: string }[];
  orderByPresetOnly?: boolean;
  search?: boolean;
  searchPlaceholder?: string;
  searchSubmitOnEnter?: boolean;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  prefix?: string;
};

export function DataTableQuery({
  filters,
  orderBy,
  orderByPresetOnly,
  search,
  searchPlaceholder,
  searchSubmitOnEnter,
  searchInputRef,
  prefix,
}: DataTableQueryProps) {
  const hasFilters = filters && filters.length > 0;
  const hasOrderBy = orderBy && orderBy.length > 0;

  if (!hasFilters && !hasOrderBy && !search) return null;

  return (
    <div className="flex items-center justify-between gap-4 px-6 py-3">
      <div className="flex flex-wrap items-center flex-1 gap-2">
        {hasFilters && <DataTableFilter filters={filters} prefix={prefix} />}
      </div>
      <div className="flex items-center gap-2">
        {search && (
          <DataTableSearch
            prefix={prefix}
            placeholder={searchPlaceholder}
            submitOnEnter={searchSubmitOnEnter}
            inputRef={searchInputRef}
          />
        )}
        {hasOrderBy && (
          <DataTableOrderBy
            orderBy={orderBy}
            prefix={prefix}
            presetOnly={orderByPresetOnly}
          />
        )}
      </div>
    </div>
  );
}
