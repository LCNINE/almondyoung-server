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
import { outbox_events } from '@app/events';
import {
  type PimSchema,
  pricingRules,
  productMasterPricingRules,
  productMasterVariants,
  productMasterVersions,
  productMasters,
  productOptionValues,
  productOptionValueDisplays,
  productOptionGroupDisplays,
  productVariants,
  variantOptionValues,
} from '../../../schema/catalog.schema';
// 아웃박스는 공용 `event.outbox_events` 다 (6-C-2 회수, 6-C-4 가 옛 테이블 삭제).
import { productSellableQuantityProjections } from '../../../../inventory/schema/inventory.schema';

/**
 * 목록 API 의 품목 미리보기를 실 Postgres + 실 Nest DI 로 구동한다. 검증 대상이 SQL 자체(윈도우
 * 상한, 표시명 조인 범위)라 DB 를 목으로 두면 아무것도 확인하지 못한다.
 *
 * 실행: `npm run test:variant-preview:integration`
 * 전용 scratch DB `variant_preview_scratch` — 롤백이 아니라 커밋한다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.REQUIRE_VARIANT_PREVIEW_DB === '1' && !DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the variant preview integration suite.');
}

// 커밋하는 스위트라 대상 DB 를 이름으로 못 박는다 — 개발용 DB 를 잡으면 진짜 상품이 생겼다 지워지고,
// 도중에 크래시하면 남는다.
if (DATABASE_URL && !/variant_preview_scratch/.test(DATABASE_URL)) {
  throw new Error(
    '이 스위트는 커밋하므로 전용 scratch DB(variant_preview_scratch)에서만 돌린다. ' +
      `현재 DATABASE_URL 이 가리키는 곳: ${DATABASE_URL.replace(/\/\/[^@]*@/, '//***@')}`,
  );
}

const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('상품 목록 품목 미리보기 (실 Postgres)', () => {
  jest.setTimeout(180_000);

  let moduleRef: TestingModule;
  let db: DbService<PimSchema>;
  let masters: import('./product-masters.service').ProductMastersService;
  let versions: import('./product-versions.service').ProductVersionsService;
  let pricing: import('../../pricing/pricing.service').PricingService;
  let variants: import('./product-variants.service').ProductVariantsService;

  const createdMasterIds = new Set<string>();

  beforeAll(async () => {
    process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? 'variant-preview-spec-secret';
    process.env.KAFKA_BROKERS = process.env.KAFKA_BROKERS ?? 'localhost:9092';
    process.env.KAFKA_BOOTSTRAP_TOPICS = process.env.KAFKA_BOOTSTRAP_TOPICS ?? 'false';
    process.env.FULFILLMENT_WORKFLOW_MODE = process.env.FULFILLMENT_WORKFLOW_MODE ?? 'maintenance';
    process.env.TENANT_GATE_MODE = process.env.TENANT_GATE_MODE ?? 'warn';
    process.env.TENANT_LIST =
      process.env.TENANT_LIST ??
      JSON.stringify([
        { id: '1', slug: 'one', coreDb: 'variant_preview_scratch', publicBucket: 'b-one', privateBucket: 'b-one' },
      ]);

    const { Test } = await import('@nestjs/testing');
    const { ConfigModule } = await import('@nestjs/config');
    const { DbModule, DbService } = await import('@app/db');
    const { AuthorizationModule, PermissionModule } = await import('@app/authorization');
    const { EventsModule } = await import('@app/events');
    const { INVENTORY_STREAM } = await import('@packages/event-contracts/streams');
    const { TenancyModule } = await import('@app/tenancy');
    const { mergedSchema } = await import('../../../../../platform/database/merged-schema');
    const { CatalogModule } = await import('../../../catalog.module');
    const { ProductMastersService } = await import('./product-masters.service');
    const { ProductVersionsService } = await import('./product-versions.service');
    const { PricingService } = await import('../../pricing/pricing.service');
    const { ProductVariantsService } = await import('./product-variants.service');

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

  type VersionUpdate = Parameters<typeof masters.updateVersion>[1];

  async function draftFrom(parentVersionId: string, data: VersionUpdate): Promise<string> {
    const draft = await versions.createDraftVersion(parentVersionId, randomUUID());
    await masters.updateVersion(draft.id, data, randomUUID());

    return draft.id;
  }

  async function publishFrom(parentVersionId: string, data: VersionUpdate): Promise<string> {
    const versionId = await draftFrom(parentVersionId, data);
    await versions.publishVersion(versionId, randomUUID());

    return versionId;
  }

  /** 옵션이 한 축인 버전의 표시명 → 품목·옵션 값 id */
  async function optionsOf(versionId: string) {
    const rows = await db.run((trx) =>
      trx
        .select({
          label: productOptionValueDisplays.displayName,
          variantId: productMasterVariants.variantId,
          optionValueId: productOptionValues.id,
          optionGroupId: productOptionValues.optionGroupId,
        })
        .from(productMasterVariants)
        .innerJoin(variantOptionValues, eq(variantOptionValues.variantId, productMasterVariants.variantId))
        .innerJoin(productOptionValues, eq(productOptionValues.id, variantOptionValues.optionValueId))
        .innerJoin(
          productOptionValueDisplays,
          and(
            eq(productOptionValueDisplays.optionValueId, productOptionValues.id),
            eq(productOptionValueDisplays.versionId, productMasterVariants.versionId),
          ),
        )
        .where(eq(productMasterVariants.versionId, versionId)),
    );
    const byLabel = new Map(rows.map((row) => [row.label, row]));

    return (label: string) => {
      const option = byLabel.get(label);
      if (!option) throw new Error(`옵션이 없다: ${label}`);

      return option;
    };
  }

  function removeOption(option: { optionGroupId: string; optionValueId: string }): VersionUpdate['optionDiff'] {
    return { removeValues: [{ optionGroupId: option.optionGroupId, optionValueIds: [option.optionValueId] }] };
  }

  async function listPreviews(masterIds: string[]) {
    const result = await masters.getMasters({ page: 1, limit: 50, ids: masterIds, mode: 'all' });
    return new Map(
      result.data.map((item) => [item.product.id, { aggregate: item.aggregate, name: item.product.version.name }]),
    );
  }

  // ─────────────────────────── 케이스 ───────────────────────────

  it('옵션 상품은 품목명과 품목별 판매가·멤버십가를 함께 내려준다', async () => {
    const product = await seedProduct({
      name: '미리보기 색상 상품',
      basePrice: 69000,
      membershipPrice: 62000,
      options: [{ group: '색상', values: ['샴페인 골드', '크림슨 레드', '메탈 퍼플'] }],
    });

    const previews = (await listPreviews([product.masterId])).get(product.masterId)!.aggregate;

    expect(previews.variantCount).toBe(3);
    expect(previews.variantPreviews.map((v) => v.name).sort()).toEqual(
      ['메탈 퍼플', '샴페인 골드', '크림슨 레드'].sort(),
    );
    for (const variant of previews.variantPreviews) {
      expect(variant.basePrice).toBe(69000);
      expect(variant.membershipPrice).toBe(62000);
      expect(variant.status).toBe('active');
    }
  });

  it('품목명이 비어 있으면 옵션 표시명을 그룹 정렬 순서대로 이어 만든다', async () => {
    const product = await seedProduct({
      name: '미리보기 2축 상품',
      basePrice: 15000,
      options: [
        { group: '색상', values: ['블루'] },
        { group: '용량', values: ['100ml', '200ml'] },
      ],
    });
    await clearVariantNames(product.versionId);

    const previews = (await listPreviews([product.masterId])).get(product.masterId)!.aggregate;

    expect(previews.variantCount).toBe(2);
    expect(previews.variantPreviews.map((v) => v.name).sort()).toEqual(['블루 / 100ml', '블루 / 200ml'].sort());
  });

  it('옵션 값 행을 공유하는 다른 상품이 같은 페이지에 있어도 표시명이 섞이지 않는다', async () => {
    const productA = await seedProduct({
      name: '표시명 공유 A',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강'] }],
    });
    const productB = await seedProduct({
      name: '표시명 공유 B',
      basePrice: 20000,
      options: [{ group: '색상', values: ['파랑'] }],
    });

    await shareOptionValueRows(productA.versionId, productB.versionId);

    const listed = await listPreviews([productA.masterId, productB.masterId]);
    const namesOfA = listed.get(productA.masterId)!.aggregate.variantPreviews.map((v) => v.name);
    const namesOfB = listed.get(productB.masterId)!.aggregate.variantPreviews.map((v) => v.name);

    expect(namesOfA).toEqual(['빨강']);
    expect(namesOfB).toEqual(['파랑']);
  });

  it('findByIds 의 옵션 라벨도 옵션 값 행을 공유하는 다른 상품과 섞이지 않는다', async () => {
    const productA = await seedProduct({
      name: '라벨 공유 A',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강'] }],
    });
    const productB = await seedProduct({
      name: '라벨 공유 B',
      basePrice: 20000,
      options: [{ group: '색상', values: ['파랑'] }],
    });
    await shareOptionValueRows(productA.versionId, productB.versionId);

    const variantsOfA = await db.run((trx) =>
      trx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(eq(productMasterVariants.versionId, productA.versionId)),
    );
    const variantsOfB = await db.run((trx) =>
      trx
        .select({ variantId: productMasterVariants.variantId })
        .from(productMasterVariants)
        .where(eq(productMasterVariants.versionId, productB.versionId)),
    );

    const found = await variants.findByIds([
      ...variantsOfA.map((row) => row.variantId),
      ...variantsOfB.map((row) => row.variantId),
    ]);

    const labelOfA = found.find((item) => item.id === variantsOfA[0].variantId)?.optionLabel;
    const labelOfB = found.find((item) => item.id === variantsOfB[0].variantId)?.optionLabel;

    expect(labelOfA).toBe('빨강');
    expect(labelOfB).toBe('파랑');
  });

  it('findByIds 는 빠진 품목을 기본으로 안 내고, includeInactive 면 빠지기 전 버전의 이름·라벨로 낸다', async () => {
    const v1 = await seedProduct({
      name: '빠진 옵션 v1',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강', '파랑'] }],
    });
    const blue = (await optionsOf(v1.versionId))('파랑');
    await publishFrom(v1.versionId, { name: '빠진 옵션 v2', optionDiff: removeOption(blue) });

    expect(await variants.findByIds([blue.variantId])).toEqual([]);

    const found = await variants.findByIds([blue.variantId], true);

    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      id: blue.variantId,
      masterId: v1.masterId,
      masterName: '빠진 옵션 v1',
      optionLabel: '파랑',
      isActive: false,
    });
  });

  it('findByIds 는 판매 중 버전에도 있는 품목을 includeInactive 여도 판매 중 버전 이름으로 한 번만 낸다', async () => {
    const v1 = await seedProduct({
      name: '남은 옵션 v1',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강', '파랑'] }],
    });
    const optionOf = await optionsOf(v1.versionId);
    const red = optionOf('빨강');
    const blue = optionOf('파랑');
    const v2 = await publishFrom(v1.versionId, { name: '남은 옵션 v2', optionDiff: removeOption(blue) });

    // 비공개 버전의 수정 시각이 판매 중 버전보다 뒤여도 판매 중 버전이 먼저여야 한다
    await db.run((trx) =>
      trx
        .update(productMasterVersions)
        .set({ updatedAt: new Date(Date.now() + 60_000) })
        .where(eq(productMasterVersions.id, v1.versionId)),
    );

    const found = await variants.findByIds([red.variantId, blue.variantId], true);

    expect((await optionsOf(v2))('빨강').variantId).toBe(red.variantId);
    expect(found).toHaveLength(2);
    expect(found.filter((item) => item.id === red.variantId)).toEqual([
      expect.objectContaining({ masterName: '남은 옵션 v2', optionLabel: '빨강', isActive: true }),
    ]);
  });

  it('findByIds 는 버전 번호가 아니라 마지막으로 공개했던 버전의 이름·라벨을 고른다', async () => {
    const v1 = await seedProduct({
      name: '되돌린 상품 v1',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강', '파랑', '초록'] }],
    });
    const optionOf = await optionsOf(v1.versionId);
    const blue = optionOf('파랑');
    const green = optionOf('초록');

    const v2 = await publishFrom(v1.versionId, {
      name: '되돌린 상품 v2',
      optionDiff: {
        ...removeOption(green),
        modifyDisplay: [
          {
            optionGroupId: blue.optionGroupId,
            values: [{ optionValueId: blue.optionValueId, displayName: '하늘' }],
          },
        ],
      },
    });
    await versions.publishVersion(v1.versionId, randomUUID());
    await publishFrom(v1.versionId, { name: '되돌린 상품 v3', optionDiff: removeOption(blue) });

    const found = await variants.findByIds([blue.variantId], true);

    expect((await optionsOf(v2))('하늘').variantId).toBe(blue.variantId);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ masterName: '되돌린 상품 v1', optionLabel: '파랑', isActive: false });
  });

  it('findByIds 는 되돌린 적이 없으면 빠지기 직전 버전의 이름을 고른다', async () => {
    const v1 = await seedProduct({
      name: '이어 공개 v1',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강', '파랑'] }],
    });
    const blue = (await optionsOf(v1.versionId))('파랑');
    const v2 = await publishFrom(v1.versionId, { name: '이어 공개 v2' });
    await publishFrom(v2, { name: '이어 공개 v3', optionDiff: removeOption(blue) });

    const found = await variants.findByIds([blue.variantId], true);

    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ masterName: '이어 공개 v2', isActive: false });
  });

  it('findByIds 는 draft 에만 있는 품목을 includeInactive 여도 내지 않는다', async () => {
    const v1 = await seedProduct({
      name: '초안 상품 v1',
      basePrice: 10000,
      options: [{ group: '색상', values: ['빨강'] }],
    });
    const red = (await optionsOf(v1.versionId))('빨강');
    const draftId = await draftFrom(v1.versionId, {
      name: '초안 상품 v2',
      optionDiff: {
        addValues: [{ optionGroupId: red.optionGroupId, values: [{ displayName: '노랑', sortOrder: 1 }] }],
      },
    });
    const yellow = (await optionsOf(draftId))('노랑');

    const found = await variants.findByIds([red.variantId, yellow.variantId], true);

    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: red.variantId, masterName: '초안 상품 v1', isActive: true });
  });

  it('품목이 상한을 넘으면 잘라서 내려주되 variantCount 는 전체 개수를 유지한다', async () => {
    const { VARIANT_PREVIEW_LIMIT } = await import('./product-masters.service');
    const values = Array.from({ length: VARIANT_PREVIEW_LIMIT + 5 }, (_, i) => `색상${i + 1}`);
    const product = await seedProduct({
      name: '미리보기 상한 상품',
      basePrice: 1000,
      options: [{ group: '색상', values }],
    });

    const previews = (await listPreviews([product.masterId])).get(product.masterId)!.aggregate;

    expect(previews.variantCount).toBe(values.length);
    expect(previews.variantPreviews).toHaveLength(VARIANT_PREVIEW_LIMIT);
  });

  it('옵션 없는 단일상품은 품목 하나에 이름이 비어 있다', async () => {
    const product = await seedProduct({ name: '미리보기 단일상품', basePrice: 13500 });

    const aggregate = (await listPreviews([product.masterId])).get(product.masterId)!.aggregate;

    expect(aggregate.optionGroupNames).toEqual([]);
    expect(aggregate.variantPreviews).toHaveLength(1);
    expect(aggregate.variantPreviews[0].name).toBe('');
  });

  it('엑셀 내보내기처럼 withPreviews: false 로 부르면 미리보기를 만들지 않는다', async () => {
    const product = await seedProduct({
      name: '미리보기 내보내기 상품',
      basePrice: 5000,
      options: [{ group: '색상', values: ['화이트', '블랙'] }],
    });

    const result = await masters.getMasters({ ids: [product.masterId], mode: 'all' }, undefined, {
      withPreviews: false,
    });
    const aggregate = result.data.find((item) => item.product.id === product.masterId)!.aggregate;

    expect(aggregate.variantCount).toBe(2);
    expect(aggregate.variantPreviews).toEqual([]);
  });

  // 예전엔 page 가 없으면 limit 을 무시하고 전량을 줬고, 그 요청 하나가 core 를 OOM 으로 내렸다(2026-11-02).
  it('page 없이 불러도 limit 만큼만 주고 total 은 전체 건수다', async () => {
    const a = await seedProduct({ name: '쪽 나눔 상품 A', basePrice: 1000, options: [] });
    const b = await seedProduct({ name: '쪽 나눔 상품 B', basePrice: 1000, options: [] });

    const result = await masters.getMasters({ ids: [a.masterId, b.masterId], mode: 'all', limit: 1 });

    expect(result.data).toHaveLength(1);
    expect(result.total).toBe(2);
    expect(result.page).toBe(1);
  });
});
