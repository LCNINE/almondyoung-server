'use client';

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  orderWorkViewClient,
  type OrderWork,
} from '@/lib/api/domains/orders/order-work-view.client';

const EMPTY: ReadonlyMap<string, OrderWork> = new Map();

/** 주문 목록이 함께 받은 상자 정보를 같은 키로 넣는다 — ids 순서까지 같아야 맞는다 */
export const workViewKey = (salesOrderIds: string[]) =>
  ['sales-orders', 'work-view', salesOrderIds] as const;

export function useOrderWorkView(
  salesOrderIds: string[],
  options: {
    /** 주문 목록(useSalesOrderRows)이 같은 키에 넣어 준다 — 넣어 둔 값이 있으면 따로 읽지 않는다 */
    seededByList?: boolean;
    enabled?: boolean;
  } = {}
) {
  const queryClient = useQueryClient();
  const key = workViewKey(salesOrderIds);
  // 비활성 쿼리는 무효화가 다시 읽지 않는다 — 목록이 다시 읽히며 새 값을 넣는다
  const seeded =
    options.seededByList === true &&
    queryClient.getQueryData(key) !== undefined;
  const query = useQuery({
    queryKey: key,
    queryFn: () => orderWorkViewClient.batch(salesOrderIds),
    enabled: salesOrderIds.length > 0 && !seeded && (options.enabled ?? true),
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
    refreshing: query.isFetching,
    refetch: query.refetch,
  };
}
