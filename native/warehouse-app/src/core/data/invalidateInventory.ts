import type { QueryClient } from '@tanstack/react-query';
/** A confirmed write stays confirmed even when refreshing a read model fails. */
export function invalidateInventory(client: QueryClient) {
  const roots = [
    'stock-groups',
    'sku-detail',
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
  void Promise.allSettled(
    roots.map((key) => client.invalidateQueries({ queryKey: [key] }))
  );
}
