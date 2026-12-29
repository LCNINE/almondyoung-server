import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { productMasters, productMasterVariants, productMasterVersions } from '../../catalog/schema/catalog.schema';
import { DbTx, wmsTables } from '../schema/inventory.schema';

export function skuUnitCosts(trx: DbTx, skuIds?: string[]) {
  const { productMatchings, productVariantSkuLinks } = wmsTables;

  return trx
    .select({
      skuId: productVariantSkuLinks.skuId,
      unitCost: sql<number | null>`max(${productMasterVersions.supplyPrice})`.mapWith(Number).as('sku_unit_cost'),
    })
    .from(productVariantSkuLinks)
    .innerJoin(productMatchings, eq(productMatchings.id, productVariantSkuLinks.productMatchingId))
    .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, productMatchings.variantId))
    .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
    .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
    .where(
      and(
        eq(productMasterVersions.status, 'active'),
        isNull(productMasterVersions.deletedAt),
        isNull(productMasters.deletedAt),
        skuIds ? inArray(productVariantSkuLinks.skuId, skuIds) : undefined,
      ),
    )
    .groupBy(productVariantSkuLinks.skuId);
}
