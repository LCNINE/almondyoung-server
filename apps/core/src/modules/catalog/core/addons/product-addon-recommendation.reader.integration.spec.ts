jest.mock(
  '@packages/event-contracts',
  () => jest.requireActual<typeof import('@packages/event-contracts')>('@packages/event-contracts/index'),
  { virtual: true },
);

import { randomUUID } from 'crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import type { TestingModule } from '@nestjs/testing';
import type { DbService } from '@app/db';
import { outbox_events } from '@app/events';
import type { MergedSchema } from '../../../../platform/database/merged-schema';
import {
  pricingRules,
  productCategories,
  productMasterCategories,
  productMasterPricingRules,
  productMasterVariants,
  productMasterVersions,
  productMasters,
  productVariants,
} from '../../schema/catalog.schema';
import {
  productSellableQuantityProjections,
  salesOrderLines,
  salesOrders,
} from '../../../inventory/schema/inventory.schema';
import type { ProductAddonRecommendationReader } from './product-addon-recommendation.reader';

const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.REQUIRE_ADDON_RECOMMENDATION_DB === '1' && !DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the addon recommendation integration suite.');
}

const onScratchDb = Boolean(DATABASE_URL && /addon_recommendation_scratch/.test(DATABASE_URL));

if (process.env.REQUIRE_ADDON_RECOMMENDATION_DB === '1' && !onScratchDb) {
  throw new Error('REQUIRE_ADDON_RECOMMENDATION_DB=1 needs DATABASE_URL to point at addon_recommendation_scratch.');
}

const describeIfDb = onScratchDb ? describe : describe.skip;

describeIfDb('선택 옵션 추천 (실 Postgres)', () => {
  let moduleRef: TestingModule;
  let db: DbService<MergedSchema>;
  let masters: import('../products/services/product-masters.service').ProductMastersService;
  let versions: import('../products/services/product-versions.service').ProductVersionsService;
  let pricing: import('../pricing/pricing.service').PricingService;
  let reader: ProductAddonRecommendationReader;

  const createdMasterIds = new Set<string>();
  const createdOrderIds = new Set<string>();
  const createdCategoryIds = new Set<string>();

  beforeAll(async () => {
    process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? 'addon-recommendation-spec-secret';
    process.env.KAFKA_BROKERS = process.env.KAFKA_BROKERS ?? 'localhost:9092';
    process.env.KAFKA_BOOTSTRAP_TOPICS = process.env.KAFKA_BOOTSTRAP_TOPICS ?? 'false';
    process.env.FULFILLMENT_WORKFLOW_MODE = process.env.FULFILLMENT_WORKFLOW_MODE ?? 'maintenance';
    process.env.TENANT_GATE_MODE = process.env.TENANT_GATE_MODE ?? 'warn';
    process.env.TENANT_LIST =
      process.env.TENANT_LIST ??
      JSON.stringify([
        {
          id: '1',
          slug: 'one',
          coreDb: 'addon_recommendation_scratch',
          publicBucket: 'b-one',
          privateBucket: 'b-one',
        },
      ]);

    const { Test } = await import('@nestjs/testing');
    const { ConfigModule } = await import('@nestjs/config');
    const { DbModule, DbService } = await import('@app/db');
    const { AuthorizationModule, PermissionModule } = await import('@app/authorization');
    const { EventsModule } = await import('@app/events');
    const { INVENTORY_STREAM } = await import('@packages/event-contracts/streams');
    const { TenancyModule } = await import('@app/tenancy');
    const { mergedSchema } = await import('../../../../platform/database/merged-schema');
    const { CatalogModule } = await import('../../catalog.module');
    const { ProductMastersService } = await import('../products/services/product-masters.service');
    const { ProductVersionsService } = await import('../products/services/product-versions.service');
    const { PricingService } = await import('../pricing/pricing.service');
    const { ProductAddonRecommendationReader: ReaderClass } = await import('./product-addon-recommendation.reader');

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
    }).compile();

    db = moduleRef.get<DbService<MergedSchema>>(DbService, { strict: false });
    masters = moduleRef.get(ProductMastersService, { strict: false });
    versions = moduleRef.get(ProductVersionsService, { strict: false });
    pricing = moduleRef.get(PricingService, { strict: false });
    reader = moduleRef.get(ReaderClass, { strict: false });
  });

  afterAll(async () => {
    if (db) {
      const masterIds = [...createdMasterIds];
      const orderIds = [...createdOrderIds];
      const categoryIds = [...createdCategoryIds];
      let variantIds: string[] = [];
      let pricingRuleIds: string[] = [];

      if (masterIds.length > 0) {
        variantIds = (
          await db.run((trx) =>
            trx
              .select({ variantId: productMasterVariants.variantId })
              .from(productMasterVariants)
              .where(inArray(productMasterVariants.masterId, masterIds)),
          )
        ).map((row) => row.variantId);
        pricingRuleIds = (
          await db.run((trx) =>
            trx
              .select({ pricingRuleId: productMasterPricingRules.pricingRuleId })
              .from(productMasterPricingRules)
              .where(inArray(productMasterPricingRules.masterId, masterIds)),
          )
        ).map((row) => row.pricingRuleId);
      }

      await db.run(async (trx) => {
        if (orderIds.length > 0) {
          await trx.delete(salesOrders).where(inArray(salesOrders.id, orderIds));
        }

        if (masterIds.length > 0) {
          await trx.delete(productMasters).where(inArray(productMasters.id, masterIds));
        }

        if (categoryIds.length > 0) {
          await trx.delete(productCategories).where(inArray(productCategories.id, categoryIds));
        }

        if (variantIds.length > 0) {
          await trx
            .delete(productSellableQuantityProjections)
            .where(inArray(productSellableQuantityProjections.variantId, variantIds));
          await trx.delete(productVariants).where(inArray(productVariants.id, variantIds));
        }

        if (pricingRuleIds.length > 0) {
          await trx.delete(pricingRules).where(inArray(pricingRules.id, pricingRuleIds));
        }

        const aggregateIds = [...new Set([...masterIds, ...variantIds])];
        if (aggregateIds.length > 0) {
          await trx.delete(outbox_events).where(inArray(outbox_events.aggregateId, aggregateIds));
        }
      });
    }

    await moduleRef?.close();
  });

  async function seedProduct(
    name: string,
    basePrice: number,
    options?: { group: string; values: string[] },
  ): Promise<{ masterId: string; versionId: string; variantId: string; variantIds: string[] }> {
    const draft = await masters.createMaster(randomUUID());
    createdMasterIds.add(draft.masterId);

    await masters.updateVersion(
      draft.id,
      {
        name,
        brand: '테스트브랜드',
        productCode: `SKU-${randomUUID().slice(0, 8)}`,
        seller: '본사',
        productType: 'regular_sale',
        fulfillmentKind: 'physical',
        ...(options
          ? {
              optionDiff: {
                add: [
                  {
                    displayName: options.group,
                    sortOrder: 0,
                    values: options.values.map((value, index) => ({ displayName: value, sortOrder: index })),
                  },
                ],
              },
            }
          : {}),
      },
      randomUUID(),
    );
    await pricing.replaceVersionRules(draft.id, {
      basePriceRules: [
        {
          layer: 'base_price',
          order: 1,
          scopeType: 'all_variants',
          operationType: 'override',
          operationValue: basePrice,
        },
      ],
      membershipPriceRules: [],
    });
    await versions.publishVersion(draft.id, randomUUID());

    const rows = await db.run((trx) =>
      trx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(eq(productMasterVariants.versionId, draft.id))
        .orderBy(asc(productMasterVariants.createdAt), asc(productMasterVariants.id)),
    );
    const variantIds = rows.map((row) => row.variantId);

    return { masterId: draft.masterId, versionId: draft.id, variantId: variantIds[0], variantIds };
  }

  async function seedOrder(
    variantIds: string[],
    opts: { status?: 'pending' | 'cancelled'; orderDate?: Date } = {},
  ): Promise<void> {
    const [order] = await db.run((trx) =>
      trx
        .insert(salesOrders)
        .values({
          channelOrderId: `rec-${randomUUID()}`,
          salesChannel: 'medusa',
          status: opts.status ?? 'pending',
          shippingAddress: {},
          orderDate: opts.orderDate ?? new Date(),
        })
        .returning({ id: salesOrders.id }),
    );
    createdOrderIds.add(order.id);

    await db.run((trx) =>
      trx
        .insert(salesOrderLines)
        .values(variantIds.map((variantId) => ({ salesOrderId: order.id, variantId, productName: '줄', quantity: 1 }))),
    );
  }

  async function seedCategory(): Promise<string> {
    const [category] = await db.run((trx) =>
      trx
        .insert(productCategories)
        .values({ name: '추천 카테고리', slug: `rec-${randomUUID()}` })
        .returning({ id: productCategories.id }),
    );
    createdCategoryIds.add(category.id);

    return category.id;
  }

  async function assignCategory(
    product: { masterId: string; versionId: string },
    categoryId: string,
    isPrimary: boolean,
  ): Promise<void> {
    await db.run((trx) =>
      trx.insert(productMasterCategories).values({
        masterId: product.masterId,
        versionId: product.versionId,
        categoryId,
        isPrimary,
      }),
    );
  }

  it('함께 주문된 횟수 순으로 돌려주고 같은 카테고리 상품으로 채운다', async () => {
    const owner = await seedProduct('본품', 30000, { group: '크기', values: ['S', 'M'] });
    const [ownerSmall, ownerMedium] = owner.variantIds;
    const often = await seedProduct('자주 함께', 2000);
    const once = await seedProduct('한 번 함께', 1000);
    const deleted = await seedProduct('삭제된 상품', 1000);
    const unpublished = await seedProduct('판매중지 상품', 1000);
    const sibling = await seedProduct('같은 카테고리', 5000);
    const manyOptions = await seedProduct('옵션 많은 같은 카테고리', 3000, {
      group: '색상',
      values: ['빨강', '파랑', '초록', '노랑'],
    });
    const category = await seedCategory();

    await assignCategory(owner, category, true);
    await assignCategory(sibling, category, true);
    await assignCategory(manyOptions, category, false);
    await assignCategory(deleted, category, true);
    await assignCategory(unpublished, category, false);

    await seedOrder([ownerSmall, often.variantId, often.variantId, once.variantId]);
    await seedOrder([ownerMedium, ownerSmall, often.variantId, deleted.variantId, unpublished.variantId]);
    await seedOrder([ownerSmall, once.variantId], { status: 'cancelled' });
    await seedOrder([often.variantId, once.variantId]);

    const longAgo = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    await seedOrder([ownerSmall, once.variantId], { orderDate: longAgo });

    await masters.deleteMaster(deleted.masterId, randomUUID());
    await versions.unpublishMaster(unpublished.masterId, randomUUID());

    const result = await reader.recommend(owner.masterId);
    const coOrdered = result.filter((r) => r.reason === 'co_ordered');
    const sameCategory = result.filter((r) => r.reason === 'same_category');

    expect(result.slice(0, coOrdered.length)).toEqual(coOrdered);
    expect(coOrdered.map((r) => [r.productName, r.coOrderCount])).toEqual([
      ['자주 함께', 2],
      ['한 번 함께', 1],
    ]);
    expect(coOrdered[0]).toMatchObject({
      masterId: often.masterId,
      variantId: often.variantId,
      price: 2000,
      isAddonOnly: false,
    });
    expect(sameCategory.map((r) => [r.productName, r.variantId, r.coOrderCount]).sort()).toEqual(
      [
        ['같은 카테고리', sibling.variantId, null],
        ['옵션 많은 같은 카테고리', manyOptions.variantIds[0], null],
      ].sort(),
    );
    expect(result.some((r) => r.masterId === owner.masterId)).toBe(false);
  });

  it('주문 줄이 아니라 주문 수를 센다', async () => {
    const owner = await seedProduct('본품 두 줄', 30000);
    const repeated = await seedProduct('한 주문에 두 줄', 1000);

    await seedOrder([owner.variantId, repeated.variantId, repeated.variantId]);

    const result = await reader.recommend(owner.masterId);

    expect(result.map((r) => [r.variantId, r.coOrderCount])).toEqual([[repeated.variantId, 1]]);
  });

  it('본품의 다른 옵션만 든 주문도 본품 주문으로 세고, 그 옵션은 추천하지 않는다', async () => {
    const owner = await seedProduct('옵션 있는 본품', 30000, { group: '크기', values: ['S', 'M'] });
    const [, ownerMedium] = owner.variantIds;
    const partner = await seedProduct('짝꿍', 1000);

    await seedOrder([ownerMedium, partner.variantId]);

    const result = await reader.recommend(owner.masterId);

    expect(result.map((r) => [r.variantId, r.reason, r.coOrderCount])).toEqual([[partner.variantId, 'co_ordered', 1]]);
  });

  async function giveOwnAddon(product: { versionId: string }, target: { masterId: string; variantId: string }) {
    await db.run((trx) =>
      trx
        .update(productMasterVersions)
        .set({
          addons: [{ masterId: target.masterId, variantId: target.variantId, label: null, sortOrder: 0 }],
          updatedAt: new Date(),
        })
        .where(eq(productMasterVersions.id, product.versionId)),
    );
  }

  it('선택 옵션이 있는 상품은 함께 주문 추천에서 빠지고 다음 상품이 자리를 채운다', async () => {
    const owner = await seedProduct('함께 주문 본품', 30000);
    const linkTarget = await seedProduct('연결 대상', 500);
    const withAddons = await seedProduct('선택 옵션 있는 상품', 1000);
    const partners: Awaited<ReturnType<typeof seedProduct>>[] = [];

    for (let i = 0; i < 10; i += 1) {
      partners.push(await seedProduct(`함께 ${i}`, 1000));
    }

    await giveOwnAddon(withAddons, linkTarget);

    for (let i = 0; i < 3; i += 1) {
      await seedOrder([owner.variantId, withAddons.variantId]);
    }

    for (const partner of partners) {
      await seedOrder([owner.variantId, partner.variantId]);
    }

    const result = await reader.recommend(owner.masterId);

    expect(result).toHaveLength(10);
    expect(result.every((r) => r.reason === 'co_ordered')).toBe(true);
    expect(result.map((r) => r.masterId).sort()).toEqual(partners.map((p) => p.masterId).sort());
  });

  it('선택 옵션이 있는 상품은 같은 카테고리 추천에서 빠지고 다음 상품이 자리를 채운다', async () => {
    const owner = await seedProduct('카테고리 본품', 30000);
    const linkTarget = await seedProduct('카테고리 밖 연결 대상', 500);
    const category = await seedCategory();
    const siblings: Awaited<ReturnType<typeof seedProduct>>[] = [];

    await assignCategory(owner, category, true);

    for (let i = 0; i < 10; i += 1) {
      const sibling = await seedProduct(`같은 카테고리 ${i}`, 1000);
      await assignCategory(sibling, category, false);
      siblings.push(sibling);
    }

    const withAddons = await seedProduct('가장 최근 선택 옵션 있는 상품', 1000);
    await assignCategory(withAddons, category, true);
    await giveOwnAddon(withAddons, linkTarget);

    const result = await reader.recommend(owner.masterId);

    expect(result).toHaveLength(10);
    expect(result.every((r) => r.reason === 'same_category')).toBe(true);
    expect(result.map((r) => r.masterId).sort()).toEqual(siblings.map((s) => s.masterId).sort());
  });

  it('주문 이력도 카테고리도 없는 본품은 빈 배열이다', async () => {
    const lonely = await seedProduct('외톨이 본품', 10000);

    await expect(reader.recommend(lonely.masterId)).resolves.toEqual([]);
  });
});
