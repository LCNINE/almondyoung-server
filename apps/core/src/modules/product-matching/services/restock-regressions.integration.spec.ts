import { createModel3dProjectionStub } from './__fixtures__/model3d-projection.stub';
import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { Test } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { mergedSchema } from '../../../platform/database/merged-schema';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import {
  productMasters,
  productMasterVersions,
  productMasterVariants,
  productVariants,
} from '../../catalog/schema/catalog.schema';
import { ProductModel3dProjection } from '../../catalog/core/products/services/product-model3d-projection';
import { FulfillmentOrderCreationBacklogService } from '../../fulfillment/backlog/fulfillment-order-creation-backlog.service';
import { ProductSellableQuantityService } from '../../inventory/product-sellable-quantity/services/product-sellable-quantity.service';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { InboundReceiptKernel } from '../../inventory/inbound/kernel/inbound-receipt.kernel';
import { buildWiring, Database, inRollbackTx } from '../../inventory/inbound/services/__fixtures__/inbound-harness';
import { ResolveMatchingDto, StockPolicyDto } from '../dto/resolve-matching.dto';
import { UpdateVariantStockPolicyDto } from '../dto/variant-matching-batch.dto';
import { MatchingLinkResolver } from './matching-link-resolver';
import { ProductMatchingService } from './product-matching.service';
import { ProductSkuMappingService } from './product-sku-mapping.service';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('재입고 일정 회귀 (PostgreSQL integration)', () => {
  let client: postgres.Sql;
  let db: Database;

  beforeAll(() => {
    client = postgres(process.env.DATABASE_URL!, { max: 1 });
    db = drizzle(client, { schema: mergedSchema });
  });

  afterAll(async () => {
    await client.end();
  });

  async function seed(tx: DbTx) {
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: randomUUID(), type: 'domestic', isSellable: true })
      .returning();
    const [holder] = await tx.insert(wmsTables.holders).values({ name: randomUUID() }).returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'restock-regression', code: randomUUID(), holderId: holder.id })
      .returning();
    const [master] = await tx.insert(productMasters).values({}).returning();
    const [version] = await tx
      .insert(productMasterVersions)
      .values({ masterId: master.id, status: 'active' })
      .returning();
    const [variant] = await tx.insert(productVariants).values({ variantName: 'restock-regression' }).returning();

    await tx
      .insert(productMasterVariants)
      .values({ masterId: master.id, versionId: version.id, variantId: variant.id });

    const [matching] = await tx
      .insert(wmsTables.productMatchings)
      .values({ variantId: variant.id, masterId: master.id, status: 'matched', strategy: 'variant', isResolved: true })
      .returning();

    await tx.insert(wmsTables.productVariantSkuLinks).values({ productMatchingId: matching.id, skuId: sku.id });
    await tx.insert(wmsTables.salesVariantPolicies).values({
      variantId: variant.id,
      availabilityOverride: 'manual_out_of_stock',
      restockDate: '2099-01-01',
      restockApproximate: true,
    });

    return { warehouse, sku, master, variant, matching };
  }

  it('매칭 목록의 정책으로 SKU 구성을 수정해도 수동 재입고 일정이 보존된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seed(tx);
      const wiring = buildWiring(db);
      const matching = new ProductMatchingService(
        wiring.dbService,
        wiring.sellable,
        {} as never,
        {} as never,
        {} as never,
        createModel3dProjectionStub(),
      );
      const mappings = new ProductSkuMappingService(
        wiring.dbService as never,
        wiring.sellable,
        { wakeBacklogsWaitingForVariant: () => Promise.resolve(0) } as never,
        { resolve: (links: Array<{ skuId: string; quantity: number }>) => Promise.resolve(links) } as never,
        createModel3dProjectionStub(),
      );
      const result = await matching.getMatchings({}, tx);
      const row = result.data.find((item) => item.variantId === fixture.variant.id)!;

      expect(row.stockPolicy).toMatchObject({ restockDate: '2099-01-01', restockApproximate: true });

      await mappings.upsert(
        fixture.variant.id,
        {
          masterId: fixture.master.id,
          links: [{ skuId: fixture.sku.id, quantity: 2 }],
          policy: row.stockPolicy,
        },
        tx,
      );

      const [policy] = await tx
        .select()
        .from(wmsTables.salesVariantPolicies)
        .where(eq(wmsTables.salesVariantPolicies.variantId, fixture.variant.id));

      expect(policy).toMatchObject({ restockDate: '2099-01-01', restockApproximate: true });
    });
  });

  it.each([
    ['품절로 표시', { availabilityOverride: 'manual_out_of_stock' as const, comingSoonDate: null }],
    ['출시 예정', { availabilityOverride: 'coming_soon' as const, comingSoonDate: '2099-03-03' }],
  ])('검증 파이프를 지난 재입고일 저장은 %s 를 풀지 않는다', async (_name, stored) => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seed(tx);
      const wiring = buildWiring(db);
      const mappings = new ProductSkuMappingService(
        wiring.dbService as never,
        wiring.sellable,
        { wakeBacklogsWaitingForVariant: () => Promise.resolve(0) } as never,
        { resolve: (links: Array<{ skuId: string; quantity: number }>) => Promise.resolve(links) } as never,
        createModel3dProjectionStub(),
      );

      await tx
        .update(wmsTables.salesVariantPolicies)
        .set(stored)
        .where(eq(wmsTables.salesVariantPolicies.variantId, fixture.variant.id));

      const dto: UpdateVariantStockPolicyDto = await createGlobalValidationPipe().transform(
        { restockDate: '2099-05-05', restockApproximate: false },
        { type: 'body', metatype: UpdateVariantStockPolicyDto },
      );

      await mappings.updateVariantStockPolicy(fixture.variant.id, dto, tx);

      const [policy] = await tx
        .select()
        .from(wmsTables.salesVariantPolicies)
        .where(eq(wmsTables.salesVariantPolicies.variantId, fixture.variant.id));

      expect(policy).toMatchObject({ ...stored, restockDate: '2099-05-05', restockApproximate: false });
    });
  });

  describe.each([
    ['품절로 표시', { availabilityOverride: 'manual_out_of_stock' as const, comingSoonDate: null }],
    ['출시 예정', { availabilityOverride: 'coming_soon' as const, comingSoonDate: '2099-03-03' }],
  ])('판매 플래그만 보낸 매칭 저장은 %s 를 풀지 않는다', (_mark, stored) => {
    it.each(['재고 연결', '재고 안 쓰는 상품', '판매 정책'])('%s', async (route) => {
      await inRollbackTx(db, async (tx) => {
        const fixture = await seed(tx);
        const wiring = buildWiring(db);
        const moduleRef = await Test.createTestingModule({
          providers: [
            ProductMatchingService,
            { provide: DbService, useValue: wiring.dbService },
            { provide: ProductSellableQuantityService, useValue: wiring.sellable },
            {
              provide: FulfillmentOrderCreationBacklogService,
              useValue: { wakeBacklogsWaitingForVariant: async () => 0 },
            },
            { provide: AuditService, useValue: { log: async () => undefined } },
            { provide: MatchingLinkResolver, useValue: { resolve: async (links: unknown[]) => links } },
            { provide: ProductModel3dProjection, useValue: createModel3dProjectionStub() },
          ],
        }).compile();
        const service = moduleRef.get(ProductMatchingService);
        const pipe = createGlobalValidationPipe();
        const flags = { preStockSellable: true, alwaysSellableZeroStock: false };
        // 보낸 값과도 DB 기본값과도 다르게 두어야 지킨 것과 덮어쓴 것이 갈린다.
        const storedFlags = { preStockSellable: false, alwaysSellableZeroStock: true };
        const expectedFlags = route === '재고 연결' ? storedFlags : flags;

        await tx
          .update(wmsTables.salesVariantPolicies)
          .set({ ...stored, ...storedFlags })
          .where(eq(wmsTables.salesVariantPolicies.variantId, fixture.variant.id));
        await tx
          .update(wmsTables.productMatchings)
          .set(storedFlags)
          .where(eq(wmsTables.productMatchings.id, fixture.matching.id));

        if (route === '판매 정책') {
          const dto: StockPolicyDto = await pipe.transform(flags, { type: 'body', metatype: StockPolicyDto });

          await service.updateStockPolicy(fixture.matching.id, dto, tx);
        } else {
          await tx
            .delete(wmsTables.productVariantSkuLinks)
            .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, fixture.matching.id));
          await tx
            .update(wmsTables.productMatchings)
            .set({ status: 'pending', strategy: null, isResolved: false })
            .where(eq(wmsTables.productMatchings.id, fixture.matching.id));

          const target =
            route === '재고 연결'
              ? { strategy: 'variant', links: [{ skuId: fixture.sku.id, quantity: 1 }] }
              : { strategy: 'void', resolveAsVoid: true };
          const dto: ResolveMatchingDto = await pipe.transform(
            { ...target, ignore: false, isGift: false, stockPolicy: flags },
            { type: 'body', metatype: ResolveMatchingDto },
          );

          await service.resolveMatchingPending(fixture.matching.id, dto, tx);
        }

        const [policy] = await tx
          .select()
          .from(wmsTables.salesVariantPolicies)
          .where(eq(wmsTables.salesVariantPolicies.variantId, fixture.variant.id));

        const [matching] = await tx
          .select()
          .from(wmsTables.productMatchings)
          .where(eq(wmsTables.productMatchings.id, fixture.matching.id));

        expect(matching).toMatchObject(expectedFlags);

        if (route !== '판매 정책') {
          const isLinked = route === '재고 연결';
          const links = await tx
            .select({
              skuId: wmsTables.productVariantSkuLinks.skuId,
              quantity: wmsTables.productVariantSkuLinks.quantity,
            })
            .from(wmsTables.productVariantSkuLinks)
            .where(eq(wmsTables.productVariantSkuLinks.productMatchingId, fixture.matching.id));

          expect(matching).toMatchObject({
            status: 'matched',
            strategy: isLinked ? 'variant' : 'void',
            isResolved: true,
          });
          expect(links).toEqual(isLinked ? [{ skuId: fixture.sku.id, quantity: 1 }] : []);
        }

        expect(policy).toMatchObject({
          ...stored,
          ...expectedFlags,
          inventoryManagement: false,
          restockDate: '2099-01-01',
          restockApproximate: true,
        });
      });
    });
  });

  it('수동 품절 중 입고되면 재입고 일정만 해제하고 판매 차단은 유지한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await seed(tx);
      const wiring = buildWiring(db);

      await wiring.sellable.recalculateAndPublishForVariant(fixture.variant.id, tx);

      const kernel = new InboundReceiptKernel(wiring.command, wiring.location, wiring.eventStore, wiring.guard);

      await kernel.recordArrival(
        {
          source: 'direct',
          method: 'simple',
          warehouseId: fixture.warehouse.id,
          reason: 'simple_inbound',
          lines: [{ skuId: fixture.sku.id, quantity: 1, eventKey: randomUUID() }],
        },
        tx,
      );

      const [policy] = await tx
        .select()
        .from(wmsTables.salesVariantPolicies)
        .where(eq(wmsTables.salesVariantPolicies.variantId, fixture.variant.id));
      const projection = await wiring.sellable.getByVariantId(fixture.variant.id, tx);

      expect(policy).toMatchObject({
        restockDate: null,
        restockApproximate: false,
        availabilityOverride: 'manual_out_of_stock',
      });
      expect(projection).toMatchObject({
        stockBoundQuantity: 1,
        sellableQuantity: 0,
        isSellable: false,
        inboundDate: null,
        reason: 'MANUAL_OUT_OF_STOCK',
      });
    });
  });
});
