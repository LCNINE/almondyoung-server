import { and, eq, inArray, ne } from 'drizzle-orm';
import { DbTransaction } from '../../catalog.types';
import { productMasterVariants, productMasterVersions, productVariants } from '../../schema/catalog.schema';
import { removeOrphanVariantStock } from './remove-orphan-variant-stock';

export async function findNeverSoldVariantIds(tx: DbTransaction, variantIds: string[]): Promise<string[]> {
  const candidates = [...new Set(variantIds)];

  if (candidates.length === 0) {
    return [];
  }

  const sold = await tx
    .selectDistinct({ variantId: productMasterVariants.variantId })
    .from(productMasterVariants)
    .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
    .where(and(inArray(productMasterVariants.variantId, candidates), ne(productMasterVersions.status, 'draft')));
  const soldIds = new Set(sold.map((row) => row.variantId));

  return candidates.filter((variantId) => !soldIds.has(variantId));
}

export async function deleteOrphanVariants(
  tx: DbTransaction,
  candidateVariantIds: string[],
  neverSoldVariantIds: string[],
): Promise<string[]> {
  const deleted: string[] = [];

  for (const variantId of new Set(candidateVariantIds)) {
    const mappings = await tx
      .select({ variantId: productMasterVariants.variantId })
      .from(productMasterVariants)
      .where(eq(productMasterVariants.variantId, variantId))
      .limit(1);

    if (mappings.length > 0) {
      continue;
    }

    await tx.delete(productVariants).where(eq(productVariants.id, variantId));
    deleted.push(variantId);
  }

  const neverSold = new Set(neverSoldVariantIds);

  await removeOrphanVariantStock(
    tx,
    deleted.filter((variantId) => neverSold.has(variantId)),
  );

  return deleted;
}
