'use client';

import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  manualOrderVendorCategoriesClient,
  manualOrderVendorsClient,
  orderInputsClient,
  type ManualOrderColumnMapping,
  type ManualOrderVendorInput,
  type ProductSource,
} from '@/lib/api/domains/orders/order-inputs.client';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

const VENDORS = ['manual-order-vendors'] as const;
const CATEGORIES = ['manual-order-vendor-categories'] as const;
const INPUTS = ['order-inputs'] as const;

export const useManualOrderVendors = () =>
  useQuery({
    queryKey: VENDORS,
    queryFn: manualOrderVendorsClient.list,
    staleTime: 60 * 1000,
  });

export const useManualOrderVendorCategories = () =>
  useQuery({
    queryKey: CATEGORIES,
    queryFn: manualOrderVendorCategoriesClient.list,
    staleTime: 60 * 1000,
  });

export const useSaveManualOrderVendorCategory = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, name }: { id: string | null; name: string }) =>
      id
        ? manualOrderVendorCategoriesClient.rename(id, name)
        : manualOrderVendorCategoriesClient.create(name),
    onSettled: () => queryClient.invalidateQueries({ queryKey: CATEGORIES }),
  });
};
useSaveManualOrderVendorCategory.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

export const useRemoveManualOrderVendorCategory = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: manualOrderVendorCategoriesClient.remove,
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: CATEGORIES }),
        queryClient.invalidateQueries({ queryKey: VENDORS }),
      ]),
  });
};
useRemoveManualOrderVendorCategory.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

export const useSaveManualOrderVendor = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (
      request:
        | { id: null; data: ManualOrderVendorInput }
        | { id: string; data: Partial<ManualOrderVendorInput> }
    ) =>
      request.id === null
        ? manualOrderVendorsClient.create(request.data)
        : manualOrderVendorsClient.update(request.id, request.data),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: VENDORS });
      void queryClient.invalidateQueries({ queryKey: CATEGORIES });
      void queryClient.invalidateQueries({ queryKey: INPUTS });
    },
  });
};
useSaveManualOrderVendor.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

export const useSaveOrderColumnMapping = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      data,
    }: {
      id: string;
      data: ManualOrderColumnMapping;
    }) => manualOrderVendorsClient.saveColumnMapping(id, data),
    onSettled: () => queryClient.invalidateQueries({ queryKey: VENDORS }),
  });
};
useSaveOrderColumnMapping.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

/** 저장된 상품 매칭. 파일이나 열 설정이 바뀌면 fileKey 가 바뀌어 새로 묻는다 */
export const useProductMatches = (
  vendorId: string,
  fileKey: string,
  sources: ProductSource[]
) =>
  useQuery({
    queryKey: [...VENDORS, vendorId, 'matches', fileKey] as const,
    queryFn: () => manualOrderVendorsClient.lookupMatches(vendorId, sources),
    enabled: vendorId !== '' && sources.length > 0,
    staleTime: Infinity,
    gcTime: 0,
  });

/** 이 판매처에 이미 저장된 주문번호 */
export const useExistingOrderNos = (
  vendorId: string,
  fileKey: string,
  orderNos: string[]
) =>
  useQuery({
    queryKey: [...VENDORS, vendorId, 'order-nos', fileKey] as const,
    queryFn: () => manualOrderVendorsClient.lookupOrderNos(vendorId, orderNos),
    enabled: vendorId !== '' && orderNos.length > 0,
    staleTime: Infinity,
    gcTime: 0,
  });

export const useSaveProductMatches = () =>
  useMutation({
    mutationFn: ({
      vendorId,
      items,
    }: {
      vendorId: string;
      items: (ProductSource & { variantId: string })[];
    }) => manualOrderVendorsClient.upsertMatches(vendorId, items),
  });
useSaveProductMatches.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

export const useCreateOrderInputBatch = () =>
  useMutation({ mutationFn: orderInputsClient.createBatch });
useCreateOrderInputBatch.permission = [
  'order.order.write',
] as const satisfies PermissionRequirement;

export const useOrderInputSummary = (date: string) =>
  useQuery({
    queryKey: [...INPUTS, 'summary', date] as const,
    queryFn: () => orderInputsClient.summary(date),
    refetchInterval: 60 * 1000,
  });

export const useOrderInputRounds = (date: string) =>
  useQuery({
    queryKey: [...INPUTS, 'rounds', date] as const,
    queryFn: () => orderInputsClient.rounds(date),
  });

export const useRefreshOrderInputs = () => {
  const queryClient = useQueryClient();

  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: INPUTS }),
    [queryClient]
  );
};
