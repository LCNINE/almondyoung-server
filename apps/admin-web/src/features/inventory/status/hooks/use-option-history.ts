import { useQuery } from '@tanstack/react-query';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import { onHandRows, sumQuantity } from '../utils/stock-write';

async function readOnHand(
  skuId: string,
  warehouseId: string
): Promise<number | null> {
  try {
    const { details } = await stocksClient.getSkuWarehouseStock(
      skuId,
      warehouseId
    );

    return sumQuantity(onHandRows(details));
  } catch {
    return null;
  }
}

export function useOptionHistory(skuId: string, warehouseId: string) {
  return useQuery({
    queryKey: [
      ...inventoryQueryKeys.stocks,
      'option-history',
      skuId,
      warehouseId,
    ],
    refetchOnMount: 'always',
    networkMode: 'always',
    queryFn: async () => {
      const before = await readOnHand(skuId, warehouseId);
      const events = await stocksClient.getStockHistory({ skuId, warehouseId });
      const after =
        before === null ? null : await readOnHand(skuId, warehouseId);

      return { events, onHand: before === after ? after : null };
    },
  });
}
