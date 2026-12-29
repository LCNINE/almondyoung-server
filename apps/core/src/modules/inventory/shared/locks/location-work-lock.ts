import { asc, inArray } from 'drizzle-orm';
import { DbTx, Location, wmsTables } from '../../schema/inventory.schema';

/**
 * `no key update` 는 다른 작업이 그 선반에 넣거나 자리를 정하지 못하게 막는다 — 선반이 비었는지 보고 옮길 때 쓴다.
 * Acquire only after all stock availability locks; hold until the caller commits.
 */
export async function lockWorkLocations(
  tx: DbTx,
  ids: string[],
  strength: 'share' | 'no key update' = 'share',
): Promise<Map<string, Location>> {
  const uniqueIds = [...new Set(ids)].sort();
  if (!uniqueIds.length) return new Map();
  const rows = await tx
    .select()
    .from(wmsTables.locations)
    .where(inArray(wmsTables.locations.id, uniqueIds))
    .orderBy(asc(wmsTables.locations.id))
    .for(strength);
  return new Map(rows.map((row) => [row.id, row]));
}
