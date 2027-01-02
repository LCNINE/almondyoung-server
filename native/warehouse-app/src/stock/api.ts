import { useRef } from 'react';
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { stockReasonText } from '@packages/domain-types/stock-event-reason';
import { useApiClient } from '../core/data/ApiClientProvider';
import { errorMessage } from '../core/data/errorMessage';
import {
  ApiError,
  ConflictError,
  type ApiClient,
} from '../core/data/httpClient';
import type { SkuDetail } from '../domains/inventory/types';
import type {
  StockDetailRow,
  StockEventsPage,
  StockEventsQuery,
  StockGroupsPage,
  StockGroupsQuery,
  StockSupplier,
  StockType,
  UnshippedOrder,
} from './types';

/** 화면에 그대로 보여 줄 문구를 담은 오류. */
export class StockError extends Error {}

export const SCANNED_INTO_QTY =
  '수량칸에 바코드가 찍혔어요. 수량을 다시 넣어 주세요';

export const scannedIntoQty = (v: string) => v.length >= 8;

/** 같은 요청을 다시 보내면 같은 키를 쓴다 — 응답만 끊겼으면 서버가 한 번만 반영한다. */
export function useRetryKeys() {
  const keys = useRef(new Map<string, string>());

  return {
    keyFor(body: unknown) {
      const k = JSON.stringify(body);
      const key = keys.current.get(k) ?? crypto.randomUUID();
      keys.current.set(k, key);

      return key;
    },
    done(body: unknown) {
      keys.current.delete(JSON.stringify(body));
    },
  };
}

export const stockErrorText = (err: unknown) =>
  err instanceof StockError ? err.message : errorMessage(err);

const REFUSED = [400, 409];

/** 서버가 우리말로 알려 준 거절 이유가 있으면 그대로, 없으면 공용 문구. */
export function refusalText(err: unknown, statuses = REFUSED): string {
  if (err instanceof ApiError && statuses.includes(err.status)) {
    const said = err.serverMessage ?? err.message;

    if (/[가-힣]/.test(said)) return said;
  }

  return stockErrorText(err);
}

export function stockGroupsPath(q: StockGroupsQuery): string {
  const params = new URLSearchParams({ warehouseId: q.warehouseId });
  const search = q.search?.trim();
  const search2 = q.search2?.trim();
  const optionSearch = q.optionSearch?.trim();
  const optionSearch2 = q.optionSearch2?.trim();

  if (search) params.set('search', search);
  if (search && q.searchBy && q.searchBy !== 'all')
    params.set('searchBy', q.searchBy);
  if (search2) params.set('search2', search2);
  if (search2 && q.searchBy2 && q.searchBy2 !== 'all')
    params.set('searchBy2', q.searchBy2);
  if (optionSearch) params.set('optionSearch', optionSearch);
  if (optionSearch2) params.set('optionSearch2', optionSearch2);
  if (q.queue.length) params.set('queue', q.queue.join(','));

  for (const [key, value] of Object.entries(q.ext ?? {})) {
    if (value) params.set(key, value);
  }

  if (q.sort) params.set('sort', q.sort);
  if (q.optionSort) params.set('optionSort', q.optionSort);
  params.set('page', String(q.page));
  params.set('limit', String(q.limit));

  return `/inventory/stocks/summary/by-group?${params}`;
}

export function eventReason(event: {
  reason?: string | null;
  memo?: string | null;
}): string | null {
  const reason = event.reason ?? null;
  const undone = reason?.replace(/^REVERSAL of [0-9a-f-]+:?\s*/i, '');

  if (undone !== undefined && undone !== reason) {
    return stockReasonText(undone) || '취소 기록';
  }

  if (!reason) return reason;

  const text = stockReasonText(reason);
  const isInbound = /_inbound|^inbound_shipment$/.test(reason);

  return isInbound && event.memo ? `${text} · ${event.memo}` : text;
}

const keyWarehouse = (key: readonly unknown[] | undefined) => {
  const query = key?.[1];

  return typeof query === 'object' && query !== null && 'warehouseId' in query
    ? query.warehouseId
    : null;
};

export function useStockGroups(q: StockGroupsQuery | null) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['stock-groups', q],
    queryFn: () => api.request<StockGroupsPage>({ path: stockGroupsPath(q!) }),
    enabled: q !== null,
    placeholderData: (previous, query) =>
      keyWarehouse(query?.queryKey) === q?.warehouseId ? previous : undefined,
  });
}

export function useStockSuppliers() {
  const api = useApiClient();

  return useQuery({
    queryKey: ['stock-suppliers'],
    queryFn: () =>
      api.request<{ data?: StockSupplier[] }>({
        path: '/inventory/stocks/summary/suppliers',
      }),
    select: (res) => res.data ?? [],
  });
}

export function pickAdjustLocation(
  details: StockDetailRow[],
  systemDefaultId: string | undefined
): { locationId: string } | { error: string } {
  const onHand = [
    ...new Set(
      details
        .filter((row) => row.stockState === 'ON_HAND' && row.quantity !== 0)
        .map((row) => row.locationId)
    ),
  ];

  if (onHand.length === 1) return { locationId: onHand[0] };
  if (onHand.length > 1)
    return { error: '위치가 여러 곳이라 여기서 바꿀 수 없어요' };
  if (systemDefaultId) return { locationId: systemDefaultId };

  return { error: '재고를 넣을 위치가 없어요. 관리자에게 문의해 주세요' };
}

const OVERRIDE_LIMIT = 500;

interface OverrideRow {
  skuId: string;
  mode: 'auto' | 'excluded';
  excludedUntil: string | null;
  alpha: number | null;
  memo: string | null;
}

/** PUT 이 행 전체를 덮어쓰므로 지금 값을 읽어 안전재고만 바꿔 보낸다. */
export function useSetSafetyStock() {
  const api = useApiClient();
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      skuId: string;
      skuCode: string;
      safetyStock: number;
    }) => {
      const list = await api.request<{ items: OverrideRow[] }>({
        path: `/replenishment/rules/skus?${new URLSearchParams({ q: input.skuCode, limit: String(OVERRIDE_LIMIT) })}`,
      });
      const now = list.items.find((row) => row.skuId === input.skuId);

      if (!now && list.items.length >= OVERRIDE_LIMIT)
        throw new StockError(
          '안정재고 설정을 찾지 못했어요. 관리자에게 문의해 주세요'
        );

      return api.request({
        method: 'PUT',
        path: `/replenishment/rules/skus/${encodeURIComponent(input.skuId)}`,
        body: {
          mode: now?.mode ?? 'auto',
          excludedUntil: now?.excludedUntil ?? null,
          alpha: now?.alpha ?? null,
          memo: now?.memo ?? null,
          safetyStock: input.safetyStock,
        },
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stock-groups'] }),
  });
}

export function useUnshippedOrders(skuId: string, warehouseId: string) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['stock-unshipped', skuId, warehouseId],
    queryFn: () =>
      api.request<{ items: UnshippedOrder[] }>({
        path: `/inventory/stocks/sku/${encodeURIComponent(skuId)}/warehouse/${encodeURIComponent(warehouseId)}/unshipped-orders`,
      }),
  });
}

export function useUpdateSku() {
  const api = useApiClient();

  return useMutation({
    mutationFn: (input: {
      skuId: string;
      body: { name?: string; stockType?: StockType };
    }) =>
      api.request({
        method: 'PUT',
        path: `/inventory/skus/${encodeURIComponent(input.skuId)}`,
        body: input.body,
      }),
  });
}

export function useFreshSkuDetail(skuId: string) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['sku-detail', skuId],
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: () =>
      api.request<SkuDetail>({
        path: `/inventory/skus/${encodeURIComponent(skuId)}`,
      }),
  });
}

export function useSkuChanged() {
  const qc = useQueryClient();

  return (skuId: string) => {
    void qc.invalidateQueries({ queryKey: ['stock-groups'] });

    return qc.invalidateQueries({ queryKey: ['sku-detail', skuId] });
  };
}

export function useAddBarcode() {
  const api = useApiClient();
  const changed = useSkuChanged();

  return useMutation({
    mutationFn: async (input: { skuId: string; barcode: string }) => {
      await api.request({
        method: 'POST',
        path: `/inventory/skus/${encodeURIComponent(input.skuId)}/barcodes`,
        body: { barcode: input.barcode },
      });
      await changed(input.skuId);
    },
  });
}

export function useRemoveBarcode() {
  const api = useApiClient();
  const changed = useSkuChanged();

  return useMutation({
    mutationFn: async (input: { skuId: string; barcodeId: string }) => {
      await api.request({
        method: 'DELETE',
        path: `/inventory/skus/${encodeURIComponent(input.skuId)}/barcodes/${encodeURIComponent(input.barcodeId)}`,
      });
      await changed(input.skuId);
    },
  });
}

export const barcodeErrorText = (err: unknown) =>
  err instanceof ConflictError ? '이미 등록된 바코드예요' : stockErrorText(err);

export function useSetRestockDate() {
  const api = useApiClient();

  return useMutation({
    mutationFn: (input: {
      variantId: string;
      restockDate: string | null;
      restockApproximate: boolean;
    }) =>
      api.request({
        method: 'PUT',
        path: `/matchings/variants/${encodeURIComponent(input.variantId)}/stock-policy`,
        body: {
          restockDate: input.restockDate,
          restockApproximate: input.restockApproximate,
        },
      }),
  });
}

export function useDeleteSku() {
  const api = useApiClient();

  return useMutation({
    mutationFn: (skuId: string) =>
      api.request({
        method: 'DELETE',
        path: `/inventory/skus/${encodeURIComponent(skuId)}`,
      }),
  });
}

export function useDeleteSkuGroup() {
  const api = useApiClient();

  return useMutation({
    mutationFn: (groupId: string) =>
      api.request({
        method: 'DELETE',
        path: `/inventory/sku-groups/${encodeURIComponent(groupId)}?requireEmpty=true`,
      }),
  });
}

const DELETE_REASONS: Array<[string, string]> = [
  ['active stock', '재고가 남아 있어요'],
  ['product matching', '쇼핑몰 상품에 연결돼 있어요'],
  ['reservation', '주문 예약이 있어요'],
];

export function deleteReason(err: unknown): string {
  if (err instanceof ConflictError && err.code === 'SKU_GROUP_NOT_EMPTY') {
    return '옵션이 남아 있어 상품을 지우지 않았어요';
  }

  const message = err instanceof Error ? err.message : '';
  const hit = DELETE_REASONS.find(([key]) => message.includes(key));

  return hit ? hit[1] : stockErrorText(err);
}

export function useLoadGroupMembers() {
  const api = useApiClient();

  return async (groupId: string) => {
    const res = await api.request<{
      members: Array<{ id: string; name: string }>;
    }>({
      path: `/inventory/sku-groups/${encodeURIComponent(groupId)}/members`,
    });

    return res.members;
  };
}

export const STOCK_EVENTS_LIMIT = 20;

export function stockEventsPath(q: StockEventsQuery): string {
  const params = new URLSearchParams({
    warehouseId: q.warehouseId,
    from: q.from,
    to: q.to,
  });
  const search = q.search?.trim();

  if (q.type) {
    params.set('type', q.type);
  }

  if (search) {
    params.set('search', search);
  }

  params.set('page', String(q.page));
  params.set('limit', String(STOCK_EVENTS_LIMIT));

  return `/inventory/stocks/events?${params}`;
}

export function useStockEvents(q: StockEventsQuery | null) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['stock-events', q],
    queryFn: q
      ? () => api.request<StockEventsPage>({ path: stockEventsPath(q) })
      : skipToken,
    placeholderData: (previous, query) =>
      keyWarehouse(query?.queryKey) === q?.warehouseId ? previous : undefined,
  });
}

const stockEventPath = (eventId: string) =>
  `/inventory/stocks/events/${encodeURIComponent(eventId)}`;

async function isStockEventGone(api: ApiClient, eventId: string) {
  try {
    await api.request({ path: stockEventPath(eventId) });

    return false;
  } catch (err) {
    return (
      err instanceof ApiError && err.status === 404 && err.code === 'NOT_FOUND'
    );
  }
}

export function useCancelStockEvent() {
  const api = useApiClient();
  const unsure = useRef(new Set<string>());

  return useMutation({
    mutationFn: async ({
      eventId,
      lastEditId,
    }: {
      eventId: string;
      /** 고른 때의 수정 번호. 옛 서버의 줄에는 없다 */
      lastEditId?: string | null;
    }) => {
      try {
        await api.request({
          method: 'DELETE',
          path: `${stockEventPath(eventId)}/cancel`,
          body: { reason: '물류앱 입출고 목록에서 취소', lastEditId },
        });
      } catch (err) {
        const lost =
          !(err instanceof ApiError) || err.status === 408 || err.status >= 500;

        if (lost) unsure.current.add(eventId);

        // 멱등 키가 없어, 앞 요청이 이미 취소한 기록도 다시 보내면 거절된다.
        // 옛 서버에는 기록 하나를 읽는 주소가 없어 404 로 짐작하지 않는다.
        const maybeDone =
          lastEditId !== undefined &&
          (lost || (err.status === 409 && unsure.current.has(eventId)));

        if (!maybeDone || !(await isStockEventGone(api, eventId))) throw err;
      }

      unsure.current.delete(eventId);
    },
  });
}
