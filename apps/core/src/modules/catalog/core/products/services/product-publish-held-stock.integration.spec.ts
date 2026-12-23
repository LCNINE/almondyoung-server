jest.mock(
  '@packages/event-contracts',
  () => jest.requireActual<typeof import('@packages/event-contracts')>('@packages/event-contracts/index'),
  { virtual: true },
);

import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import type { TestingModule } from '@nestjs/testing';
import { DbService, TxFor } from '@app/db';
import { ConflictError } from '@app/shared';
import { mergedSchema, MergedSchema } from '../../../../../platform/database/merged-schema';
import {
  pricingRules,
  productMasterPricingRules,
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariants,
} from '../../../schema/catalog.schema';
import { wmsTables } from '../../../../inventory/schema/inventory.schema';
import { digitalAssets, productVariantDigitalAssetLinks } from '../../../../library/schema/library.schema';
import { deleteOrphanVariants, findNeverSoldVariantIds } from '../../version-isolation/delete-orphan-variants';
import { HeldStockChangedError } from '../../../../product-matching/product-matching.errors';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

type Tx = TxFor<MergedSchema>;

class NestedDbService extends DbService<MergedSchema> {
  outer: Tx | null = null;

  override run<T>(fn: (tx: Tx) => Promise<T>, tx?: Tx): Promise<T> {
    if (tx) {
      return fn(tx);
    }

    if (!this.outer) {
      throw new Error('outer transaction is missing');
    }

    return this.outer.transaction(fn);
  }
}

class Rollback extends Error {}

describeIfDb('발행과 드래프트 수정의 잠금과 되돌리기 (실 Postgres, 전부 롤백)', () => {
  jest.setTimeout(180_000);

  let moduleRef: TestingModule;
  let dbService: NestedDbService;
  let masters: import('./product-masters.service').ProductMastersService;
  let versions: import('./product-versions.service').ProductVersionsService;
  let variants: import('./product-variants.service').ProductVariantsService;
  let constraints: import('./product-purchase-constraints.service').ProductPurchaseConstraintsService;
  let sellable: import('../../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service').ProductSellableQuantityService;

  const userId = randomUUID();

  beforeAll(async () => {
    process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? 'publish-held-stock-spec-secret';
    process.env.KAFKA_BROKERS = process.env.KAFKA_BROKERS ?? 'localhost:9092';
    process.env.KAFKA_BOOTSTRAP_TOPICS = process.env.KAFKA_BOOTSTRAP_TOPICS ?? 'false';
    process.env.FULFILLMENT_WORKFLOW_MODE = process.env.FULFILLMENT_WORKFLOW_MODE ?? 'maintenance';
    process.env.TENANT_GATE_MODE = process.env.TENANT_GATE_MODE ?? 'warn';
    process.env.TENANT_LIST =
      process.env.TENANT_LIST ??
      JSON.stringify([{ id: '1', slug: 'one', coreDb: 'core', publicBucket: 'b-one', privateBucket: 'b-one' }]);

    const { Test } = await import('@nestjs/testing');
    const { ConfigModule } = await import('@nestjs/config');
    const { DbModule } = await import('@app/db');
    const { AuthorizationModule, PermissionModule } = await import('@app/authorization');
    const { EventsModule } = await import('@app/events');
    const { INVENTORY_STREAM } = await import('@packages/event-contracts/streams');
    const { TenancyModule } = await import('@app/tenancy');
    const { CatalogModule } = await import('../../../catalog.module');
    const { ProductMastersService } = await import('./product-masters.service');
    const { ProductVersionsService } = await import('./product-versions.service');
    const { ProductVariantsService } = await import('./product-variants.service');
    const { ProductPurchaseConstraintsService } = await import('./product-purchase-constraints.service');
    const { ProductSellableQuantityService } =
      await import('../../../../inventory/product-sellable-quantity/services/product-sellable-quantity.service');

    dbService = new NestedDbService({ connectionString: DATABASE_URL ?? '' }, mergedSchema);
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        TenancyModule,
        DbModule.forRootAsync({
          useFactory: (configService) => ({
            connectionString: configService.get<string>('DATABASE_URL') ?? '',
          }),
          schema: mergedSchema,
        }),
        AuthorizationModule.forAuthOnly(),
        PermissionModule.forRoot({ service: 'core', tenancy: 'per-token' }),
        EventsModule.forApp({ publishes: [INVENTORY_STREAM], serviceName: 'almondyoung', enableDLQ: true }),
        CatalogModule,
      ],
    })
      .overrideProvider(DbService)
      .useValue(dbService)
      .compile();

    masters = moduleRef.get(ProductMastersService, { strict: false });
    versions = moduleRef.get(ProductVersionsService, { strict: false });
    variants = moduleRef.get(ProductVariantsService, { strict: false });
    constraints = moduleRef.get(ProductPurchaseConstraintsService, { strict: false });
    sellable = moduleRef.get(ProductSellableQuantityService, { strict: false });
  });

  afterAll(async () => {
    await moduleRef?.close();
    await dbService?.onApplicationShutdown();
  });

  async function inRollback(body: (tx: Tx) => Promise<void>): Promise<void> {
    await expect(
      dbService.db.transaction(async (tx) => {
        dbService.outer = tx;
        await body(tx);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  async function seed(tx: Tx, options: { live: boolean }) {
    const [master] = await tx.insert(productMasters).values({}).returning();
    const [variant] = await tx
      .insert(productVariants)
      .values({ variantName: `held-${randomUUID()}` })
      .returning();
    const [rule] = await tx
      .insert(pricingRules)
      .values({
        layer: 'base_price',
        order: 1,
        scopeType: 'all_variants',
        operationType: 'override',
        operationValue: 1800,
      })
      .returning();
    const live = options.live
      ? (
          await tx
            .insert(productMasterVersions)
            .values({ masterId: master.id, status: 'active', version: 1 })
            .returning()
        )[0]
      : null;
    const [draft] = await tx
      .insert(productMasterVersions)
      .values({
        masterId: master.id,
        status: 'draft',
        version: 2,
        parentVersionId: live?.id ?? null,
        draftOwnerId: userId,
      })
      .returning();

    for (const version of live ? [live, draft] : [draft]) {
      await tx
        .insert(productMasterVariants)
        .values({ masterId: master.id, versionId: version.id, variantId: variant.id });
      await tx
        .insert(productMasterPricingRules)
        .values({ masterId: master.id, versionId: version.id, pricingRuleId: rule.id });
    }

    return { masterId: master.id, variantId: variant.id, liveId: live?.id ?? null, draftId: draft.id };
  }

  async function statusOf(tx: Tx, versionId: string) {
    const [row] = await tx
      .select({ status: productMasterVersions.status })
      .from(productMasterVersions)
      .where(eq(productMasterVersions.id, versionId));

    return row?.status;
  }

  async function policyOf(tx: Tx, variantId: string) {
    const [row] = await tx
      .select()
      .from(wmsTables.salesVariantPolicies)
      .where(eq(wmsTables.salesVariantPolicies.variantId, variantId));

    return row ?? null;
  }

  async function isMasterLocked(tx: Tx, masterId: string): Promise<boolean> {
    const rows = await tx.execute<{ locked: boolean }>(
      sql`select xmax::text <> '0' as locked from ${productMasters} where ${productMasters.id} = ${masterId}`,
    );

    return rows[0]?.locked === true;
  }

  it('그사이 판매 방식이 바뀌었으면 발행 전체가 되돌아가고 옛 버전이 그대로 판매된다', async () => {
    await inRollback(async (tx) => {
      const { variantId, liveId, draftId } = await seed(tx, { live: true });

      await expect(
        versions.publishVersion(draftId, userId, undefined, {
          expectedActiveVersionId: liveId,
          heldStock: [
            {
              variantId,
              policy: { availabilityOverride: 'manual_out_of_stock' },
              expected: { policy: { availabilityOverride: 'coming_soon' } },
            },
          ],
        }),
      ).rejects.toBeInstanceOf(HeldStockChangedError);

      expect(await statusOf(tx, liveId ?? '')).toBe('active');
      expect(await statusOf(tx, draftId)).toBe('draft');
      expect(await policyOf(tx, variantId)).toBeNull();
    });
  });

  it('함께 보낸 판매 방식은 발행과 같이 저장되고, 발행과 다음 재계산은 출시 예정을 지우지 않는다', async () => {
    await inRollback(async (tx) => {
      const { variantId, liveId, draftId } = await seed(tx, { live: true });

      await versions.publishVersion(draftId, userId, undefined, {
        expectedActiveVersionId: liveId,
        heldStock: [
          {
            variantId,
            policy: { availabilityOverride: 'coming_soon', comingSoonDate: '2027-01-10' },
            expected: { policy: { availabilityOverride: null, comingSoonDate: null } },
          },
        ],
      });

      expect(await statusOf(tx, liveId ?? '')).toBe('inactive');
      expect(await statusOf(tx, draftId)).toBe('active');
      expect(await policyOf(tx, variantId)).toMatchObject({
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-01-10',
      });

      const { projection } = await sellable.recalculateAndPublishForVariant(variantId);

      expect(projection).toMatchObject({ reason: 'COMING_SOON', isSellable: false });
      expect(await policyOf(tx, variantId)).toMatchObject({ availabilityOverride: 'coming_soon' });
    });
  });

  it('같은 요청을 다시 보내면 이미 반영된 것을 확인하고 성공으로 답하며, 다시 쓰지 않는다', async () => {
    await inRollback(async (tx) => {
      const { variantId, liveId, draftId } = await seed(tx, { live: true });
      const request = {
        expectedActiveVersionId: liveId,
        heldStock: [
          {
            variantId,
            policy: { discontinuing: true },
            expected: { policy: { discontinuing: false } },
          },
        ],
      };

      await versions.publishVersion(draftId, userId, undefined, request);
      const before = await policyOf(tx, variantId);

      await expect(versions.publishVersion(draftId, userId, undefined, request)).resolves.toBeUndefined();

      expect(await policyOf(tx, variantId)).toEqual(before);
      expect(await statusOf(tx, draftId)).toBe('active');
    });
  });

  it('다른 요청이 같은 드래프트를 먼저 반영해 내 값이 빠졌으면 다시 보낸 요청은 그 옵션을 담아 409 로 답한다', async () => {
    await inRollback(async (tx) => {
      const { variantId, liveId, draftId } = await seed(tx, { live: true });

      await versions.publishVersion(draftId, userId, undefined, { expectedActiveVersionId: liveId, heldStock: [] });

      await expect(
        versions.publishVersion(draftId, userId, undefined, {
          expectedActiveVersionId: liveId,
          heldStock: [{ variantId, policy: { discontinuing: true }, expected: { policy: { discontinuing: false } } }],
        }),
      ).rejects.toMatchObject({ variantIds: [variantId] });
      await expect(versions.publishVersion(draftId, userId, undefined, {})).rejects.toThrow(
        'Only draft or inactive versions can be published',
      );
    });
  });

  it('재고가 움직이지 않은 재계산은 출시 예정을 지우지 않고, 재고가 들어온 재계산만 지운다', async () => {
    await inRollback(async (tx) => {
      const { variantId, draftId } = await seed(tx, { live: false });

      await versions.publishVersion(draftId, userId, undefined, {
        heldStock: [
          {
            variantId,
            policy: { availabilityOverride: 'coming_soon', comingSoonDate: '2027-01-10' },
            expected: { policy: { availabilityOverride: null, comingSoonDate: null } },
          },
        ],
      });
      await sellable.recalculateAndPublishForVariant(variantId);
      await sellable.recalculateAndPublishForVariant(variantId, undefined, { stockMoved: true });

      expect(await policyOf(tx, variantId)).toMatchObject({ availabilityOverride: 'coming_soon' });
    });
  });

  it('판매 중인 버전이 없어야 한다고 보냈는데 이미 판매 중이면 발행하지 않는다', async () => {
    await inRollback(async (tx) => {
      const { liveId, draftId } = await seed(tx, { live: true });

      await expect(
        versions.publishVersion(draftId, userId, undefined, { expectedActiveVersionId: null }),
      ).rejects.toBeInstanceOf(ConflictError);

      expect(await statusOf(tx, liveId ?? '')).toBe('active');
      expect(await statusOf(tx, draftId)).toBe('draft');
    });
  });

  it('판매 중인 버전이 없으면 null 을 보낸 첫 판매가 시작된다', async () => {
    await inRollback(async (tx) => {
      const { draftId } = await seed(tx, { live: false });

      await versions.publishVersion(draftId, userId, undefined, { expectedActiveVersionId: null });

      expect(await statusOf(tx, draftId)).toBe('active');
    });
  });

  it.each([
    [
      '버전 수정',
      (ids: { masterId: string; draftId: string; variantId: string }) =>
        masters.updateVersion(ids.draftId, { name: '바꾼 이름' }, userId),
    ],
    [
      '옵션 수정',
      (ids: { masterId: string; draftId: string; variantId: string }) =>
        variants.updateVariantInDraft(ids.masterId, ids.draftId, ids.variantId, { status: 'inactive' }),
    ],
    [
      '옵션 여러 개 수정',
      (ids: { masterId: string; draftId: string; variantId: string }) =>
        variants.bulkUpdateVariantsInDraft(ids.masterId, ids.draftId, [{ id: ids.variantId, status: 'inactive' }]),
    ],
    [
      '구매 제한 저장',
      (ids: { masterId: string; draftId: string; variantId: string }) =>
        constraints.upsertForDraft(ids.masterId, ids.draftId, { requiresMembership: true, lifetimeQuantityLimit: 3 }),
    ],
    [
      '드래프트 삭제',
      (ids: { masterId: string; draftId: string; variantId: string }) => versions.deleteDraftVersion(ids.draftId),
    ],
  ])('%s 은 발행이 잡는 상품 행 잠금을 잡는다', async (_name, change) => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: false });

      expect(await isMasterLocked(tx, ids.masterId)).toBe(false);

      await change(ids);

      expect(await isMasterLocked(tx, ids.masterId)).toBe(true);
    });
  });

  it('다른 직원의 드래프트 수정은 거절되고, 이어받은 뒤에는 고칠 수 있으며 내용과 수정 시각은 그대로다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: false });
      const other = randomUUID();
      const read = async () =>
        (await tx.select().from(productMasterVersions).where(eq(productMasterVersions.id, ids.draftId)))[0];
      const before = await read();

      await expect(
        masters.updateVersion(ids.draftId, { name: '남의 수정' }, other, undefined, { ownerOnly: true }),
      ).rejects.toMatchObject({ message: expect.stringContaining('다른 직원이 작성하던 상품입니다') });
      await expect(
        variants.updateVariantInDraft(
          ids.masterId,
          ids.draftId,
          ids.variantId,
          { status: 'inactive' },
          undefined,
          other,
        ),
      ).rejects.toMatchObject({ message: expect.stringContaining('다른 직원이 작성하던 상품입니다') });
      await expect(
        constraints.upsertForDraft(
          ids.masterId,
          ids.draftId,
          { requiresMembership: true, lifetimeQuantityLimit: 3 },
          undefined,
          other,
        ),
      ).rejects.toMatchObject({ message: expect.stringContaining('다른 직원이 작성하던 상품입니다') });

      await expect(versions.takeOverDraft(ids.masterId, ids.draftId, other, randomUUID())).rejects.toBeInstanceOf(
        ConflictError,
      );
      await expect(versions.takeOverDraft(ids.masterId, ids.draftId, other, userId)).resolves.toEqual({
        id: ids.draftId,
        draftOwnerId: other,
      });
      expect(await read()).toEqual({ ...before, draftOwnerId: other });

      await masters.updateVersion(ids.draftId, { name: '이어받은 수정' }, other, undefined, { ownerOnly: true });
      await expect(
        masters.updateVersion(ids.draftId, { name: '예전 작성자' }, userId, undefined, { ownerOnly: true }),
      ).rejects.toMatchObject({ message: expect.stringContaining('다른 직원이 작성하던 상품입니다') });
      expect((await read()).name).toBe('이어받은 수정');
    });
  });

  it('영구 삭제도 상품 행 잠금을 잡는다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: false });

      expect(await isMasterLocked(tx, ids.masterId)).toBe(false);

      await masters.hardDelete(ids.draftId, userId);

      expect(await isMasterLocked(tx, ids.masterId)).toBe(true);
    });
  });

  it('예전 작성자는 다른 직원의 드래프트에만 있는 옵션의 재고 연결을 묶음 저장으로 바꾸지 못한다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: false });
      const former = randomUUID();
      const { ProductSkuMappingService } =
        await import('../../../../product-matching/services/product-sku-mapping.service');
      const mappings = moduleRef.get(ProductSkuMappingService, { strict: false });
      const dto = { items: [{ variantId: ids.variantId, links: [], policy: { discontinuing: true } }] };

      await expect(mappings.upsertMany(dto, undefined, former)).rejects.toMatchObject({
        message: expect.stringContaining('다른 직원이 작성하던 상품입니다'),
      });
      expect(await policyOf(tx, ids.variantId)).toBeNull();

      await mappings.upsertMany(dto, undefined, userId);

      expect(await policyOf(tx, ids.variantId)).toMatchObject({ discontinuing: true });
    });
  });

  it('판매 중인 옵션은 누가 바꿔도 작성자를 따지지 않는다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: true });
      const { ProductSkuMappingService } =
        await import('../../../../product-matching/services/product-sku-mapping.service');
      const mappings = moduleRef.get(ProductSkuMappingService, { strict: false });

      await mappings.upsertMany(
        { items: [{ variantId: ids.variantId, links: [], policy: { discontinuing: true } }] },
        undefined,
        randomUUID(),
      );

      expect(await policyOf(tx, ids.variantId)).toMatchObject({ discontinuing: true });
    });
  });

  it('발행된 뒤에 도착한 드래프트 수정은 기존 문구로 거절된다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: false });

      await versions.publishVersion(ids.draftId, userId);

      await expect(masters.updateVersion(ids.draftId, { name: '늦은 수정' }, userId)).rejects.toThrow(
        'Only draft versions can be modified',
      );
      await expect(
        variants.updateVariantInDraft(ids.masterId, ids.draftId, ids.variantId, { status: 'inactive' }),
      ).rejects.toThrow('Variants can only be edited on draft versions');
      await expect(versions.deleteDraftVersion(ids.draftId)).rejects.toThrow('Only draft versions can be deleted');
    });
  });

  async function seedDraftOnlyStock(tx: Tx, ids: { masterId: string; draftId: string }) {
    const tag = `orphan-${randomUUID()}`;
    const [holder] = await tx.insert(wmsTables.holders).values({ name: tag }).returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: tag, code: randomUUID(), holderId: holder.id, stockType: 'infinite' })
      .returning();
    const [variant] = await tx.insert(productVariants).values({ variantName: tag }).returning();
    const [matching] = await tx
      .insert(wmsTables.productMatchings)
      .values({
        variantId: variant.id,
        masterId: ids.masterId,
        status: 'matched',
        strategy: 'variant',
        isResolved: true,
      })
      .returning();

    await tx
      .insert(productMasterVariants)
      .values({ masterId: ids.masterId, versionId: ids.draftId, variantId: variant.id });
    await tx.insert(wmsTables.productVariantSkuLinks).values({ productMatchingId: matching.id, skuId: sku.id });
    await tx.insert(wmsTables.salesVariantPolicies).values({ variantId: variant.id });
    await tx
      .insert(wmsTables.productSellableQuantityProjections)
      .values({ variantId: variant.id, reason: 'UNMATCHED', calculatedAt: new Date() });

    return { variantId: variant.id, matchingId: matching.id, skuId: sku.id };
  }

  async function stockRowsOf(tx: Tx, variantId: string, skuId: string) {
    const count = async (rows: Promise<unknown[]>) => (await rows).length;

    return {
      matchings: await count(
        tx.select().from(wmsTables.productMatchings).where(eq(wmsTables.productMatchings.variantId, variantId)),
      ),
      links: await count(
        tx.select().from(wmsTables.productVariantSkuLinks).where(eq(wmsTables.productVariantSkuLinks.skuId, skuId)),
      ),
      policies: await count(
        tx.select().from(wmsTables.salesVariantPolicies).where(eq(wmsTables.salesVariantPolicies.variantId, variantId)),
      ),
      projections: await count(
        tx
          .select()
          .from(wmsTables.productSellableQuantityProjections)
          .where(eq(wmsTables.productSellableQuantityProjections.variantId, variantId)),
      ),
      skus: await count(tx.select().from(wmsTables.skus).where(eq(wmsTables.skus.id, skuId))),
    };
  }

  it('드래프트를 지우면 그 드래프트에만 있던 옵션의 연결, 매칭, 판매 정책, 판매 가능 수량이 함께 지워지고 재고는 남는다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: true });
      const orphan = await seedDraftOnlyStock(tx, ids);

      await tx.insert(wmsTables.productMatchings).values({ variantId: ids.variantId, masterId: ids.masterId });
      await versions.deleteDraftVersion(ids.draftId);

      expect(await stockRowsOf(tx, orphan.variantId, orphan.skuId)).toEqual({
        matchings: 0,
        links: 0,
        policies: 0,
        projections: 0,
        skus: 1,
      });
      expect(
        await tx
          .select()
          .from(wmsTables.productMatchings)
          .where(eq(wmsTables.productMatchings.variantId, ids.variantId)),
      ).toHaveLength(1);
    });
  });

  it('매칭 변경 이력이 남은 옵션은 드래프트를 지워도 재고 쪽 행을 그대로 둔다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: true });
      const orphan = await seedDraftOnlyStock(tx, ids);

      await tx.insert(wmsTables.auditLogs).values({
        eventType: 'PRODUCT_MATCHING_RESOLVED',
        action: 'resolve',
        module: 'product-matching',
        resourceType: 'product_matching',
        resourceId: orphan.matchingId,
      });
      await versions.deleteDraftVersion(ids.draftId);

      expect(await stockRowsOf(tx, orphan.variantId, orphan.skuId)).toEqual({
        matchings: 1,
        links: 1,
        policies: 1,
        projections: 1,
        skus: 1,
      });
    });
  });

  it('드래프트를 지우다 실패하면 재고 쪽 행도 지워지지 않는다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: true });
      const orphan = await seedDraftOnlyStock(tx, ids);

      await expect(
        tx.transaction(async (savepoint) => {
          await versions.deleteDraftVersion(ids.draftId, savepoint);
          throw new Rollback();
        }),
      ).rejects.toThrow(Rollback);

      expect(await stockRowsOf(tx, orphan.variantId, orphan.skuId)).toMatchObject({
        matchings: 1,
        links: 1,
        policies: 1,
      });
    });
  });

  it('다른 상품의 드래프트도 쓰는 옵션은 지우지 않고, 그 상품의 연결과 재고 쪽 행도 그대로 둔다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: true });
      const other = await seed(tx, { live: false });
      const shared = await seedDraftOnlyStock(tx, ids);

      await tx
        .insert(productMasterVariants)
        .values({ masterId: other.masterId, versionId: other.draftId, variantId: shared.variantId });
      await versions.deleteDraftVersion(ids.draftId);

      expect(
        await tx.select().from(productMasterVariants).where(eq(productMasterVariants.variantId, shared.variantId)),
      ).toMatchObject([{ masterId: other.masterId, versionId: other.draftId }]);
      expect(await stockRowsOf(tx, shared.variantId, shared.skuId)).toEqual({
        matchings: 1,
        links: 1,
        policies: 1,
        projections: 1,
        skus: 1,
      });
    });
  });

  it('어느 버전도 쓰지 않아도 판매된 적 있다고 알려 준 옵션은 재고 쪽 행을 남긴다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: true });
      const orphan = await seedDraftOnlyStock(tx, ids);

      expect(await findNeverSoldVariantIds(tx, [orphan.variantId, ids.variantId])).toEqual([orphan.variantId]);

      await tx.delete(productMasterVariants).where(eq(productMasterVariants.variantId, orphan.variantId));

      expect(await deleteOrphanVariants(tx, [orphan.variantId], [])).toEqual([orphan.variantId]);
      expect(await stockRowsOf(tx, orphan.variantId, orphan.skuId)).toMatchObject({
        matchings: 1,
        links: 1,
        policies: 1,
      });
    });
  });

  it('다운로드 자산이 연결된 옵션은 재고 쪽 행을 남긴다', async () => {
    await inRollback(async (tx) => {
      const ids = await seed(tx, { live: true });
      const orphan = await seedDraftOnlyStock(tx, ids);
      const [asset] = await tx
        .insert(digitalAssets)
        .values({ name: `asset-${randomUUID()}` })
        .returning();

      await tx.insert(productVariantDigitalAssetLinks).values({ variantId: orphan.variantId, assetId: asset.id });
      await versions.deleteDraftVersion(ids.draftId);

      expect(await stockRowsOf(tx, orphan.variantId, orphan.skuId)).toMatchObject({
        matchings: 1,
        links: 1,
        policies: 1,
      });
    });
  });
});
