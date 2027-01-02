// jest moduleNameMapper 가 bare `@packages/event-contracts` 를 못 잡아 module-not-found 로 죽는다.
// 매핑되는 서브패스로 requireActual 하는 것이 이 레포의 상시 우회다
// (bulk-session-draft.integration.spec.ts 헤더 참고).
jest.mock(
  '@packages/event-contracts',
  () => jest.requireActual<typeof import('@packages/event-contracts')>('@packages/event-contracts/index'),
  { virtual: true },
);

import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { TestingModule } from '@nestjs/testing';
import type { DbService } from '@app/db';
import type { ProductAddonReader } from './product-addon.reader';
import { outbox_events } from '@app/events';
import {
  type PimSchema,
  pricingRules,
  productMasterPricingRules,
  productMasterVariants,
  productMasterVersions,
  productMasters,
  productImages,
  productOptionValues,
  productOptionValueDisplays,
  productOptionGroupDisplays,
  productVariants,
  variantOptionValues,
} from '../../schema/catalog.schema';
// 아웃박스는 공용 `event.outbox_events` 다 (6-C-2 회수, 6-C-4 가 옛 테이블 삭제).
import { productSellableQuantityProjections } from '../../../inventory/schema/inventory.schema';

/**
 * 추가 상품 reader 의 옵션 표기를 실 Postgres + 실 Nest DI 로 구동한다. 검증 대상이 SQL 조인
 * 범위라 DB 를 목으로 두면 아무것도 확인하지 못한다.
 *
 * 실행: `REQUIRE_ADDON_READER_DB=1 DATABASE_URL=postgresql://postgres:postgres@localhost:5432/addon_reader_scratch jest --runInBand --forceExit <이 파일>`
 * 전용 scratch DB `addon_reader_scratch` — 롤백이 아니라 커밋한다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.REQUIRE_ADDON_READER_DB === '1' && !DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the addon reader integration suite.');
}

// 커밋하는 스위트라 대상 DB 를 이름으로 못 박는다 — 개발용 DB 를 잡으면 진짜 상품이 생겼다 지워지고,
// 도중에 크래시하면 남는다.
if (DATABASE_URL && !/addon_reader_scratch/.test(DATABASE_URL)) {
  throw new Error(
    '이 스위트는 커밋하므로 전용 scratch DB(addon_reader_scratch)에서만 돌린다. ' +
      `현재 DATABASE_URL 이 가리키는 곳: ${DATABASE_URL.replace(/\/\/[^@]*@/, '//***@')}`,
  );
}

const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('추가 상품 옵션 표기 (실 Postgres)', () => {
  let moduleRef: TestingModule;
  let db: DbService<PimSchema>;
  let masters: import('../products/services/product-masters.service').ProductMastersService;
  let versions: import('../products/services/product-versions.service').ProductVersionsService;
  let pricing: import('../pricing/pricing.service').PricingService;
  let reader: ProductAddonReader;
  let variants: import('../products/services/product-variants.service').ProductVariantsService;

  const createdMasterIds = new Set<string>();

  beforeAll(async () => {
    process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? 'addon-reader-spec-secret';
    process.env.KAFKA_BROKERS = process.env.KAFKA_BROKERS ?? 'localhost:9092';
    process.env.KAFKA_BOOTSTRAP_TOPICS = process.env.KAFKA_BOOTSTRAP_TOPICS ?? 'false';
    process.env.FULFILLMENT_WORKFLOW_MODE = process.env.FULFILLMENT_WORKFLOW_MODE ?? 'maintenance';
    process.env.TENANT_GATE_MODE = process.env.TENANT_GATE_MODE ?? 'warn';
    process.env.TENANT_LIST =
      process.env.TENANT_LIST ??
      JSON.stringify([
        { id: '1', slug: 'one', coreDb: 'addon_reader_scratch', publicBucket: 'b-one', privateBucket: 'b-one' },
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
    const { ProductAddonReader: AddonReaderClass } = await import('./product-addon.reader');
    const { PricingService } = await import('../pricing/pricing.service');
    const { ProductVariantsService } = await import('../products/services/product-variants.service');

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
        // 앱에서는 InventoryModule 이 전역으로 등록하는 publisher 다
        EventsModule.forApp({ publishes: [INVENTORY_STREAM], serviceName: 'almondyoung', enableDLQ: true }),
        CatalogModule,
      ],
    }).compile();

    db = moduleRef.get<DbService<PimSchema>>(DbService, { strict: false });
    masters = moduleRef.get(ProductMastersService, { strict: false });
    versions = moduleRef.get(ProductVersionsService, { strict: false });
    pricing = moduleRef.get(PricingService, { strict: false });
    reader = moduleRef.get(AddonReaderClass, { strict: false });
    variants = moduleRef.get(ProductVariantsService, { strict: false });
  });

  afterAll(async () => {
    if (db) {
      const masterIds = [...createdMasterIds];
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
        if (masterIds.length > 0) {
          await trx.delete(productMasters).where(inArray(productMasters.id, masterIds));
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

  // ─────────────────────────── 픽스처 ───────────────────────────

  /** 발행까지 끝난 상품 하나. 손으로 INSERT 하면 실제 행 모양과 갈라져 거짓 초록이 된다. */
  async function seedProduct(opts: {
    name: string;
    basePrice: number;
    membershipPrice?: number;
    options?: Array<{ group: string; values: string[] }>;
  }): Promise<{ masterId: string; versionId: string }> {
    const draft = await masters.createMaster(randomUUID());
    createdMasterIds.add(draft.masterId);

    await masters.updateVersion(
      draft.id,
      {
        name: opts.name,
        brand: '테스트브랜드',
        productCode: `SKU-${randomUUID().slice(0, 8)}`,
        seller: '본사',
        productType: 'regular_sale',
        fulfillmentKind: 'physical',
        ...(opts.options
          ? {
              optionDiff: {
                add: opts.options.map((group, groupIndex) => ({
                  displayName: group.group,
                  sortOrder: groupIndex,
                  values: group.values.map((value, valueIndex) => ({
                    displayName: value,
                    sortOrder: valueIndex,
                  })),
                })),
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
          operationValue: opts.basePrice,
        },
      ],
      membershipPriceRules:
        opts.membershipPrice === undefined
          ? []
          : [
              {
                layer: 'membership_price',
                order: 1,
                scopeType: 'all_variants',
                operationType: 'override',
                operationValue: opts.membershipPrice,
              },
            ],
    });

    await versions.publishVersion(draft.id, randomUUID());

    return { masterId: draft.masterId, versionId: draft.id };
  }

  /** 쓰기 경로는 variant_name 을 채우므로(예: '블루 × 100ml') 비워야 옵션 표시명 조인이 돈다. */
  async function clearVariantNames(versionId: string): Promise<void> {
    const rows = await db.run((trx) =>
      trx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(eq(productMasterVariants.versionId, versionId)),
    );
    await db.run((trx) =>
      trx
        .update(productVariants)
        .set({ variantName: null })
        .where(
          inArray(
            productVariants.id,
            rows.map((row) => row.variantId),
          ),
        ),
    );
  }

  /**
   * 두 상품이 같은 옵션 값 행을 공유하게 만든다(스키마상 허용). 이 상태에서 표시명 조인을
   * versionIds 전체로 걸면 서로의 이름이 붙는다.
   */
  async function shareOptionValueRows(versionIdA: string, versionIdB: string): Promise<void> {
    await clearVariantNames(versionIdA);
    await clearVariantNames(versionIdB);

    const [sharedValue] = await db.run((trx) =>
      trx
        .select({ optionValueId: productOptionValueDisplays.optionValueId })
        .from(productOptionValueDisplays)
        .where(eq(productOptionValueDisplays.versionId, versionIdA)),
    );
    const [valueOfB] = await db.run((trx) =>
      trx
        .select({ optionValueId: productOptionValueDisplays.optionValueId, id: productOptionValueDisplays.id })
        .from(productOptionValueDisplays)
        .where(eq(productOptionValueDisplays.versionId, versionIdB)),
    );
    const [groupOfB] = await db.run((trx) =>
      trx
        .select({ id: productOptionGroupDisplays.id })
        .from(productOptionGroupDisplays)
        .where(eq(productOptionGroupDisplays.versionId, versionIdB)),
    );
    const [sharedGroup] = await db.run((trx) =>
      trx
        .select({ optionGroupId: productOptionValues.optionGroupId })
        .from(productOptionValues)
        .where(eq(productOptionValues.id, sharedValue.optionValueId)),
    );

    // 하나의 option_value_id 에 A 버전용 '빨강', B 버전용 '파랑' 표시명이 동시에 존재하게 된다.
    await db.run(async (trx) => {
      await trx
        .update(variantOptionValues)
        .set({ optionValueId: sharedValue.optionValueId })
        .where(eq(variantOptionValues.optionValueId, valueOfB.optionValueId));
      await trx
        .update(productOptionValueDisplays)
        .set({ optionValueId: sharedValue.optionValueId })
        .where(eq(productOptionValueDisplays.id, valueOfB.id));
      await trx
        .update(productOptionGroupDisplays)
        .set({ optionGroupId: sharedGroup.optionGroupId })
        .where(eq(productOptionGroupDisplays.id, groupOfB.id));
    });
  }

  async function variantIdOf(versionId: string): Promise<string> {
    const [row] = await db.run((trx) =>
      trx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(eq(productMasterVariants.versionId, versionId)),
    );

    return row.variantId;
  }

  it('옵션 값 행을 공유하는 연결 상품이 서로의 옵션 표기를 가져오지 않는다', async () => {
    const owner = await seedProduct({ name: '추가 상품 소유 상품', basePrice: 30000 });
    const productA = await seedProduct({
      name: '연결 A',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강'] }],
    });
    const productB = await seedProduct({
      name: '연결 B',
      basePrice: 20000,
      options: [{ group: '색상', values: ['파랑'] }],
    });
    await shareOptionValueRows(productA.versionId, productB.versionId);

    const variantA = await variantIdOf(productA.versionId);
    const variantB = await variantIdOf(productB.versionId);
    const draftId = (await versions.createDraftVersion(owner.versionId, randomUUID())).id;
    await db.run((trx) =>
      trx
        .update(productMasterVersions)
        .set({
          addons: [
            { masterId: productA.masterId, variantId: variantA, label: null, sortOrder: 0 },
            { masterId: productB.masterId, variantId: variantB, label: null, sortOrder: 1 },
          ],
        })
        .where(eq(productMasterVersions.id, draftId)),
    );

    const views = await reader.viewsForVersion(owner.masterId, draftId);

    expect(views.map((v) => v.optionText)).toEqual(['빨강', '파랑']);
    expect(views.map((v) => v.productName)).toEqual(['연결 A', '연결 B']);
  });

  async function addonsOf(versionId: string) {
    const [row] = await db.run((trx) =>
      trx
        .select({ addons: productMasterVersions.addons })
        .from(productMasterVersions)
        .where(eq(productMasterVersions.id, versionId)),
    );

    return row.addons;
  }

  async function activeVersionChangedCount(masterId: string): Promise<number> {
    const rows = await db.run((trx) =>
      trx
        .select({ id: outbox_events.id })
        .from(outbox_events)
        .where(
          and(
            eq(outbox_events.aggregateId, masterId),
            eq(outbox_events.eventType, 'ProductMasterActiveVersionChanged'),
          ),
        ),
    );

    return rows.length;
  }

  it('추가 상품의 품목이 새 id 로 갈리면 연결한 상품의 활성 버전과 초안이 새 id 를 가리킨다', async () => {
    const linked = await seedProduct({
      name: '포장 상자',
      basePrice: 2000,
      options: [{ group: '크기', values: ['대형'] }],
    });
    const owner = await seedProduct({ name: '본품', basePrice: 30000 });
    const oldVariantId = await variantIdOf(linked.versionId);

    const ownerDraft = (await versions.createDraftVersion(owner.versionId, randomUUID())).id;
    await db.run((trx) =>
      trx
        .update(productMasterVersions)
        .set({ addons: [{ masterId: linked.masterId, variantId: oldVariantId, label: null, sortOrder: 0 }] })
        .where(eq(productMasterVersions.id, ownerDraft)),
    );
    await versions.publishVersion(ownerDraft, randomUUID());
    const ownerNextDraft = (await versions.createDraftVersion(ownerDraft, randomUUID())).id;
    await db.run((trx) =>
      trx
        .update(productMasterVersions)
        .set({ addons: [{ masterId: linked.masterId, variantId: oldVariantId, label: '상자', sortOrder: 0 }] })
        .where(eq(productMasterVersions.id, ownerNextDraft)),
    );
    const eventsBefore = await activeVersionChangedCount(owner.masterId);

    const linkedDraft = (await versions.createDraftVersion(linked.versionId, randomUUID())).id;
    const edited = await variants.updateVariantInDraft(linked.masterId, linkedDraft, oldVariantId, {
      variantName: '대형 상자',
    });
    expect(edited.cowed).toBe(true);
    await versions.publishVersion(linkedDraft, randomUUID());

    expect(await addonsOf(ownerDraft)).toEqual([
      { masterId: linked.masterId, variantId: edited.variantId, label: null, sortOrder: 0 },
    ]);
    expect(await addonsOf(ownerNextDraft)).toEqual([
      { masterId: linked.masterId, variantId: edited.variantId, label: '상자', sortOrder: 0 },
    ]);
    expect(await activeVersionChangedCount(owner.masterId)).toBe(eventsBefore + 1);
    await expect(versions.publishVersion(ownerNextDraft, randomUUID())).resolves.toBeUndefined();
  });

  it('판매중지했던 추가 상품을 품목이 갈린 채 다시 게시해도 연결이 새 id 로 옮겨진다', async () => {
    const linked = await seedProduct({
      name: '리본',
      basePrice: 1000,
      options: [{ group: '색상', values: ['빨강'] }],
    });
    const owner = await seedProduct({ name: '꽃다발', basePrice: 20000 });
    const oldVariantId = await variantIdOf(linked.versionId);

    const ownerDraft = (await versions.createDraftVersion(owner.versionId, randomUUID())).id;
    await db.run((trx) =>
      trx
        .update(productMasterVersions)
        .set({ addons: [{ masterId: linked.masterId, variantId: oldVariantId, label: null, sortOrder: 0 }] })
        .where(eq(productMasterVersions.id, ownerDraft)),
    );
    await versions.publishVersion(ownerDraft, randomUUID());
    await versions.unpublishMaster(linked.masterId, randomUUID());

    const linkedDraft = (await versions.createDraftVersion(linked.versionId, randomUUID())).id;
    const edited = await variants.updateVariantInDraft(linked.masterId, linkedDraft, oldVariantId, {
      variantName: '빨강 리본',
    });
    expect(edited.cowed).toBe(true);
    await versions.publishVersion(linkedDraft, randomUUID());

    expect(await addonsOf(ownerDraft)).toEqual([
      { masterId: linked.masterId, variantId: edited.variantId, label: null, sortOrder: 0 },
    ]);
  });

  it('대표 이미지는 연결 상품 활성 버전의 대표 이미지다', async () => {
    const owner = await seedProduct({ name: '사진 본품', basePrice: 30000 });
    const linked = await seedProduct({ name: '사진 있는 연결 상품', basePrice: 1000 });
    const variantId = await variantIdOf(linked.versionId);
    const oldPrimary = randomUUID();
    const primary = randomUUID();
    const secondary = randomUUID();

    await db.run((trx) =>
      trx.insert(productImages).values({ versionId: linked.versionId, fileId: oldPrimary, isPrimary: true }),
    );

    const nextVersionId = (await versions.createDraftVersion(linked.versionId, randomUUID())).id;
    await versions.publishVersion(nextVersionId, randomUUID());
    await db.run(async (trx) => {
      await trx.delete(productImages).where(eq(productImages.versionId, nextVersionId));
      await trx.insert(productImages).values([
        { versionId: nextVersionId, fileId: secondary, isPrimary: false, sortOrder: 0 },
        { versionId: nextVersionId, fileId: primary, isPrimary: true, sortOrder: 1 },
      ]);
    });

    const ownerDraft = (await versions.createDraftVersion(owner.versionId, randomUUID())).id;
    await db.run((trx) =>
      trx
        .update(productMasterVersions)
        .set({ addons: [{ masterId: linked.masterId, variantId, label: null, sortOrder: 0 }] })
        .where(eq(productMasterVersions.id, ownerDraft)),
    );

    const views = await reader.viewsForVersion(owner.masterId, ownerDraft);

    expect(views.map((v) => v.thumbnail)).toEqual([primary]);
  });
});
