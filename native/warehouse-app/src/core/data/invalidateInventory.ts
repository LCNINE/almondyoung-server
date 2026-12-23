import type { QueryClient } from '@tanstack/react-query';

const STOCK_LISTS = ['stock-groups', 'sku-detail'];

/** 무효로 해도 이어 쓰이는 요청, 곧 자료가 없거나 떠난 화면의 요청을 끊고 다시 읽게 한다. */
export function rereadFresh(client: QueryClient, key: string) {
  void client.cancelQueries({
    queryKey: [key],
    predicate: (q) => q.state.data === undefined || !q.isActive(),
  });

  return client.invalidateQueries({ queryKey: [key] });
}

/** A confirmed write stays confirmed even when refreshing a read model fails. */
export function invalidateInventory(client: QueryClient) {
  const roots = [
    'location-contents',
    'warehouse-shelves',
    'location-history',
    'sku-warehouse-stock',
    'sku-stock-summary',
    'sku-stock-history',
    'expected-arrivals',
    'inbound-receipts',
    'putaway-pending',
    'outbound-batches',
    'stocktaking-session',
    'stocktaking-variances',
    'stocktaking-sessions',
    'stock-events',
  ];
  void Promise.allSettled([
    ...STOCK_LISTS.map((key) => rereadFresh(client, key)),
    ...roots.map((key) => client.invalidateQueries({ queryKey: [key] })),
  ]);
}
