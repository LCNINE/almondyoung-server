import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import type {
  ExpectedArrivalsResult,
  PutawayPendingResult,
  TodayPutaway,
} from './types';

/**
 * GET /inventory/expected-arrivals?warehouseId=…
 *
 * 예정 단건 조회 API 는 없다. 예정 상세 화면도 이 쿼리를 그대로 재사용해
 * documentId 로 골라 쓴다 — 목록과 상세가 한 캐시를 공유하므로 입고 후 무효화
 * 한 번이 양쪽에 반영된다.
 */
export function useExpectedArrivals(warehouseId: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['expected-arrivals', warehouseId],
    enabled: warehouseId !== null,
    queryFn: () => {
      const qs = new URLSearchParams({
        warehouseId: warehouseId ?? '',
        include: 'inbound_shipment',
      });
      return api.request<ExpectedArrivalsResult>({
        path: `/inventory/expected-arrivals?${qs.toString()}`,
      });
    },
  });
}

/** 큐 기간 필터. 'all' 은 days 파라미터를 아예 안 보낸다. */
export type PutawayDays = 1 | 7 | 'all';

/**
 * GET /inbound/putaway/pending
 *
 * days 는 달력일이 아니라 rolling(now − N×24h)이다 — 야간 조가 자정을 넘겨도
 * 방금 입고한 물건이 큐에서 사라지지 않게.
 */
export function usePutawayPending(
  warehouseId: string | null,
  days: PutawayDays,
  skuIds?: string[],
  originLocationId?: string
) {
  const api = useApiClient();
  const skuFilter = skuIds ? [...new Set(skuIds)].sort().join(',') : undefined;
  const query = useInfiniteQuery({
    queryKey: [
      'putaway-pending',
      warehouseId,
      days,
      skuFilter,
      originLocationId,
    ],
    enabled: warehouseId !== null && skuFilter !== '',
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: PutawayPendingResult) =>
      page.nextCursor ?? undefined,
    refetchOnMount: 'always',
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams({ warehouseId: warehouseId ?? '' });
      if (days !== 'all') qs.set('days', String(days));
      if (skuFilter) qs.set('skuIds', skuFilter);
      if (originLocationId) qs.set('originLocationId', originLocationId);
      if (pageParam) qs.set('cursor', pageParam);
      const requestedAt = Date.now();
      const result = await api.request<PutawayPendingResult>({
        path: `/inbound/putaway/pending?${qs.toString()}`,
      });
      if (!Array.isArray(result?.items))
        throw new Error('적치 대기 목록을 읽지 못했어요.');

      // Old servers ignore the SKU filter. Never open an unrelated receipt or
      // infer absence from their unfiltered, capped response during rollout.
      if (
        (skuFilter || originLocationId) &&
        (result.nextCursor === undefined ||
          result.items.some(
            (item) =>
              (skuIds && !skuIds.includes(item.skuId)) ||
              (originLocationId && item.originLocationId !== originLocationId)
          ))
      ) {
        throw new Error(
          '상품별 적치 조회를 사용할 수 없어요. 관리자에게 앱과 서버 업데이트를 확인해 주세요.'
        );
      }
      return { ...result, requestedAt, respondedAt: Date.now() };
    },
  });
  const pages = query.data?.pages;
  const items = pages
    ? [
        ...new Map(
          pages
            .flatMap((page) =>
              (Array.isArray(page.items) ? page.items : []).map((item) => ({
                ...item,
                requestedAt: page.requestedAt,
                respondedAt: page.respondedAt,
              }))
            )
            .map((item) => [item.lineId, item])
        ).values(),
      ]
    : [];
  const last = pages?.[pages.length - 1];
  return {
    ...query,
    data: last
      ? {
          ...last,
          total: items.length,
          items,
          requestedAt: Math.min(
            ...(pages ?? []).map((page) => page.requestedAt)
          ),
          respondedAt: Math.max(
            ...(pages ?? []).map((page) => page.respondedAt)
          ),
        }
      : undefined,
  };
}

/** GET /inbound/putaway/today — 오늘(KST) 이 창고에서 한 적치, 최신 먼저 */
export function useTodayPutaways(warehouseId: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['putaway-today', warehouseId],
    enabled: warehouseId !== null,
    queryFn: async () => {
      const qs = new URLSearchParams({ warehouseId: warehouseId ?? '' });
      const result = await api.request<{ items: TodayPutaway[] }>({
        path: `/inbound/putaway/today?${qs.toString()}`,
      });

      return result.items;
    },
  });
}
