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

export function useStockList() {
  const pathname = usePathname();
  const params = useSearchParams().toString();
  const warehouses = useWarehouses();
  const [saved, setSaved] = useState<string | null>();

  useEffect(() => setSaved(readSavedWarehouse()), []);

  const known = (id: string | null | undefined) =>
    id && (!warehouses.data || warehouses.data.some((item) => item.id === id))
      ? id
      : undefined;

  const fromUrl = useMemo(
    () => readStockState(new URLSearchParams(params)),
    [params]
  );
  const fallback =
    saved === undefined
      ? undefined
      : (known(saved) ?? warehouses.data?.find((item) => item.isSellable)?.id);
  const state: StockListState = {
    ...fromUrl,
    warehouseId: known(fromUrl.warehouseId) ?? fallback,
  };
  const key = writeStockState(state).toString();

  const list = useStockSummaryByGroup(toStockQuery(state, PAGE_SIZE), {
    enabled: !!state.warehouseId,
  });

  const settled = !!list.data && !list.isFetching && !list.isError;
  const lastPage = Math.max(1, Math.ceil((list.data?.total ?? 0) / PAGE_SIZE));
  const page = settled ? Math.min(state.page, lastPage) : state.page;
  const urlKey = writeStockState({ ...state, page }).toString();

  useEffect(() => {
    if (saved === undefined || !state.warehouseId || urlKey === params) return;

    window.history.replaceState(null, '', `${pathname}?${urlKey}`);
  }, [saved, state.warehouseId, urlKey, params, pathname]);

  const apply = (next: StockListState) => {
    if (next.warehouseId && next.warehouseId !== state.warehouseId) {
      saveWarehouse(next.warehouseId);
      setSaved(next.warehouseId);
    }

    const nextKey = writeStockState(next).toString();

    if (nextKey === key) {
      void list.refetch();

      return;
    }

    window.history.replaceState(null, '', `${pathname}?${nextKey}`);
  };

  return { state, key, apply, warehouses, list, lastPage };
}
