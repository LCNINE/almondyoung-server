import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import {
  pimSchema,
  ProductAddon,
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productOptionGroupDisplays,
  productOptionValueDisplays,
  productImages,
  productOptionValues,
  productVariantPriceCache,
  productVariants,
  variantOptionValues,
} from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';
import { UNBOUNDED_SELLABLE_QUANTITY } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.calculator';
import { ProductSellableQuantityService } from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { ProductAddonView } from './product-addon.dto';

@Injectable()
export class ProductAddonReader {
  constructor(
    @InjectTypedDb<typeof pimSchema>()
    private readonly dbService: DbService<typeof pimSchema>,
    private readonly sellableQuantity: ProductSellableQuantityService,
  ) {}

  async findActiveVariant(masterId: string, variantId: string, tx: DbTransaction): Promise<{ versionId: string } | null> {
    const [row] = await tx
      .select({ versionId: productMasterVersions.id })
      .from(productMasterVariants)
      .innerJoin(productMasterVersions, eq(productMasterVariants.versionId, productMasterVersions.id))
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .where(
        and(
          eq(productMasterVariants.masterId, masterId),
          eq(productMasterVariants.variantId, variantId),
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
        ),
      )
      .limit(1);

    return row ?? null;
  }

  async describeVariant(
    masterId: string,
    variantId: string,
    tx: DbTransaction,
  ): Promise<{ productName: string; optionText: string } | null> {
    const [row] = await tx
      .select({
        versionId: productMasterVersions.id,
        masterId: productMasterVersions.masterId,
        variantId: productMasterVariants.variantId,
        productName: productMasterVersions.name,
        variantName: productVariants.variantName,
      })
      .from(productMasterVariants)
      .innerJoin(productMasterVersions, eq(productMasterVariants.versionId, productMasterVersions.id))
      .innerJoin(productVariants, eq(productVariants.id, productMasterVariants.variantId))
      .where(and(eq(productMasterVariants.masterId, masterId), eq(productMasterVariants.variantId, variantId)))
      .orderBy(desc(productMasterVersions.updatedAt))
      .limit(1);

    if (!row) return null;

    const optionText = row.variantName?.trim() || (await this.optionLabelsOf([row], tx)).get(variantId) || '';

    return { productName: row.productName ?? '', optionText };
  }

  async versionsLinking(masterId: string, tx: DbTransaction) {
    const probe = JSON.stringify([{ masterId }]);

    return tx
      .select({
        versionId: productMasterVersions.id,
        masterId: productMasterVersions.masterId,
        status: productMasterVersions.status,
        addons: productMasterVersions.addons,
      })
      .from(productMasterVersions)
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .where(
        and(
          inArray(productMasterVersions.status, ['active', 'draft']),
          sql`${productMasterVersions.addons} @> ${probe}::jsonb`,
          sql`${productMasterVersions.masterId} <> ${masterId}`,
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
        ),
      );
  }

  async activeAddonsOf(masterIds: string[], tx: DbTransaction): Promise<Map<string, ProductAddon[]>> {
    const result = new Map<string, ProductAddon[]>();
    if (masterIds.length === 0) return result;

    const rows = await tx
      .select({ masterId: productMasterVersions.masterId, addons: productMasterVersions.addons })
      .from(productMasterVersions)
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .where(
        and(
          inArray(productMasterVersions.masterId, masterIds),
          eq(productMasterVersions.status, 'active'),
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
        ),
      );

    for (const row of rows) result.set(row.masterId, row.addons);

    return result;
  }

  async isAddonOfAnother(masterId: string, tx: DbTransaction): Promise<boolean> {
    const probe = JSON.stringify([{ masterId }]);
    const [row] = await tx
      .select({ id: productMasterVersions.id })
      .from(productMasterVersions)
      .innerJoin(productMasters, eq(productMasters.id, productMasterVersions.masterId))
      .where(
        and(
          eq(productMasterVersions.status, 'active'),
          sql`${productMasterVersions.addons} @> ${probe}::jsonb`,
          sql`${productMasterVersions.masterId} <> ${masterId}`,
          isNull(productMasterVersions.deletedAt),
          isNull(productMasters.deletedAt),
        ),
      )
      .limit(1);

    return Boolean(row);
  }

  async viewsForVersion(masterId: string, versionId: string, tx?: DbTransaction): Promise<ProductAddonView[]> {
    return this.dbService.run(async (trx) => {
      const [version] = await trx
        .select({ masterId: productMasterVersions.masterId, addons: productMasterVersions.addons })
        .from(productMasterVersions)
        .where(eq(productMasterVersions.id, versionId))
        .limit(1);

      if (!version || version.masterId !== masterId) {
        throw new NotFoundError(`Version ${versionId} of master ${masterId} not found`);
      }

      return this.toViews(version.addons, trx);
    }, tx);
  }

  private async toViews(addons: ProductAddon[], tx: DbTransaction): Promise<ProductAddonView[]> {
    if (addons.length === 0) return [];

    const variantIds = addons.map((a) => a.variantId);
    const masterIds = [...new Set(addons.map((a) => a.masterId))];
    const [rows, sellable] = await Promise.all([
      tx
        .select({
          masterId: productMasterVersions.masterId,
          versionId: productMasterVersions.id,
          variantId: productVariants.id,
          productName: productMasterVersions.name,
          variantName: productVariants.variantName,
          price: productVariantPriceCache.basePrice,
          thumbnail: productImages.fileId,
          isAddonOnly: productMasterVersions.isAddonOnly,
        })
        .from(productMasterVersions)
        .innerJoin(productMasterVariants, eq(productMasterVariants.versionId, productMasterVersions.id))
        .innerJoin(productVariants, eq(productVariants.id, productMasterVariants.variantId))
        .leftJoin(
          productVariantPriceCache,
          and(
            eq(productVariantPriceCache.versionId, productMasterVersions.id),
            eq(productVariantPriceCache.variantId, productVariants.id),
          ),
        )
        .leftJoin(
          productImages,
          and(eq(productImages.versionId, productMasterVersions.id), eq(productImages.isPrimary, true)),
        )
        .where(
          and(
            inArray(productMasterVersions.masterId, masterIds),
            inArray(productVariants.id, variantIds),
            eq(productMasterVersions.status, 'active'),
          ),
        ),
      this.sellableQuantity.getByVariantIds(variantIds, tx),
    ]);
    const rowByVariant = new Map(rows.map((r) => [r.variantId, r]));
    const quantityByVariant = new Map(
      sellable.map((s) => [s.variantId, s.sellableQuantity >= UNBOUNDED_SELLABLE_QUANTITY ? null : s.sellableQuantity]),
    );
    const optionLabels = await this.optionLabelsOf(
      rows.filter((r) => !r.variantName?.trim()),
      tx,
    );

    return addons.map((addon) => {
      const row = rowByVariant.get(addon.variantId);

      return {
        masterId: addon.masterId,
        variantId: addon.variantId,
        label: addon.label,
        sortOrder: addon.sortOrder,
        productName: row?.productName ?? '',
        optionText: row?.variantName?.trim() || optionLabels.get(addon.variantId) || '',
        price: row?.price ?? null,
        sellableQuantity: quantityByVariant.get(addon.variantId) ?? null,
        thumbnail: row?.thumbnail ?? null,
        isAddonOnly: row?.isAddonOnly ?? false,
      };
    });
  }

  private async optionLabelsOf(
    unnamed: { versionId: string; masterId: string; variantId: string }[],
    tx: DbTransaction,
  ): Promise<Map<string, string>> {
    const labels = new Map<string, string>();
    if (unnamed.length === 0) return labels;

    const rows = await tx
      .select({
        variantId: variantOptionValues.variantId,
        displayName: productOptionValueDisplays.displayName,
      })
      .from(productMasterVariants)
      .innerJoin(variantOptionValues, eq(variantOptionValues.variantId, productMasterVariants.variantId))
      .innerJoin(productOptionValues, eq(productOptionValues.id, variantOptionValues.optionValueId))
      .innerJoin(
        productOptionValueDisplays,
        and(
          eq(productOptionValueDisplays.optionValueId, productOptionValues.id),
          eq(productOptionValueDisplays.masterId, productMasterVariants.masterId),
          eq(productOptionValueDisplays.versionId, productMasterVariants.versionId),
          eq(productOptionValueDisplays.locale, 'ko-KR'),
        ),
      )
      .innerJoin(
        productOptionGroupDisplays,
        and(
          eq(productOptionGroupDisplays.optionGroupId, productOptionValues.optionGroupId),
          eq(productOptionGroupDisplays.masterId, productMasterVariants.masterId),
          eq(productOptionGroupDisplays.versionId, productMasterVariants.versionId),
          eq(productOptionGroupDisplays.locale, 'ko-KR'),
        ),
      )
      .where(
        and(
          inArray(productMasterVariants.versionId, unnamed.map((u) => u.versionId)),
          inArray(productMasterVariants.variantId, unnamed.map((u) => u.variantId)),
        ),
      )
      .orderBy(asc(productOptionGroupDisplays.sortOrder), asc(productOptionValueDisplays.sortOrder));

    for (const row of rows) {
      const names = labels.get(row.variantId);
      labels.set(row.variantId, names ? `${names} / ${row.displayName}` : row.displayName);
    }

    return labels;
  }
}
