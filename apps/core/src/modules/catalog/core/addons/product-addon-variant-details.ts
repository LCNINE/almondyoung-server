import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  productImages,
  productMasterVariants,
  productMasterVersions,
  productOptionGroupDisplays,
  productOptionValueDisplays,
  productOptionValues,
  productVariantPriceCache,
  productVariants,
  variantOptionValues,
} from '../../schema/catalog.schema';
import { DbTransaction } from '../../catalog.types';

export type CatalogSelectTx = Pick<DbTransaction, 'select'>;

export type ActiveVariantDetail = {
  masterId: string;
  versionId: string;
  variantId: string;
  productName: string | null;
  variantName: string | null;
  price: number | null;
  thumbnail: string | null;
  isAddonOnly: boolean;
};

export function activeVariantDetails(
  tx: CatalogSelectTx,
  masterIds: string[],
  variantIds: string[],
): Promise<ActiveVariantDetail[]> {
  return tx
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
    );
}

export async function optionLabelsOf(
  unnamed: { versionId: string; masterId: string; variantId: string }[],
  tx: CatalogSelectTx,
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
        inArray(
          productMasterVariants.versionId,
          unnamed.map((u) => u.versionId),
        ),
        inArray(
          productMasterVariants.variantId,
          unnamed.map((u) => u.variantId),
        ),
      ),
    )
    .orderBy(asc(productOptionGroupDisplays.sortOrder), asc(productOptionValueDisplays.sortOrder));

  for (const row of rows) {
    const names = labels.get(row.variantId);
    labels.set(row.variantId, names ? `${names} / ${row.displayName}` : row.displayName);
  }

  return labels;
}
