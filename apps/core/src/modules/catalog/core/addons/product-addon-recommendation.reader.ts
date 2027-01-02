import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { AnyTx, DbService, InjectTypedDb, TxFor } from '@app/db';
import { MergedSchema } from '../../../../platform/database/merged-schema';
import {
  productMasterCategories,
  productMasters,
  productMasterVariants,
  productMasterVersions,
} from '../../schema/catalog.schema';
import { salesOrderLines, salesOrders } from '../../../inventory/schema/inventory.schema';
import { ProductAddonRecommendationDto, ProductAddonRecommendationReason } from './product-addon.dto';
import { activeVariantDetails, optionLabelsOf } from './product-addon-variant-details';

type MergedTx = TxFor<MergedSchema>;

export const ADDON_RECOMMENDATION_LIMIT = 10;
export const CO_ORDER_LOOKBACK_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

const hasNoAddons = sql`jsonb_array_length(${productMasterVersions.addons}) = 0`;

export type AddonRecommendationCandidate = {
  masterId: string;
  variantId: string;
  reason: ProductAddonRecommendationReason;
  coOrderCount: number | null;
};

export function mergeRecommendations(
  coOrdered: AddonRecommendationCandidate[],
  sameCategory: AddonRecommendationCandidate[],
  limit: number,
): AddonRecommendationCandidate[] {
  const ranked = [...coOrdered].sort((a, b) => (b.coOrderCount ?? 0) - (a.coOrderCount ?? 0));
  const seenVariants = new Set<string>();
  const sameCategoryMasters = new Set<string>();
  const merged: AddonRecommendationCandidate[] = [];

  for (const candidate of [...ranked, ...sameCategory]) {
    if (merged.length >= limit) break;

    if (seenVariants.has(candidate.variantId)) continue;

    if (candidate.reason === 'same_category') {
      if (sameCategoryMasters.has(candidate.masterId)) continue;

      sameCategoryMasters.add(candidate.masterId);
    }

    seenVariants.add(candidate.variantId);
    merged.push(candidate);
  }

  return merged;
}

@Injectable()
export class ProductAddonRecommendationReader {
  constructor(
    @InjectTypedDb<MergedSchema>()
    private readonly dbService: DbService<MergedSchema>,
  ) {}

  async recommend(masterId: string, tx?: AnyTx): Promise<ProductAddonRecommendationDto[]> {
    return this.dbService.run(
      async (trx) => {
        const since = new Date(Date.now() - CO_ORDER_LOOKBACK_DAYS * DAY_MS);
        const [coOrdered, sameCategory] = await Promise.all([
          this.coOrdered(trx, masterId, since, ADDON_RECOMMENDATION_LIMIT),
          this.sameCategory(trx, masterId, ADDON_RECOMMENDATION_LIMIT * 2),
        ]);
        const merged = mergeRecommendations(coOrdered, sameCategory, ADDON_RECOMMENDATION_LIMIT);

        return this.describe(trx, merged);
      },
      tx as MergedTx | undefined,
    );
  }

  private async coOrdered(
    tx: MergedTx,
    masterId: string,
    since: Date,
    limit: number,
  ): Promise<AddonRecommendationCandidate[]> {
    const ownerOrders = tx
      .selectDistinct({ salesOrderId: salesOrderLines.salesOrderId })
      .from(salesOrderLines)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.salesOrderId))
      .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, salesOrderLines.variantId))
      .where(
        and(
          eq(productMasterVariants.masterId, masterId),
          gte(salesOrders.orderDate, since),
          notInArray(salesOrders.status, ['cancelled', 'timeout']),
        ),
      );
    const orderCount = sql<number>`count(distinct ${salesOrderLines.salesOrderId})::int`;
    const rows = await tx
      .select({
        masterId: productMasterVersions.masterId,
        variantId: salesOrderLines.variantId,
        coOrderCount: orderCount,
      })
      .from(salesOrderLines)
      .innerJoin(productMasterVariants, eq(productMasterVariants.variantId, salesOrderLines.variantId))
      .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterVariants.versionId))
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .where(
        and(
          inArray(salesOrderLines.salesOrderId, ownerOrders),
          ne(productMasterVersions.masterId, masterId),
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
          hasNoAddons,
        ),
      )
      .groupBy(productMasterVersions.masterId, salesOrderLines.variantId)
      .orderBy(desc(orderCount), asc(salesOrderLines.variantId))
      .limit(limit);

    return rows.map((row) => ({ ...row, reason: 'co_ordered' }));
  }

  private async sameCategory(tx: MergedTx, masterId: string, limit: number): Promise<AddonRecommendationCandidate[]> {
    const ownerCategories = tx
      .select({ categoryId: productMasterCategories.categoryId })
      .from(productMasterCategories)
      .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterCategories.versionId))
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .where(
        and(
          eq(productMasterCategories.masterId, masterId),
          eq(productMasterCategories.isPrimary, true),
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
        ),
      );
    const firstVariantPerMaster = tx
      .selectDistinctOn([productMasterVersions.masterId], {
        masterId: productMasterVersions.masterId,
        variantId: productMasterVariants.variantId,
        updatedAt: productMasterVersions.updatedAt,
      })
      .from(productMasterCategories)
      .innerJoin(productMasterVersions, eq(productMasterVersions.id, productMasterCategories.versionId))
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .innerJoin(productMasterVariants, eq(productMasterVariants.versionId, productMasterVersions.id))
      .where(
        and(
          inArray(productMasterCategories.categoryId, ownerCategories),
          ne(productMasterVersions.masterId, masterId),
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
          hasNoAddons,
        ),
      )
      .orderBy(productMasterVersions.masterId, asc(productMasterVariants.createdAt), asc(productMasterVariants.id))
      .as('first_variant_per_master');
    const rows = await tx
      .select({
        masterId: firstVariantPerMaster.masterId,
        variantId: firstVariantPerMaster.variantId,
      })
      .from(firstVariantPerMaster)
      .orderBy(desc(firstVariantPerMaster.updatedAt), asc(firstVariantPerMaster.masterId))
      .limit(limit);

    return rows.map((row) => ({
      masterId: row.masterId,
      variantId: row.variantId,
      reason: 'same_category',
      coOrderCount: null,
    }));
  }

  private async describe(
    tx: MergedTx,
    candidates: AddonRecommendationCandidate[],
  ): Promise<ProductAddonRecommendationDto[]> {
    if (candidates.length === 0) return [];

    const rows = await activeVariantDetails(
      tx,
      [...new Set(candidates.map((c) => c.masterId))],
      candidates.map((c) => c.variantId),
    );
    const rowByVariant = new Map(rows.map((r) => [r.variantId, r]));
    const optionLabels = await optionLabelsOf(
      rows.filter((r) => !r.variantName?.trim()),
      tx,
    );

    return candidates.flatMap((candidate) => {
      const row = rowByVariant.get(candidate.variantId);

      if (!row) return [];

      return [
        {
          masterId: candidate.masterId,
          variantId: candidate.variantId,
          productName: row.productName ?? '',
          optionText: row.variantName?.trim() || optionLabels.get(candidate.variantId) || '',
          price: row.price ?? null,
          thumbnail: row.thumbnail ?? null,
          isAddonOnly: row.isAddonOnly,
          reason: candidate.reason,
          coOrderCount: candidate.coOrderCount,
        },
      ];
    });
  }
}
