import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useApiClient } from '../core/data/ApiClientProvider';
import { ApiError, type ApiClient } from '../core/data/httpClient';
import { invalidateInventory } from '../core/data/invalidateInventory';
import {
  WorkBlockedError,
  type StoredOperation,
} from '../core/operations/operationStore';
import type {
  SkuWarehouseStock,
  SystemLocationItem,
} from '../domains/inventory/types';
import { refusalText, StockError } from './api';
import { sourcesOf } from './movePlan';
import { isUsualUnread, usualShelf, type Shelf } from './shelves';

export const USUAL_SHELF_PATH = '/movement/usual-shelf';
export const QUANTITY_CHANGED =
  '수량이 달라졌어요. 현재 수량을 확인하고 다시 해 주세요';
const USUAL_CHANGED = '정해진 선반이 바뀌었어요. 확인하고 다시 눌러 주세요';

/** 정상 재고가 있는 자리 */
export interface ShelfPlace {
  locationId: string;
  name: string;
  quantity: number;
  /** 입고존 같은 시스템 자리의 재고는 여기서 옮기지 않는다 */
  isSystem: boolean;
}

export interface ShelfState {
  usual: Shelf | null;
  places: ShelfPlace[];
}

export interface ShelfChangeBody {
  skuId: string;
  warehouseId: string;
  toLocationId: string;
  moves: { fromLocationId: string; quantity: number }[];
}

export interface ShelfChanged {
  changed: boolean;
  movedQuantity: number;
  toCode: string;
}

const stockPath = (skuId: string, warehouseId: string) =>
  `/inventory/stocks/sku/${encodeURIComponent(skuId)}/warehouse/${encodeURIComponent(warehouseId)}`;

/** 저장된 응답이나 먼저 떠난 요청을 쓰지 않고 지금 재고와 정해진 선반을 읽는다. */
export async function readShelfState(
  api: ApiClient,
  skuId: string,
  warehouseId: string
): Promise<ShelfState> {
  const [stock, system] = await Promise.all([
    api.request<SkuWarehouseStock>({ path: stockPath(skuId, warehouseId) }),
    api.request<{ items: SystemLocationItem[] }>({
      path: `/locations/warehouses/${encodeURIComponent(warehouseId)}?isSystem=true&limit=100`,
    }),
  ]);

  if (
    !Array.isArray(stock?.details) ||
    !Array.isArray(system?.items) ||
    isUsualUnread(stock)
  )
    throw new StockError(
      '재고와 정해진 선반을 읽지 못했어요. 관리자에게 문의해 주세요'
    );

  const zones = new Map(system.items.map((l) => [l.id, l]));
  const places = sourcesOf(stock.details).map((s): ShelfPlace => {
    const zone = zones.get(s.locationId);

    return {
      locationId: s.locationId,
      name:
        zone?.systemRole === 'inbound_default'
          ? '입고존'
          : zone?.displayName || s.locationCode,
      quantity: s.quantity,
      isSystem: zone !== undefined,
    };
  });

  return {
    usual: usualShelf(stock),
    places: places.sort((a, b) => Number(a.isSystem) - Number(b.isSystem)),
  };
}

/** 새 선반으로 옮길 수 있는 재고 */
export const movableTo = ({ places }: ShelfState, to: Shelf | null) =>
  places.filter((p) => !p.isSystem && p.locationId !== to?.id);

/** 화면에 보인 것과 지금이 다르면 알릴 글 */
export function changedText(seen: ShelfState, now: ShelfState): string | null {
  if (seen.usual?.id !== now.usual?.id || seen.usual?.code !== now.usual?.code)
    return USUAL_CHANGED;

  const shelves = (state: ShelfState) =>
    JSON.stringify(
      movableTo(state, null).map((p) => [p.locationId, p.quantity])
    );

  return shelves(seen) === shelves(now) ? null : QUANTITY_CHANGED;
}

export function shelfChangeError(err: unknown): string {
  if (err instanceof WorkBlockedError) return err.message;

  if (err instanceof ApiError) {
    if (err.status === 404) return '상품을 찾을 수 없어요';

    if (
      err.status === 400 &&
      /insufficient quantity/i.test(err.serverMessage ?? err.message)
    )
      return QUANTITY_CHANGED;
  }

  return refusalText(err);
}

/** 저장된 선반 변경이 어느 상품의 것인지. 읽을 수 없으면 null */
export function shelfChangeOf({
  bodyJson,
}: StoredOperation): { skuId: string; warehouseId: string } | null {
  try {
    const body: unknown = JSON.parse(bodyJson);

    if (
      body &&
      typeof body === 'object' &&
      'skuId' in body &&
      'warehouseId' in body &&
      typeof body.skuId === 'string' &&
      typeof body.warehouseId === 'string'
    )
      return { skuId: body.skuId, warehouseId: body.warehouseId };
  } catch {
    return null;
  }

  return null;
}

const SHELF_KEYS = ['stock-groups', 'sku-detail', 'shelf-history'];

/** 정해진 선반과 재고 자리가 바뀐 뒤 화면들이 다시 읽게 한다. */
export function rereadAfterShelfChange(qc: QueryClient, also: string[] = []) {
  invalidateInventory(qc);

  for (const key of [...SHELF_KEYS, ...also]) {
    // 자료가 아직 없는 요청은 무효로 해도 이어 쓰므로, 먼저 떠난 응답이 남지 않게 취소한다.
    void qc.cancelQueries({
      queryKey: [key],
      predicate: (q) => q.state.data === undefined,
    });
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

const usualKey = (skuId: string, warehouseId: string | null) => [
  'sku-warehouse-stock',
  skuId,
  warehouseId,
];

/** 수정 창에 보일 정해진 선반 글자 */
export function useUsualShelf(skuId: string, warehouseId: string | null) {
  const api = useApiClient();
  const { data, isError, isFetchedAfterMount } = useQuery({
    queryKey: usualKey(skuId, warehouseId),
    enabled: warehouseId !== null,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: () =>
      api.request<SkuWarehouseStock>({
        path: stockPath(skuId, warehouseId ?? ''),
      }),
  });

  if (warehouseId === null) return '-';
  if (isError) return '읽지 못했어요';
  if (!data || !isFetchedAfterMount) return '읽는 중';
  if (isUsualUnread(data)) return '읽지 못했어요';

  return usualShelf(data)?.code ?? '없음';
}

export function useChangeUsualShelf() {
  const api = useApiClient();
  const qc = useQueryClient();

  return useMutation({
    // 끊겼을 때 조용히 멈춰 있다가 창이 닫힌 뒤 저절로 이어 보내지 않게 한다.
    networkMode: 'always',
    mutationFn: ({
      summary,
      ...body
    }: ShelfChangeBody & { idempotencyKey: string; summary: string }) =>
      api.request<ShelfChanged>({
        method: 'POST',
        path: USUAL_SHELF_PATH,
        body: { ...body, contractVersion: 2 },
        idempotencyKey: body.idempotencyKey,
        summary,
      }),
    onSuccess: async ({ toCode }, { skuId, warehouseId, toLocationId }) => {
      const queryKey = usualKey(skuId, warehouseId);
      await qc.cancelQueries({ queryKey });
      qc.setQueryData<SkuWarehouseStock>(
        queryKey,
        (now) =>
          now && { ...now, usualShelfId: toLocationId, usualShelfCode: toCode }
      );
    },
    onSettled: () => rereadAfterShelfChange(qc, ['label-queue']),
  });
}

export type ShelfHistoryKind = 'all' | 'usual' | 'move';

export interface ShelfHistoryItem {
  id: string;
  kind: 'usual' | 'move';
  occurredAt: string;
  fromCode: string | null;
  toCode: string | null;
  quantity: number | null;
  actorId: string | null;
}

/** `turn` 이 바뀌면 앞서 읽은 쪽을 쓰지 않고 처음 쪽부터 읽는다. */
export function useShelfHistory(query: {
  skuId: string;
  warehouseId: string;
  kind: ShelfHistoryKind;
  turn: number;
}) {
  const api = useApiClient();
  const { skuId, warehouseId, kind } = query;

  return useInfiniteQuery({
    queryKey: ['shelf-history', query],
    staleTime: 0,
    gcTime: 0,
    initialPageParam: null as string | null,
    getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ skuId, warehouseId, kind });

      if (pageParam !== null) params.set('cursor', pageParam);

      const page = await api.request<{
        items: ShelfHistoryItem[];
        nextCursor: string | null;
      }>({ path: `/movement/shelf-history?${params}` });

      if (!Array.isArray(page?.items))
        throw new Error('선반 내역을 읽지 못했어요');

      return page;
    },
  });
}
