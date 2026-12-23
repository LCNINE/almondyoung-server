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

type UsualFields = {
  usualShelfId?: string | null;
  usualShelfCode?: string | null;
};

/** id 가 null 이면 없는 것이고, id 는 있는데 번호가 비었으면 다 읽지 못한 것이다. */
export const isUsualUnread = ({ usualShelfId, usualShelfCode }: UsualFields) =>
  usualShelfId === undefined ||
  (usualShelfId !== null && !usualShelfCode?.trim());

export const usualShelf = (sku: UsualFields): Shelf | null =>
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

const exactShelfQuery = (
  api: ApiClient,
  warehouseId: string | null,
  text: string
) => ({
  queryKey: ['shelf-exact', warehouseId, shelfText(text)],
  queryFn: () =>
    warehouseId ? findShelf(api, warehouseId, text) : Promise.resolve(null),
  networkMode: 'always' as const,
  staleTime: 0,
});

/** 같은 글자를 찾는 중이면 그 요청을 함께 기다린다 — 칸을 떠날 때와 저장할 때가 겹친다. */
export function useFindShelf() {
  const api = useApiClient();
  const qc = useQueryClient();

  return (warehouseId: string, text: string) =>
    qc.fetchQuery(exactShelfQuery(api, warehouseId, text));
}

export function useExactShelf(
  warehouseId: string | null,
  text: string,
  enabled: boolean
) {
  const api = useApiClient();

  return useQuery({
    ...exactShelfQuery(api, warehouseId, text),
    enabled: enabled && warehouseId !== null,
  });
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
        'shelf-exact',
        'shelf-racks',
        'racks',
        'rack-locations',
        'warehouse-shelves',
      ])
        void qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
