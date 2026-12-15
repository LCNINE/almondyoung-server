import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { holdersClient } from '@/lib/api/domains/inventory/holders.client';
import { isCustomError } from '@/lib/api/customError';
import {
  carrierTrackingClient,
  type ConfirmCarrierTrackingRequest,
  type ConsignmentWaybillQuery,
  type RecordConsignmentHandoverRequest,
  type RecordConsignmentRevocationRequest,
} from '@/lib/api/domains/orders/carrier-tracking.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';
import { inventoryQueryKeys } from '../inventory/query-keys';
import { orderQueryKeys } from './query-keys';

// 출고 키 아래에 둔다 — 되돌리기처럼 상자를 바꾸는 명령이 이 목록도 다시 읽게 한다
const keys = {
  all: [...orderQueryKeys.fulfillments, 'carrier-tracking'] as const,
  summary: () => [...keys.all, 'summary'] as const,
  attention: () => [...keys.all, 'attention'] as const,
  shipment: (shipmentId: string) =>
    [...keys.all, 'shipment', shipmentId] as const,
  consignment: (query: ConsignmentWaybillQuery) =>
    [...keys.all, 'consignment', query] as const,
};

const CONSIGNMENT_HOLDERS = { isOurAsset: false, limit: 100 } as const;

// 입력·권한·없는 화주는 다시 불러도 같은 답이라 되풀이하지 않는다
const retryUnlessClientError = (failureCount: number, error: unknown) =>
  !(
    isCustomError(error) &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) && failureCount < 2;

/** 위탁(우리 재고가 아닌) 화주 — 화주 목록 권한이 없으면 부르지 않는다 */
export function useConsignmentHolders(enabled: boolean) {
  return useQuery({
    queryKey: inventoryQueryKeys.holders(CONSIGNMENT_HOLDERS),
    queryFn: () => holdersClient.list(CONSIGNMENT_HOLDERS),
    enabled,
    staleTime: 5 * 60_000,
    retry: retryUnlessClientError,
  });
}

/**
 * 조회를 누르기 전(query 가 null)에는 부르지 않는다.
 * 공통 클라이언트가 GET 을 이미 다시 부르므로 여기서 또 되풀이하지 않는다 — 긴 기간 조회가 장애 때 곱절로 쌓인다.
 */
export function useConsignmentWaybills(query: ConsignmentWaybillQuery | null) {
  return useQuery({
    queryKey: query ? keys.consignment(query) : [...keys.all, 'consignment'],
    queryFn: () =>
      query
        ? carrierTrackingClient.holderWaybills(query)
        : Promise.reject(new Error('조회 조건이 없어요.')),
    enabled: query !== null,
    retry: false,
  });
}

export function useCarrierTrackingSummary(enabled: boolean) {
  return useQuery({
    queryKey: keys.summary(),
    meta: { menuCount: true },
    queryFn: carrierTrackingClient.summary,
    enabled,
    refetchInterval: 5 * 60_000,
  });
}

export function useCarrierTrackingAttention(enabled = true) {
  return useQuery({
    queryKey: keys.attention(),
    queryFn: carrierTrackingClient.attention,
    enabled,
    refetchInterval: 60_000,
  });
}

export function useShipmentCarrierTracking(
  shipmentId: string,
  enabled: boolean
) {
  return useQuery({
    queryKey: keys.shipment(shipmentId),
    queryFn: () => carrierTrackingClient.shipment(shipmentId),
    enabled,
  });
}

export const useRecheckCarrierTracking = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dispatchAttemptId: string) =>
      carrierTrackingClient.recheck(dispatchAttemptId),
    // 새 스캔이 들어오면 상자 상태도 바뀐다
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: orderQueryKeys.fulfillments }),
  });
};
useRecheckCarrierTracking.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

export const useConfirmCarrierTracking = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      dispatchAttemptId,
      data,
      idempotencyKey,
    }: {
      dispatchAttemptId: string;
      data: ConfirmCarrierTrackingRequest;
      idempotencyKey: string;
    }) =>
      carrierTrackingClient.confirm(dispatchAttemptId, data, idempotencyKey),
    // 거절(다른 사람이 먼저 기록·그 사이 풀림)이어도 지금 상태가 답이라 다시 읽는다
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  });
};
useConfirmCarrierTracking.permission = [
  'fulfillment.warehouse.operate',
] as const satisfies PermissionRequirement;

/**
 * 위탁 업체에 번호를 알렸음을 남긴다. 응답을 못 받았으면 같은 키·같은 내용으로 다시 보낸다 —
 * 서버가 처음 결과를 돌려주므로 한 번만 남는다.
 */
export const useRecordConsignmentHandover = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      request,
      idempotencyKey,
    }: {
      request: RecordConsignmentHandoverRequest;
      idempotencyKey: string;
    }) => carrierTrackingClient.recordHandover(request, idempotencyKey),
    // 거절(번호가 그새 바뀜)이어도 지금 상태가 답이라 다시 읽는다
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  });
};
useRecordConsignmentHandover.permission = [
  'fulfillment.consignment.notify',
] as const satisfies PermissionRequirement;

/** 알렸던 번호가 지금은 무효라고 업체에 알렸음을 남긴다. 택배사 접수 취소와는 다른 일이다 */
export const useRecordConsignmentRevocation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      request,
      idempotencyKey,
    }: {
      request: RecordConsignmentRevocationRequest;
      idempotencyKey: string;
    }) => carrierTrackingClient.recordRevocation(request, idempotencyKey),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.all }),
  });
};
useRecordConsignmentRevocation.permission = [
  'fulfillment.consignment.notify',
] as const satisfies PermissionRequirement;
