import { randomUUID } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { eq, inArray, like, sql } from 'drizzle-orm';
import { DbService, TxFor } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { mergedSchema, MergedSchema } from '../../../platform/database/merged-schema';
import {
  productMasters,
  productMasterVersions,
  productMasterVariants,
  productVariants,
} from '../../catalog/schema/catalog.schema';
import { ProductModel3dLoader } from '../../catalog/core/products/loaders/product-model3d.loader';
import { lockProductMasters } from '../../catalog/core/products/services/product-master-lock';
import { ProductModel3dProjection } from '../../catalog/core/products/services/product-model3d-projection';
import { FulfillmentOrderCreationBacklogService } from '../../fulfillment/backlog/fulfillment-order-creation-backlog.service';
import { outboxPublisherFor } from '../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { FulfillmentWorkflowGate } from '../../fulfillment/services/fulfillment-workflow-gate.service';
import { ProductSellableQuantityService } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import {
  SkuCreationBusyError,
  SkuIdTakenError,
  SkuNameRepeatedError,
  SkuNameTakenError,
} from '../../inventory/sku-catalog/sku-catalog.errors';
import { SkuCatalogManager } from '../../inventory/sku-catalog/services/sku-catalog.manager';
import { SkuCatalogReader } from '../../inventory/sku-catalog/services/sku-catalog.reader';
import { SkuCatalogService } from '../../inventory/sku-catalog/services/sku-catalog.service';
import { BulkUpsertMatchingDto, BulkUpsertMatchingItemDto, NewStockItemDto } from '../dto/bulk-upsert-matching.dto';
import { VariantAlreadyLiveError, VariantLinksChangedError } from '../product-matching.errors';
import { MatchingLinkResolver } from './matching-link-resolver';
import { ProductSkuMappingService } from './product-sku-mapping.service';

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

describeIfDb('ProductSkuMappingService.upsertMany (DB integration)', () => {
  jest.setTimeout(120_000);

  let dbService: NestedDbService;
  let service: ProductSkuMappingService;
  let projection: ProductModel3dProjection;

  beforeAll(async () => {
    dbService = new NestedDbService({ connectionString: DATABASE_URL ?? '' }, mergedSchema);

    const outbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ProductSkuMappingService,
        ProductSellableQuantityService,
        MatchingLinkResolver,
        SkuCatalogService,
        SkuCatalogManager,
        SkuCatalogReader,
        FulfillmentOrderCreationBacklogService,
        FulfillmentWorkflowGate,
        ProductModel3dProjection,
        ProductModel3dLoader,
        { provide: ConfigService, useValue: new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' }) },
      ],
    })
      .useMocker((token) => {
        if (token === DbService) {
          return dbService;
        }

        if (typeof token === 'string') {
          return outbox;
        }

        return {};
      })
      .compile();

    service = moduleRef.get(ProductSkuMappingService);
    projection = moduleRef.get(ProductModel3dProjection);
  });

  afterAll(async () => {
    await dbService.onApplicationShutdown();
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

  async function seed(tx: Tx, count: number, status: 'active' | 'draft' = 'active') {
    const tag = `bulk-${randomUUID()}`;
    const [holder] = await tx.insert(wmsTables.holders).values({ name: tag }).returning();
    const [profile] = await tx
      .insert(wmsTables.deliveryProfiles)
      .values({ name: tag, sourceType: 'in_house', supportedFulfillmentModes: ['in_house'] })
      .returning();
    const [master] = await tx.insert(productMasters).values({}).returning();
    const [version] = await tx.insert(productMasterVersions).values({ masterId: master.id, status }).returning();
    const variants = await tx
      .insert(productVariants)
      .values(Array.from({ length: count }, (_, index) => ({ variantName: `${tag}-${index}` })))
      .returning();

    await tx
      .insert(productMasterVariants)
      .values(variants.map((variant) => ({ masterId: master.id, versionId: version.id, variantId: variant.id })));

    const variantIds = variants.map((variant) => variant.id);
    const items: BulkUpsertMatchingItemDto[] = variantIds.map((variantId, index) => ({
      variantId,
      masterId: master.id,
      links: [
        {
          newSku: { name: `${tag}-${index}`, holderId: holder.id, deliveryProfileId: profile.id },
          quantity: 1,
        },
      ],
    }));

    return { tag, holder, profile, master, version, variantIds, items };
  }

  async function written(tx: Tx, tag: string, variantIds: string[]) {
    const skus = await tx
      .select({ code: wmsTables.skus.code })
      .from(wmsTables.skus)
      .where(like(wmsTables.skus.name, `${tag}-%`));
    const links = await tx
      .select({ variantId: wmsTables.productMatchings.variantId })
      .from(wmsTables.productVariantSkuLinks)
      .innerJoin(
        wmsTables.productMatchings,
        eq(wmsTables.productMatchings.id, wmsTables.productVariantSkuLinks.productMatchingId),
      )
      .where(inArray(wmsTables.productMatchings.variantId, variantIds));
    const matchings = await tx
      .select({ variantId: wmsTables.productMatchings.variantId })
      .from(wmsTables.productMatchings)
      .where(inArray(wmsTables.productMatchings.variantId, variantIds));

    return { skus, links, matchings };
  }

  async function linkRows(tx: Tx, variantIds: string[]) {
    return tx
      .select({
        matchingId: wmsTables.productVariantSkuLinks.productMatchingId,
        skuId: wmsTables.productVariantSkuLinks.skuId,
        quantity: wmsTables.productVariantSkuLinks.quantity,
        createdAt: wmsTables.productVariantSkuLinks.createdAt,
      })
      .from(wmsTables.productVariantSkuLinks)
      .innerJoin(
        wmsTables.productMatchings,
        eq(wmsTables.productMatchings.id, wmsTables.productVariantSkuLinks.productMatchingId),
      )
      .where(inArray(wmsTables.productMatchings.variantId, variantIds))
      .orderBy(wmsTables.productVariantSkuLinks.skuId);
  }

  async function seedSkus(tx: Tx, seeded: Awaited<ReturnType<typeof seed>>, count: number) {
    return tx
      .insert(wmsTables.skus)
      .values(
        Array.from({ length: count }, (_, index) => ({
          name: `${seeded.tag}-existing-${index}`,
          code: randomUUID(),
          holderId: seeded.holder.id,
          deliveryProfileId: seeded.profile.id,
        })),
      )
      .returning();
  }

  it('creates and links 120 skus in one request', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items, master } = await seed(tx, 120);

      await tx
        .insert(wmsTables.productMatchings)
        .values(variantIds.slice(0, 60).map((variantId) => ({ variantId, masterId: master.id })));

      const response = await service.upsertMany({ items });
      const { skus, links } = await written(tx, tag, variantIds);

      expect(response.data.map((row) => row.variantId)).toEqual(variantIds);
      expect(skus).toHaveLength(120);
      expect(new Set(skus.map((sku) => sku.code)).size).toBe(120);
      expect(links.map((link) => link.variantId).sort()).toEqual([...variantIds].sort());
      expect(
        await tx
          .select({ variantId: wmsTables.productSellableQuantityProjections.variantId })
          .from(wmsTables.productSellableQuantityProjections)
          .where(inArray(wmsTables.productSellableQuantityProjections.variantId, variantIds)),
      ).toHaveLength(120);
    });
  });

  it('rolls back every sku when one item fails', async () => {
    await inRollback(async (tx) => {
      const { tag, holder, variantIds, items } = await seed(tx, 3);

      items[1].links = [{ newSku: { name: `${tag}-1`, holderId: holder.id } }];

      await expect(service.upsertMany({ items })).rejects.toThrow('배송');

      const { skus, links, matchings } = await written(tx, tag, variantIds);

      expect(skus).toHaveLength(0);
      expect(links).toHaveLength(0);
      expect(matchings).toHaveLength(0);
    });
  });

  it('rolls back every sku when a later name already exists', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 3);
      const { tag, variantIds, items } = seeded;
      const [existing] = await seedSkus(tx, seeded, 1);
      const name = ` ${existing.name.normalize('NFD')} `;

      items[2].links = [
        { newSku: { name, holderId: seeded.holder.id, deliveryProfileId: seeded.profile.id }, quantity: 1 },
      ];

      const attempt = service.upsertMany({ items });

      await expect(attempt).rejects.toBeInstanceOf(SkuNameTakenError);
      await expect(attempt).rejects.toMatchObject({ duplicates: [{ name, skuIds: [existing.id] }] });

      const { skus, links, matchings } = await written(tx, tag, variantIds);

      expect(skus).toEqual([{ code: existing.code }]);
      expect(links).toHaveLength(0);
      expect(matchings).toHaveLength(0);
    });
  });

  it('creates nothing when one request repeats a new name', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items, holder, profile } = await seed(tx, 3);

      items[2].links = [
        { newSku: { name: `${tag}-0 `, holderId: holder.id, deliveryProfileId: profile.id }, quantity: 1 },
      ];

      await expect(service.upsertMany({ items })).rejects.toBeInstanceOf(SkuNameRepeatedError);

      const { skus, matchings } = await written(tx, tag, variantIds);

      expect(skus).toHaveLength(0);
      expect(matchings).toHaveLength(0);
    });
  });

  it('화면이 본 연결과 다른 옵션이 하나라도 있으면 그 옵션의 지금 연결을 알리고 아무것도 쓰지 않는다', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 2);
      const { tag, variantIds, items } = seeded;
      const [theirs, mine] = await seedSkus(tx, seeded, 2);

      await service.upsertMany({ items: [{ ...items[0], links: [{ skuId: theirs.id, quantity: 2 }] }] });

      const before = await linkRows(tx, variantIds);
      const attempt = service.upsertMany({
        items: [
          { ...items[0], links: [{ skuId: mine.id }], expectedLinks: [] },
          { ...items[1], expectedLinks: [] },
        ],
      });

      await expect(attempt).rejects.toBeInstanceOf(VariantLinksChangedError);
      await expect(attempt).rejects.toMatchObject({
        variants: [
          {
            variantId: variantIds[0],
            links: [{ skuId: theirs.id, skuName: theirs.name, skuCode: theirs.code, quantity: 2 }],
          },
        ],
      });
      expect(await linkRows(tx, variantIds)).toEqual(before);
      expect((await written(tx, tag, variantIds)).skus).toHaveLength(2);
    });
  });

  it('본 연결을 보내면 지우기도 확인하고, 보내지 않으면 하던 대로 저장한다', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 1);
      const { variantIds, items } = seeded;
      const [theirs, seen] = await seedSkus(tx, seeded, 2);
      const clear = { ...items[0], links: [], policy: { preStockSellable: false } };
      const linked = async () => (await linkRows(tx, variantIds)).map(({ skuId }) => skuId);

      await service.upsertMany({ items: [{ ...items[0], links: [{ skuId: theirs.id }] }] });

      await expect(
        service.upsertMany({ items: [{ ...clear, expectedLinks: [{ skuId: seen.id, quantity: 1 }] }] }),
      ).rejects.toBeInstanceOf(VariantLinksChangedError);
      expect(await linked()).toEqual([theirs.id]);

      await service.upsertMany({ items: [{ ...items[0], links: [{ skuId: seen.id }] }] });
      expect(await linked()).toEqual([seen.id]);

      await service.upsertMany({ items: [{ ...clear, expectedLinks: [{ skuId: seen.id, quantity: 1 }] }] });
      expect(await linked()).toEqual([]);
    });
  });

  it('화면이 본 판매 방식과 다르면 지금 값을 알리고, 본 값 그대로거나 같은 요청이 다시 오면 저장한다', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 1);
      const { variantIds, items } = seeded;
      const [stock] = await seedSkus(tx, seeded, 1);
      const links = [{ skuId: stock.id, quantity: 1 }];
      const policy = (restockDate: string | null) => ({
        preStockSellable: false,
        alwaysSellableZeroStock: false,
        availabilityOverride: null,
        comingSoonDate: null,
        restockDate,
        restockApproximate: false,
        discontinuing: false,
      });
      const save = (seen: string | null, wanted: string | null) =>
        service.upsertMany({
          items: [
            {
              ...items[0],
              links,
              policy: policy(wanted),
              expectedLinks: links,
              expectedPolicy: policy(seen),
            },
          ],
        });

      await service.upsertMany({ items: [{ ...items[0], links, policy: policy('2027-02-01') }] });

      await expect(save(null, '2027-03-01')).rejects.toMatchObject({
        variants: [{ variantId: variantIds[0], links, policy: policy('2027-02-01') }],
      });

      await save('2027-02-01', '2027-03-01');
      await save('2027-02-01', '2027-03-01');

      const { data } = await service.getVariantMatchingBatch(variantIds, tx);

      expect(data[0].stockPolicy).toMatchObject({ restockDate: '2027-03-01' });
    });
  });

  it('treats a matching row without links as unlinked', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items } = await seed(tx, 1);

      await tx.insert(wmsTables.productMatchings).values({ variantId: variantIds[0] });
      await service.upsertMany({ items: [{ ...items[0], expectedLinks: [] }] });

      expect((await written(tx, tag, variantIds)).links).toHaveLength(1);
    });
  });

  it('locks and captures the union once, in order, and refreshes once', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 3);
      const { variantIds, items } = seeded;
      const skuIds = (await seedSkus(tx, seeded, 3)).map((sku) => sku.id).sort();
      const lockSkus = jest.spyOn(projection, 'lockSkus');
      const lockTargets = jest.spyOn(projection, 'lockVariantTargets');
      const capture = jest.spyOn(projection, 'capture');
      const refresh = jest.spyOn(projection, 'refresh');

      await service.upsertMany({
        items: items.map((item, index) => ({ ...item, links: [{ skuId: skuIds[2 - index] }] })),
      });

      expect(lockSkus).toHaveBeenCalledTimes(1);
      expect(lockTargets).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(lockSkus.mock.calls[0][1]).toEqual(skuIds);
      expect(lockTargets.mock.calls[0][1]).toEqual(variantIds);

      const order = [lockSkus, lockTargets, capture, refresh].map((spy) => spy.mock.invocationCallOrder[0]);

      expect(order).toEqual([...order].sort((a, b) => a - b));
      jest.restoreAllMocks();
    });
  });

  it('writes nothing when one variant does not exist', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items } = await seed(tx, 2);
      const missing = randomUUID();

      await expect(
        service.upsertMany({ items: [items[0], { ...items[1], variantId: missing }] }),
      ).rejects.toBeInstanceOf(NotFoundError);

      const { skus, matchings } = await written(tx, tag, [...variantIds, missing]);

      expect(skus).toHaveLength(0);
      expect(matchings).toHaveLength(0);
    });
  });

  it('treats an upper case variantId as the same variant', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items } = await seed(tx, 1);

      const response = await service.upsertMany({
        items: [{ ...items[0], variantId: variantIds[0].toUpperCase(), expectedLinks: [] }],
      });

      expect(response.data).toMatchObject([{ variantId: variantIds[0], exists: true }]);
      expect((await written(tx, tag, variantIds)).links).toHaveLength(1);
    });
  });

  it('accepts one sku referenced in different letter cases', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 2);
      const { variantIds, items } = seeded;
      const [sku] = await seedSkus(tx, seeded, 1);

      await service.upsertMany({
        items: [
          { ...items[0], links: [{ skuId: sku.id }] },
          { ...items[1], links: [{ skuId: sku.id.toUpperCase() }] },
        ],
      });

      expect((await linkRows(tx, variantIds)).map((link) => link.skuId)).toEqual([sku.id, sku.id]);
    });
  });

  it('accepts an upper case supplier id on a new sku', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items, holder } = await seed(tx, 1);
      const [supplier] = await tx.insert(wmsTables.suppliers).values({ name: tag, isDirectDelivery: true }).returning();
      const newSku = {
        name: `${tag}-0`,
        holderId: holder.id.toUpperCase(),
        stockType: 'drop_shipped' as const,
        supplierIds: [supplier.id.toUpperCase()],
      };

      await service.upsertMany({ items: [{ ...items[0], links: [{ newSku }] }] });

      expect((await written(tx, tag, variantIds)).links).toHaveLength(1);
    });
  });

  it('rejects empty links without a policy', async () => {
    await inRollback(async (tx) => {
      const { variantIds, items } = await seed(tx, 1);

      await service.upsertMany({ items });
      const before = await linkRows(tx, variantIds);

      await expect(service.upsertMany({ items: [{ ...items[0], links: [] }] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(await linkRows(tx, variantIds)).toEqual(before);
    });
  });

  it('clears the links and returns the matching to pending for empty links with a policy', async () => {
    await inRollback(async (tx) => {
      const { variantIds, items } = await seed(tx, 1);

      await service.upsertMany({ items });
      const response = await service.upsertMany({
        items: [{ ...items[0], links: [], policy: { preStockSellable: false } }],
      });

      expect(await linkRows(tx, variantIds)).toHaveLength(0);
      expect(response.data).toMatchObject([{ matching: { status: 'pending', isResolved: false } }]);
    });
  });

  it('refuses an expectNotLive variant in an active version and writes nothing', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items } = await seed(tx, 2);

      await expect(
        service.upsertMany({ items: items.map((item) => ({ ...item, expectNotLive: true })) }),
      ).rejects.toBeInstanceOf(VariantAlreadyLiveError);

      const { skus, links, matchings } = await written(tx, tag, variantIds);

      expect(skus).toHaveLength(0);
      expect(links).toHaveLength(0);
      expect(matchings).toHaveLength(0);
    });
  });

  it('saves an expectNotLive variant that is only in a draft', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items } = await seed(tx, 1, 'draft');

      await service.upsertMany({ items: [{ ...items[0], expectNotLive: true }] });

      expect((await written(tx, tag, variantIds)).links).toHaveLength(1);
    });
  });

  it('refuses an expectNotLive variant when its draft is published at the same moment', async () => {
    const seeded = await dbService.db.transaction((tx) => seed(tx, 1, 'draft'));
    const { tag, holder, profile, master, version, variantIds, items } = seeded;

    try {
      const attempt = await dbService.db.transaction(async (publish) => {
        await lockProductMasters(publish, [master.id]);

        const [{ pid }] = await publish.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
        const save = dbService.db
          .transaction((tx) => service.upsertMany({ items: [{ ...items[0], expectNotLive: true }] }, tx))
          .then(
            () => null,
            (error: unknown) => error,
          );
        const deadline = Date.now() + 5_000;
        let waiting = 0;

        while (waiting === 0 && Date.now() < deadline) {
          const blocked = await dbService.db.execute(
            sql`SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`,
          );

          waiting = blocked.length;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }

        expect(waiting).toBe(1);

        await publish
          .update(productMasterVersions)
          .set({ status: 'active' })
          .where(eq(productMasterVersions.id, version.id));

        return { save };
      });

      expect(await attempt.save).toBeInstanceOf(VariantAlreadyLiveError);

      await dbService.db.transaction(async (tx) => {
        const { skus, matchings } = await written(tx, tag, variantIds);

        expect(skus).toHaveLength(0);
        expect(matchings).toHaveLength(0);
      });
    } finally {
      await dbService.db.delete(productMasters).where(eq(productMasters.id, master.id));
      await dbService.db.delete(productVariants).where(inArray(productVariants.id, variantIds));
      await dbService.db.delete(wmsTables.deliveryProfiles).where(eq(wmsTables.deliveryProfiles.id, profile.id));
      await dbService.db.delete(wmsTables.holders).where(eq(wmsTables.holders.id, holder.id));
    }
  });

  it('keeps an unlinked variant unlinked with an empty pending matching', async () => {
    await inRollback(async (tx) => {
      const { variantIds, items, master } = await seed(tx, 1, 'draft');
      const response = await service.upsertMany({
        items: [{ ...items[0], links: [], keepUnlinked: true, policy: { preStockSellable: false } }],
      });

      expect(await linkRows(tx, variantIds)).toHaveLength(0);
      expect(
        await tx
          .select()
          .from(wmsTables.productMatchings)
          .where(inArray(wmsTables.productMatchings.variantId, variantIds)),
      ).toMatchObject([
        { masterId: master.id, status: 'pending', strategy: null, isResolved: false, preStockSellable: false },
      ]);
      expect(response.data).toMatchObject([{ stockPolicy: { preStockSellable: false } }]);
    });
  });

  it('keeps the stored sale flags of an unlinked variant when they are omitted', async () => {
    await inRollback(async (tx) => {
      const { variantIds, items } = await seed(tx, 1, 'draft');
      await service.upsertMany({
        items: [{ ...items[0], links: [], policy: { preStockSellable: false, alwaysSellableZeroStock: true } }],
      });
      await service.upsertMany({
        items: [{ ...items[0], links: [], keepUnlinked: true, policy: { discontinuing: true } }],
      });

      expect(
        await tx
          .select()
          .from(wmsTables.productMatchings)
          .where(inArray(wmsTables.productMatchings.variantId, variantIds)),
      ).toMatchObject([{ status: 'pending', preStockSellable: false, alwaysSellableZeroStock: true }]);
    });
  });

  async function flagRows(tx: Tx, variantIds: string[]) {
    const [matching] = await tx
      .select({
        preStockSellable: wmsTables.productMatchings.preStockSellable,
        alwaysSellableZeroStock: wmsTables.productMatchings.alwaysSellableZeroStock,
      })
      .from(wmsTables.productMatchings)
      .where(inArray(wmsTables.productMatchings.variantId, variantIds));
    const [policy] = await tx
      .select({
        preStockSellable: wmsTables.salesVariantPolicies.preStockSellable,
        alwaysSellableZeroStock: wmsTables.salesVariantPolicies.alwaysSellableZeroStock,
      })
      .from(wmsTables.salesVariantPolicies)
      .where(inArray(wmsTables.salesVariantPolicies.variantId, variantIds));

    return { matching, policy };
  }

  it('연결을 지우며 판매 값을 함께 보내면 응답과 매칭, 판매 정책 행이 모두 그 값이다', async () => {
    await inRollback(async (tx) => {
      const { variantIds, items } = await seed(tx, 1);
      const cleared = { preStockSellable: false, alwaysSellableZeroStock: false };

      await service.upsertMany({ items: [{ ...items[0], policy: { preStockSellable: true } }] });
      const response = await service.upsertMany({
        items: [{ ...items[0], links: [], policy: { preStockSellable: false } }],
      });

      expect(response.data).toMatchObject([{ stockPolicy: cleared, hasPolicy: true }]);
      expect(await flagRows(tx, variantIds)).toEqual({ matching: cleared, policy: cleared });
    });
  });

  it('재고 구성만 다시 저장하면 재고만큼만 팔기로 둔 값이 그대로다', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 1);
      const [existing] = await seedSkus(tx, seeded, 1);
      const stockBound = { preStockSellable: false, alwaysSellableZeroStock: false };

      await service.upsertMany({ items: [{ ...seeded.items[0], policy: stockBound }] });
      await service.upsert(seeded.variantIds[0], {
        links: [{ skuId: existing.id, quantity: 2 }],
        policy: { preStockSellable: true, alwaysSellableZeroStock: false },
      });

      expect(await linkRows(tx, seeded.variantIds)).toMatchObject([{ skuId: existing.id, quantity: 2 }]);
      expect(await flagRows(tx, seeded.variantIds)).toEqual({ matching: stockBound, policy: stockBound });
    });
  });

  it('새 옵션은 연결하고 판매 중 옵션은 재고만 만든다. 한 요청, 한 트랜잭션이다', async () => {
    await inRollback(async (tx) => {
      const draft = await seed(tx, 2, 'draft');
      const live = await seed(tx, 2);
      const newStocks = live.items.map(({ variantId, links: [link] }) => ({
        variantId,
        newSku: { name: `${link.newSku?.name}`, holderId: live.holder.id, deliveryProfileId: live.profile.id },
      }));
      const response = await service.upsertMany({ items: draft.items, newStocks });

      expect(response.data.map((row) => row.variantId)).toEqual(draft.variantIds);
      expect(response.createdStocks?.map((stock) => stock.variantId)).toEqual(live.variantIds);
      expect(response.createdStocks?.map((stock) => stock.skuName)).toEqual(newStocks.map(({ newSku }) => newSku.name));
      expect((await written(tx, draft.tag, draft.variantIds)).links).toHaveLength(2);
      expect(await written(tx, live.tag, live.variantIds)).toMatchObject({
        skus: [{}, {}],
        links: [],
        matchings: [],
      });
    });
  });

  it('판매 중 옵션의 마지막 재고 이름이 이미 있으면 새 옵션의 재고와 연결까지 모두 되돌린다', async () => {
    await inRollback(async (tx) => {
      const draft = await seed(tx, 2, 'draft');
      const live = await seed(tx, 2);
      const [existing] = await seedSkus(tx, live, 1);
      const newStocks = live.variantIds.map((variantId, index) => ({
        variantId,
        newSku: {
          name: index === 1 ? existing.name : `${live.tag}-${index}`,
          holderId: live.holder.id,
          deliveryProfileId: live.profile.id,
        },
      }));

      await expect(service.upsertMany({ items: draft.items, newStocks })).rejects.toBeInstanceOf(SkuNameTakenError);

      expect(await written(tx, draft.tag, draft.variantIds)).toEqual({ skus: [], links: [], matchings: [] });
      expect((await written(tx, live.tag, live.variantIds)).skus).toEqual([{ code: existing.code }]);
    });
  });

  it('같은 요청을 다시 보내면 두 번째 재고를 만들지 않고 이미 있는 재고를 알려 준다', async () => {
    await inRollback(async (tx) => {
      const live = await seed(tx, 1);
      const newStocks = [
        {
          variantId: live.variantIds[0],
          newSku: { name: `${live.tag}-0`, holderId: live.holder.id, deliveryProfileId: live.profile.id },
        },
      ];
      const first = await service.upsertMany({ items: [], newStocks });
      const again = service.upsertMany({ items: [], newStocks });

      await expect(again).rejects.toBeInstanceOf(SkuNameTakenError);
      await expect(again).rejects.toMatchObject({
        duplicates: [{ name: `${live.tag}-0`, skuIds: [first.createdStocks?.[0].skuId] }],
      });
      expect((await written(tx, live.tag, live.variantIds)).skus).toHaveLength(1);
    });
  });

  it('다른 상품의 옵션을 적은 저장은 거절하고 아무것도 쓰지 않는다', async () => {
    await inRollback(async (tx) => {
      const own = await seed(tx, 1, 'draft');
      const other = await seed(tx, 1, 'draft');
      const attempt = service.upsertMany({ items: [{ ...own.items[0], masterId: other.master.id }] });

      await expect(attempt).rejects.toThrow('상품에 없는 옵션입니다');
      expect(await written(tx, own.tag, own.variantIds)).toEqual({ skus: [], links: [], matchings: [] });
    });
  });

  it('새 재고를 만드는 저장은 옵션 잠금을 5초 남짓만 기다리고, 아무것도 쓰지 않은 채 다시 누르라고 거절한다', async () => {
    await inRollback(async (tx) => {
      const { tag, variantIds, items } = await seed(tx, 1, 'draft');
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => {};
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = dbService.db.transaction(async (other) => {
        await other.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${variantIds[0]}))`);
        locked();
        await held;
      });

      try {
        await isLocked;

        const startedAt = Date.now();

        await expect(service.upsertMany({ items })).rejects.toBeInstanceOf(SkuCreationBusyError);
        expect(Date.now() - startedAt).toBeLessThan(8000);
        expect(await written(tx, tag, variantIds)).toEqual({ skus: [], links: [], matchings: [] });
      } finally {
        release();
        await holder;
      }

      await expect(service.upsertMany({ items })).resolves.toMatchObject({ data: [{ variantId: variantIds[0] }] });
    });
  });

  it('응답은 이 요청이 쓴 값이다', async () => {
    await inRollback(async (tx) => {
      const seeded = await seed(tx, 1, 'draft');
      const [existing] = await seedSkus(tx, seeded, 1);
      const policy = { preStockSellable: false, alwaysSellableZeroStock: false };
      const response = await service.upsertMany({
        items: [{ ...seeded.items[0], links: [{ skuId: existing.id, quantity: 3 }], policy }],
      });

      expect(response.data).toMatchObject([
        { stockPolicy: policy, matching: { links: [{ skuId: existing.id, quantity: 3 }] } },
      ]);
    });
  });

  describe('화면이 재고 번호를 정해 보낸 newStocks 요청', () => {
    async function withCommittedStocks(
      body: (seeded: Awaited<ReturnType<typeof seed>>, newStocks: NewStockItemDto[]) => Promise<void>,
    ) {
      const seeded = await dbService.db.transaction((tx) => seed(tx, 2, 'draft'));
      const { tag, holder, profile, master, variantIds } = seeded;
      const newStocks = variantIds.map((variantId, index) => ({
        variantId,
        newSku: { id: randomUUID(), name: `${tag}-${index}`, holderId: holder.id, deliveryProfileId: profile.id },
      }));

      try {
        await body(seeded, newStocks);
      } finally {
        await dbService.db.transaction(async (tx) => {
          const ownSkus = tx
            .select({ id: wmsTables.skus.id })
            .from(wmsTables.skus)
            .where(eq(wmsTables.skus.holderId, holder.id));
          const ownMatchings = tx
            .select({ id: wmsTables.productMatchings.id })
            .from(wmsTables.productMatchings)
            .where(inArray(wmsTables.productMatchings.variantId, variantIds));

          await tx
            .delete(wmsTables.productVariantSkuLinks)
            .where(inArray(wmsTables.productVariantSkuLinks.productMatchingId, ownMatchings));
          await tx.delete(wmsTables.productMatchings).where(inArray(wmsTables.productMatchings.variantId, variantIds));
          await tx
            .delete(wmsTables.salesVariantPolicies)
            .where(inArray(wmsTables.salesVariantPolicies.variantId, variantIds));
          await tx
            .delete(wmsTables.productSellableQuantityProjections)
            .where(inArray(wmsTables.productSellableQuantityProjections.variantId, variantIds));
          await tx.delete(wmsTables.skuBarcodes).where(inArray(wmsTables.skuBarcodes.skuId, ownSkus));
          await tx.delete(wmsTables.skus).where(eq(wmsTables.skus.holderId, holder.id));
          await tx.delete(productMasters).where(eq(productMasters.id, master.id));
          await tx.delete(productVariants).where(inArray(productVariants.id, variantIds));
          await tx.delete(wmsTables.deliveryProfiles).where(eq(wmsTables.deliveryProfiles.id, profile.id));
          await tx.delete(wmsTables.holders).where(eq(wmsTables.holders.id, holder.id));
        });
      }
    }

    const send = (dto: BulkUpsertMatchingDto) => dbService.db.transaction((tx) => service.upsertMany(dto, tx));
    const read = (tag: string, variantIds: string[]) => dbService.db.transaction((tx) => written(tx, tag, variantIds));
    const outcomeOf = (attempt: Promise<unknown>) =>
      attempt.then(
        () => null,
        (error: unknown) => error,
      );

    it('커밋된 뒤 다른 트랜잭션에서 같은 요청이 오면 같은 재고를 돌려주고, 연결은 만들지 않는다', async () => {
      await withCommittedStocks(async ({ tag, variantIds }, newStocks) => {
        const first = await send({ items: [], newStocks });
        const again = await send({ items: [], newStocks });

        expect(first.createdStocks?.map((stock) => stock.skuId)).toEqual(newStocks.map(({ newSku }) => newSku.id));
        expect(again).toEqual(first);
        expect(await read(tag, variantIds)).toMatchObject({ skus: [{}, {}], links: [], matchings: [] });
      });
    });

    it('사람이 끊은 연결은 다시 온 요청이 되살리지 않는다', async () => {
      await withCommittedStocks(async ({ tag, master, variantIds }, newStocks) => {
        const [variantId] = variantIds;
        const first = await send({ items: [], newStocks });
        const [matching] = await dbService.db
          .insert(wmsTables.productMatchings)
          .values({ variantId, masterId: master.id })
          .returning();

        await dbService.db
          .insert(wmsTables.productVariantSkuLinks)
          .values({ productMatchingId: matching.id, skuId: newStocks[0].newSku.id ?? '', quantity: 1 });
        await dbService.db
          .delete(wmsTables.productVariantSkuLinks)
          .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, matching.id));

        expect(await send({ items: [], newStocks })).toEqual(first);
        expect(await read(tag, variantIds)).toMatchObject({ skus: [{}, {}], links: [], matchings: [{ variantId }] });
      });
    });

    it('첫 요청이 커밋되기 전에 같은 요청이 오면 기다렸다가 같은 재고를 돌려준다', async () => {
      await withCommittedStocks(async ({ tag, variantIds }, newStocks) => {
        const { first, repeat } = await dbService.db.transaction(async (tx) => {
          const first = await service.upsertMany({ items: [], newStocks }, tx);
          const [{ pid }] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
          const repeat = outcomeOf(send({ items: [], newStocks }).then((response) => expect(response).toEqual(first)));
          const deadline = Date.now() + 4_000;
          let waiting = 0;

          while (waiting === 0 && Date.now() < deadline) {
            const blocked = await dbService.db.execute(
              sql`SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`,
            );

            waiting = blocked.length;
            await new Promise((resolve) => setTimeout(resolve, 10));
          }

          expect(waiting).toBe(1);

          return { first, repeat: { result: repeat } };
        });

        expect(first.createdStocks).toHaveLength(2);
        expect(await repeat.result).toBeNull();
        expect((await read(tag, variantIds)).skus).toHaveLength(2);
      });
    });

    it('첫 요청이 되돌려졌으면 다시 온 요청이 전부 만든다', async () => {
      await withCommittedStocks(async ({ tag, variantIds }, newStocks) => {
        await expect(
          dbService.db.transaction(async (tx) => {
            await service.upsertMany({ items: [], newStocks }, tx);
            throw new Rollback();
          }),
        ).rejects.toThrow(Rollback);
        expect((await read(tag, variantIds)).skus).toEqual([]);

        const again = await send({ items: [], newStocks });

        expect(again.createdStocks?.map((stock) => stock.skuId)).toEqual(newStocks.map(({ newSku }) => newSku.id));
      });
    });

    it('만든 재고 하나가 지워졌거나 일부만 있는 번호면 거절하고 아무것도 만들지 않는다', async () => {
      await withCommittedStocks(async ({ tag, variantIds }, newStocks) => {
        await send({ items: [], newStocks: [newStocks[0]] });
        expect(await outcomeOf(send({ items: [], newStocks }))).toBeInstanceOf(SkuIdTakenError);

        await dbService.db
          .update(wmsTables.skus)
          .set({ isDeleted: true })
          .where(eq(wmsTables.skus.name, `${tag}-0`));
        expect(await outcomeOf(send({ items: [], newStocks: [newStocks[0]] }))).toBeInstanceOf(SkuIdTakenError);
        expect((await read(tag, variantIds)).skus).toHaveLength(1);
      });
    });

    it('연결 저장이 커밋된 뒤 같은 요청이 다시 오면 받아들이고, 그 사이 남이 바꿨으면 거절한다', async () => {
      await withCommittedStocks(async ({ master, variantIds }, newStocks) => {
        const [variantId] = variantIds;
        const [mine, theirs] = newStocks.map(({ newSku }) => newSku.id ?? '');
        const save = (skuId: string, expectedLinks?: { skuId: string; quantity: number }[]) =>
          send({ items: [{ variantId, masterId: master.id, links: [{ skuId, quantity: 1 }], expectedLinks }] });
        const linked = async () =>
          (await dbService.db.transaction((tx) => linkRows(tx, variantIds))).map(({ skuId }) => skuId);

        await send({ items: [], newStocks });
        await save(mine, []);
        await save(mine, []);
        expect(await linked()).toEqual([mine]);

        await save(theirs);
        expect(await outcomeOf(save(mine, []))).toBeInstanceOf(VariantLinksChangedError);
        expect(await linked()).toEqual([theirs]);

        await save(mine, [{ skuId: theirs, quantity: 1 }]);
        expect(await linked()).toEqual([mine]);
      });
    });

    it('같은 새 이름이 연결과 newStocks 에 함께 있으면 아무것도 만들지 않는다', async () => {
      await withCommittedStocks(async ({ tag, variantIds, items }, newStocks) => {
        expect(await outcomeOf(send({ items: [items[0]], newStocks: [newStocks[0]] }))).toBeInstanceOf(BadRequestError);
        expect(await read(tag, variantIds)).toEqual({ skus: [], links: [], matchings: [] });
      });
    });
  });
});
