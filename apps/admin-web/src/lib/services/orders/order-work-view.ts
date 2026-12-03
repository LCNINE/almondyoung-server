'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  orderWorkViewClient,
  type OrderWork,
} from '@/lib/api/domains/orders/order-work-view.client';

const EMPTY: ReadonlyMap<string, OrderWork> = new Map();

/** 주문 목록이 함께 받은 상자 정보를 같은 키로 넣는다 — ids 순서까지 같아야 맞는다 */
export const workViewKey = (salesOrderIds: string[]) =>
  ['sales-orders', 'work-view', salesOrderIds] as const;

export function useOrderWorkView(salesOrderIds: string[]) {
  const query = useQuery({
    queryKey: workViewKey(salesOrderIds),
    queryFn: () => orderWorkViewClient.batch(salesOrderIds),
    enabled: salesOrderIds.length > 0,
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
    select: (orders) =>
      new Map(orders.map((order) => [order.salesOrderId, order])),
  });

  return {
    works: query.data ?? EMPTY,
    // 앞 페이지 값을 잠시 보여 주는 동안은 그 값으로 명령을 보내지 않는다
    ready: query.isSuccess && !query.isPlaceholderData,
    failed: query.isError,
    refetch: query.refetch,
  };
}
