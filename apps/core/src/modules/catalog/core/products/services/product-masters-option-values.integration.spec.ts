import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq } from 'drizzle-orm';
import type { DbService } from '@app/db';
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
import { productMatchings, productVariantSkuLinks, skus } from '../../../../inventory/schema/inventory.schema';
import { ProductMastersService } from './product-masters.service';
import { ProductVariantsService } from './product-variants.service';
import { ProductVersionsService } from './product-versions.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('옵션 값 변경 (실 Postgres)', () => {
  jest.setTimeout(60_000);

  let sql: postgres.Sql;
  let db: DbService<PimSchema>;
  let masters: ProductMastersService;
  let versions: ProductVersionsService;
  let variants: ProductVariantsService;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    const drizzleDb = drizzle(sql, { schema: catalogSchema });
    db = {
      db: drizzleDb,
      run: <T>(fn: (t: DbTransaction) => Promise<T>, tx?: DbTransaction): Promise<T> =>
        tx ? fn(tx) : drizzleDb.transaction((t) => fn(t)),
    } as unknown as DbService<PimSchema>;

    const unused = {} as never;
    const publisher = { enqueue: jest.fn().mockResolvedValue(undefined) } as never;
    const assetLinks = { cloneLinksForVariant: jest.fn().mockResolvedValue(undefined) } as never;
    const matching = { handleVariantCreated: jest.fn().mockResolvedValue(undefined) } as never;

    masters = new ProductMastersService(db, publisher, unused, unused, unused, unused, unused, matching);
    const copier = { copyMapping: jest.fn().mockResolvedValue(undefined) } as never;
    versions = new ProductVersionsService(
      db,
      publisher,
      unused,
      unused,
      unused,
      unused,
      assetLinks,
      unused,
      copier,
      copier,
      copier,
    );
    variants = new ProductVariantsService(db, versions, unused, unused, assetLinks, unused);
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

  it('keeps the remaining variant ids and sku links when a value is removed', async () => {
    await inRollbackTx(async (tx) => {
      const version = await seedDraft(['빨강', '파랑', '초록'], tx);
      const before = await readVariants(version.id, tx);
      const red = before.get('빨강')!;
      const green = before.get('초록')!;

      const [sku] = await tx
        .insert(skus)
        .values({ name: '옵션 값 스펙 SKU', code: `OPTION-VALUE-${randomUUID()}` })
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

  it('prefers the current draft variant over the parent one', async () => {
    await inRollbackTx(async (tx) => {
      const parent = await seedDraft(['빨강', '파랑'], tx);
      await tx.update(productMasterVersions).set({ status: 'active' }).where(eq(productMasterVersions.id, parent.id));
      const draft = await versions.createDraftVersion(parent.id, randomUUID(), true, tx);
      const inherited = await readVariants(draft.id, tx);
      const { variantId: cloneId } = await variants.updateVariantInDraft(
        draft.masterId,
        draft.id,
        inherited.get('빨강')!.variantId,
        { status: 'inactive' },
        tx,
      );

      await addValue(draft.id, '초록', tx);

      const after = await readVariants(draft.id, tx);
      expect(after.size).toBe(3);
      expect(after.get('빨강')).toMatchObject({ variantId: cloneId, status: 'inactive' });
      expect(after.get('파랑')?.variantId).toBe(inherited.get('파랑')?.variantId);
    });
  });
});
