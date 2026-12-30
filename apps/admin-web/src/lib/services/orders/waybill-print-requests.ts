'use client';

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import {
  waybillPrintRequestsClient,
  type WaybillPrintRequest,
} from '@/lib/api/domains/orders/waybill-print-requests.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

const KEY = 'waybill-print-requests';
const OPEN_REFRESH_MS = 30_000;

export function useLatestPrintRequests(
  shipmentIds: readonly string[],
  enabled: boolean
) {
  return useQuery({
    queryKey: [KEY, shipmentIds],
    queryFn: () => waybillPrintRequestsClient.latest(shipmentIds),
    enabled: enabled && shipmentIds.length > 0,
    staleTime: OPEN_REFRESH_MS,
    // 창고가 바꾸는 상태라 열린 요청이 있는 동안만 다시 읽는다
    refetchInterval: (query) =>
      query.state.data?.some((request) => request.outcome === null)
        ? OPEN_REFRESH_MS
        : false,
  });
}

function remember(queryClient: QueryClient, saved: WaybillPrintRequest) {
  queryClient.setQueriesData<WaybillPrintRequest[]>(
    {
      queryKey: [KEY],
      predicate: ({ queryKey: [, ids] }) =>
        Array.isArray(ids) && ids.includes(saved.shipmentId),
    },
    (rows) =>
      rows && [
        ...rows.filter((row) => row.shipmentId !== saved.shipmentId),
        saved,
      ]
  );
}

export const useRequestWaybillPrint = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      shipmentId,
      requestKey,
    }: {
      shipmentId: string;
      requestKey: string;
    }) => waybillPrintRequestsClient.request(shipmentId, requestKey),
    onSuccess: (saved) => remember(queryClient, saved),
    // 실패해도 요청이 남았을 수 있어 다시 읽는다. 서버는 상자의 지금 송장으로 판정하므로 보이는 송장도 함께 읽는다
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: [KEY] }),
        queryClient.invalidateQueries({
          queryKey: ['sales-orders', 'work-view'],
        }),
      ]),
  });
};
useRequestWaybillPrint.permission = [
  'cs.inquiry.write',
] as const satisfies PermissionRequirement;

export const useCancelWaybillPrint = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => waybillPrintRequestsClient.cancel(id),
    onSuccess: (saved) => remember(queryClient, saved),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [KEY] }),
  });
};
useCancelWaybillPrint.permission = [
  'cs.inquiry.write',
] as const satisfies PermissionRequirement;
