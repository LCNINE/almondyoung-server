import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { findShelfByCode } from '../domains/warehouse/findShelf';
import { parseShelfCode, shelfText, withParticle } from './shelfCode';

export interface Shelf {
  id: string;
  code: string;
}

export interface ShelfSku {
  skuId: string;
  usualShelfId?: string | null;
  usualShelfCode?: string | null;
  canRememberUsual?: boolean;
}

/** 위치 칸에 적힌 글자와 그 글자로 정해진 선반. */
export interface Placed {
  text: string;
  shelf: Shelf | null;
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

/** 작업자가 건드리지 않은 칸은 정해진 선반 그대로다. */
export function placedOn(sku: UsualFields, typed: Placed | undefined): Placed {
  const usual = usualShelf(sku);

  return typed ?? { text: usual?.code ?? '', shelf: usual };
}

/** 그대로 입고해도 되는 칸인지. 비워 둘 수 있는 것은 정해진 선반이 없을 때뿐이다. */
export const isPlacedRight = (sku: UsualFields, { text, shelf }: Placed) =>
  !isUsualUnread(sku) &&
  (shelf !== null || (!text.trim() && sku.usualShelfId === null));

/** 확인을 시작한 뒤 고쳤는지. 적은 번호가 찾은 선반으로 바뀐 것은 고친 것이 아니다. */
export const isReplaced = (now: Placed | undefined, sent: Placed) =>
  now?.shelf
    ? now.shelf.id !== sent.shelf?.id
    : now !== undefined && now.text !== sent.text;

export const USUAL_UNREAD = '정해진 선반을 읽지 못해 입고하지 않았어요.';
export const CHANGED_WHILE_CHECKING =
  '확인하는 사이 내용이 바뀌어 입고하지 않았어요. 다시 눌러 주세요';

export const noShelfText = (name: string) =>
  `${withParticle(name, '을', '를')} 넣을 선반을 골라 주세요`;

export const unknownShelfText = (text: string, canCreate: boolean) =>
  `없는 위치예요 ${parseShelfCode(text) ?? shelfText(text)} · ${canCreate ? '위치 칸에서 고르거나 새로 만들어 주세요' : '관리자에게 요청해 주세요'}`;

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

export const CREATE_SHELF = 'create-shelf';

export function useCreateShelf(warehouseId: string | null) {
  const api = useApiClient();
  const qc = useQueryClient();

  return useMutation({
    mutationKey: [CREATE_SHELF, warehouseId],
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
        // 글자로만 적혀 있던 선반이 등록돼, 다른 상품의 정해진 선반이 될 수 있다.
        'stock-groups',
        'sku-warehouse-stock',
        'putaway-pending',
      ])
        void qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
