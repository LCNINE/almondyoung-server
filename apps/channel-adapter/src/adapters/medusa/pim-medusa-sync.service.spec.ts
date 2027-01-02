import { PimMedusaSyncService } from './pim-medusa-sync.service';
import type { ProductSellableQuantityChangedPayload } from '@packages/event-contracts/streams/inventory.stream';
import type { PimProductSnapshot } from '../../types';
import { CategoryEnsureMemoService } from './category-ensure-memo.service';

describe('PimMedusaSyncService.handleProductSellableQuantityChanged', () => {
  const payload: ProductSellableQuantityChangedPayload = {
    variantId: 'pim-var-1',
    masterId: 'master-1',
    versionId: 'version-1',
    matchingId: 'matching-1',
    sellableQuantity: 7,
    stockBoundQuantity: 7,
    isSellable: true,
    reason: 'SELLABLE',
    calculatedAt: '2026-05-27T00:00:00.000Z',
  };

  function createService(params?: {
    mapping?: { medusaProductId?: string | null } | null;
    productByHandle?: { id: string } | null;
  }) {
    const medusaClient = {
      applyProductSellableQuantityProjection: jest.fn().mockResolvedValue({ soldOutChanged: false }),
      findProductByHandle: jest.fn().mockResolvedValue(params?.productByHandle ?? null),
      setProductToDraft: jest.fn().mockResolvedValue(undefined),
    };
    const mappingRepo = {
      findByPimMasterId: jest.fn().mockResolvedValue(params?.mapping ?? null),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const storefrontRevalidate = {
      revalidateProduct: jest.fn().mockResolvedValue(undefined),
    };
    const deferredRevalidate = { enqueue: jest.fn() };
    const service = new PimMedusaSyncService(
      medusaClient as any,
      mappingRepo as any,
      storefrontRevalidate as any,
      deferredRevalidate as any,
      new CategoryEnsureMemoService({ get: () => undefined } as never),
    );

    return { service, medusaClient, mappingRepo, storefrontRevalidate };
  }

  it('maps the PIM master to an existing Medusa product and applies the projection', async () => {
    const { service, medusaClient, mappingRepo } = createService({
      mapping: { medusaProductId: 'prod_1' },
    });

    await service.handleProductSellableQuantityChanged(payload);

    expect(mappingRepo.findByPimMasterId).toHaveBeenCalledWith('master-1');
    expect(medusaClient.findProductByHandle).not.toHaveBeenCalled();
    expect(medusaClient.applyProductSellableQuantityProjection).toHaveBeenCalledWith({
      ...payload,
      medusaProductId: 'prod_1',
    });
  });

  it('falls back to Medusa handle lookup when the persisted product mapping is missing', async () => {
    const { service, medusaClient } = createService({
      mapping: null,
      productByHandle: { id: 'prod_from_handle' },
    });

    await service.handleProductSellableQuantityChanged(payload);

    expect(medusaClient.findProductByHandle).toHaveBeenCalledWith('master-1');
    expect(medusaClient.applyProductSellableQuantityProjection).toHaveBeenCalledWith({
      ...payload,
      medusaProductId: 'prod_from_handle',
    });
  });

  it('throws when no Medusa product mapping can be resolved so the inbox worker can retry', async () => {
    const { service, medusaClient } = createService({
      mapping: null,
      productByHandle: null,
    });

    await expect(service.handleProductSellableQuantityChanged(payload)).rejects.toThrow(
      'Medusa product not found for ProductSellableQuantityChanged masterId=master-1, variantId=pim-var-1',
    );
    expect(medusaClient.applyProductSellableQuantityProjection).not.toHaveBeenCalled();
  });

  it('throws when the event lacks masterId because channel-adapter must not guess product identity', async () => {
    const { service, medusaClient } = createService();

    await expect(
      service.handleProductSellableQuantityChanged({
        ...payload,
        masterId: null,
      }),
    ).rejects.toThrow('ProductSellableQuantityChanged missing masterId for variant pim-var-1');
    expect(medusaClient.applyProductSellableQuantityProjection).not.toHaveBeenCalled();
  });
});

describe('PimMedusaSyncService.syncFromSnapshot 의 revalidate 분기', () => {
  const snapshot: PimProductSnapshot = {
    masterId: 'master-1',
    versionId: 'version-1',
    version: 1,
    name: 'Test Product',
    variants: [
      {
        id: 'pim-var-1',
        isDefault: true,
        status: 'active',
        basePrice: 10000,
      },
    ],
    status: 'active',
  };

  function createService() {
    const medusaClient = {
      ensureProductType: jest.fn().mockResolvedValue('ptype_1'),
      getDefaultSalesChannel: jest.fn().mockResolvedValue('sc_1'),
      getShippingProfileIdForGroup: jest.fn().mockResolvedValue('ship_1'),
      upsertProduct: jest.fn().mockResolvedValue({
        product: { id: 'prod_1', variants: [] },
        action: 'created',
      }),
    };
    const mappingRepo = {
      findByPimMasterId: jest.fn().mockResolvedValue(null),
      recordSuccess: jest.fn().mockResolvedValue(undefined),
    };
    const storefrontRevalidate = { revalidateProduct: jest.fn().mockResolvedValue(undefined) };
    const deferredRevalidate = { enqueue: jest.fn() };
    const service = new PimMedusaSyncService(
      medusaClient as any,
      mappingRepo as any,
      storefrontRevalidate as any,
      deferredRevalidate as any,
      new CategoryEnsureMemoService({ get: () => undefined } as never),
    );

    return { service, storefrontRevalidate, deferredRevalidate };
  }

  it('대량등록(isBulk=true)이면 buffer 에 쌓고 즉시 revalidate 하지 않는다', async () => {
    const { service, storefrontRevalidate, deferredRevalidate } = createService();

    await service.syncFromSnapshot(snapshot, { skipCategorySync: true, isBulk: true });

    expect(deferredRevalidate.enqueue).toHaveBeenCalledWith('master-1');
    expect(storefrontRevalidate.revalidateProduct).not.toHaveBeenCalled();
  });

  it('단건 동기화(isBulk 없음)면 즉시 revalidate 하고 buffer 에 쌓지 않는다', async () => {
    const { service, storefrontRevalidate, deferredRevalidate } = createService();

    await service.syncFromSnapshot(snapshot, { skipCategorySync: true });

    expect(storefrontRevalidate.revalidateProduct).toHaveBeenCalledWith('master-1');
    expect(deferredRevalidate.enqueue).not.toHaveBeenCalled();
  });
});

describe('PimMedusaSyncService.syncFromSnapshot 의 가격표 기록', () => {
  const OLD_GROUP = process.env.MEDUSA_MEMBERSHIP_GROUP_ID;
  beforeAll(() => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = 'cusgroup_membership';
  });
  afterAll(() => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = OLD_GROUP;
  });

  const snapshot: PimProductSnapshot = {
    masterId: 'master-1',
    versionId: 'version-2',
    version: 2,
    name: 'Test Product',
    variants: [
      {
        id: 'pim-var-1',
        isDefault: true,
        status: 'active',
        basePrice: 10000,
        tieredPrices: [
          { minQuantity: 3, price: 9000 },
          { minQuantity: 5, price: 8000 },
        ],
      },
    ],
    status: 'active',
  };

  it('keeps the recorded lists and every list it touched when the tier route fails, so the next sync retries', async () => {
    const medusaClient = {
      ensureProductType: jest.fn().mockResolvedValue('ptype_1'),
      getDefaultSalesChannel: jest.fn().mockResolvedValue('sc_1'),
      getShippingProfileIdForGroup: jest.fn().mockResolvedValue('ship_1'),
      upsertProduct: jest.fn().mockResolvedValue({
        product: { id: 'prod_1', variants: [{ id: 'variant_m1', metadata: { pimVariantId: 'pim-var-1' } }] },
        action: 'updated',
      }),
      ensurePriceList: jest.fn(async ({ name }: { name: string }) => `plist_${name.replace(/\s+/g, '_')}`),
      syncProductMembershipPrices: jest.fn().mockResolvedValue(undefined),
      syncProductQuantityDiscount: jest.fn().mockRejectedValue(new Error('medusa down')),
    };
    const mappingRepo = {
      findByPimMasterId: jest.fn().mockResolvedValue({ syncedPriceListIds: ['plist_old'] }),
      recordSuccess: jest.fn(),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    const service = new PimMedusaSyncService(
      medusaClient as any,
      mappingRepo as any,
      { revalidateProduct: jest.fn() } as any,
      { enqueue: jest.fn() } as any,
      new CategoryEnsureMemoService({ get: () => undefined } as never),
    );

    await expect(
      service.syncFromSnapshot(
        { ...snapshot, variants: [{ ...snapshot.variants[0], membershipPrice: 9500 }] },
        { skipCategorySync: true },
      ),
    ).rejects.toThrow('medusa down');

    const recorded = mappingRepo.recordFailure.mock.calls[0][1].syncedPriceListIds;
    expect([...recorded].sort()).toEqual(['plist_Membership_Prices', 'plist_old', 'quantity-discount:pending'].sort());
  });

  it('leaves the recorded lists alone when the failure happens before any price list work', async () => {
    const medusaClient = {
      ensureProductType: jest.fn().mockRejectedValue(new Error('type failed')),
    };
    const mappingRepo = {
      findByPimMasterId: jest.fn().mockResolvedValue({ syncedPriceListIds: ['plist_old'] }),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    const service = new PimMedusaSyncService(
      medusaClient as any,
      mappingRepo as any,
      { revalidateProduct: jest.fn() } as any,
      { enqueue: jest.fn() } as any,
      new CategoryEnsureMemoService({ get: () => undefined } as never),
    );

    await expect(service.syncFromSnapshot(snapshot, { skipCategorySync: true })).rejects.toThrow('type failed');

    expect(mappingRepo.recordFailure.mock.calls[0][1].syncedPriceListIds).toBeUndefined();
  });
});

describe('PimMedusaSyncService.handleProductMasterDeleted', () => {
  const deleted = { masterId: 'master-1', deletedAt: '2026-06-07T00:00:00.000Z' };

  function createService(mapping?: { medusaProductId?: string | null } | null) {
    const medusaClient = {
      findProductByHandle: jest.fn().mockResolvedValue(null),
      setProductToDraft: jest.fn().mockResolvedValue(undefined),
    };
    const mappingRepo = {
      findByPimMasterId: jest.fn().mockResolvedValue(mapping ?? null),
      upsertDraftedProduct: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const storefrontRevalidate = {
      revalidateProduct: jest.fn().mockResolvedValue(undefined),
    };
    const deferredRevalidate = { enqueue: jest.fn() };
    const service = new PimMedusaSyncService(
      medusaClient as any,
      mappingRepo as any,
      storefrontRevalidate as any,
      deferredRevalidate as any,
      new CategoryEnsureMemoService({ get: () => undefined } as never),
    );

    return { service, medusaClient, mappingRepo, storefrontRevalidate };
  }

  it('drafts the mapped Medusa product and retains the PIM-Medusa mapping', async () => {
    const { service, medusaClient, mappingRepo } = createService({ medusaProductId: 'prod_1' });

    await service.handleProductMasterDeleted({
      masterId: 'master-1',
      deletedAt: '2026-06-07T00:00:00.000Z',
    });

    expect(mappingRepo.findByPimMasterId).toHaveBeenCalledWith('master-1', undefined);
    expect(medusaClient.setProductToDraft).toHaveBeenCalledWith('prod_1');
    expect(mappingRepo.update).toHaveBeenCalledWith(
      'master-1',
      expect.objectContaining({
        lastSyncAction: 'updated',
        lastSyncedAt: expect.any(Date),
      }),
      undefined,
    );
    expect((mappingRepo as any).delete).toBeUndefined();
  });

  it.each([null, { medusaProductId: null }])('drafts and repairs a missing product mapping (%j)', async (mapping) => {
    const { service, medusaClient, mappingRepo, storefrontRevalidate } = createService(mapping);
    medusaClient.findProductByHandle.mockResolvedValue({ id: 'prod_found' });

    await service.handleProductMasterDeleted(deleted);

    expect(medusaClient.findProductByHandle).toHaveBeenCalledWith('master-1', { requireProductList: true });
    expect(medusaClient.setProductToDraft).toHaveBeenCalledWith('prod_found');
    expect(mappingRepo.upsertDraftedProduct).toHaveBeenCalledWith('master-1', 'prod_found', undefined);
    expect(storefrontRevalidate.revalidateProduct).toHaveBeenCalledWith('master-1');
  });

  it('looks up the handle when the stored product ID returns 404', async () => {
    const { service, medusaClient, mappingRepo } = createService({ medusaProductId: 'prod_stale' });
    medusaClient.setProductToDraft.mockRejectedValueOnce(new Error('draft failed', { cause: { status: 404 } }));
    medusaClient.findProductByHandle.mockResolvedValue({ id: 'prod_found' });

    await service.handleProductMasterDeleted(deleted);

    expect(medusaClient.setProductToDraft.mock.calls).toEqual([['prod_stale'], ['prod_found']]);
    expect(mappingRepo.upsertDraftedProduct).toHaveBeenCalledWith('master-1', 'prod_found', undefined);
  });

  it('propagates a mapped product API failure without falling back', async () => {
    const { service, medusaClient } = createService({ medusaProductId: 'prod_1' });
    const error = new Error('draft failed', { cause: { status: 503 } });
    medusaClient.setProductToDraft.mockRejectedValue(error);

    await expect(service.handleProductMasterDeleted(deleted)).rejects.toBe(error);
    expect(medusaClient.findProductByHandle).not.toHaveBeenCalled();
  });

  it('does not draft or create a mapping when the handle lookup succeeds with no product', async () => {
    const { service, medusaClient, mappingRepo } = createService(null);

    await service.handleProductMasterDeleted(deleted);

    expect(medusaClient.findProductByHandle).toHaveBeenCalledWith('master-1', { requireProductList: true });
    expect(medusaClient.setProductToDraft).not.toHaveBeenCalled();
    expect(mappingRepo.upsertDraftedProduct).not.toHaveBeenCalled();
  });

  it('propagates a failed handle lookup so the inbox can retry', async () => {
    const { service, medusaClient, mappingRepo } = createService(null);
    const error = new Error('handle lookup failed', { cause: { status: 503 } });
    medusaClient.findProductByHandle.mockRejectedValue(error);

    await expect(service.handleProductMasterDeleted(deleted)).rejects.toBe(error);
    expect(mappingRepo.upsertDraftedProduct).not.toHaveBeenCalled();
  });

  it('propagates a failed mapping upsert after Medusa has been drafted', async () => {
    const { service, medusaClient, mappingRepo } = createService(null);
    const error = new Error('mapping write failed');
    medusaClient.findProductByHandle.mockResolvedValue({ id: 'prod_found' });
    mappingRepo.upsertDraftedProduct.mockRejectedValue(error);

    await expect(service.handleProductMasterDeleted(deleted)).rejects.toBe(error);
    expect(medusaClient.setProductToDraft).toHaveBeenCalledWith('prod_found');
  });
});

describe('PimMedusaSyncService.syncPriceLists (replace semantics)', () => {
  const OLD_GROUP = process.env.MEDUSA_MEMBERSHIP_GROUP_ID;

  beforeAll(() => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = 'cusgroup_membership';
  });
  afterAll(() => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = OLD_GROUP;
  });

  function createService(tierListIds: string[] = ['pl_tier']) {
    const medusaClient = {
      ensurePriceList: jest.fn(async (payload: { name: string }) => {
        if (payload.name === 'Membership Prices') return 'plist_membership';
        return `plist_${payload.name.replace(/\s+/g, '_')}`;
      }),
      syncProductMembershipPrices: jest.fn().mockResolvedValue(undefined),
      syncProductQuantityDiscount: jest.fn().mockResolvedValue(tierListIds),
    };
    const mappingRepo = { findByPimMasterId: jest.fn(), update: jest.fn() };
    const storefrontRevalidate = { revalidateProduct: jest.fn() };
    const deferredRevalidate = { enqueue: jest.fn() };
    const service = new PimMedusaSyncService(
      medusaClient as any,
      mappingRepo as any,
      storefrontRevalidate as any,
      deferredRevalidate as any,
      new CategoryEnsureMemoService({ get: () => undefined } as never),
    );
    return { service, medusaClient };
  }

  const medusaVariants = [{ id: 'variant_m1', metadata: { pimVariantId: 'pim-var-1' } }];

  it('replaces the membership prices with one Medusa call', async () => {
    const { service, medusaClient } = createService();
    const snapshot = { variants: [{ id: 'pim-var-1', membershipPrice: 34000, tieredPrices: [] }] };

    await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants);

    expect(medusaClient.syncProductMembershipPrices.mock.calls).toEqual([
      ['prod_1', 'plist_membership', [{ amount: 34000, variant_id: 'variant_m1' }]],
    ]);
  });

  it('hands every tier price to the Medusa quantity discount route in one call', async () => {
    const { service, medusaClient } = createService(['pl_g3', 'pl_m3']);
    const period = { startsAt: '2026-11-09T15:00:00.000Z', endsAt: null };
    const snapshot = {
      quantityDiscount: period,
      variants: [
        {
          id: 'pim-var-1',
          membershipPrice: 8000,
          tieredPrices: [{ minQuantity: 3, price: 9500 }],
          membershipTieredPrices: [{ minQuantity: 3, price: 7200 }],
        },
      ],
    };

    const synced = await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants);

    expect(medusaClient.syncProductQuantityDiscount).toHaveBeenCalledTimes(1);
    expect(medusaClient.syncProductQuantityDiscount).toHaveBeenCalledWith('prod_1', {
      period: { starts_at: period.startsAt, ends_at: null },
      general: [{ variant_id: 'variant_m1', min_quantity: 3, amount: 9500 }],
      membership: [{ variant_id: 'variant_m1', min_quantity: 3, amount: 7200 }],
    });
    expect(medusaClient.ensurePriceList.mock.calls.map(([p]: [any]) => p.name)).toEqual(['Membership Prices']);
    expect([...synced].sort()).toEqual(['pl_g3', 'pl_m3', 'plist_membership']);
  });

  it('drops member tiers when the membership group is not configured', async () => {
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = '';
    try {
      const { service, medusaClient } = createService();
      const snapshot = {
        variants: [
          { id: 'pim-var-1', tieredPrices: [{ minQuantity: 3, price: 9500 }], membershipTieredPrices: [{ minQuantity: 3, price: 7200 }] },
        ],
      };

      await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants);

      expect(medusaClient.syncProductQuantityDiscount).toHaveBeenCalledWith('prod_1', expect.objectContaining({ membership: [] }));
    } finally {
      process.env.MEDUSA_MEMBERSHIP_GROUP_ID = 'cusgroup_membership';
    }
  });

  it('asks Medusa to clear tier prices when the table is gone but tier lists were recorded', async () => {
    const { service, medusaClient } = createService([]);
    const snapshot = { variants: [{ id: 'pim-var-1', membershipPrice: 8000, tieredPrices: [] }] };

    const synced = await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, {
      previousListIds: ['plist_membership', 'pl_g3'],
    });

    expect(medusaClient.syncProductQuantityDiscount).toHaveBeenCalledWith('prod_1', { period: null, general: [], membership: [] });
    expect(medusaClient.syncProductMembershipPrices.mock.calls).toEqual([
      ['prod_1', 'plist_membership', [{ amount: 8000, variant_id: 'variant_m1' }]],
    ]);
    expect(synced).toEqual(['plist_membership']);
  });

  it('never calls the tier route for a product that has no tiers and recorded none (no new calls)', async () => {
    const { service, medusaClient } = createService();
    for (const previousListIds of [null, [], ['plist_membership']]) {
      const snapshot = { variants: [{ id: 'pim-var-1', membershipPrice: 8000, tieredPrices: [] }] };
      await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, { previousListIds });
    }

    expect(medusaClient.syncProductQuantityDiscount).not.toHaveBeenCalled();
  });

  it('does not remove the product from tier lists itself — the route owns them', async () => {
    const { service, medusaClient } = createService(['pl_g5']);
    const snapshot = { variants: [{ id: 'pim-var-1', membershipPrice: 8000, tieredPrices: [{ minQuantity: 5, price: 7000 }] }] };

    await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, {
      previousListIds: ['plist_membership', 'pl_g3'],
    });

    expect(medusaClient.syncProductMembershipPrices.mock.calls).toEqual([
      ['prod_1', 'plist_membership', [{ amount: 8000, variant_id: 'variant_m1' }]],
    ]);
  });

  it('removes the membership list when the membership price disappears', async () => {
    const { service, medusaClient } = createService();
    const snapshot = { variants: [{ id: 'pim-var-1', tieredPrices: [] }] };

    const synced = await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, {
      previousListIds: ['plist_membership'],
    });

    expect(medusaClient.syncProductMembershipPrices.mock.calls).toEqual([['prod_1', 'plist_membership', []]]);
    expect(synced).toEqual([]);
  });

  it('removes nothing for a product without prices and no recorded lists', async () => {
    const { service, medusaClient } = createService();
    const snapshot = { variants: [{ id: 'pim-var-1', tieredPrices: [] }] };

    await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, { previousListIds: null });

    expect(medusaClient.syncProductMembershipPrices).not.toHaveBeenCalled();
  });

  it('keeps the recorded lists when there are no Medusa variants to price', async () => {
    const { service } = createService();
    const snapshot = { variants: [{ id: 'pim-var-1', membershipPrice: 8000, tieredPrices: [] }] };

    const synced = await (service as any).syncPriceLists(snapshot, 'prod_1', [], { previousListIds: ['pl_g3'] });

    expect(synced).toEqual(['pl_g3']);
  });

  it('records the membership list as touched when the membership route fails', async () => {
    const { service, medusaClient } = createService();
    medusaClient.syncProductMembershipPrices.mockRejectedValueOnce(new Error('boom'));
    const touched = new Set<string>();
    const snapshot = { variants: [{ id: 'pim-var-1', membershipPrice: 8000, tieredPrices: [] }] };

    await expect((service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, { touched })).rejects.toThrow('boom');
    expect([...touched]).toEqual(['plist_membership']);
  });

  it('lets a tier route failure fail the sync after the membership list is recorded as touched', async () => {
    const { service, medusaClient } = createService();
    medusaClient.syncProductQuantityDiscount.mockRejectedValueOnce(new Error('boom'));
    const touched = new Set<string>();
    const snapshot = { variants: [{ id: 'pim-var-1', membershipPrice: 8000, tieredPrices: [{ minQuantity: 3, price: 9500 }] }] };

    await expect(
      (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, { previousListIds: ['pl_g3'], touched }),
    ).rejects.toThrow('boom');
    expect(touched.has('plist_membership')).toBe(true);
  });

  it('records the tier lists the route returned as touched, so a later failure in the same sync still keeps them', async () => {
    const { service } = createService(['pl_g3', 'pl_m3']);
    const touched = new Set<string>();
    const snapshot = { variants: [{ id: 'pim-var-1', tieredPrices: [{ minQuantity: 3, price: 9500 }] }] };

    await (service as any).syncPriceLists(snapshot, 'prod_1', medusaVariants, { previousListIds: [], touched });

    expect(touched.has('pl_g3')).toBe(true);
    expect(touched.has('pl_m3')).toBe(true);
  });

  it('leaves a pending mark when the tier route fails, so the next sync calls it again even with no tiers left', async () => {
    const { service, medusaClient } = createService([]);
    medusaClient.syncProductQuantityDiscount.mockRejectedValueOnce(new Error('response lost'));
    const touched = new Set<string>();
    const withTiers = { variants: [{ id: 'pim-var-1', tieredPrices: [{ minQuantity: 3, price: 9500 }] }] };

    await expect(
      (service as any).syncPriceLists(withTiers, 'prod_1', medusaVariants, { previousListIds: [], touched }),
    ).rejects.toThrow('response lost');

    const recorded = [...touched];
    const withoutTiers = { variants: [{ id: 'pim-var-1', tieredPrices: [] }] };
    const synced = await (service as any).syncPriceLists(withoutTiers, 'prod_1', medusaVariants, { previousListIds: recorded });

    expect(medusaClient.syncProductQuantityDiscount).toHaveBeenCalledTimes(2);
    expect(medusaClient.syncProductQuantityDiscount).toHaveBeenLastCalledWith('prod_1', { period: null, general: [], membership: [] });
    expect(synced).toEqual([]);
  });
});

describe('PimMedusaSyncService 카테고리 조상 처리', () => {
  const makeService = () => {
    const ensureCategoryFromSnapshot = jest.fn().mockResolvedValue('pcat_x');
    const medusaClient = { ensureCategoryFromSnapshot } as any;
    const service = Object.create(PimMedusaSyncService.prototype) as PimMedusaSyncService;
    Object.defineProperties(service, {
      medusaClient: { value: medusaClient },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
      storefrontRevalidate: { value: { revalidateCategory: jest.fn() } },
      categoryEnsureMemo: { value: new CategoryEnsureMemoService({ get: () => undefined } as never) },
    });
    return { service, ensureCategoryFromSnapshot };
  };

  const cat = (id: string, parentId: string | null, membersOnly = false) => ({
    id,
    name: id,
    slug: id,
    description: null,
    parentId,
    level: 0,
    path: id,
    sortOrder: 0,
    isActive: true,
    visibility: true,
    thumbnail: null,
    displaySettings: membersOnly ? { isVisibleToMembersOnly: true } : null,
    seoConfig: null,
    templateConfig: null,
    createdAt: '2026-07-27T00:00:00.000Z',
    updatedAt: '2026-07-27T00:00:00.000Z',
  });

  it('조상을 루트부터 먼저 보장하고 대상 카테고리는 마지막에 처리한다', async () => {
    const { service, ensureCategoryFromSnapshot } = makeService();

    await service.handleCategoryChanged({
      categoryId: 'grand',
      changeType: 'created',
      timestamp: '2026-07-27T00:00:00.000Z',
      category: cat('grand', 'child') as any,
      ancestors: [cat('root', null) as any, cat('child', 'root') as any],
    });

    expect(ensureCategoryFromSnapshot.mock.calls.map((c) => c[0].id)).toEqual(['root', 'child', 'grand']);
  });

  it('조상이 멤버십 전용이면 자손과 중간 조상까지 상속시킨다', async () => {
    const { service, ensureCategoryFromSnapshot } = makeService();

    await service.handleCategoryChanged({
      categoryId: 'grand',
      changeType: 'created',
      timestamp: '2026-07-27T00:00:00.000Z',
      category: cat('grand', 'child') as any,
      ancestors: [cat('root', null, true) as any, cat('child', 'root') as any],
    });

    const flags = ensureCategoryFromSnapshot.mock.calls.map((c) => [c[0].id, c[0].isVisibleToMembersOnly]);
    expect(flags).toEqual([
      ['root', true],
      ['child', true],
      ['grand', true],
    ]);
  });

  it('조상이 일반이면 자손도 자기 값만 쓴다', async () => {
    const { service, ensureCategoryFromSnapshot } = makeService();

    await service.handleCategoryChanged({
      categoryId: 'child',
      changeType: 'created',
      timestamp: '2026-07-27T00:00:00.000Z',
      category: cat('child', 'root') as any,
      ancestors: [cat('root', null) as any],
    });

    const flags = ensureCategoryFromSnapshot.mock.calls.map((c) => [c[0].id, c[0].isVisibleToMembersOnly]);
    expect(flags).toEqual([
      ['root', false],
      ['child', false],
    ]);
  });

  it('카테고리마다 자기 기본 정렬을 전달하고 미설정 값은 null로 초기화한다', async () => {
    const { service, ensureCategoryFromSnapshot } = makeService();
    const root = { ...cat('root', null), displaySettings: { defaultSort: 'price_asc' } };

    await service.handleCategoryChanged({
      categoryId: 'child',
      changeType: 'updated',
      timestamp: '2026-07-27T00:00:00.000Z',
      category: cat('child', 'root'),
      ancestors: [root],
    });

    expect(ensureCategoryFromSnapshot).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'root', defaultSort: 'price_asc' }),
      expect.anything(),
    );
    expect(ensureCategoryFromSnapshot).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'child', defaultSort: null }),
      expect.anything(),
    );
  });
});

import { isBulkOrigin } from './pim-medusa-sync.service';

describe('isBulkOrigin', () => {
  it('bulk_import 를 대량으로 판정한다', () => {
    expect(isBulkOrigin('bulk_import')).toBe(true);
  });

  it('출처가 없으면 단건으로 판정한다', () => {
    expect(isBulkOrigin(undefined)).toBe(false);
    expect(isBulkOrigin('')).toBe(false);
  });

  it('모르는 출처는 단건으로 판정한다 — 안전한 쪽이 즉시 반영이다', () => {
    expect(isBulkOrigin('admin_ui')).toBe(false);
  });
});

describe('PimMedusaSyncService.handleCategoryChanged — 조상 재보장 메모', () => {
  const snapshot = (id: string, parentId: string | null, overrides: Record<string, unknown> = {}) =>
    ({
      id,
      name: `name-${id}`,
      slug: `slug-${id}`,
      description: null,
      parentId,
      level: parentId ? 1 : 0,
      path: id,
      sortOrder: 0,
      isActive: true,
      visibility: true,
      thumbnail: null,
      displaySettings: {},
      seoConfig: null,
      templateConfig: null,
      createdAt: '2026-08-14T00:00:00.000Z',
      updatedAt: '2026-08-14T00:00:00.000Z',
      ...overrides,
    }) as any;

  const changed = (categoryId: string, category: unknown, ancestors: unknown[]) =>
    ({
      categoryId,
      changeType: 'updated',
      timestamp: '2026-08-14T00:00:00.000Z',
      category,
      ancestors,
    }) as any;

  function createService() {
    const medusaClient = {
      ensureCategoryFromSnapshot: jest.fn().mockResolvedValue('medusa-cat'),
      findCategoryByPimRef: jest.fn().mockResolvedValue({ id: 'medusa-cat', handle: 'handle-p1' }),
      softDeleteCategory: jest.fn().mockResolvedValue(undefined),
      invalidateCategoryCacheByHandle: jest.fn(),
    };
    const storefrontRevalidate = { revalidateCategory: jest.fn().mockResolvedValue(undefined) };
    const memo = new CategoryEnsureMemoService({ get: () => undefined } as never);
    const service = new PimMedusaSyncService(
      medusaClient as any,
      {} as any,
      storefrontRevalidate as any,
      { enqueue: jest.fn() } as any,
      memo,
    );

    const ensuredIds = () =>
      medusaClient.ensureCategoryFromSnapshot.mock.calls.map(([arg]: [{ id: string }]) => arg.id);

    return { service, medusaClient, ensuredIds };
  }

  it('같은 조상 체인이 연달아 오면 조상은 한 번만 보장한다', async () => {
    const { service, ensuredIds } = createService();
    const parent = snapshot('p1', null);

    await service.handleCategoryChanged(changed('c1', snapshot('c1', 'p1'), [parent]));
    await service.handleCategoryChanged(changed('c2', snapshot('c2', 'p1'), [parent]));

    expect(ensuredIds()).toEqual(['p1', 'c1', 'c2']);
  });

  it('조상 내용이 바뀌면 다시 보장한다', async () => {
    const { service, ensuredIds } = createService();

    await service.handleCategoryChanged(changed('c1', snapshot('c1', 'p1'), [snapshot('p1', null)]));
    await service.handleCategoryChanged(
      changed('c2', snapshot('c2', 'p1'), [snapshot('p1', null, { name: '이름 바뀜' })]),
    );

    expect(ensuredIds()).toEqual(['p1', 'c1', 'p1', 'c2']);
  });

  it('조상의 멤버십 전용 상속이 켜지면 내용이 달라지므로 다시 보장한다', async () => {
    const { service, ensuredIds } = createService();

    await service.handleCategoryChanged(changed('c1', snapshot('c1', 'p1'), [snapshot('p1', null)]));
    await service.handleCategoryChanged(
      changed('c2', snapshot('c2', 'p1'), [
        snapshot('p1', null, { displaySettings: { isVisibleToMembersOnly: true } }),
      ]),
    );

    expect(ensuredIds()).toEqual(['p1', 'c1', 'p1', 'c2']);
  });

  it('조상 자신은 그대로여도 그 위에서 멤버십 전용이 켜지면 다시 보장한다 — 판정은 누적된 값으로 한다', async () => {
    const { service, ensuredIds } = createService();
    const parent = snapshot('p1', 'g1');

    await service.handleCategoryChanged(changed('c1', snapshot('c1', 'p1'), [snapshot('g1', null), parent]));
    await service.handleCategoryChanged(
      changed('c2', snapshot('c2', 'p1'), [
        snapshot('g1', null, { displaySettings: { isVisibleToMembersOnly: true } }),
        parent,
      ]),
    );

    expect(ensuredIds()).toEqual(['g1', 'p1', 'c1', 'g1', 'p1', 'c2']);
  });

  it('삭제된 카테고리는 메모에서 지운다 — 다시 조상으로 오면 실제로 보장해야 한다', async () => {
    const { service, ensuredIds } = createService();
    const parent = snapshot('p1', null);

    await service.handleCategoryChanged(changed('c1', snapshot('c1', 'p1'), [parent]));
    await service.handleCategoryChanged({
      categoryId: 'p1',
      changeType: 'deleted',
      timestamp: '2026-08-14T00:00:00.000Z',
      category: null,
    } as any);
    await service.handleCategoryChanged(changed('c2', snapshot('c2', 'p1'), [parent]));

    expect(ensuredIds()).toEqual(['p1', 'c1', 'p1', 'c2']);
  });
});
