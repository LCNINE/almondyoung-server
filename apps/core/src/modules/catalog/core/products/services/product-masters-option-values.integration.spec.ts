import { randomUUID } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { getPublisherToken } from '@app/events';
import { PRODUCT_STREAM } from '@packages/event-contracts';
import { DbTransaction, OptionDiff } from '../../../catalog.types';
import {
  catalogSchema,
  type PimSchema,
  productMasterVariants,
  productMasterVersions,
  productOptionValueDisplays,
  productOptionValues,
  productVariants,
  variantOptionValues,
} from '../../../schema/catalog.schema';
import { holders, productMatchings, productVariantSkuLinks, skus } from '../../../../inventory/schema/inventory.schema';
import { PricingCalculatorService } from '../../pricing/pricing-calculator.service';
import { PricingValidatorService } from '../../pricing/pricing-validator.service';
import { QuantityDiscountManager } from '../../pricing/quantity-discount.manager';
import { VariantPriceCacheService } from '../../pricing/variant-price-cache.service';
import { ProductAddonManager } from '../../addons/product-addon.manager';
import { VariantAssetLinkService } from '../../../../library/services/variant-asset-link.service';
import { ProductSellableQuantityService } from '../../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { ProductMatchingService } from '../../../../product-matching/services/product-matching.service';
import { ProductReadAssembler } from '../assemblers/product-read.assembler';
import { ProjectionSnapshotAssembler } from '../assemblers/projection-snapshot.assembler';
import { ProductVersionReadLoader } from '../loaders/product-version-read.loader';
import type { OptionNameTakenError } from './option-names';
import { ProductMastersService } from './product-masters.service';
import { ProductPurchaseConstraintsService } from './product-purchase-constraints.service';
import { ProductVariantsService } from './product-variants.service';
import { ProductVersionsService } from './product-versions.service';
import { ProductSkuMappingService } from '../../../../product-matching/services/product-sku-mapping.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('옵션 값 변경 (실 Postgres)', () => {
  jest.setTimeout(60_000);

  let moduleRef: TestingModule;
  let db: DbService<PimSchema>;
  let masters: ProductMastersService;
  let versions: ProductVersionsService;
  let variants: ProductVariantsService;

  beforeAll(async () => {
    if (!DATABASE_URL) {
      throw new Error('DATABASE_URL is required');
    }

    db = new DbService({ connectionString: DATABASE_URL }, catalogSchema);

    const copier = { copyMapping: jest.fn().mockResolvedValue(undefined) };
    const unused = [
      PricingCalculatorService,
      PricingValidatorService,
      VariantPriceCacheService,
      ProductSellableQuantityService,
      ProductReadAssembler,
      ProjectionSnapshotAssembler,
      ProductVersionReadLoader,
      ProductSkuMappingService,
    ];

    moduleRef = await Test.createTestingModule({
      providers: [
        ProductMastersService,
        ProductVersionsService,
        ProductVariantsService,
        { provide: DbService, useValue: db },
        {
          provide: getPublisherToken(PRODUCT_STREAM.topic.topic),
          useValue: { enqueue: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: VariantAssetLinkService,
          useValue: { cloneLinksForVariant: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: ProductMatchingService, useValue: { handleVariantCreated: jest.fn().mockResolvedValue(undefined) } },
        { provide: ProductPurchaseConstraintsService, useValue: copier },
        { provide: QuantityDiscountManager, useValue: copier },
        { provide: ProductAddonManager, useValue: copier },
        ...unused.map((provide) => ({ provide, useValue: {} })),
      ],
    }).compile();

    masters = moduleRef.get(ProductMastersService);
    versions = moduleRef.get(ProductVersionsService);
    variants = moduleRef.get(ProductVariantsService);
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  async function inRollbackTx(fn: (tx: DbTransaction) => Promise<void>): Promise<void> {
    await expect(
      db.run(async (tx) => {
        await fn(tx);
        throw new Rollback('rollback');
      }),
    ).rejects.toThrow(Rollback);
  }

  async function change(versionId: string, optionDiff: OptionDiff, tx: DbTransaction) {
    await masters.updateVersion(versionId, { optionDiff }, randomUUID(), tx);
  }

  async function seedDraft(valueNames: string[], tx: DbTransaction) {
    const version = await masters.createMaster(randomUUID(), tx);

    await change(
      version.id,
      {
        add: [
          { displayName: '색상', values: valueNames.map((displayName, sortOrder) => ({ displayName, sortOrder })) },
        ],
      },
      tx,
    );

    return version;
  }

  async function readVariants(versionId: string, tx: DbTransaction) {
    const rows = await tx
      .select({
        variantId: productVariants.id,
        status: productVariants.status,
        optionValueId: variantOptionValues.optionValueId,
        optionGroupId: productOptionValues.optionGroupId,
        name: productOptionValueDisplays.displayName,
      })
      .from(productMasterVariants)
      .innerJoin(productVariants, eq(productMasterVariants.variantId, productVariants.id))
      .innerJoin(variantOptionValues, eq(variantOptionValues.variantId, productVariants.id))
      .innerJoin(productOptionValues, eq(productOptionValues.id, variantOptionValues.optionValueId))
      .innerJoin(
        productOptionValueDisplays,
        and(
          eq(productOptionValueDisplays.optionValueId, variantOptionValues.optionValueId),
          eq(productOptionValueDisplays.versionId, productMasterVariants.versionId),
        ),
      )
      .where(eq(productMasterVariants.versionId, versionId));

    return new Map(rows.map((row) => [row.name, row]));
  }

  async function addValue(versionId: string, displayName: string, tx: DbTransaction) {
    const [first] = (await readVariants(versionId, tx)).values();

    await change(
      versionId,
      { addValues: [{ optionGroupId: first.optionGroupId, values: [{ displayName, sortOrder: 9 }] }] },
      tx,
    );
  }

  it('keeps existing variant ids when a value is added to a first draft', async () => {
    await inRollbackTx(async (tx) => {
      const version = await seedDraft(['빨강', '파랑'], tx);
      const before = await readVariants(version.id, tx);

      await addValue(version.id, '초록', tx);

      const after = await readVariants(version.id, tx);
      expect(after.size).toBe(3);
      expect(after.get('빨강')?.variantId).toBe(before.get('빨강')?.variantId);
      expect(after.get('파랑')?.variantId).toBe(before.get('파랑')?.variantId);
    });
  });

  it('refuses a repeated value or group name and keeps the options as they were', async () => {
    await inRollbackTx(async (tx) => {
      const version = await seedDraft(['빨강', '파랑'], tx);
      const before = await readVariants(version.id, tx);
      const taken = { errorCode: 'OPTION_NAME_TAKEN' };
      const codeOf = (work: Promise<void>) =>
        work.catch((error: OptionNameTakenError) => ({ errorCode: error.getErrorCode() }));

      expect(await codeOf(addValue(version.id, '파랑', tx))).toEqual(taken);
      expect(
        await codeOf(change(version.id, { add: [{ displayName: '색상', values: [{ displayName: '빨강' }] }] }, tx)),
      ).toEqual(taken);
      expect(await readVariants(version.id, tx)).toEqual(before);
    });
  });

  it('accepts a group that is removed and added again in one request', async () => {
    await inRollbackTx(async (tx) => {
      const version = await seedDraft(['빨강'], tx);
      const [{ optionGroupId }] = (await readVariants(version.id, tx)).values();

      await change(
        version.id,
        { remove: [optionGroupId], add: [{ displayName: '색상', values: [{ displayName: '빨강' }] }] },
        tx,
      );

      expect((await readVariants(version.id, tx)).get('빨강')?.optionGroupId).not.toBe(optionGroupId);
    });
  });

  it('keeps the remaining variant ids and sku links when a value is removed', async () => {
    await inRollbackTx(async (tx) => {
      const version = await seedDraft(['빨강', '파랑', '초록'], tx);
      const before = await readVariants(version.id, tx);
      const red = before.get('빨강')!;
      const green = before.get('초록')!;

      const [holder] = await tx.insert(holders).values({ name: '옵션 값 스펙 화주' }).returning();
      const [sku] = await tx
        .insert(skus)
        .values({ holderId: holder.id, name: '옵션 값 스펙 SKU', code: `OPTION-VALUE-${randomUUID()}` })
        .returning();

      const [matching] = await tx.insert(productMatchings).values({ variantId: red.variantId }).returning();
      await tx.insert(productVariantSkuLinks).values({ productMatchingId: matching.id, skuId: sku.id });

      await change(
        version.id,
        { removeValues: [{ optionGroupId: green.optionGroupId, optionValueIds: [green.optionValueId] }] },
        tx,
      );

      const after = await readVariants(version.id, tx);
      expect(after.size).toBe(2);
      expect(after.get('빨강')?.variantId).toBe(red.variantId);
      expect(after.get('파랑')?.variantId).toBe(before.get('파랑')?.variantId);

      const links = await tx
        .select({ variantId: productMatchings.variantId, skuId: productVariantSkuLinks.skuId })
        .from(productVariantSkuLinks)
        .innerJoin(productMatchings, eq(productVariantSkuLinks.productMatchingId, productMatchings.id))
        .where(eq(productMatchings.id, matching.id));
      expect(links).toEqual([{ variantId: red.variantId, skuId: sku.id }]);

      const removed = await tx.select().from(productVariants).where(eq(productVariants.id, green.variantId));
      expect(removed).toHaveLength(0);
    });
  });

  it('leaves the parent variant untouched when an inherited value is removed from the draft', async () => {
    await inRollbackTx(async (tx) => {
      const parent = await seedDraft(['빨강', '파랑', '초록'], tx);
      await tx.update(productMasterVersions).set({ status: 'active' }).where(eq(productMasterVersions.id, parent.id));

      const draft = await versions.createDraftVersion(parent.id, randomUUID(), true, tx);
      const parentBefore = await readVariants(parent.id, tx);
      const green = parentBefore.get('초록')!;
      const greenValueRows = await tx
        .select()
        .from(variantOptionValues)
        .where(eq(variantOptionValues.variantId, green.variantId));

      await change(
        draft.id,
        { removeValues: [{ optionGroupId: green.optionGroupId, optionValueIds: [green.optionValueId] }] },
        tx,
      );

      const after = await readVariants(draft.id, tx);
      expect(after.size).toBe(2);
      expect(after.get('빨강')?.variantId).toBe(parentBefore.get('빨강')?.variantId);
      expect(after.get('파랑')?.variantId).toBe(parentBefore.get('파랑')?.variantId);

      expect(await readVariants(parent.id, tx)).toEqual(parentBefore);
      expect(
        await tx.select().from(variantOptionValues).where(eq(variantOptionValues.variantId, green.variantId)),
      ).toEqual(greenValueRows);
    });
  });

  it('prefers the current draft variant over the parent one', async () => {
    await inRollbackTx(async (tx) => {
      const parent = await seedDraft(['빨강', '파랑'], tx);
      await tx.update(productMasterVersions).set({ status: 'active' }).where(eq(productMasterVersions.id, parent.id));

      const draft = await versions.createDraftVersion(parent.id, randomUUID(), true, tx);
      const inherited = await readVariants(draft.id, tx);
      const inheritedRedId = inherited.get('빨강')!.variantId;

      const { variantId: cloneId, cowed } = await variants.updateVariantInDraft(
        draft.masterId,
        draft.id,
        inheritedRedId,
        { status: 'inactive' },
        tx,
      );

      expect(cowed).toBe(true);
      expect(cloneId).not.toBe(inheritedRedId);

      await addValue(draft.id, '초록', tx);

      const after = await readVariants(draft.id, tx);
      expect(after.size).toBe(3);
      expect(after.get('빨강')).toMatchObject({ variantId: cloneId, status: 'inactive' });
      expect(after.get('파랑')?.variantId).toBe(inherited.get('파랑')?.variantId);
    });
  });
});
