'use client';

import {
  keepPreviousData,
  queryOptions,
  useQueries,
  useQuery,
} from '@tanstack/react-query';
import { customerReturnApi } from '@/lib/api/domains/customer-returns';
import type { CustomerReturnListQuery } from '@/lib/types/dto/customer-returns';
import { customerReturnQueryKeys } from './query-keys';

export const useCustomerReturns = (
  query: CustomerReturnListQuery,
  options: { enabled?: boolean } = {}
) =>
  useQuery({
    enabled: options.enabled ?? true,
    queryKey: customerReturnQueryKeys.list(query),
    queryFn: () => customerReturnApi.list(query),
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
  });

export const customerReturnDetailOptions = (id: string) =>
  queryOptions({
    queryKey: customerReturnQueryKeys.detail(id),
    queryFn: () => customerReturnApi.get(id),
  });

export const useCustomerReturn = (id: string | null) =>
  useQuery({ ...customerReturnDetailOptions(id ?? ''), enabled: !!id });

/** 여러 반품을 한 창에서 받으므로 반품마다 한 번씩, 넘긴 순서대로 돌려준다 */
export const useCustomerReturnReceivingWarehouses = (ids: readonly string[]) =>
  useQueries({
    queries: ids.map((id) => ({
      queryKey: customerReturnQueryKeys.receivingWarehouses(id),
      queryFn: () => customerReturnApi.receivingWarehouses(id),
      staleTime: 0,
    })),
  });

export const useCustomerReturnDestinationWarehouses = () =>
  useQuery({
    queryKey: customerReturnQueryKeys.destinationWarehouses,
    queryFn: customerReturnApi.destinationWarehouses,
    staleTime: 5 * 60 * 1000,
  });

/** 선환불 기본값·보류 차감 여지 — 금액 판단이라 열 때마다 새로 읽는다 */
export const useReturnSettlementPreview = (
  orderId: string,
  returnId: string,
  options: { enabled: boolean }
) =>
  useQuery({
    enabled: options.enabled && !!orderId && !!returnId,
    queryKey: customerReturnQueryKeys.preview(orderId, returnId),
    queryFn: () => customerReturnApi.settlementPreview(orderId, returnId),
    staleTime: 0,
    gcTime: 0,
  });

export const useOrderReturnable = (orderId: string | null) =>
  useQuery({
    enabled: !!orderId,
    queryKey: customerReturnQueryKeys.returnable(orderId ?? ''),
    queryFn: () => customerReturnApi.returnable(orderId as string),
    staleTime: 0,
  });
