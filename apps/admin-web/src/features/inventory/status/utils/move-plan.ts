import type {
  MoveBatchLineDto,
  StockDetailDto,
} from '@/lib/types/dto/inventory';
import type { BatchNote } from './batch';

export type MoveSource = {
  locationId: string;
  locationCode: string;
  quantity: number;
};

export const NO_STOCK = '옮길 재고가 없어요';
export const ALREADY_THERE = '이미 그 위치에 있어요';
export const NO_QUANTITY = '옮길 수량을 넣지 않았어요';

export function sourcesOf(details: StockDetailDto[]): MoveSource[] {
  const byLocation = new Map<string, MoveSource>();

  for (const row of details) {
    if (row.stockState !== 'ON_HAND' || row.quantity <= 0) continue;

    const seen = byLocation.get(row.locationId);

    if (seen) {
      seen.quantity += row.quantity;
      continue;
    }

    byLocation.set(row.locationId, {
      locationId: row.locationId,
      locationCode: row.locationCode ?? row.locationName ?? '-',
      quantity: row.quantity,
    });
  }

  return [...byLocation.values()].sort((a, b) =>
    a.locationCode.localeCompare(b.locationCode)
  );
}

export function planMoves(
  items: Array<{
    name: string;
    skuId: string;
    sources: MoveSource[];
    picks?: Record<string, number>;
  }>,
  toLocationId: string
): { lines: MoveBatchLineDto[]; skipped: BatchNote[] } {
  const lines: MoveBatchLineDto[] = [];
  const skipped: BatchNote[] = [];

  for (const { name, skuId, sources, picks } of items) {
    if (sources.length === 0) {
      skipped.push({ name, reason: NO_STOCK });
      continue;
    }

    const away = sources.filter(
      ({ locationId }) => locationId !== toLocationId
    );

    if (away.length === 0) {
      skipped.push({ name, reason: ALREADY_THERE });
      continue;
    }

    const mine = away
      .map(({ locationId, quantity }) => ({
        skuId,
        fromLocationId: locationId,
        toLocationId,
        quantity: picks?.[locationId] ?? quantity,
      }))
      .filter((line) => line.quantity > 0);

    if (mine.length === 0) {
      skipped.push({ name, reason: NO_QUANTITY });
      continue;
    }

    lines.push(...mine);
  }

  return { lines, skipped };
}
