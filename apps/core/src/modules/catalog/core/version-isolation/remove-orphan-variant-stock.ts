import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { lockProductVariants } from '../../../inventory/product-sellable-quantity/services/product-variant-lock';
import {
  auditLogs,
  fulfillmentOrderCreationBacklogs,
  fulfillmentOrderItems,
  manualOrderProductMatches,
  productMatchings,
  productSellableQuantityProjections,
  productSkuMappingItems,
  productVariantSkuLinks,
  salesOrderLines,
  salesVariantPolicies,
} from '../../../inventory/schema/inventory.schema';
import { productVariantDigitalAssetLinks } from '../../../library/schema/library.schema';
import { printProductSpecs } from '../../../print-order/schema/print-order.schema';
import { DbTransaction } from '../../catalog.types';
import { productMasterVariants, productVariants } from '../../schema/catalog.schema';

type Matching = { id: string; variantId: string };

async function findUsedVariantIds(
  tx: DbTransaction,
  variantIds: string[],
  matchings: Matching[],
): Promise<Set<string>> {
  const entities = await tx
    .select({ variantId: productVariants.id })
    .from(productVariants)
    .where(inArray(productVariants.id, variantIds));
  const versions = await tx
    .selectDistinct({ variantId: productMasterVariants.variantId })
    .from(productMasterVariants)
    .where(inArray(productMasterVariants.variantId, variantIds));
  const orderLines = await tx
    .selectDistinct({ variantId: salesOrderLines.variantId })
    .from(salesOrderLines)
    .where(inArray(salesOrderLines.variantId, variantIds));
  const fulfillmentItems = await tx
    .selectDistinct({ variantId: fulfillmentOrderItems.variantId })
    .from(fulfillmentOrderItems)
    .where(inArray(fulfillmentOrderItems.variantId, variantIds));
  const manualMatches = await tx
    .selectDistinct({ variantId: manualOrderProductMatches.variantId })
    .from(manualOrderProductMatches)
    .where(inArray(manualOrderProductMatches.variantId, variantIds));
  const legacyMappings = await tx
    .selectDistinct({ variantId: productSkuMappingItems.variantId })
    .from(productSkuMappingItems)
    .where(inArray(productSkuMappingItems.variantId, variantIds));
  const assetLinks = await tx
    .selectDistinct({ variantId: productVariantDigitalAssetLinks.variantId })
    .from(productVariantDigitalAssetLinks)
    .where(inArray(productVariantDigitalAssetLinks.variantId, variantIds));
  const printSpecs = await tx
    .select({ variantId: printProductSpecs.variantId })
    .from(printProductSpecs)
    .where(inArray(printProductSpecs.variantId, variantIds));
  const backlogs = await tx
    .select({ waitingVariantIds: fulfillmentOrderCreationBacklogs.waitingVariantIds })
    .from(fulfillmentOrderCreationBacklogs)
    .where(
      or(...variantIds.map((variantId) => sql`${fulfillmentOrderCreationBacklogs.waitingVariantIds} ? ${variantId}`)),
    );
  const history =
    matchings.length > 0
      ? await tx
          .selectDistinct({ matchingId: auditLogs.resourceId })
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.resourceType, 'product_matching'),
              inArray(
                auditLogs.resourceId,
                matchings.map((matching) => matching.id),
              ),
            ),
          )
      : [];
  const variantIdByMatchingId = new Map(matchings.map((matching) => [matching.id, matching.variantId]));
  const waitingIds = backlogs.flatMap((backlog): string[] =>
    Array.isArray(backlog.waitingVariantIds)
      ? backlog.waitingVariantIds.filter((id): id is string => typeof id === 'string')
      : [],
  );

  return new Set(
    [
      ...[
        ...entities,
        ...versions,
        ...orderLines,
        ...fulfillmentItems,
        ...manualMatches,
        ...legacyMappings,
        ...assetLinks,
        ...printSpecs,
      ].map((row) => row.variantId),
      ...waitingIds,
      ...history.map((row) => variantIdByMatchingId.get(row.matchingId ?? '')),
    ].flatMap((variantId) => (variantId ? [variantId] : [])),
  );
}

export async function removeOrphanVariantStock(tx: DbTransaction, candidateVariantIds: string[]): Promise<string[]> {
  const candidates = [...new Set(candidateVariantIds)];

  if (candidates.length === 0) {
    return [];
  }

  await lockProductVariants(tx, candidates);

  const matchings = await tx
    .select({ id: productMatchings.id, variantId: productMatchings.variantId })
    .from(productMatchings)
    .where(inArray(productMatchings.variantId, candidates));
  const used = await findUsedVariantIds(tx, candidates, matchings);
  const orphans = candidates.filter((variantId) => !used.has(variantId));

  if (orphans.length === 0) {
    return [];
  }

  const matchingIds = matchings.filter((matching) => orphans.includes(matching.variantId)).map(({ id }) => id);

  if (matchingIds.length > 0) {
    await tx.delete(productVariantSkuLinks).where(inArray(productVariantSkuLinks.productMatchingId, matchingIds));
    await tx.delete(productMatchings).where(inArray(productMatchings.id, matchingIds));
  }

  await tx.delete(salesVariantPolicies).where(inArray(salesVariantPolicies.variantId, orphans));
  await tx
    .delete(productSellableQuantityProjections)
    .where(inArray(productSellableQuantityProjections.variantId, orphans));

  return orphans;
}
