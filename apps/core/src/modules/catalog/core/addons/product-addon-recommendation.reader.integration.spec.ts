jest.mock(
  '@packages/event-contracts',
  () => jest.requireActual<typeof import('@packages/event-contracts')>('@packages/event-contracts/index'),
  { virtual: true },
);

import { randomUUID } from 'crypto';
import { eq, inArray } from 'drizzle-orm';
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
  productMasters,
  productVariants,
} from '../../schema/catalog.schema';
import {
  productSellableQuantityProjections,
  salesOrderLines,
  salesOrders,
} from '../../../inventory/schema/inventory.schema';
import type { ProductAddonRecommendationReader } from './product-addon-recommendation.reader';

/**
 * 실행: `REQUIRE_ADDON_RECOMMENDATION_DB=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5432/addon_recommendation_scratch jest --runInBand --forceExit <이 파일>`
 * 전용 scratch DB `addon_recommendation_scratch` — 롤백이 아니라 커밋한다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.REQUIRE_ADDON_RECOMMENDATION_DB === '1' && !DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the addon recommendation integration suite.');
}

if (DATABASE_URL && !/addon_recommendation_scratch/.test(DATABASE_URL)) {
  throw new Error(
    '이 스위트는 커밋하므로 전용 scratch DB(addon_recommendation_scratch)에서만 돌린다. ' +
      `현재 DATABASE_URL 이 가리키는 곳: ${DATABASE_URL.replace(/\/\/[^@]*@/, '//***@')}`,
  );
}

const describeIfDb = DATABASE_URL ? describe : describe.skip;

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
  ): Promise<{ masterId: string; versionId: string; variantId: string }> {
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

    const [row] = await db.run((trx) =>
      trx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(eq(productMasterVariants.versionId, draft.id)),
    );

    return { masterId: draft.masterId, versionId: draft.id, variantId: row.variantId };
  }

  async function seedOrder(variantIds: string[], status: 'pending' | 'cancelled' = 'pending'): Promise<void> {
    const [order] = await db.run((trx) =>
      trx
        .insert(salesOrders)
        .values({
          channelOrderId: `rec-${randomUUID()}`,
          salesChannel: 'medusa',
          status,
          shippingAddress: {},
          orderDate: new Date(),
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
    const owner = await seedProduct('본품', 30000);
    const often = await seedProduct('자주 함께', 2000);
    const once = await seedProduct('한 번 함께', 1000);
    const deleted = await seedProduct('삭제된 상품', 1000);
    const unpublished = await seedProduct('판매중지 상품', 1000);
    const sibling = await seedProduct('같은 카테고리', 5000);
    const category = await seedCategory();

    await assignCategory(owner, category, true);
    await assignCategory(sibling, category, true);
    await assignCategory(deleted, category, true);
    await assignCategory(unpublished, category, false);

    await seedOrder([owner.variantId, often.variantId, once.variantId]);
    await seedOrder([owner.variantId, often.variantId, deleted.variantId, unpublished.variantId]);
    await seedOrder([owner.variantId, once.variantId], 'cancelled');
    await seedOrder([often.variantId, once.variantId]);

    await masters.deleteMaster(deleted.masterId, randomUUID());
    await versions.unpublishMaster(unpublished.masterId, randomUUID());

    const result = await reader.recommend(owner.masterId);

    expect(result.map((r) => [r.productName, r.reason, r.coOrderCount])).toEqual([
      ['자주 함께', 'co_ordered', 2],
      ['한 번 함께', 'co_ordered', 1],
      ['같은 카테고리', 'same_category', null],
    ]);
    expect(result[0]).toMatchObject({
      masterId: often.masterId,
      variantId: often.variantId,
      price: 2000,
      isAddonOnly: false,
    });
  });

  it('주문 이력도 카테고리도 없는 본품은 빈 배열이다', async () => {
    const lonely = await seedProduct('외톨이 본품', 10000);

    await expect(reader.recommend(lonely.masterId)).resolves.toEqual([]);
  });
});
