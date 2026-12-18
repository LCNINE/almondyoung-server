import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../core/data/ApiClientProvider';
import { errorMessage } from '../core/data/errorMessage';
import type {
  StockDetailRow,
  StockGroupsPage,
  StockGroupsQuery,
  UnshippedOrder,
} from './types';

/** 화면에 그대로 보여 줄 문구를 담은 오류. */
export class StockError extends Error {}

export const stockErrorText = (err: unknown) =>
  err instanceof StockError ? err.message : errorMessage(err);

export function stockGroupsPath(q: StockGroupsQuery): string {
  const params = new URLSearchParams({ warehouseId: q.warehouseId });
  const search = q.search?.trim();

  if (search) params.set('search', search);
  if (q.queue.length) params.set('queue', q.queue.join(','));
  params.set('page', String(q.page));
  params.set('limit', String(q.limit));

  return `/inventory/stocks/summary/by-group?${params}`;
}

/** null 이면 아직 [검색]을 누르지 않은 것이라 부르지 않는다. */
export function useStockGroups(q: StockGroupsQuery | null) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['stock-groups', q],
    queryFn: () => api.request<StockGroupsPage>({ path: stockGroupsPath(q!) }),
    enabled: q !== null,
    placeholderData: (previous) => previous,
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
        throw new Error(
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
