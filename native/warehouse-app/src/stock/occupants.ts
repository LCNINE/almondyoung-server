import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { nameOf } from './putaway';
import type { Shelf } from './shelves';

/** 선반에 재고가 있거나 그 선반이 정해진 선반인 상품 */
export interface Occupant {
  skuId: string;
  skuName: string;
  productName: string | null;
  /** 자리만 정해져 있으면 0 */
  quantity: number;
  isUsual: boolean;
}

export interface OccupiedShelf {
  locationId: string;
  locationCode: string;
  products: Occupant[];
}

const readShelves = async (
  api: ApiClient,
  warehouseId: string,
  by: { locationId: string } | { search: string }
): Promise<OccupiedShelf[]> => {
  const { items } = await api.request<{ items: OccupiedShelf[] }>({
    path: `/inventory/stocks/shelf-occupants?${new URLSearchParams({ warehouseId, ...by })}`,
  });

  return items;
};

/** 저장된 응답을 쓰지 않고 지금 그 선반을 읽는다. 쓰지 않는 선반이면 null */
export async function readOccupiedShelf(
  api: ApiClient,
  warehouseId: string,
  locationId: string
): Promise<OccupiedShelf | null> {
  const [shelf] = await readShelves(api, warehouseId, { locationId });

  return shelf ?? null;
}

export function useOccupiedShelves(warehouseId: string, search: string) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['shelf-occupants', warehouseId, search],
    staleTime: 0,
    gcTime: 0,
    placeholderData: (previous: OccupiedShelf[] | undefined) => previous,
    queryFn: () => readShelves(api, warehouseId, { search }),
  });
}

/** 같은 랙의 번호 앞부분. `A-01-03` 이면 `A-01-` */
export const rackOf = ({ code }: Shelf) =>
  code.slice(0, code.lastIndexOf('-') + 1);

/** 비었거나, 옮길 상품만 있거나, 원래 그 상품의 자리인 선반으로만 옮긴다. */
export const canMoveTo = ({ products }: OccupiedShelf, skuId: string) =>
  products.every((p) => p.skuId === skuId) ||
  products.some((p) => p.skuId === skuId && p.isUsual);

export function shelfNote({ products }: OccupiedShelf): string {
  const [first, ...rest] = products;

  if (!first) return '빈 선반';

  return rest.length
    ? `${nameOf(first)} 외 ${rest.length}개 상품`
    : nameOf(first);
}
