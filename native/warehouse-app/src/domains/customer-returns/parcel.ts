import type { ReturnView } from './types';

export type ParcelCounts = ReadonlyMap<string, number>;

export function arrivalItems(
  counts: ParcelCounts
): Array<{ customerReturnItemId: string; quantity: number }> {
  return [...counts]
    .filter(([, q]) => q > 0)
    .map(([customerReturnItemId, quantity]) => ({
      customerReturnItemId,
      quantity,
    }));
}

export function hasPriorArrival(view: ReturnView): boolean {
  return view.lines.flatMap((l) => l.items).some((i) => i.arrivedQty > 0);
}
