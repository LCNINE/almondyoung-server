'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { customerReturnApi } from '@/lib/api/domains/customer-returns';
import { parseServerError } from '@/lib/api/server-error';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';
import type {
  CloseCustomerReturnMissingBody,
  RecordCustomerReturnArrivalBody,
  RecordCustomerReturnInspectionBody,
  RequestCustomerReturnPrepayBody,
  RequestOrderReturnBody,
  RestartCustomerReturnBody,
  SettleHeldCustomerReturnBody,
} from '@/lib/types/dto/customer-returns';
import { customerReturnQueryKeys } from './query-keys';

function useInvalidateAll() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: customerReturnQueryKeys.all });
}

/** Medusa — 접수. core 목록엔 폴링(≤ 5분) 뒤에 나타난다 */
export const useRequestCustomerReturn = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({
      orderId,
      body,
    }: {
      orderId: string;
      body: RequestOrderReturnBody;
    }) => customerReturnApi.request(orderId, body),
    onSuccess: invalidate,
  });
};
useRequestCustomerReturn.permission = [
  'order.claim.write',
] as const satisfies PermissionRequirement;

/** Medusa — 도착 전 취소 */
export const useCancelCustomerReturn = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({
      orderId,
      returnId,
    }: {
      orderId: string;
      returnId: string;
    }) => customerReturnApi.cancel(orderId, returnId),
    onSuccess: invalidate,
  });
};
useCancelCustomerReturn.permission = [
  'order.claim.write',
] as const satisfies PermissionRequirement;

export const useCloseCustomerReturnMissing = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: CloseCustomerReturnMissingBody;
    }) => customerReturnApi.closeMissing(id, body),
    onSuccess: invalidate,
  });
};
useCloseCustomerReturnMissing.permission = [
  'order.claim.write',
] as const satisfies PermissionRequirement;

/** 도착 바로 뒤에 검수를 보낸다. 목록을 다시 읽는 동안 기다리지 않는다 */
function useReceivingInvalidation() {
  const invalidate = useInvalidateAll();

  return {
    onSuccess: () => {
      void invalidate();
    },
    onError: (error: unknown) => {
      const status = parseServerError(error).status;

      if (status !== null && status >= 400 && status < 500) {
        void invalidate();
      }
    },
  };
}

export const useRecordCustomerReturnArrival = () =>
  useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: RecordCustomerReturnArrivalBody;
    }) => customerReturnApi.recordArrival(id, body),
    ...useReceivingInvalidation(),
  });
useRecordCustomerReturnArrival.permission = [
  'inventory.stock.operate',
] as const satisfies PermissionRequirement;

export const useRecordCustomerReturnInspection = () =>
  useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: RecordCustomerReturnInspectionBody;
    }) => customerReturnApi.recordInspection(id, body),
    ...useReceivingInvalidation(),
  });
useRecordCustomerReturnInspection.permission = [
  'inventory.stock.operate',
] as const satisfies PermissionRequirement;

export const useAssignCustomerReturnDestination = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({ id, warehouseId }: { id: string; warehouseId: string }) =>
      customerReturnApi.assignDestination(id, warehouseId),
    onSuccess: invalidate,
    onError: (error) => {
      const status = parseServerError(error).status;
      if (status !== null && status >= 400 && status < 500) return invalidate();
    },
  });
};
useAssignCustomerReturnDestination.permission = [
  'order.claim.write',
] as const satisfies PermissionRequirement;

export const useSettleHeldCustomerReturn = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: SettleHeldCustomerReturnBody;
    }) => customerReturnApi.settleHeld(id, body),
    onSuccess: invalidate,
  });
};
useSettleHeldCustomerReturn.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

export const useRequestCustomerReturnPrepay = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: RequestCustomerReturnPrepayBody;
    }) => customerReturnApi.requestPrepay(id, body),
    onSuccess: invalidate,
  });
};
useRequestCustomerReturnPrepay.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

export const useRestartCustomerReturn = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: (v: {
      id: string;
      target: 'settlement' | 'prepayment';
      kind: 'retry' | 'manual';
      body?: RestartCustomerReturnBody;
    }) => customerReturnApi.restart(v.id, v.target, v.kind, v.body),
    onSuccess: invalidate,
  });
};
useRestartCustomerReturn.permission = [
  'payment.refund.execute',
] as const satisfies PermissionRequirement;

export const useRetryCustomerReturnPickup = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({ id }: { id: string }) => customerReturnApi.retryPickup(id),
    onSuccess: invalidate,
  });
};
useRetryCustomerReturnPickup.permission = [
  'order.claim.write',
] as const satisfies PermissionRequirement;

/** core — 교환품 보내기(교환 상자 열기·보류면 정산 열기). 돈은 움직이지 않는다 */
export const useReleaseCustomerExchange = () => {
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: ({ id }: { id: string }) =>
      customerReturnApi.releaseExchange(id),
    onSuccess: invalidate,
  });
};
useReleaseCustomerExchange.permission = [
  'order.claim.write',
] as const satisfies PermissionRequirement;
