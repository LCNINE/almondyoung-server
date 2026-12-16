import { asc, desc, inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../schema/inventory.schema';

export async function readPrimaryBarcodes(tx: DbTx, skuIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(skuIds)];

  if (ids.length === 0) {
    return new Map();
  }

  const b = wmsTables.skuBarcodes;
  const rows = await tx
    .select({ skuId: b.skuId, barcode: b.barcode })
    .from(b)
    .where(inArray(b.skuId, ids))
    .orderBy(desc(b.isPrimary), asc(b.barcode));
  const result = new Map<string, string>();
  for (const row of rows) {
    if (!result.has(row.skuId)) result.set(row.skuId, row.barcode);
  }

  return result;
}
