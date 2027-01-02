import { useMutation, useQuery } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import type { ApiClient } from '../../core/data/httpClient';
import type { OutboundBatchSummary, ShipmentByWaybill } from './types';

/** GET /shipments/by-waybill — 조회 전용이라 몇 번을 불러도 서버가 바뀌지 않는다(#986 스펙 §10.5). */
export function fetchShipmentByWaybill(
  api: ApiClient,
  trackingNo: string,
  warehouseId: string | null
): Promise<ShipmentByWaybill> {
  const qs = new URLSearchParams({ trackingNo });
  if (warehouseId) qs.set('warehouseId', warehouseId);
  return api.request<ShipmentByWaybill>({
    path: `/shipments/by-waybill?${qs.toString()}`,
  });
}

/**
 * GET /shipments/by-waybill?trackingNo=…
 *
 * 스캔 시점에 딱 한 번 부르고 결과로 화면을 이동한다 — 캐시로 붙잡을 이유가
 * 없어서 useQuery 가 아니라 useMutation 이다.
 */
export function useShipmentByWaybill(warehouseId?: string | null) {
  const api = useApiClient();
  return useMutation({
    mutationFn: (trackingNo: string) =>
      fetchShipmentByWaybill(api, trackingNo, warehouseId ?? null),
  });
}

/**
 * GET /outbound-batches/v2?warehouseId=&status=
 *
 * status 는 서버가 단일 값만 받는다(`listBatches` 가 파생 상태로 후필터). 여러
 * 상태를 보려면 상태별로 훅을 여러 번 쓴다.
 */
export function useOutboundBatches(
  warehouseId: string | null,
  status: 'created' | 'picking',
  refetchInterval = 10_000
) {
  const api = useApiClient();
  return useQuery({
    queryKey: ['outbound-batches', warehouseId, status],
    enabled: warehouseId !== null,
    // 어드민에서 넣은 배치·상자가 새로고침 없이 뜨게 — 창고 PC 는 앱을 띄워 둔 채로 쓴다.
    // 같은 키를 여러 화면이 보면 가장 짧은 간격으로 받는다
    refetchInterval,
    queryFn: () => {
      const qs = new URLSearchParams({
        warehouseId: warehouseId ?? '',
        status,
      });
      return api.request<OutboundBatchSummary[]>({
        path: `/outbound-batches/v2?${qs.toString()}`,
      });
    },
  });
}

export function useBatchesCreatedSince(
  warehouseId: string | null,
  createdFrom: string,
  refetchInterval = 30_000
) {
  const api = useApiClient();

  return useQuery({
    queryKey: ['outbound-batches', warehouseId, 'since', createdFrom],
    enabled: warehouseId !== null,
    refetchInterval,
    queryFn: () => {
      const qs = new URLSearchParams({
        warehouseId: warehouseId ?? '',
        createdFrom,
      });

      return api.request<OutboundBatchSummary[]>({
        path: `/outbound-batches/v2?${qs.toString()}`,
      });
    },
  });
}
