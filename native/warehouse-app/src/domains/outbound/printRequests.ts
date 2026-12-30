import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useApiClient } from '../../core/data/ApiClientProvider';
import type { ApiClient } from '../../core/data/httpClient';

/** core `WaybillPrintRequestDto` — CS 가 «같은 번호로 다시 뽑아 달라»고 남긴 요청 */
export interface PrintRequest {
  id: string;
  shipmentId: string;
  /** 상자의 지금 송장번호. null 이면 뽑을 송장이 없다 */
  trackingNo: string | null;
  requestedAt: string;
  /** 창고에서 출력을 누른 횟수 */
  attempts: number;
  lastAttemptAt: string | null;
}

const REFRESH_MS = 30_000;
const KEY = 'waybill-print-requests';

export function usePrintRequests(warehouseId: string | null) {
  const api = useApiClient();
  return useQuery({
    queryKey: [KEY, warehouseId],
    enabled: warehouseId !== null,
    queryFn: async () => {
      const requests = await api.request<PrintRequest[]>({
        path: `/waybill-print-requests/open?${new URLSearchParams({ warehouseId: warehouseId ?? '' }).toString()}`,
      });
      // 목록이 아닌 응답이 출고 화면 전체를 멈추지 않게 조회 실패로 다룬다.
      if (!Array.isArray(requests))
        throw new TypeError('print requests response is not a list');
      return requests;
    },
    refetchInterval: REFRESH_MS,
    retry: false,
  });
}

export function refreshPrintRequests(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: [KEY] });
}

/** 프린터로 보내기 직전에 부른다. 그사이 다른 사람이 눌렀으면 409 라 같은 송장이 두 장 나오지 않는다. */
export function startPrintRequest(
  api: ApiClient,
  request: PrintRequest
): Promise<PrintRequest> {
  return api.request<PrintRequest>({
    method: 'POST',
    path: `/waybill-print-requests/${request.id}/start`,
    body: { attempts: request.attempts },
  });
}

/** printed 는 사람이 종이를 본 뒤에만 보낸다. */
export function finishPrintRequest(
  api: ApiClient,
  request: PrintRequest,
  outcome: 'printed' | 'not_printed'
): Promise<PrintRequest> {
  return api.request<PrintRequest>({
    method: 'POST',
    path: `/waybill-print-requests/${request.id}/finish`,
    body: { attempts: request.attempts, outcome },
  });
}
