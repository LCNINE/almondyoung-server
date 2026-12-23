import { LockWait } from '../../../platform/database/lock-wait';
import { createModel3dProjectionStub } from './__fixtures__/model3d-projection.stub';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { productMasterVariants, productVariants } from '../../catalog/schema/catalog.schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { VariantAlreadyLiveError } from '../product-matching.errors';
import { ProductSkuMappingService } from './product-sku-mapping.service';

function createThenableResult<T>(result: T[]) {
  return {
    limit: jest.fn(async (limit: number) => result.slice(0, limit)),
    then: (resolve: (value: T[]) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
}

function createSelectMock(resultsByTable: Map<unknown, unknown[]>) {
  return jest.fn(() => {
    let selectedTable: unknown;
    const query = {
      from: jest.fn((table: unknown) => {
        selectedTable = table;
        return query;
      }),
      leftJoin: jest.fn(() => query),
      where: jest.fn(() => createThenableResult(resultsByTable.get(selectedTable) ?? [])),
    };

    return query;
  });
}

// getByVariant 는 links 를 trx.query.productVariantSkuLinks.findMany 가 아니라
// trx.select().from().leftJoin().where() 로 읽도록 바뀌었다 (SKU 이름/코드를 함께
// 내리기 위해). links 배열이 테스트 도중 재할당되므로 스냅샷이 아니라 getter 로 읽는다.
function createLinkSelectMock(getLinks: () => unknown[]) {
  return jest.fn(() => {
    const query = {
      from: jest.fn(() => query),
      leftJoin: jest.fn(() => query),
      where: jest.fn(() => createThenableResult(getLinks())),
    };
    return query;
  });
}

function makeLinkResolver() {
  return {
    resolve: jest.fn(async (links: Array<{ skuId?: string; quantity?: number }>) =>
      links.map((link, index) => ({ skuId: link.skuId ?? `created-${index + 1}`, quantity: link.quantity ?? 1 })),
    ),
  };
}

function createService(
  dbService: any,
  productSellableQuantity: any,
  fulfillmentBacklog?: any,
  linkResolver: any = makeLinkResolver(),
  projection = createModel3dProjectionStub(),
) {
  return new ProductSkuMappingService(
    dbService,
    productSellableQuantity,
    fulfillmentBacklog ?? { wakeBacklogsWaitingForVariant: jest.fn() },
    linkResolver,
    projection,
  );
}

describe('ProductSkuMappingService', () => {
  it('does not resolve or wake variant matching without SKU links', async () => {
    const tx = {};
    const dbService = {
      run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
    };
    const fulfillmentBacklog = {
      wakeBacklogsWaitingForVariant: jest.fn(),
    };
    const service = new ProductSkuMappingService(
      dbService as any,
      productSellableQuantity as any,
      fulfillmentBacklog as any,
      makeLinkResolver() as any,
      createModel3dProjectionStub(),
    );

    await expect(service.upsert('variant-1', { links: [] } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(productSellableQuantity.recalculateAndPublishForVariant).not.toHaveBeenCalled();
    expect(fulfillmentBacklog.wakeBacklogsWaitingForVariant).not.toHaveBeenCalled();
  });

  it('saves policy-only override without creating a SKU matching', async () => {
    const variantId = 'variant-1';
    const inserts: Array<{ table: unknown; values: any }> = [];
    const updates: Array<{ table: unknown; set: Record<string, unknown> }> = [];
    let salesVariantPolicy: Record<string, any> | null = null;

    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockImplementation(async () => salesVariantPolicy),
        },
        productVariantSkuLinks: {
          findMany: jest.fn().mockResolvedValue([]),
        },
      },
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => {
          updates.push({ table, set });
          return {
            where: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
      delete: jest.fn(() => ({
        where: jest.fn().mockResolvedValue(undefined),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: any) => {
          inserts.push({ table, values });

          if (table === wmsTables.salesVariantPolicies) {
            salesVariantPolicy = Array.isArray(values) ? values[0] : values;
          }

          return {
            returning: jest.fn().mockResolvedValue([]),
            onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
    };
    const dbService = {
      run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
    };
    const fulfillmentBacklog = {
      wakeBacklogsWaitingForVariant: jest.fn(),
    };
    const service = new ProductSkuMappingService(
      dbService as any,
      productSellableQuantity as any,
      fulfillmentBacklog as any,
      makeLinkResolver() as any,
      createModel3dProjectionStub(),
    );

    await expect(
      service.upsert(variantId, {
        links: [],
        policy: {
          preStockSellable: true,
          alwaysSellableZeroStock: false,
          availabilityOverride: 'manual_out_of_stock',
        },
      } as any),
    ).resolves.toBeNull();

    expect(inserts.find((entry) => entry.table === wmsTables.productMatchings)).toBeUndefined();
    expect(inserts.find((entry) => entry.table === wmsTables.productVariantSkuLinks)).toBeUndefined();
    expect(updates.find((entry) => entry.table === wmsTables.productMatchings)).toBeUndefined();
    expect(inserts.find((entry) => entry.table === wmsTables.salesVariantPolicies)?.values).toMatchObject({
      variantId,
      inventoryManagement: true,
      preStockSellable: true,
      alwaysSellableZeroStock: false,
      availabilityOverride: 'manual_out_of_stock',
    });
    expect(productSellableQuantity.recalculateAndPublishForVariant).toHaveBeenCalledWith(variantId, tx);
    expect(fulfillmentBacklog.wakeBacklogsWaitingForVariant).not.toHaveBeenCalled();
  });

  it('preserves an existing no-link void matching when saving stock policy only', async () => {
    const variantId = 'variant-1';
    const matchingId = 'matching-1';
    const updates: Array<{ table: unknown; set: Record<string, unknown> }> = [];
    let matching: Record<string, any> = {
      id: matchingId,
      variantId,
      masterId: 'master-1',
      status: 'matched',
      priority: 'normal',
      strategy: 'void',
      isResolved: true,
      preStockSellable: true,
      alwaysSellableZeroStock: false,
    };
    let links: Array<{ productMatchingId: string; skuId: string; quantity: number }> = [];
    let salesVariantPolicy: Record<string, any> | null = null;

    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockImplementation(async () => matching),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockImplementation(async () => salesVariantPolicy),
        },
        productVariantSkuLinks: {
          findMany: jest.fn().mockImplementation(async () => links),
        },
      },
      select: createLinkSelectMock(() => links),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => {
          updates.push({ table, set });
          return {
            where: () => {
              if (table === wmsTables.productMatchings) {
                return {
                  returning: async () => {
                    matching = { ...matching, ...set };
                    return [matching];
                  },
                };
              }

              return Promise.resolve([]);
            },
          };
        },
      })),
      delete: jest.fn((table: unknown) => ({
        where: jest.fn(async () => {
          if (table === wmsTables.productVariantSkuLinks) {
            links = [];
          }
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: any) => {
          if (table === wmsTables.salesVariantPolicies) {
            salesVariantPolicy = Array.isArray(values) ? values[0] : values;
          }

          return {
            returning: jest.fn().mockResolvedValue([]),
            onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
    };
    const dbService = {
      run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
    };
    const fulfillmentBacklog = {
      wakeBacklogsWaitingForVariant: jest.fn(),
    };
    const service = new ProductSkuMappingService(
      dbService as any,
      productSellableQuantity as any,
      fulfillmentBacklog as any,
      makeLinkResolver() as any,
      createModel3dProjectionStub(),
    );

    const result = await service.upsert(variantId, {
      links: [],
      policy: {
        preStockSellable: true,
        alwaysSellableZeroStock: false,
        availabilityOverride: 'manual_out_of_stock',
      },
    } as any);

    expect(tx.delete).not.toHaveBeenCalledWith(wmsTables.productVariantSkuLinks);
    expect(updates.find((entry) => entry.table === wmsTables.productMatchings)?.set).not.toHaveProperty(
      'strategy',
      'variant',
    );
    expect(productSellableQuantity.recalculateAndPublishForVariant).toHaveBeenCalledWith(variantId, tx);
    expect(fulfillmentBacklog.wakeBacklogsWaitingForVariant).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      id: matchingId,
      variantId,
      strategy: 'void',
      links: [],
      stockPolicy: {
        preStockSellable: true,
        alwaysSellableZeroStock: false,
        availabilityOverride: 'manual_out_of_stock',
      },
    });
  });

  it('기존 링크를 빈 links 로 모두 지우면 pending 으로 내린다 — matched+variant+링크 0개를 쓰지 않는다 (#1016 12번)', async () => {
    const variantId = 'variant-1';
    const matchingId = 'matching-1';
    const updates: Array<{ table: unknown; set: Record<string, unknown> }> = [];
    let matching: Record<string, any> = {
      id: matchingId,
      variantId,
      masterId: 'master-1',
      status: 'matched',
      priority: 'normal',
      strategy: 'variant',
      isResolved: true,
      preStockSellable: true,
      alwaysSellableZeroStock: false,
    };
    let links: Array<{ productMatchingId: string; skuId: string; quantity: number }> = [
      { productMatchingId: matchingId, skuId: 'sku-1', quantity: 1 },
    ];
    let salesVariantPolicy: Record<string, any> | null = null;

    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockImplementation(async () => matching),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockImplementation(async () => salesVariantPolicy),
        },
        productVariantSkuLinks: {
          findMany: jest.fn().mockImplementation(async () => links),
        },
      },
      select: createLinkSelectMock(() => links),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => {
          updates.push({ table, set });
          return {
            where: () => {
              if (table === wmsTables.productMatchings) {
                return {
                  returning: async () => {
                    matching = { ...matching, ...set };
                    return [matching];
                  },
                };
              }

              return Promise.resolve([]);
            },
          };
        },
      })),
      delete: jest.fn((table: unknown) => ({
        where: jest.fn(async () => {
          if (table === wmsTables.productVariantSkuLinks) {
            links = [];
          }
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: any) => {
          if (table === wmsTables.salesVariantPolicies) {
            salesVariantPolicy = Array.isArray(values) ? values[0] : values;
          }

          return {
            returning: jest.fn().mockResolvedValue([]),
            onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
    };
    const dbService = {
      run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
    };
    const fulfillmentBacklog = {
      wakeBacklogsWaitingForVariant: jest.fn(),
    };
    const service = new ProductSkuMappingService(
      dbService as any,
      productSellableQuantity as any,
      fulfillmentBacklog as any,
      makeLinkResolver() as any,
      createModel3dProjectionStub(),
    );

    await service.upsert(variantId, {
      links: [],
      policy: {
        preStockSellable: true,
        alwaysSellableZeroStock: false,
        availabilityOverride: 'manual_out_of_stock',
      },
    } as any);

    expect(tx.delete).toHaveBeenCalledWith(wmsTables.productVariantSkuLinks);
    expect(tx.insert).not.toHaveBeenCalledWith(wmsTables.productVariantSkuLinks);
    expect(updates.find((entry) => entry.table === wmsTables.productMatchings)?.set).toMatchObject({
      status: 'pending',
      strategy: null,
      isResolved: false,
    });
    expect(productSellableQuantity.recalculateAndPublishForVariant).toHaveBeenCalledWith(variantId, tx);
    // pending 은 FO 를 만들 수 없는 매칭이라 깨울 대상이 없다
    expect(fulfillmentBacklog.wakeBacklogsWaitingForVariant).not.toHaveBeenCalled();
    expect(salesVariantPolicy).toMatchObject({ availabilityOverride: 'manual_out_of_stock' });
  });

  it('registers SKU 구성 matching and wakes only variant-related fulfillment backlog', async () => {
    const variantId = 'variant-1';
    const matchingId = 'matching-1';
    const skuId = 'sku-1';
    const inserts: Array<{ table: unknown; values: any }> = [];
    const updates: Array<{ table: unknown; set: Record<string, unknown> }> = [];
    let matching: Record<string, any> = {
      id: matchingId,
      variantId,
      masterId: 'master-1',
      status: 'pending',
      strategy: null,
      isResolved: false,
    };
    let links: Array<{ productMatchingId: string; skuId: string; quantity: number }> = [];
    let salesVariantPolicy: Record<string, any> | null = null;

    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockImplementation(async () => matching),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockImplementation(async () => salesVariantPolicy),
        },
        productVariantSkuLinks: {
          findMany: jest.fn().mockImplementation(async () => links),
        },
      },
      select: createLinkSelectMock(() => links),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => {
          updates.push({ table, set });
          return {
            where: () => {
              if (table === wmsTables.productMatchings) {
                return {
                  returning: async () => {
                    matching = { ...matching, ...set };
                    return [matching];
                  },
                };
              }

              return Promise.resolve([]);
            },
          };
        },
      })),
      delete: jest.fn(() => ({
        where: jest.fn(async () => {
          links = [];
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: any) => {
          inserts.push({ table, values });

          if (table === wmsTables.productVariantSkuLinks) {
            links = Array.isArray(values) ? values : [values];
          }
          if (table === wmsTables.salesVariantPolicies) {
            salesVariantPolicy = Array.isArray(values) ? values[0] : values;
          }

          return {
            returning: async () => {
              if (table === wmsTables.productMatchings) {
                matching = { ...matching, ...values };
                return [matching];
              }

              return [];
            },
            onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
    };
    const dbService = {
      run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
    };
    const fulfillmentBacklog = {
      wakeBacklogsWaitingForVariant: jest.fn(),
    };
    const service = new ProductSkuMappingService(
      dbService as any,
      productSellableQuantity as any,
      fulfillmentBacklog as any,
      makeLinkResolver() as any,
      createModel3dProjectionStub(),
    );

    const result = await service.upsert(variantId, {
      links: [{ skuId, quantity: 2 }],
      policy: {
        preStockSellable: false,
        alwaysSellableZeroStock: false,
        availabilityOverride: 'manual_out_of_stock',
      },
    } as any);

    expect(updates.find((entry) => entry.table === wmsTables.productMatchings)?.set).toMatchObject({
      status: 'matched',
      strategy: 'variant',
      isResolved: true,
    });
    expect(inserts.find((entry) => entry.table === wmsTables.productVariantSkuLinks)?.values).toEqual([
      {
        productMatchingId: matchingId,
        skuId,
        quantity: 2,
      },
    ]);
    expect(inserts.find((entry) => entry.table === wmsTables.salesVariantPolicies)?.values).toMatchObject({
      variantId,
      inventoryManagement: true,
      preStockSellable: false,
      alwaysSellableZeroStock: false,
      availabilityOverride: 'manual_out_of_stock',
    });
    expect(productSellableQuantity.recalculateAndPublishForVariant).toHaveBeenCalledWith(variantId, tx);
    expect(fulfillmentBacklog.wakeBacklogsWaitingForVariant).toHaveBeenCalledWith(variantId, tx);
    expect(result).toMatchObject({
      id: matchingId,
      variantId,
      status: 'matched',
      strategy: 'variant',
      stockPolicy: {
        preStockSellable: false,
        alwaysSellableZeroStock: false,
        availabilityOverride: 'manual_out_of_stock',
      },
      links: [{ productMatchingId: matchingId, skuId, quantity: 2 }],
    });
  });

  it('creates new SKUs through the resolver on the upsert transaction', async () => {
    const variantId = 'variant-1';
    const matchingId = 'matching-1';
    const existingSku = 'sku-1';
    const inserts: Array<{ table: unknown; values: any }> = [];
    const updates: Array<{ table: unknown; set: Record<string, unknown> }> = [];
    let matching: Record<string, any> = {
      id: matchingId,
      variantId,
      masterId: 'master-1',
      status: 'pending',
      strategy: null,
      isResolved: false,
    };
    let links: Array<{ productMatchingId: string; skuId: string; quantity: number }> = [];
    let salesVariantPolicy: Record<string, any> | null = null;

    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockImplementation(async () => matching),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockImplementation(async () => salesVariantPolicy),
        },
        productVariantSkuLinks: {
          findMany: jest.fn().mockImplementation(async () => links),
        },
      },
      select: createLinkSelectMock(() => links),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => {
          updates.push({ table, set });
          return {
            where: () => {
              if (table === wmsTables.productMatchings) {
                return {
                  returning: async () => {
                    matching = { ...matching, ...set };
                    return [matching];
                  },
                };
              }

              return Promise.resolve([]);
            },
          };
        },
      })),
      delete: jest.fn(() => ({
        where: jest.fn(async () => {
          links = [];
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: any) => {
          inserts.push({ table, values });

          if (table === wmsTables.productVariantSkuLinks) {
            links = Array.isArray(values) ? values : [values];
          }
          if (table === wmsTables.salesVariantPolicies) {
            salesVariantPolicy = Array.isArray(values) ? values[0] : values;
          }

          return {
            returning: async () => {
              if (table === wmsTables.productMatchings) {
                matching = { ...matching, ...values };
                return [matching];
              }

              return [];
            },
            onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
    };
    const dbService = {
      run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
    };
    const fulfillmentBacklog = {
      wakeBacklogsWaitingForVariant: jest.fn(),
    };
    const linkResolver = makeLinkResolver();

    const service = new ProductSkuMappingService(
      dbService as any,
      productSellableQuantity as any,
      fulfillmentBacklog as any,
      linkResolver as any,
      createModel3dProjectionStub(),
    );

    await service.upsert(variantId, {
      links: [{ skuId: existingSku, quantity: 2 }, { newSku: { name: 'S / 검정' } }],
    } as any);

    // 리졸버가 upsert 의 트랜잭션을 그대로 받았다
    expect(linkResolver.resolve).toHaveBeenCalledWith(
      [{ skuId: existingSku, quantity: 2 }, { newSku: { name: 'S / 검정' } }],
      tx,
      { wait: expect.any(LockWait), variantId },
    );

    // 리졸버가 돌려준 매핑이 그대로 링크로 들어간다
    expect(inserts.find((entry) => entry.table === wmsTables.productVariantSkuLinks)?.values).toEqual([
      { productMatchingId: matchingId, skuId: existingSku, quantity: 2 },
      { productMatchingId: matchingId, skuId: 'created-2', quantity: 1 },
    ]);
  });

  it('reads variant matching batch while preserving input order, duplicates, missing variants, policies, and projections', async () => {
    const variantA = '11111111-1111-1111-1111-111111111111';
    const variantB = '22222222-2222-2222-2222-222222222222';
    const unknownVariant = '33333333-3333-3333-3333-333333333333';
    const matchingId = '44444444-4444-4444-4444-444444444444';
    const calculatedAt = new Date('2026-01-01T00:00:00.000Z');
    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      select: createSelectMock(
        new Map<unknown, unknown[]>([
          [productVariants, [{ id: variantA }, { id: variantB }]],
          [
            wmsTables.productMatchings,
            [
              {
                id: matchingId,
                variantId: variantA,
                masterId: '55555555-5555-5555-5555-555555555555',
                skuGroupId: null,
                status: 'matched',
                priority: 'normal',
                strategy: 'variant',
                isResolved: true,
                preStockSellable: false,
                alwaysSellableZeroStock: true,
                createdAt: calculatedAt,
                updatedAt: calculatedAt,
              },
            ],
          ],
          [
            wmsTables.salesVariantPolicies,
            [
              {
                variantId: variantA,
                preStockSellable: true,
                alwaysSellableZeroStock: false,
                availabilityOverride: 'manual_out_of_stock',
              },
              {
                variantId: variantB,
                preStockSellable: false,
                alwaysSellableZeroStock: true,
                availabilityOverride: null,
              },
            ],
          ],
          [
            wmsTables.productVariantSkuLinks,
            [
              {
                productMatchingId: matchingId,
                skuId: '66666666-6666-6666-6666-666666666666',
                quantity: 2,
                skuName: 'SKU A',
                skuCode: 'SKU-A',
              },
            ],
          ],
        ]),
      ),
    };
    const dbService = {
      run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))),
    };
    const productSellableQuantity = {
      getByVariantIds: jest.fn().mockResolvedValue([
        {
          variantId: variantA,
          masterId: '55555555-5555-5555-5555-555555555555',
          versionId: '77777777-7777-7777-7777-777777777777',
          matchingId,
          sellableQuantity: 0,
          stockBoundQuantity: 0,
          isSellable: false,
          reason: 'MANUAL_OUT_OF_STOCK',
          preStockSellable: false,
          alwaysSellableZeroStock: true,
          availabilityOverride: 'manual_out_of_stock',
          calculatedAt,
          components: [],
        },
      ]),
      recalculateAndPublishForVariant: jest.fn(),
    };
    const service = createService(dbService, productSellableQuantity);

    const result = await service.getVariantMatchingBatch([variantB, variantA, variantA, unknownVariant]);

    expect(result.data.map((item) => item.variantId)).toEqual([variantB, variantA, variantA, unknownVariant]);
    expect(result.data[0]).toMatchObject({
      variantId: variantB,
      exists: true,
      matching: null,
      stockPolicy: {
        preStockSellable: false,
        alwaysSellableZeroStock: true,
        availabilityOverride: null,
      },
      projection: null,
    });
    expect(result.data[1]).toMatchObject({
      variantId: variantA,
      exists: true,
      stockPolicy: {
        preStockSellable: false,
        alwaysSellableZeroStock: true,
        availabilityOverride: 'manual_out_of_stock',
      },
      matching: {
        id: matchingId,
        links: [{ skuId: '66666666-6666-6666-6666-666666666666', skuName: 'SKU A', skuCode: 'SKU-A', quantity: 2 }],
      },
      projection: {
        reason: 'MANUAL_OUT_OF_STOCK',
        calculatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    expect(result.data[2]).toEqual(result.data[1]);
    expect(result.data[3]).toMatchObject({
      variantId: unknownVariant,
      exists: false,
      matching: null,
      projection: null,
    });
    expect(productSellableQuantity.getByVariantIds).toHaveBeenCalledWith([variantB, variantA, unknownVariant], tx);
  });

  it('rejects variant matching batch requests over 500 IDs', async () => {
    const service = createService(
      { run: jest.fn() },
      { getByVariantIds: jest.fn(), recalculateAndPublishForVariant: jest.fn() },
    );

    await expect(
      service.getVariantMatchingBatch(Array.from({ length: 501 }, (_, index) => `variant-${index}`)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns 404 when saving stock policy for a nonexistent variant', async () => {
    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      select: createSelectMock(new Map<unknown, unknown[]>([[productVariants, []]])),
    };
    const service = createService(
      { run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))) },
      { getByVariantIds: jest.fn(), recalculateAndPublishForVariant: jest.fn() },
    );

    await expect(
      service.updateVariantStockPolicy('variant-missing', { preStockSellable: false }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updates matching policy fields, upserts sales policy, and recalculates for stock policy saves', async () => {
    const variantId = '11111111-1111-1111-1111-111111111111';
    const matchingId = '22222222-2222-2222-2222-222222222222';
    const updates: Array<{ table: unknown; set: Record<string, unknown> }> = [];
    const inserts: Array<{ table: unknown; values: Record<string, unknown>; conflictSet?: Record<string, unknown> }> =
      [];
    const salesVariantPolicy = {
      variantId,
      preStockSellable: true,
      alwaysSellableZeroStock: false,
      availabilityOverride: null,
    };
    const matching = {
      id: matchingId,
      variantId,
      masterId: null,
      skuGroupId: null,
      status: 'matched',
      priority: 'normal',
      strategy: 'variant',
      isResolved: true,
      preStockSellable: true,
      alwaysSellableZeroStock: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockResolvedValue(matching),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockImplementation(async () => salesVariantPolicy),
        },
      },
      select: createSelectMock(
        new Map<unknown, unknown[]>([
          [productVariants, [{ id: variantId }]],
          [wmsTables.productMatchings, [matching]],
          [wmsTables.salesVariantPolicies, [salesVariantPolicy]],
          [wmsTables.productVariantSkuLinks, []],
        ]),
      ),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => {
          updates.push({ table, set });
          if (table === wmsTables.productMatchings) {
            Object.assign(matching, set);
          }
          return {
            where: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: jest.fn((config: { set: Record<string, unknown> }) => {
            inserts.push({ table, values, conflictSet: config.set });
            if (table === wmsTables.salesVariantPolicies) {
              Object.assign(salesVariantPolicy, values);
            }
            return Promise.resolve(undefined);
          }),
        }),
      })),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
      getByVariantIds: jest.fn().mockResolvedValue([]),
    };
    const service = createService(
      { run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))) },
      productSellableQuantity,
    );

    const result = await service.updateVariantStockPolicy(variantId, {
      preStockSellable: false,
      alwaysSellableZeroStock: true,
      availabilityOverride: 'manual_out_of_stock',
    });

    expect(updates.find((entry) => entry.table === wmsTables.productMatchings)?.set).toMatchObject({
      preStockSellable: false,
      alwaysSellableZeroStock: true,
    });
    expect(inserts.find((entry) => entry.table === wmsTables.salesVariantPolicies)?.values).toMatchObject({
      variantId,
      inventoryManagement: true,
      preStockSellable: false,
      alwaysSellableZeroStock: true,
      availabilityOverride: 'manual_out_of_stock',
    });
    expect(productSellableQuantity.recalculateAndPublishForVariant).toHaveBeenCalledWith(variantId, tx);
    expect(result).toMatchObject({
      variantId,
      exists: true,
      stockPolicy: {
        preStockSellable: false,
        alwaysSellableZeroStock: true,
        availabilityOverride: 'manual_out_of_stock',
      },
    });
  });

  it('saves stock policy without a matching row and preserves omitted availability override', async () => {
    const variantId = '11111111-1111-1111-1111-111111111111';
    const inserts: Array<{ table: unknown; values: Record<string, unknown>; conflictSet?: Record<string, unknown> }> =
      [];
    const existingPolicy = {
      variantId,
      preStockSellable: false,
      alwaysSellableZeroStock: true,
      availabilityOverride: 'manual_out_of_stock',
    };
    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockResolvedValue(existingPolicy),
        },
      },
      select: createSelectMock(
        new Map<unknown, unknown[]>([
          [productVariants, [{ id: variantId }]],
          [wmsTables.productMatchings, []],
          [wmsTables.salesVariantPolicies, [existingPolicy]],
          [wmsTables.productVariantSkuLinks, []],
        ]),
      ),
      update: jest.fn(),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: jest.fn((config: { set: Record<string, unknown> }) => {
            inserts.push({ table, values, conflictSet: config.set });
            return Promise.resolve(undefined);
          }),
        }),
      })),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
      getByVariantIds: jest.fn().mockResolvedValue([]),
    };
    const service = createService(
      { run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))) },
      productSellableQuantity,
    );

    await service.updateVariantStockPolicy(variantId, { preStockSellable: true });

    const salesPolicyWrite = inserts.find((entry) => entry.table === wmsTables.salesVariantPolicies);
    expect(tx.update).not.toHaveBeenCalled();
    expect(salesPolicyWrite?.values).toMatchObject({
      variantId,
      inventoryManagement: true,
      preStockSellable: true,
      alwaysSellableZeroStock: true,
    });
    expect(salesPolicyWrite?.values).not.toHaveProperty('availabilityOverride');
    expect(salesPolicyWrite?.conflictSet).not.toHaveProperty('availabilityOverride');
    expect(productSellableQuantity.recalculateAndPublishForVariant).toHaveBeenCalledWith(variantId, tx);
  });

  it('clears availability override only when stock policy explicitly passes null', async () => {
    const variantId = '11111111-1111-1111-1111-111111111111';
    const inserts: Array<{ table: unknown; values: Record<string, unknown>; conflictSet?: Record<string, unknown> }> =
      [];
    const existingPolicy = {
      variantId,
      preStockSellable: true,
      alwaysSellableZeroStock: false,
      availabilityOverride: 'manual_out_of_stock',
    };
    const tx = {
      execute: jest.fn().mockResolvedValue([]),
      query: {
        productMatchings: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        salesVariantPolicies: {
          findFirst: jest.fn().mockResolvedValue(existingPolicy),
        },
      },
      select: createSelectMock(
        new Map<unknown, unknown[]>([
          [productVariants, [{ id: variantId }]],
          [wmsTables.productMatchings, []],
          [wmsTables.salesVariantPolicies, [{ ...existingPolicy, availabilityOverride: null }]],
          [wmsTables.productVariantSkuLinks, []],
        ]),
      ),
      update: jest.fn(),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: jest.fn((config: { set: Record<string, unknown> }) => {
            inserts.push({ table, values, conflictSet: config.set });
            return Promise.resolve(undefined);
          }),
        }),
      })),
    };
    const productSellableQuantity = {
      recalculateAndPublishForVariant: jest.fn(),
      getByVariantIds: jest.fn().mockResolvedValue([]),
    };
    const service = createService(
      { run: jest.fn((fn, txArg) => (txArg ? fn(txArg) : fn(tx))) },
      productSellableQuantity,
    );

    await service.updateVariantStockPolicy(variantId, { availabilityOverride: null });

    const salesPolicyWrite = inserts.find((entry) => entry.table === wmsTables.salesVariantPolicies);
    expect(salesPolicyWrite?.values).toMatchObject({
      availabilityOverride: null,
      preStockSellable: true,
      alwaysSellableZeroStock: false,
    });
    expect(salesPolicyWrite?.conflictSet).toMatchObject({
      availabilityOverride: null,
    });
  });
});

describe('ProductSkuMappingService.upsertMany', () => {
  const variantId = '11111111-1111-4111-8111-111111111111';

  function setup({
    live = false,
    matching = null,
    policy = null,
  }: {
    live?: boolean;
    matching?: { id: string } | null;
    policy?: { preStockSellable: boolean; alwaysSellableZeroStock: boolean } | null;
  } = {}) {
    const steps: string[] = [];
    const inserts: Array<{ table: unknown; values: unknown }> = [];
    const rows = new Map<unknown, unknown[]>([
      [productVariants, [{ id: variantId }]],
      [productMasterVariants, live ? [{ variantId }] : []],
    ]);
    const tx = {
      execute: jest.fn(async () => {
        steps.push('variant');

        return [];
      }),
      query: {
        productMatchings: { findFirst: jest.fn(async () => matching) },
        productVariantSkuLinks: { findMany: jest.fn(async () => []) },
        salesVariantPolicies: { findFirst: jest.fn(async () => policy) },
      },
      selectDistinct: jest.fn(() => ({
        from: () => ({ where: async () => [{ variantId, masterId: 'm-1' }] }),
      })),
      select: jest.fn(() => {
        let selected: unknown;
        const query = {
          from: (table: unknown) => {
            selected = table;

            if (table === productMasterVariants) {
              steps.push('live check');
            }

            return query;
          },
          innerJoin: () => query,
          where: () => createThenableResult(rows.get(selected) ?? []),
        };

        return query;
      }),
      update: jest.fn(() => ({ set: () => ({ where: async () => [] }) })),
      insert: jest.fn((table: unknown) => ({
        values: (values: unknown) => {
          inserts.push({ table, values });

          return { returning: async () => [{ id: 'matching-1' }], onConflictDoUpdate: async () => undefined };
        },
      })),
    };
    const projection = createModel3dProjectionStub();
    const linkResolver = { ...makeLinkResolver(), reserveNewSkuNames: jest.fn(async () => undefined) };
    const sellable = { recalculateAndPublishForVariants: jest.fn(async () => undefined) };
    const dbService = { run: jest.fn((fn, txArg) => fn(txArg ?? tx)) };
    const service = createService(dbService, sellable, undefined, linkResolver, projection);

    jest.spyOn(projection, 'lockVariantTargets').mockImplementation(async () => {
      steps.push('master');

      return [];
    });
    jest.spyOn(service, 'getVariantMatchingBatch').mockResolvedValue({ data: [] });

    return { service, steps, inserts, linkResolver, sellable };
  }

  it('refuses an expectNotLive variant that is on sale and writes nothing', async () => {
    const { service, inserts, linkResolver, sellable } = setup({ live: true });
    const attempt = service.upsertMany({ items: [{ variantId, links: [{ skuId: 'sku-1' }], expectNotLive: true }] });

    await expect(attempt).rejects.toBeInstanceOf(VariantAlreadyLiveError);
    expect(new VariantAlreadyLiveError().getErrorCode()).toBe('VARIANT_ALREADY_LIVE');
    expect(new VariantAlreadyLiveError().getHttpStatus()).toBe(409);
    expect(inserts).toEqual([]);
    expect(linkResolver.reserveNewSkuNames).not.toHaveBeenCalled();
    expect(sellable.recalculateAndPublishForVariants).not.toHaveBeenCalled();
  });

  it('checks whether the variant is on sale only after the master lock', async () => {
    const { service, steps } = setup();

    await service.upsertMany({ items: [{ variantId, links: [{ skuId: 'sku-1' }], expectNotLive: true }] });

    expect(steps).toEqual(['master', 'variant', 'live check']);
  });

  it('still saves a variant on sale without expectNotLive', async () => {
    const { service, inserts, steps } = setup({ live: true });

    await service.upsertMany({ items: [{ variantId, links: [{ skuId: 'sku-1' }] }] });

    expect(steps).not.toContain('live check');
    expect(inserts.map((entry) => entry.table)).toContain(wmsTables.productVariantSkuLinks);
  });

  it('creates an empty pending matching for keepUnlinked', async () => {
    const { service, inserts } = setup();

    await service.upsertMany({
      items: [{ variantId, masterId: 'M-1', links: [], keepUnlinked: true, policy: { preStockSellable: false } }],
    });

    expect(inserts.find((entry) => entry.table === wmsTables.productMatchings)?.values).toMatchObject({
      variantId,
      masterId: 'm-1',
      status: 'pending',
      strategy: null,
      isResolved: false,
      preStockSellable: false,
      alwaysSellableZeroStock: false,
    });
    expect(inserts.find((entry) => entry.table === wmsTables.salesVariantPolicies)?.values).toMatchObject({
      preStockSellable: false,
    });
  });

  it('takes omitted sale flags of a kept unlinked variant from its sales policy', async () => {
    const flags = { preStockSellable: false, alwaysSellableZeroStock: true };
    const { service, inserts } = setup({ policy: flags });

    await service.upsertMany({
      items: [{ variantId, links: [], keepUnlinked: true, policy: { discontinuing: true } }],
    });

    expect(inserts.find((entry) => entry.table === wmsTables.productMatchings)?.values).toMatchObject(flags);
    expect(inserts.find((entry) => entry.table === wmsTables.salesVariantPolicies)?.values).toMatchObject({
      ...flags,
      discontinuing: true,
    });
  });

  it.each([
    ['without keepUnlinked', { keepUnlinked: undefined, matching: null }],
    ['when a matching already exists', { keepUnlinked: true, matching: { id: 'matching-1' } }],
  ])('creates no matching for empty links %s', async (_name, { keepUnlinked, matching }) => {
    const { service, inserts } = setup({ matching });

    await service.upsertMany({ items: [{ variantId, links: [], keepUnlinked, policy: { preStockSellable: true } }] });

    expect(inserts.map((entry) => entry.table)).toEqual([wmsTables.salesVariantPolicies]);
  });
});
