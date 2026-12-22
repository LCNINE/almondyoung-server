import { useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  useStockSummaryByGroup,
  useWarehouses,
} from '@/lib/services/inventory';
import {
  readStockState,
  toStockQuery,
  writeStockState,
  type StockListState,
} from '../utils/stock-query';
import { readSavedWarehouse, saveWarehouse } from '../utils/storage';

export const PAGE_SIZE = 20;

export function useStockWarehouse(wanted: string | null | undefined) {
  const warehouses = useWarehouses();
  const [saved, setSaved] = useState<string | null>();

  useEffect(() => setSaved(readSavedWarehouse()), []);

  const known = (id: string | null | undefined) =>
    warehouses.data?.find((item) => item.id === id)?.id;

  const fallback =
    saved === undefined
      ? undefined
      : (known(saved) ?? warehouses.data?.find((item) => item.isSellable)?.id);

  return {
    warehouses,
    saved,
    setSaved,
    warehouseId: known(wanted) ?? fallback,
  };
}

export function useStockList() {
  const pathname = usePathname();
  const params = useSearchParams().toString();
  const fromUrl = useMemo(
    () => readStockState(new URLSearchParams(params)),
    [params]
  );
  const { warehouses, saved, setSaved, warehouseId } = useStockWarehouse(
    fromUrl.warehouseId
  );
  const state: StockListState = { ...fromUrl, warehouseId };
  const key = writeStockState(state).toString();

  const list = useStockSummaryByGroup(toStockQuery(state, PAGE_SIZE), {
    enabled: !!state.warehouseId,
  });

  const settled =
    !!state.warehouseId &&
    list.isSuccess &&
    !list.isPlaceholderData &&
    list.fetchStatus === 'idle';
  const data = state.warehouseId ? list.data : undefined;
  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const page = settled ? Math.min(state.page, lastPage) : state.page;
  const urlKey = writeStockState({ ...state, page }).toString();

  useEffect(() => {
    if (saved === undefined || !state.warehouseId || urlKey === params) return;

    window.history.replaceState(null, '', `${pathname}?${urlKey}`);
  }, [saved, state.warehouseId, urlKey, params, pathname]);

  const reload = () => {
    if (state.warehouseId) void list.refetch();
  };

  const apply = (next: StockListState) => {
    if (next.warehouseId && next.warehouseId !== state.warehouseId) {
      saveWarehouse(next.warehouseId);
      setSaved(next.warehouseId);
    }

    const nextKey = writeStockState({
      ...next,
      warehouseId: next.warehouseId ?? fromUrl.warehouseId,
    }).toString();

    if (nextKey === key) {
      reload();

      return;
    }

    window.history.replaceState(null, '', `${pathname}?${nextKey}`);
  };

  return {
    state,
    key,
    apply,
    reload,
    warehouses,
    data,
    settled,
    searching: list.isFetching,
    error: state.warehouseId && list.isError ? list.error : null,
    lastPage,
  };
}
