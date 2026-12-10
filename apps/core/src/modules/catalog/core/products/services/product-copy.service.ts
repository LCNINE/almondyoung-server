import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { DbService, InjectDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { DbTransaction, ProductMasterVersion } from '../../../catalog.types';
import {
  type PimSchema,
  pricingRules,
  productImages,
  productMasterCategories,
  productMasterOptionGroups,
  productMasterPricingRules,
  productMasterPurchaseConstraints,
  productMasterQuantityDiscounts,
  productMasterVariants,
  productMasterVersions,
  productMasters,
  productOptionGroupDisplays,
  productOptionGroups,
  productOptionValueDisplays,
  productOptionValues,
  productPurchaseConstraints,
  productQuantityDiscounts,
  productTagValues,
  productVariants,
  tagValues,
  variantOptionValues,
} from '../../../schema/catalog.schema';
import { recordProductAudit } from './product-audit-log';

const COPY_SUFFIX = ' (복사)';
const NAME_MAX_LENGTH = 255;

export function copiedProductName(name: string): string {
  return `${name.slice(0, NAME_MAX_LENGTH - COPY_SUFFIX.length)}${COPY_SUFFIX}`;
}

export function remapIds(ids: string[] | null, idMap: Map<string, string>): string[] | null {
  if (!ids) return ids;

  return ids.flatMap((id) => {
    const mapped = idMap.get(id);

    return mapped ? [mapped] : [];
  });
}

export function remapCombination(combination: string, valueMap: Map<string, string>): string | null {
  const ids = combination.split('+').map((id) => valueMap.get(id));
  if (ids.some((id) => !id)) return null;

  return (ids as string[]).sort().join('+');
}

/**
 * 한 상품의 버전을 다른 상품의 첫 draft 로 복사한다.
 *
 * 버전 복사(_copyMappings)와 달리 옵션 그룹·옵션값·품목을 공유하지 않고 새 id 로 다시 만든다.
 * 공유하면 두 상품이 같은 품목을 쓰게 된다. 품목 코드·품번·재고 연결·채널 등록은 복사하지 않는다.
 */
@Injectable()
export class ProductCopyService {
  constructor(@InjectDb() private readonly db: DbService<PimSchema>) {}

  async copy(
    masterId: string,
    sourceVersionId: string | undefined,
    userId: string,
    tx?: DbTransaction,
  ): Promise<ProductMasterVersion> {
    return this.db.run(async (tx) => {
      const source = await this.loadSource(tx, masterId, sourceVersionId);
      const newMasterId = uuidv7();

      await tx.insert(productMasters).values({ id: newMasterId, createdBy: userId });

      const {
        id: _id,
        masterId: _masterId,
        version: _version,
        parentVersionId: _parent,
        status: _status,
        draftOwnerId: _owner,
        bulkSessionId: _bulk,
        productCode: _productCode,
        approvalStatus: _approvalStatus,
        approvedAt: _approvedAt,
        approvedBy: _approvedBy,
        rejectionReason: _rejectionReason,
        deletedAt: _deletedAt,
        deletedBy: _deletedBy,
        registrationDate: _registrationDate,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        createdBy: _createdBy,
        updatedBy: _updatedBy,
        ...fields
      } = source;

      const [version] = await tx
        .insert(productMasterVersions)
        .values({
          ...fields,
          id: uuidv7(),
          masterId: newMasterId,
          name: copiedProductName(source.name),
          status: 'draft',
          draftOwnerId: userId,
          createdBy: userId,
        })
        .returning();

      const { valueMap, variantMap } = await this.copyOptionsAndVariants(tx, source, version);

      await this.copyPricingRules(tx, source, version, valueMap, variantMap);
      await this.copyPurchaseConstraint(tx, source, version);
      await this.copyQuantityDiscount(tx, source, version, valueMap);
      await this.copyCategoriesTagsImages(tx, source, version);

      await recordProductAudit(tx, {
        masterId: newMasterId,
        versionId: version.id,
        action: 'created',
        userId,
        changes: { copiedFromVersionId: { old: null, new: source.id } },
      });

      return version;
    }, tx);
  }

  private async loadSource(
    tx: DbTransaction,
    masterId: string,
    versionId: string | undefined,
  ): Promise<ProductMasterVersion> {
    const conditions = [eq(productMasterVersions.masterId, masterId), isNull(productMasterVersions.deletedAt)];

    if (versionId) {
      const [version] = await tx
        .select()
        .from(productMasterVersions)
        .where(and(...conditions, eq(productMasterVersions.id, versionId)));
      if (!version) throw new NotFoundError(`Version ${versionId} not found in master ${masterId}`);

      return version;
    }

    const [active] = await tx
      .select()
      .from(productMasterVersions)
      .where(and(...conditions, eq(productMasterVersions.status, 'active')));
    if (active) return active;

    const [latest] = await tx
      .select()
      .from(productMasterVersions)
      .where(and(...conditions))
      .orderBy(desc(productMasterVersions.version))
      .limit(1);
    if (!latest) throw new NotFoundError(`Master ${masterId} has no version to copy`);

    return latest;
  }

  private async copyOptionsAndVariants(
    tx: DbTransaction,
    source: ProductMasterVersion,
    target: ProductMasterVersion,
  ): Promise<{ valueMap: Map<string, string>; variantMap: Map<string, string> }> {
    const groupMappings = await tx
      .select()
      .from(productMasterOptionGroups)
      .where(
        and(
          eq(productMasterOptionGroups.masterId, source.masterId),
          eq(productMasterOptionGroups.versionId, source.id),
        ),
      );
    const groupDisplays = await tx
      .select()
      .from(productOptionGroupDisplays)
      .where(
        and(
          eq(productOptionGroupDisplays.masterId, source.masterId),
          eq(productOptionGroupDisplays.versionId, source.id),
        ),
      );
    const valueDisplays = await tx
      .select()
      .from(productOptionValueDisplays)
      .where(
        and(
          eq(productOptionValueDisplays.masterId, source.masterId),
          eq(productOptionValueDisplays.versionId, source.id),
        ),
      );
    const variantMappings = await tx
      .select()
      .from(productMasterVariants)
      .where(and(eq(productMasterVariants.masterId, source.masterId), eq(productMasterVariants.versionId, source.id)));

    const sourceVariantIds = variantMappings.map((m) => m.variantId);
    const variants = sourceVariantIds.length
      ? await tx.select().from(productVariants).where(inArray(productVariants.id, sourceVariantIds))
      : [];
    const variantValues = sourceVariantIds.length
      ? await tx.select().from(variantOptionValues).where(inArray(variantOptionValues.variantId, sourceVariantIds))
      : [];

    const valueIds = [
      ...new Set([...valueDisplays.map((d) => d.optionValueId), ...variantValues.map((v) => v.optionValueId)]),
    ];
    const values = valueIds.length
      ? await tx.select().from(productOptionValues).where(inArray(productOptionValues.id, valueIds))
      : [];

    const groupIds = [
      ...new Set([...groupMappings.map((g) => g.optionGroupId), ...values.map((v) => v.optionGroupId)]),
    ];
    const groupMap = new Map(groupIds.map((id) => [id, uuidv7()]));
    const valueMap = new Map(values.map((v) => [v.id, uuidv7()]));
    const variantMap = new Map(variants.map((v) => [v.id, uuidv7()]));

    if (groupMap.size > 0) {
      await tx.insert(productOptionGroups).values([...groupMap.values()].map((id) => ({ id })));
    }

    if (values.length > 0) {
      await tx
        .insert(productOptionValues)
        .values(values.map((v) => ({ id: valueMap.get(v.id)!, optionGroupId: groupMap.get(v.optionGroupId)! })));
    }

    if (groupMappings.length > 0) {
      await tx.insert(productMasterOptionGroups).values(
        groupMappings.map((g) => ({
          masterId: target.masterId,
          versionId: target.id,
          optionGroupId: groupMap.get(g.optionGroupId)!,
        })),
      );
    }

    const copiedGroupDisplays = groupDisplays.filter((d) => groupMap.has(d.optionGroupId));

    if (copiedGroupDisplays.length > 0) {
      await tx.insert(productOptionGroupDisplays).values(
        copiedGroupDisplays.map(({ id: _id, createdAt: _createdAt, ...d }) => ({
          ...d,
          optionGroupId: groupMap.get(d.optionGroupId)!,
          masterId: target.masterId,
          versionId: target.id,
        })),
      );
    }

    const copiedValueDisplays = valueDisplays.filter((d) => valueMap.has(d.optionValueId));

    if (copiedValueDisplays.length > 0) {
      await tx.insert(productOptionValueDisplays).values(
        copiedValueDisplays.map(({ id: _id, createdAt: _createdAt, ...d }) => ({
          ...d,
          optionValueId: valueMap.get(d.optionValueId)!,
          masterId: target.masterId,
          versionId: target.id,
        })),
      );
    }

    if (variants.length > 0) {
      await tx.insert(productVariants).values(
        variants.map(({ id, createdAt: _createdAt, updatedAt: _updatedAt, variantCode: _code, ...v }) => ({
          ...v,
          id: variantMap.get(id)!,
        })),
      );
      await tx
        .insert(productMasterVariants)
        .values(
          variants.map((v) => ({ masterId: target.masterId, versionId: target.id, variantId: variantMap.get(v.id)! })),
        );
    }

    const copiedVariantValues = variantValues.filter((v) => valueMap.has(v.optionValueId));

    if (copiedVariantValues.length > 0) {
      await tx.insert(variantOptionValues).values(
        copiedVariantValues.map((v) => ({
          variantId: variantMap.get(v.variantId)!,
          optionValueId: valueMap.get(v.optionValueId)!,
        })),
      );
    }

    return { valueMap, variantMap };
  }

  private async copyPricingRules(
    tx: DbTransaction,
    source: ProductMasterVersion,
    target: ProductMasterVersion,
    valueMap: Map<string, string>,
    variantMap: Map<string, string>,
  ): Promise<void> {
    const rules = await tx
      .select({ rule: pricingRules })
      .from(productMasterPricingRules)
      .innerJoin(pricingRules, eq(productMasterPricingRules.pricingRuleId, pricingRules.id))
      .where(
        and(
          eq(productMasterPricingRules.masterId, source.masterId),
          eq(productMasterPricingRules.versionId, source.id),
        ),
      );

    if (rules.length === 0) return;

    const copies = rules.map(({ rule: { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...rule } }) => ({
      ...rule,
      id: uuidv7(),
      scopeTargetIds:
        rule.scopeType === 'with_option'
          ? remapIds(rule.scopeTargetIds, valueMap)
          : rule.scopeType === 'variants'
            ? remapIds(rule.scopeTargetIds, variantMap)
            : rule.scopeTargetIds,
    }));

    await tx.insert(pricingRules).values(copies);
    await tx
      .insert(productMasterPricingRules)
      .values(copies.map((r) => ({ masterId: target.masterId, versionId: target.id, pricingRuleId: r.id })));
  }

  private async copyPurchaseConstraint(
    tx: DbTransaction,
    source: ProductMasterVersion,
    target: ProductMasterVersion,
  ): Promise<void> {
    const [row] = await tx
      .select({ constraint: productPurchaseConstraints })
      .from(productMasterPurchaseConstraints)
      .innerJoin(
        productPurchaseConstraints,
        eq(productMasterPurchaseConstraints.purchaseConstraintId, productPurchaseConstraints.id),
      )
      .where(
        and(
          eq(productMasterPurchaseConstraints.masterId, source.masterId),
          eq(productMasterPurchaseConstraints.versionId, source.id),
        ),
      );

    if (!row) return;

    const [constraint] = await tx
      .insert(productPurchaseConstraints)
      .values({
        requiresMembership: row.constraint.requiresMembership,
        lifetimeQuantityLimit: row.constraint.lifetimeQuantityLimit,
      })
      .returning({ id: productPurchaseConstraints.id });

    await tx
      .insert(productMasterPurchaseConstraints)
      .values({ masterId: target.masterId, versionId: target.id, purchaseConstraintId: constraint.id });
  }

  private async copyQuantityDiscount(
    tx: DbTransaction,
    source: ProductMasterVersion,
    target: ProductMasterVersion,
    valueMap: Map<string, string>,
  ): Promise<void> {
    const [row] = await tx
      .select({ discount: productQuantityDiscounts })
      .from(productMasterQuantityDiscounts)
      .innerJoin(
        productQuantityDiscounts,
        eq(productMasterQuantityDiscounts.quantityDiscountId, productQuantityDiscounts.id),
      )
      .where(
        and(
          eq(productMasterQuantityDiscounts.masterId, source.masterId),
          eq(productMasterQuantityDiscounts.versionId, source.id),
        ),
      );

    if (!row) return;

    const { enabled, startsOn, endsOn, tiers, variantOverrides } = row.discount;
    const [discount] = await tx
      .insert(productQuantityDiscounts)
      .values({
        enabled,
        startsOn,
        endsOn,
        tiers,
        variantOverrides: variantOverrides.flatMap((o) => {
          const combination = remapCombination(o.combination, valueMap);

          return combination ? [{ combination, tiers: o.tiers }] : [];
        }),
      })
      .returning({ id: productQuantityDiscounts.id });

    await tx
      .insert(productMasterQuantityDiscounts)
      .values({ masterId: target.masterId, versionId: target.id, quantityDiscountId: discount.id });
  }

  private async copyCategoriesTagsImages(
    tx: DbTransaction,
    source: ProductMasterVersion,
    target: ProductMasterVersion,
  ): Promise<void> {
    const categories = await tx
      .select()
      .from(productMasterCategories)
      .where(
        and(eq(productMasterCategories.masterId, source.masterId), eq(productMasterCategories.versionId, source.id)),
      );

    if (categories.length > 0) {
      await tx.insert(productMasterCategories).values(
        categories.map((c) => ({
          masterId: target.masterId,
          versionId: target.id,
          categoryId: c.categoryId,
          isPrimary: c.isPrimary,
        })),
      );
    }

    const tags = await tx
      .select({ tagValueId: productTagValues.tagValueId })
      .from(productTagValues)
      .innerJoin(tagValues, eq(productTagValues.tagValueId, tagValues.id))
      .where(
        and(
          eq(productTagValues.masterId, source.masterId),
          eq(productTagValues.versionId, source.id),
          eq(tagValues.isActive, true),
        ),
      );

    if (tags.length > 0) {
      await tx
        .insert(productTagValues)
        .values(tags.map((t) => ({ masterId: target.masterId, versionId: target.id, tagValueId: t.tagValueId })));
    }

    const images = await tx.select().from(productImages).where(eq(productImages.versionId, source.id));

    if (images.length > 0) {
      await tx.insert(productImages).values(
        images.map((img) => ({
          versionId: target.id,
          fileId: img.fileId,
          isPrimary: img.isPrimary,
          sortOrder: img.sortOrder,
        })),
      );
    }
  }
}
