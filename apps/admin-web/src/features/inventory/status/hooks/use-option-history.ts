import { useQuery } from '@tanstack/react-query';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import type { StockHistoryDto } from '@/lib/types/dto/inventory';
import { onHandRows, sumQuantity } from '../utils/stock-write';

const sameEvents = (a: StockHistoryDto[], b: StockHistoryDto[]) => {
  const ids = new Set(a.map((event) => event.id));

  return a.length === b.length && b.every((event) => ids.has(event.id));
};

async function readHistory(skuId: string, warehouseId: string) {
  const query = { skuId, warehouseId };
  const events = await stocksClient.getStockHistory(query);

  try {
    const { details } = await stocksClient.getSkuWarehouseStock(
      skuId,
      warehouseId
    );
    const latest = await stocksClient.getStockHistory(query);

    return {
      events: latest,
      onHand: sameEvents(events, latest)
        ? sumQuantity(onHandRows(details))
        : null,
    };
  } catch {
    return { events, onHand: null };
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
    queryFn: () => readHistory(skuId, warehouseId),
  });
}
