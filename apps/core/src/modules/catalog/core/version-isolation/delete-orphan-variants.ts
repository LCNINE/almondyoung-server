import { eq } from 'drizzle-orm';
import { DbTransaction } from '../../catalog.types';
import { productMasterVariants, productVariants } from '../../schema/catalog.schema';

export async function deleteOrphanVariants(tx: DbTransaction, candidateVariantIds: string[]): Promise<string[]> {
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

  return deleted;
}
