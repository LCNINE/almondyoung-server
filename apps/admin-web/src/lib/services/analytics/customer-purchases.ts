'use client';

import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import {
  customerPurchasesApi,
  type CustomerPurchaseFilter,
  type CustomerPurchaseListQuery,
  type CustomerPurchaseRow,
} from '@/lib/api/domains/analytics/customer-purchases';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

const KEY = ['analytics', 'customer-purchases'] as const;

export const customerPurchaseQueryKeys = {
  list: (query: CustomerPurchaseListQuery) => [...KEY, 'list', query] as const,
  detail: (userId: string) => [...KEY, 'detail', userId] as const,
  summary: () => [...KEY, 'summary'] as const,
};

export function useCustomerPurchases(query: CustomerPurchaseListQuery) {
  return useQuery({
    queryKey: customerPurchaseQueryKeys.list(query),
    queryFn: () => customerPurchasesApi.list(query),
    placeholderData: keepPreviousData,
  });
}

export function useCustomerPurchaseDetail(userId: string, enabled: boolean) {
  return useQuery({
    queryKey: customerPurchaseQueryKeys.detail(userId),
    queryFn: () => customerPurchasesApi.detail(userId),
    enabled: enabled && !!userId,
  });
}

export function useCustomerPurchaseSummary(enabled: boolean) {
  return useQuery({
    queryKey: customerPurchaseQueryKeys.summary(),
    queryFn: customerPurchasesApi.summary,
    enabled,
  });
}

export class MaskedCustomerExportError extends Error {}

/** 가린 값으로 파일을 만들지 않는다 — 접속기록을 못 남겼거나 원문을 볼 권한이 없으면 오류로 끝낸다. */
export const useExportCustomerPurchases = () =>
  useMutation({
    mutationFn: async ({ filter, reason }: { filter: CustomerPurchaseFilter; reason: string }): Promise<CustomerPurchaseRow[]> => {
      const { rows, pii } = await customerPurchasesApi.exportRows(filter, reason);
      if (pii) {
        throw new MaskedCustomerExportError(
          pii.reason === 'record-failed' || pii.reason === 'unavailable'
            ? '개인정보 접속기록을 남기지 못해 파일을 만들지 않았습니다. 잠시 뒤 다시 받아 주세요.'
            : '고객 정보를 볼 권한이 없어 파일을 만들지 않았습니다.',
        );
      }
      return rows;
    },
  });
useExportCustomerPurchases.permission = [
  'customer.profile.export',
] as const satisfies PermissionRequirement;
