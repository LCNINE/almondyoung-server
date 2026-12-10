import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq, inArray } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { DbTransaction } from '../../../catalog.types';
import {
  catalogSchema,
  type PimSchema,
  pricingRules,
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
  productVariants,
  variantOptionValues,
} from '../../../schema/catalog.schema';
import { ProductCopyService } from './product-copy.service';

/**
 * 실행: `npx dotenv -e apps/core/.env -- npx jest product-copy.service.integration`
 * 격리: 트랜잭션을 열고 항상 롤백한다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('상품 복사 (실 Postgres)', () => {
  jest.setTimeout(60_000);

  let sql: postgres.Sql;
  let db: DbService<PimSchema>;
  let service: ProductCopyService;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    const drizzleDb = drizzle(sql, { schema: catalogSchema });
    db = {
      db: drizzleDb,
      run: <T>(fn: (t: DbTransaction) => Promise<T>, tx?: DbTransaction): Promise<T> =>
        tx ? fn(tx) : drizzleDb.transaction((t) => fn(t)),
    } as unknown as DbService<PimSchema>;
    service = new ProductCopyService(db);
  });

  afterAll(async () => {
    await sql?.end();
  });

  async function inRollbackTx(fn: (tx: DbTransaction) => Promise<void>): Promise<void> {
    await expect(
      db.run(async (tx) => {
        await fn(tx);
        throw new Rollback('rollback');
      }),
    ).rejects.toThrow(Rollback);
  }

  async function seedSource(tx: DbTransaction) {
    const masterId = randomUUID();
    await tx.insert(productMasters).values({ id: masterId, createdBy: null });
    const [version] = await tx
      .insert(productMasterVersions)
      .values({ masterId, name: `원본-${masterId.slice(0, 8)}`, status: 'active', productCode: `P-${masterId}` })
      .returning();

    const [group] = await tx.insert(productOptionGroups).values({}).returning();
    await tx.insert(productMasterOptionGroups).values({ masterId, versionId: version.id, optionGroupId: group.id });
    await tx
      .insert(productOptionGroupDisplays)
      .values({ optionGroupId: group.id, masterId, versionId: version.id, displayName: '색상' });

    const values: string[] = [];
    const variants: string[] = [];

    for (const name of ['빨강', '파랑']) {
      const [value] = await tx.insert(productOptionValues).values({ optionGroupId: group.id }).returning();
      await tx
        .insert(productOptionValueDisplays)
        .values({ optionValueId: value.id, masterId, versionId: version.id, displayName: name });
      const [variant] = await tx
        .insert(productVariants)
        .values({ variantName: name, variantCode: `V-${value.id}` })
        .returning();
      await tx.insert(productMasterVariants).values({ masterId, versionId: version.id, variantId: variant.id });
      await tx.insert(variantOptionValues).values({ variantId: variant.id, optionValueId: value.id });
      values.push(value.id);
      variants.push(variant.id);
    }

    const rules = await tx
      .insert(pricingRules)
      .values([
        { layer: 'base_price', order: 1, scopeType: 'all_variants', operationType: 'override', operationValue: 10000 },
        {
          layer: 'base_price',
          order: 2,
          scopeType: 'with_option',
          scopeTargetIds: [values[1]],
          operationType: 'offset',
          operationValue: 500,
        },
        {
          layer: 'membership_price',
          order: 1,
          scopeType: 'variants',
          scopeTargetIds: [variants[0]],
          operationType: 'override',
          operationValue: 9000,
        },
      ])
      .returning();
    await tx
      .insert(productMasterPricingRules)
      .values(rules.map((r) => ({ masterId, versionId: version.id, pricingRuleId: r.id })));

    const [constraint] = await tx
      .insert(productPurchaseConstraints)
      .values({ requiresMembership: true, lifetimeQuantityLimit: 3 })
      .returning();
    await tx
      .insert(productMasterPurchaseConstraints)
      .values({ masterId, versionId: version.id, purchaseConstraintId: constraint.id });

    const tiers = [{ minQuantity: 3, regularRateBp: 500, membershipRateBp: 1000 }];
    const [discount] = await tx
      .insert(productQuantityDiscounts)
      .values({ tiers, variantOverrides: [{ combination: values[0], tiers }] })
      .returning();
    await tx
      .insert(productMasterQuantityDiscounts)
      .values({ masterId, versionId: version.id, quantityDiscountId: discount.id });

    return {
      masterId,
      version,
      groupId: group.id,
      values,
      variants,
      ruleIds: rules.map((r) => r.id),
      constraint,
      discount,
    };
  }

  it('옵션·품목·가격 규칙을 새 id 로 다시 만들어 원본과 공유하지 않는다', async () => {
    await inRollbackTx(async (tx) => {
      const source = await seedSource(tx);
      const userId = randomUUID();

      const copy = await service.copy(source.masterId, undefined, userId, tx);

      expect(copy.masterId).not.toBe(source.masterId);
      expect(copy).toMatchObject({
        name: `${source.version.name} (복사)`,
        status: 'draft',
        draftOwnerId: userId,
        productCode: null,
        parentVersionId: null,
      });

      const [groupMapping] = await tx
        .select()
        .from(productMasterOptionGroups)
        .where(eq(productMasterOptionGroups.versionId, copy.id));
      expect(groupMapping.optionGroupId).not.toBe(source.groupId);

      const [groupDisplay] = await tx
        .select()
        .from(productOptionGroupDisplays)
        .where(eq(productOptionGroupDisplays.versionId, copy.id));
      expect(groupDisplay).toMatchObject({ optionGroupId: groupMapping.optionGroupId, displayName: '색상' });

      const valueDisplays = await tx
        .select({
          id: productOptionValues.id,
          groupId: productOptionValues.optionGroupId,
          name: productOptionValueDisplays.displayName,
        })
        .from(productOptionValueDisplays)
        .innerJoin(productOptionValues, eq(productOptionValueDisplays.optionValueId, productOptionValues.id))
        .where(eq(productOptionValueDisplays.versionId, copy.id));
      expect(valueDisplays.map((v) => v.name).sort()).toEqual(['빨강', '파랑'].sort());
      expect(valueDisplays.every((v) => v.groupId === groupMapping.optionGroupId)).toBe(true);
      expect(valueDisplays.some((v) => source.values.includes(v.id))).toBe(false);

      const copiedVariants = await tx
        .select({ variant: productVariants, optionValueId: variantOptionValues.optionValueId })
        .from(productMasterVariants)
        .innerJoin(productVariants, eq(productMasterVariants.variantId, productVariants.id))
        .innerJoin(variantOptionValues, eq(variantOptionValues.variantId, productVariants.id))
        .where(eq(productMasterVariants.versionId, copy.id));
      expect(copiedVariants).toHaveLength(2);
      expect(copiedVariants.some((v) => source.variants.includes(v.variant.id))).toBe(false);
      expect(copiedVariants.every((v) => v.variant.variantCode === null)).toBe(true);

      const valueIdByName = new Map(valueDisplays.map((v) => [v.name, v.id]));
      const red = copiedVariants.find((v) => v.variant.variantName === '빨강')!;
      expect(red.optionValueId).toBe(valueIdByName.get('빨강'));

      const rules = await tx
        .select({ rule: pricingRules })
        .from(productMasterPricingRules)
        .innerJoin(pricingRules, eq(productMasterPricingRules.pricingRuleId, pricingRules.id))
        .where(eq(productMasterPricingRules.versionId, copy.id));
      expect(rules).toHaveLength(3);
      expect(rules.some((r) => source.ruleIds.includes(r.rule.id))).toBe(false);
      expect(rules.find((r) => r.rule.scopeType === 'with_option')!.rule.scopeTargetIds).toEqual([
        valueIdByName.get('파랑'),
      ]);
      expect(rules.find((r) => r.rule.scopeType === 'variants')!.rule.scopeTargetIds).toEqual([red.variant.id]);

      const [constraint] = await tx
        .select({ constraint: productPurchaseConstraints })
        .from(productMasterPurchaseConstraints)
        .innerJoin(
          productPurchaseConstraints,
          eq(productMasterPurchaseConstraints.purchaseConstraintId, productPurchaseConstraints.id),
        )
        .where(eq(productMasterPurchaseConstraints.versionId, copy.id));
      expect(constraint.constraint.id).not.toBe(source.constraint.id);
      expect(constraint.constraint).toMatchObject({ requiresMembership: true, lifetimeQuantityLimit: 3 });

      const [discount] = await tx
        .select({ discount: productQuantityDiscounts })
        .from(productMasterQuantityDiscounts)
        .innerJoin(
          productQuantityDiscounts,
          eq(productMasterQuantityDiscounts.quantityDiscountId, productQuantityDiscounts.id),
        )
        .where(eq(productMasterQuantityDiscounts.versionId, copy.id));
      expect(discount.discount.id).not.toBe(source.discount.id);
      expect(discount.discount.variantOverrides).toEqual([
        { combination: valueIdByName.get('빨강'), tiers: source.discount.tiers },
      ]);

      const sourceStillOwns = await tx
        .select()
        .from(productMasterVariants)
        .where(
          and(
            eq(productMasterVariants.masterId, source.masterId),
            inArray(productMasterVariants.variantId, source.variants),
          ),
        );
      expect(sourceStillOwns).toHaveLength(2);
    });
  });

  it('지정한 버전이 그 상품 것이 아니면 거절한다', async () => {
    await inRollbackTx(async (tx) => {
      const source = await seedSource(tx);

      await expect(service.copy(source.masterId, randomUUID(), randomUUID(), tx)).rejects.toThrow('not found');
    });
  });
});
