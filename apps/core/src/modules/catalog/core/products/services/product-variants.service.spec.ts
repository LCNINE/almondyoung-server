jest.mock('./product-master-lock', () => ({ lockProductMasters: jest.fn().mockResolvedValue(undefined) }));
jest.mock(
  '@packages/event-contracts',
  () => ({
    PRODUCT_STREAM: { topic: { topic: 'products.events.v1' }, aggregateType: 'Product' },
  }),
  { virtual: true },
);

import { ProductVariantsService } from './product-variants.service';
import { lockProductMasters } from './product-master-lock';
import type { DbTransaction } from '../../../catalog.types';
import { pricingRules, productMasterPricingRules } from '../../../schema/catalog.schema';

type RecalculateForVariant = (variantId: string, tx: DbTransaction) => Promise<{ projection: null; published: false }>;
type LegacySellableQuantityDependency = {
  recalculateAndPublishForVariant: jest.MockedFunction<RecalculateForVariant>;
};
type InstrumentedProductVariantsService = ProductVariantsService & {
  productSellableQuantity?: LegacySellableQuantityDependency;
};

describe('ProductVariantsService draft variant updates', () => {
  function makeLimitedSelect(rows: unknown[]) {
    return {
      from: () => ({
        where: () => ({
          limit: () => rows,
        }),
      }),
    };
  }

  function makeService() {
    const productVersionsService = {
      getVersionById: jest.fn().mockResolvedValue({
        id: 'version-draft',
        masterId: 'master-1',
        status: 'draft',
      }),
    };
    const productSellableQuantity: LegacySellableQuantityDependency = {
      recalculateAndPublishForVariant: jest
        .fn<ReturnType<RecalculateForVariant>, Parameters<RecalculateForVariant>>()
        .mockResolvedValue({ projection: null, published: false }),
    };

    const service: InstrumentedProductVariantsService = new ProductVariantsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      productVersionsService as unknown as ConstructorParameters<typeof ProductVariantsService>[1],
      {} as ConstructorParameters<typeof ProductVariantsService>[2],
      {} as ConstructorParameters<typeof ProductVariantsService>[3],
      {} as ConstructorParameters<typeof ProductVariantsService>[4],
      {} as ConstructorParameters<typeof ProductVariantsService>[5],
    );
    service.productSellableQuantity = productSellableQuantity;

    return { service, productVersionsService, productSellableQuantity };
  }

  it('does not publish live sellable quantity events for draft-scoped status updates', async () => {
    const { service, productSellableQuantity } = makeService();
    const tx = {
      select: jest
        .fn()
        .mockReturnValueOnce(
          makeLimitedSelect([{ masterId: 'master-1', versionId: 'version-draft', variantId: 'variant-1' }]),
        )
        .mockReturnValueOnce(makeLimitedSelect([])),
      update: jest.fn(() => ({
        set: jest.fn(() => ({
          where: jest.fn().mockResolvedValue(undefined),
        })),
      })),
    } as unknown as DbTransaction;

    await service.updateVariantInDraft('master-1', 'version-draft', 'variant-1', { status: 'inactive' }, tx);

    expect(productSellableQuantity.recalculateAndPublishForVariant).not.toHaveBeenCalled();
  });
});

describe('ProductVariantsService variant→pricing cascade CoW (docs/adr/0004)', () => {
  function makeService() {
    return new ProductVariantsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  }

  function makeCascadeTx(draftRules: any[], otherMapping: Array<{ versionId: string }>) {
    const inserted: any[] = [];
    const repointed: any[] = [];
    const inPlace: any[] = [];
    let selectCall = 0;

    const tx: any = {
      select: jest.fn(() => {
        const current = selectCall++;
        if (current === 0) {
          // draftRules query: .from().innerJoin().where()
          return { from: () => ({ innerJoin: () => ({ where: () => draftRules }) }) };
        }
        // otherMapping query: .from().where().limit()
        return { from: () => ({ where: () => ({ limit: () => otherMapping }) }) };
      }),
      insert: jest.fn((table: unknown) => ({
        values: (vals: any) => {
          if (table === pricingRules) inserted.push(vals);
          return Promise.resolve();
        },
      })),
      update: jest.fn((table: unknown) => ({
        set: (vals: any) => ({
          where: () => {
            if (table === pricingRules) inPlace.push(vals);
            else if (table === productMasterPricingRules) repointed.push(vals);
            return Promise.resolve();
          },
        }),
      })),
    };

    return { tx, inserted, repointed, inPlace };
  }

  const sharedRule = {
    ruleId: 'rule-1',
    layer: 'base_price',
    order: 0,
    scopeType: 'variants',
    scopeTargetIds: ['old-variant', 'keep-variant'],
    operationType: 'fixed',
    operationValue: '1000',
  };

  it('clones and repoints a pricing rule shared with another version', async () => {
    const service = makeService() as any;
    const { tx, inserted, repointed, inPlace } = makeCascadeTx([sharedRule], [{ versionId: 'other-version' }]);

    await service._cascadeVariantCoWToPricingRules('master-1', 'version-draft', 'old-variant', 'new-variant', tx);

    expect(inserted).toEqual([
      expect.objectContaining({
        layer: 'base_price',
        order: 0,
        scopeType: 'variants',
        scopeTargetIds: ['new-variant', 'keep-variant'],
        operationType: 'fixed',
        operationValue: '1000',
      }),
    ]);
    expect(repointed).toHaveLength(1);
    expect(inPlace).toHaveLength(0);
  });

  it('updates a pricing rule in place when it is not shared', async () => {
    const service = makeService() as any;
    const { tx, inserted, repointed, inPlace } = makeCascadeTx([sharedRule], []);

    await service._cascadeVariantCoWToPricingRules('master-1', 'version-draft', 'old-variant', 'new-variant', tx);

    expect(inserted).toHaveLength(0);
    expect(repointed).toHaveLength(0);
    expect(inPlace).toEqual([expect.objectContaining({ scopeTargetIds: ['new-variant', 'keep-variant'] })]);
  });

  it('leaves a pricing rule untouched when it does not reference the cowed variant', async () => {
    const service = makeService() as any;
    const unrelatedRule = { ...sharedRule, ruleId: 'rule-2', scopeTargetIds: ['some-other-variant'] };
    const { tx, inserted, repointed, inPlace } = makeCascadeTx([unrelatedRule], [{ versionId: 'other-version' }]);

    await service._cascadeVariantCoWToPricingRules('master-1', 'version-draft', 'old-variant', 'new-variant', tx);

    expect(inserted).toHaveLength(0);
    expect(repointed).toHaveLength(0);
    expect(inPlace).toHaveLength(0);
  });
});

describe('ProductVariantsService updateVariantInDraft CoW decision', () => {
  const limitSelect = (rows: unknown[]) => ({ from: () => ({ where: () => ({ limit: () => rows }) }) });
  const arraySelect = (rows: unknown[]) => ({ from: () => ({ where: () => rows }) });
  const joinSelect = (rows: unknown[]) => ({ from: () => ({ innerJoin: () => ({ where: () => rows }) }) });

  function makeService() {
    const productVersionsService = {
      getVersionById: jest.fn().mockResolvedValue({ id: 'version-draft', masterId: 'master-1', status: 'draft' }),
    };
    const variantAssetLinkService = {
      cloneLinksForVariant: jest.fn().mockResolvedValue(undefined),
    };
    const service = new ProductVariantsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      productVersionsService as any,
      {} as any, // priceCacheService
      {} as any, // pricingCalculator
      variantAssetLinkService as any,
      {} as any,
    );
    return { service, variantAssetLinkService };
  }

  it('updates in place (no CoW) when the variant maps to this version only', async () => {
    const { service, variantAssetLinkService } = makeService();
    const tx: any = {
      select: jest
        .fn()
        .mockReturnValueOnce(
          limitSelect([{ masterId: 'master-1', versionId: 'version-draft', variantId: 'variant-1' }]),
        )
        .mockReturnValueOnce(limitSelect([])), // no shared mapping
      update: jest.fn(() => ({ set: () => ({ where: () => Promise.resolve() }) })),
    };

    const result = await service.updateVariantInDraft(
      'master-1',
      'version-draft',
      'variant-1',
      { variantName: 'Y' },
      tx,
    );

    expect(result).toEqual({ variantId: 'variant-1', cowed: false });
    expect(variantAssetLinkService.cloneLinksForVariant).not.toHaveBeenCalled();
  });

  it('발행과 같은 상품 잠금을 잡은 뒤 상태를 읽고, 그사이 발행됐으면 기존 문구로 거절한다', async () => {
    const order: string[] = [];
    const productVersionsService = {
      getVersionById: jest.fn(async () => {
        order.push('readStatus');

        return { id: 'version-draft', masterId: 'master-1', status: 'active' };
      }),
    };
    const service: ProductVariantsService = Reflect.construct(ProductVariantsService, [
      { run: (fn: (trx: unknown) => unknown, outer: unknown) => fn(outer) },
      productVersionsService,
    ]);
    const tx = { select: jest.fn(), update: jest.fn() };
    jest.mocked(lockProductMasters).mockImplementationOnce(async () => void order.push('lockMaster'));

    await expect(
      service.updateVariantInDraft(
        'master-1',
        'version-draft',
        'variant-1',
        { status: 'active' },
        Object.assign(Object.create(null), tx),
      ),
    ).rejects.toThrow('Variants can only be edited on draft versions');

    expect(order).toEqual(['lockMaster', 'readStatus']);
    expect(lockProductMasters).toHaveBeenCalledWith(expect.anything(), ['master-1']);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it.each([
    ['옵션 하나', false],
    ['옵션 여러 개', true],
  ])('%s: 다른 직원이 작성하던 상품이면 잠금 안에서 거절하고, 내부 작업은 그대로 둔다', async (_name, isBulk) => {
    const productVersionsService = {
      getVersionById: jest.fn(async () => ({
        id: 'version-draft',
        masterId: 'master-1',
        status: 'draft',
        draftOwnerId: 'owner',
      })),
    };
    const service: ProductVariantsService = Reflect.construct(ProductVariantsService, [
      { run: (fn: (trx: unknown) => unknown, outer: unknown) => fn(outer) },
      productVersionsService,
    ]);
    const tx = {
      select: jest.fn(() => ({ from: () => ({ where: () => ({ limit: () => [] }) }) })),
      update: jest.fn(),
    };
    const run = (editorId?: string) =>
      isBulk
        ? service.bulkUpdateVariantsInDraft(
            'master-1',
            'version-draft',
            [{ id: 'variant-1', status: 'inactive' }],
            Object.assign(Object.create(null), tx),
            editorId,
          )
        : service.updateVariantInDraft(
            'master-1',
            'version-draft',
            'variant-1',
            { status: 'inactive' },
            Object.assign(Object.create(null), tx),
            editorId,
          );

    await expect(run('other')).rejects.toThrow('다른 직원이 작성하던 상품입니다');
    expect(tx.select).not.toHaveBeenCalled();
    await expect(run()).rejects.toThrow('is not mapped to version');
    await expect(run('owner')).rejects.toThrow('is not mapped to version');
  });

  it('여러 옵션을 고칠 때도 첫 읽기 전에 상품 잠금을 잡는다', async () => {
    const order: string[] = [];
    const productVersionsService = {
      getVersionById: jest.fn(async () => {
        order.push('readStatus');

        return { id: 'version-draft', masterId: 'master-1', status: 'inactive' };
      }),
    };
    const service: ProductVariantsService = Reflect.construct(ProductVariantsService, [
      { run: (fn: (trx: unknown) => unknown, outer: unknown) => fn(outer) },
      productVersionsService,
    ]);
    jest.mocked(lockProductMasters).mockImplementation(async () => void order.push('lockMaster'));

    await expect(
      service.bulkUpdateVariantsInDraft(
        'master-1',
        'version-draft',
        [{ id: 'variant-1', status: 'active' }],
        Object.create(null),
      ),
    ).rejects.toThrow('Variants can only be edited on draft versions');

    expect(order.slice(0, 2)).toEqual(['lockMaster', 'lockMaster']);
    expect(order.at(-1)).toBe('readStatus');
    jest.mocked(lockProductMasters).mockReset().mockResolvedValue(undefined);
  });

  it('clones the variant and cascades when the variant is shared with another version', async () => {
    const { service, variantAssetLinkService } = makeService();
    const tx: any = {
      select: jest
        .fn()
        .mockReturnValueOnce(
          limitSelect([{ masterId: 'master-1', versionId: 'version-draft', variantId: 'old-variant' }]),
        )
        .mockReturnValueOnce(limitSelect([{ versionId: 'other-version' }])) // shared!
        .mockReturnValueOnce(
          limitSelect([
            {
              id: 'old-variant',
              variantName: 'X',
              imageId: null,
              displayOrder: 0,
              status: 'active',
              isDefault: false,
              variantCode: 'C',
            },
          ]),
        ) // _cloneVariant source
        .mockReturnValueOnce(arraySelect([])) // _cloneVariantOptionValues: none
        .mockReturnValueOnce(joinSelect([])), // cascade: no pricing rules
      insert: jest.fn(() => ({ values: () => Promise.resolve() })),
      update: jest.fn(() => ({ set: () => ({ where: () => Promise.resolve() }) })),
    };

    const result = await service.updateVariantInDraft(
      'master-1',
      'version-draft',
      'old-variant',
      { variantName: 'Y' },
      tx,
    );

    expect(result.cowed).toBe(true);
    expect(result.variantId).not.toBe('old-variant');
    expect(variantAssetLinkService.cloneLinksForVariant).toHaveBeenCalledWith('old-variant', result.variantId, tx);
  });
});

describe('ProductVariantsService.getVariantsByMaster 버전 선택', () => {
  it('versionId 미지정이면 열람 가능한 버전을 쓴다 — 발행 전(draft-only) 상품도 품목 표가 그려진다', async () => {
    const getViewableVersion = jest.fn().mockResolvedValue({ id: 'version-draft' });
    const getCachedPriceSetsByVersion = jest.fn().mockResolvedValue([]);
    const service = new ProductVariantsService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      {} as any,
      { getCachedPriceSetsByVersion } as any,
      {} as any,
      {} as any,
      { getViewableVersion } as any,
    );

    const tx = {
      select: jest.fn(() => ({
        from: () => ({
          innerJoin: () => ({
            where: () => {
              const rows: any = [{ count: 0 }];
              rows.orderBy = () => ({ limit: () => ({ offset: () => [] }) });
              return rows;
            },
          }),
        }),
      })),
    } as unknown as DbTransaction;

    const result = await service.getVariantsByMaster('master-1', undefined, undefined, tx);

    expect(getViewableVersion).toHaveBeenCalledWith(tx, 'master-1');
    expect(getCachedPriceSetsByVersion).toHaveBeenCalledWith('version-draft', tx);
    expect(result).toEqual({ data: [], total: 0, page: 1, limit: 20 });
  });
});
