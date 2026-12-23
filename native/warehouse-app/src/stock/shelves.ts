import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { findShelfByCode } from '../domains/warehouse/findShelf';
import { parseShelfCode, shelfText } from './shelfCode';

export interface Shelf {
  id: string;
  code: string;
}

export interface ShelfSku {
  skuId: string;
  usualShelfId: string | null;
  usualShelfCode: string | null;
  canRememberUsual: boolean;
}

export const usualShelf = (
  sku: Pick<ShelfSku, 'usualShelfId' | 'usualShelfCode'>
): Shelf | null =>
  sku.usualShelfId && sku.usualShelfCode
    ? { id: sku.usualShelfId, code: sku.usualShelfCode }
    : null;

/** 적거나 찍은 글자와 정확히 맞는 등록된 선반. 적힌 그대로를 먼저 찾는다. */
export async function findShelf(
  api: ApiClient,
  warehouseId: string,
  text: string
): Promise<Shelf | null> {
  const typed = shelfText(text);
  const parsed = parseShelfCode(typed);
  const asTyped = typed ? await findShelfByCode(api, warehouseId, typed) : null;

  if (asTyped || !parsed || parsed === typed) return asTyped;

  return findShelfByCode(api, warehouseId, parsed);
}

/** 없는 번호를 만들 수 있는 자리인지 — 열은 있어야 하고 랙은 처음이어도 된다. */
export function useShelfPlace(warehouseId: string | null, code: string | null) {
  const api = useApiClient();
  const [column, rack] = code?.split('-') ?? [];
  const base = `/locations/warehouses/${warehouseId}`;
  const columns = useQuery({
    queryKey: ['shelf-columns', warehouseId],
    enabled: warehouseId !== null && code !== null,
    queryFn: () =>
      api.request<Array<{ columnName: string }>>({ path: `${base}/columns` }),
  });
  const hasColumn = columns.data?.some((c) => c.columnName === column);
  const racks = useQuery({
    queryKey: ['shelf-racks', warehouseId, column],
    enabled: warehouseId !== null && hasColumn === true,
    queryFn: () =>
      api.request<Array<{ rackNumber: number }>>({
        path: `${base}/racks?${new URLSearchParams({ columnName: column })}`,
      }),
  });

  return {
    error: columns.error ?? racks.error,
    hasColumn,
    hasRack: racks.data?.some((r) => r.rackNumber === Number(rack)),
  };
}

export function useCreateShelf(warehouseId: string | null) {
  const api = useApiClient();
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (code: string) =>
      api.request<Shelf>({
        method: 'POST',
        path: `/locations/warehouses/${warehouseId}/shelves`,
        body: { code },
      }),
    onSettled: () => {
      for (const key of [
        'location-search',
        'shelf-racks',
        'racks',
        'rack-locations',
        'warehouse-shelves',
      ])
        void qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
