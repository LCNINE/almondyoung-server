'use client';

import { useQuery } from '@tanstack/react-query';
import { inventoryQueryKeys } from '@/lib/services/inventory/query-keys';
import { readSkusByName, toSkuQuery } from './find-skus';

export function useProductSkus(productName: string) {
  const name = toSkuQuery(productName);

  return useQuery({
    queryKey: [...inventoryQueryKeys.skusRoot, 'by-product-name', name],
    queryFn: () => readSkusByName(name),
    enabled: name !== '',
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
