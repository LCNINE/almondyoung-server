// apps/channel-adapter/src/services/pim-medusa-sync/pim-to-medusa.transformer.spec.ts
import { transformPimToMedusa, validatePimSnapshot } from './pim-to-medusa.transformer';
import type { PimProductSnapshot } from '../../../types';

describe('PimToMedusaTransformer', () => {
  const mockSnapshot: PimProductSnapshot = {
    masterId: 'master-123',
    versionId: 'version-456',
    version: 1,
    name: 'Test Product',
    description: 'Test Description',
    thumbnail: 'http://file-service/files/thumb-001',
    images: [
      { fileId: 'img-001', url: 'img-001', isPrimary: true, sortOrder: 1 },
      { fileId: 'img-002', url: 'img-002', isPrimary: false, sortOrder: 2 },
    ],
    categoryIds: ['cat-1'],
    tags: ['tag1', 'tag2'],
    optionGroups: [
      {
        id: 'opt-group-1',
        name: 'Color',
        values: [
          { id: 'val-1', name: 'Red' },
          { id: 'val-2', name: 'Blue' },
        ],
      },
    ],
    variants: [
      {
        id: 'var-001',
        sku: 'SKU-001',
        isDefault: false,
        status: 'active',
        optionCombination: [{ name: 'Color', value: 'Red' }],
        basePrice: 10000,
        membershipPrice: 9000,
        tieredPrices: [
          { minQuantity: 10, price: 8500 },
          { minQuantity: 50, price: 8000 },
        ],
      },
      {
        id: 'var-002',
        sku: 'SKU-002',
        isDefault: false,
        status: 'active',
        optionCombination: [{ name: 'Color', value: 'Blue' }],
        basePrice: 10000,
        membershipPrice: 9000,
      },
    ],
    status: 'active',
    isGiftcard: false,
    discountable: true,
  };

  beforeEach(() => {
    // Mock environment variables
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = 'cusgroup_test_123';
    process.env.SKIP_VARIANTS_WITHOUT_PRICE = 'false';
  });

  describe('transformPimToMedusa', () => {
    it('should transform PIM snapshot to Medusa payload', () => {
      const result = transformPimToMedusa(mockSnapshot);

      expect(result.title).toBe('Test Product');
      expect(result.handle).toBe('master-123');
      expect(result.status).toBe('published');
      expect(result.thumbnail).toBe('http://file-service/files/thumb-001');
      expect(result.images).toEqual([{ url: 'img-001' }, { url: 'img-002' }]);
      expect(result.variants).toHaveLength(2);
    });

    it('keeps option values in the order PIM sent them, not alphabetical', () => {
      const result = transformPimToMedusa(mockSnapshot);

      expect(result.options).toEqual([{ title: 'Color', values: ['Red', 'Blue'] }]);
    });

    it('appends option values missing from the snapshot groups after the ordered ones', () => {
      const snapshot: PimProductSnapshot = {
        ...mockSnapshot,
        variants: [
          ...mockSnapshot.variants,
          {
            id: 'var-003',
            sku: 'SKU-003',
            isDefault: false,
            status: 'active',
            optionCombination: [{ name: 'Color', value: 'Green' }],
            basePrice: 10000,
          },
        ],
      };

      const result = transformPimToMedusa(snapshot);

      expect(result.options).toEqual([{ title: 'Color', values: ['Red', 'Blue', 'Green'] }]);
    });

    it('carries the PIM option order into variant metadata — Medusa itself does not store it', () => {
      const result = transformPimToMedusa(mockSnapshot);

      expect(result.variants?.map((v) => v.metadata?.pimOptionRanks)).toEqual([{ Color: 0 }, { Color: 1 }]);
    });

    it('accepts Core File UUIDs in thumbnail and image url compatibility fields', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        thumbnail: 'thumb-001',
        images: [
          { fileId: 'img-001', url: 'img-001', isPrimary: true, sortOrder: 2 },
          { fileId: 'img-000', url: 'img-000', isPrimary: false, sortOrder: 1 },
        ],
      });

      expect(result.thumbnail).toBe('thumb-001');
      expect(result.images).toEqual([{ url: 'img-001' }, { url: 'img-000' }]);
    });

    it('does not project product detail markdown or legacy HTML into Medusa description', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        description: '# Markdown detail\n\n::product-image{fileId="018f70fb-8a0f-7d44-9f1b-4d6f563a1111" alt="상세"}',
        descriptionHtml: '<img src="https://legacy.example/detail.jpg" />',
      });

      expect(result.description).toBeUndefined();
    });

    it('projects the selected SKU model without changing the thumbnail', () => {
      const result = transformPimToMedusa({ ...mockSnapshot, model3dFileId: 'model-file-id' });

      expect(result.metadata.model3dFileId).toBe('model-file-id');
      expect(result.thumbnail).toBe(mockSnapshot.thumbnail);
    });

    it('maps option value images into metadata.optionValueImages by option title and value name', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        optionGroups: [
          {
            id: 'opt-1',
            name: 'Color',
            values: [
              { id: 'val-1', name: 'Red', imageUrl: 'file-red' },
              { id: 'val-2', name: 'Blue' },
            ],
          },
        ],
      });

      expect(result.metadata.optionValueImages).toEqual({ Color: { Red: 'file-red' } });
    });

    it('sends an empty string when no option value has an image so Medusa removes stale images', () => {
      const result = transformPimToMedusa(mockSnapshot);

      expect(result.metadata).toHaveProperty('optionValueImages', '');
    });

    it('sends an empty model ID so Medusa removes a previously approved model', () => {
      const result = transformPimToMedusa(mockSnapshot);

      expect(result.metadata).toHaveProperty('model3dFileId', '');
    });

    it('does not allow productInfo to resurrect a revoked 3D model', () => {
      const productInfo = { manufacturer: 'Manufacturer', model3dFileId: 'stale-file-id' };
      const result = transformPimToMedusa({
        ...mockSnapshot,
        productInfo,
      });

      expect(result.metadata.model3dFileId).toBe('');
    });

    it('writes addons and isAddonOnly to metadata', () => {
      const addons = [
        { masterId: 'm-b', variantId: 'v-b', label: null, sortOrder: 2 },
        { masterId: 'm-a', variantId: 'v-a', label: '선물 포장', sortOrder: 1 },
      ];
      const result = transformPimToMedusa({ ...mockSnapshot, addons, isAddonOnly: true });

      expect(result.metadata.addons).toEqual([addons[1], addons[0]]);
      expect(result.metadata.isAddonOnly).toBe(true);
    });

    it('defaults to [] and false when absent', () => {
      const result = transformPimToMedusa(mockSnapshot);

      expect(result.metadata.addons).toEqual([]);
      expect(result.metadata.isAddonOnly).toBe(false);
    });

    it('projects purchase constraints into separate Medusa product metadata', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        hideMembershipPriceForNonMembers: false,
        isMembershipOnly: true,
        isVisibleToMembersOnly: true,
        purchaseConstraint: {
          requiresMembership: true,
          lifetimeQuantityLimit: 3,
        },
      });

      expect(result.metadata.pimPurchaseConstraint).toEqual({
        requiresMembership: true,
        lifetimeQuantityLimit: 3,
      });
      expect(result.metadata.hideMembershipPriceForNonMembers).toBe(false);
      expect(result.metadata.isMembershipOnly).toBe(false);
      expect(result.metadata.isVisibleToMembersOnly).toBe(true);
    });

    it('projects hideMembershipPriceForNonMembers as price-visibility metadata without hiding the product', () => {
      // hideMembershipPriceForNonMembers는 "비회원에게 멤버십가 숨김" 표시 정책 값일 뿐,
      // Medusa 상품 노출(status/visibility)에 영향을 주면 안 된다.
      const result = transformPimToMedusa({
        ...mockSnapshot,
        hideMembershipPriceForNonMembers: true,
      });

      expect(result.metadata.hideMembershipPriceForNonMembers).toBe(true);
      expect(result.metadata.isMembershipOnly).toBe(true);
      expect(result.status).toBe('published');
    });

    it('projects members-only visibility as metadata without changing Medusa status', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        isVisibleToMembersOnly: true,
      });

      expect(result.metadata.isVisibleToMembersOnly).toBe(true);
      expect(result.status).toBe('published');
    });

    it('falls back from legacy isMembershipOnly to price-visibility metadata', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        hideMembershipPriceForNonMembers: undefined,
        isMembershipOnly: true,
      });

      expect(result.metadata.hideMembershipPriceForNonMembers).toBe(true);
      expect(result.metadata.isMembershipOnly).toBe(true);
    });

    it('sets null pimPurchaseConstraint when no purchase constraint exists so Medusa updates clear stale metadata', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        purchaseConstraint: undefined,
      });

      expect(result.metadata.pimPurchaseConstraint).toBeNull();
    });

    it('spreads productInfo into metadata — 스토어프론트 «상품정보» 표는 metadata 키를 그대로 행으로 그린다', () => {
      const result = transformPimToMedusa({
        ...mockSnapshot,
        productInfo: {
          productNumber: 'MG-PIG-001',
          weight: '79.1g',
          dimensions: '직경 21.5mm × 길이 100mm',
          origin: '대한민국',
          capacity: '10ml',
          expirationDate: '제조일로부터 30개월',
          manufacturer: '미곤아카데미',
          material: '티타늄 합금',
          usage: '사용 전 충분히 흔들어 주세요',
        },
      });

      expect(result.metadata.productNumber).toBe('MG-PIG-001');
      expect(result.metadata.weight).toBe('79.1g');
      expect(result.metadata.dimensions).toBe('직경 21.5mm × 길이 100mm');
      expect(result.metadata.origin).toBe('대한민국');
      expect(result.metadata.capacity).toBe('10ml');
      expect(result.metadata.expirationDate).toBe('제조일로부터 30개월');
      expect(result.metadata.manufacturer).toBe('미곤아카데미');
      expect(result.metadata.material).toBe('티타늄 합금');
      expect(result.metadata.usage).toBe('사용 전 충분히 흔들어 주세요');
    });

    it('leaves productInfo keys absent from metadata when the snapshot has none', () => {
      // 키를 빈 문자열로라도 만들어 두면 표에 빈 행이 아니라 «값 없음» 이 박힌다.
      const result = transformPimToMedusa({ ...mockSnapshot, productInfo: undefined });

      expect(result.metadata).not.toHaveProperty('manufacturer');
      expect(result.metadata).not.toHaveProperty('capacity');
      expect(result.metadata).not.toHaveProperty('usage');
    });

    it('assigns the default shipping profile to physical products', () => {
      const result = transformPimToMedusa(
        { ...mockSnapshot, fulfillmentKind: 'physical' },
        { shipping_profile_id: 'sp_default' },
      );

      expect(result.shipping_profile_id).toBe('sp_default');
      expect(result.metadata.fulfillmentKind).toBe('physical');
      expect(result.metadata.requiresShipping).toBe(true);
    });

    it('clears shipping profile for digital products', () => {
      const result = transformPimToMedusa(
        { ...mockSnapshot, fulfillmentKind: 'digital' },
        { shipping_profile_id: 'sp_default' },
      );

      expect(result.shipping_profile_id).toBeNull();
      expect(result.metadata.fulfillmentKind).toBe('digital');
      expect(result.metadata.requiresShipping).toBe(false);
    });

    it('carries the shipping group code into metadata', () => {
      const result = transformPimToMedusa({ ...mockSnapshot, shippingGroupCode: 'meal' });

      expect(result.metadata.shippingGroupCode).toBe('meal');
    });

    it('falls back to the default shipping group when the snapshot has none', () => {
      expect(transformPimToMedusa(mockSnapshot).metadata.shippingGroupCode).toBe('default');
      expect(transformPimToMedusa({ ...mockSnapshot, shippingGroupCode: '   ' }).metadata.shippingGroupCode).toBe(
        'default',
      );
    });

    it('should map base variant price and preserve price-list metadata', () => {
      const result = transformPimToMedusa(mockSnapshot);
      const variant = result.variants![0];

      expect(variant.prices).toHaveLength(1);

      expect(variant.prices![0]).toEqual({
        amount: 10000,
        currency_code: 'krw',
      });
      expect(variant.metadata?.membershipPrice).toBe(9000);
      expect(variant.metadata?.tieredPrices).toEqual([
        { minQuantity: 10, price: 8500 },
        { minQuantity: 50, price: 8000 },
      ]);
    });

    it('carries member tier prices and the discount period so the storefront needs no extra request', () => {
      const period = { startsAt: '2026-11-09T15:00:00.000Z', endsAt: null };
      const result = transformPimToMedusa({
        ...mockSnapshot,
        quantityDiscount: period,
        variants: [{ ...mockSnapshot.variants[0], membershipTieredPrices: [{ minQuantity: 10, price: 7600 }] }],
      });

      expect(result.variants![0].metadata?.membershipTieredPrices).toEqual([{ minQuantity: 10, price: 7600 }]);
      expect(result.metadata.quantityDiscount).toEqual(period);
    });

    it('writes empty member tiers and a null period so a removed table clears stale metadata', () => {
      const result = transformPimToMedusa(mockSnapshot);

      expect(result.variants![0].metadata?.membershipTieredPrices).toEqual([]);
      expect(result.metadata.quantityDiscount).toBeNull();
    });

    it('should not add membership price to the product payload if MEMBERSHIP_GROUP_ID is not set', () => {
      delete process.env.MEDUSA_MEMBERSHIP_GROUP_ID;

      const result = transformPimToMedusa(mockSnapshot);
      const variant = result.variants![0];

      expect(variant.prices).toHaveLength(1);
      expect(variant.prices!.every((p) => !p.rules?.customer_group_id)).toBe(true);
    });

    it('should handle variants without tier prices', () => {
      const result = transformPimToMedusa(mockSnapshot);
      const variant = result.variants![1]; // SKU-002 has no tier prices

      expect(variant.prices).toHaveLength(1);
      expect(variant.metadata?.tieredPrices).toBeUndefined();
    });

    it('should skip variants without basePrice when SKIP_VARIANTS_WITHOUT_PRICE is true', () => {
      process.env.SKIP_VARIANTS_WITHOUT_PRICE = 'true';

      const snapshotWithInvalidVariant: PimProductSnapshot = {
        ...mockSnapshot,
        variants: [
          ...mockSnapshot.variants,
          {
            id: 'var-003',
            sku: 'SKU-003',
            isDefault: false,
            status: 'active',
            // No basePrice!
          },
        ],
      };

      const result = transformPimToMedusa(snapshotWithInvalidVariant);

      // Should only have 2 variants (var-003 skipped)
      expect(result.variants).toHaveLength(2);
    });
  });

  describe('validatePimSnapshot', () => {
    it('should pass validation for valid snapshot', () => {
      expect(() => validatePimSnapshot(mockSnapshot)).not.toThrow();
    });

    it('should throw error if masterId is missing', () => {
      const invalid = { ...mockSnapshot, masterId: '' };
      expect(() => validatePimSnapshot(invalid)).toThrow('missing masterId');
    });

    it('should throw error if no variants exist', () => {
      const invalid = { ...mockSnapshot, variants: [] };
      expect(() => validatePimSnapshot(invalid)).toThrow('at least one variant');
    });

    it('should throw error if all variants have no price and SKIP_VARIANTS_WITHOUT_PRICE is true', () => {
      process.env.SKIP_VARIANTS_WITHOUT_PRICE = 'true';

      const invalid: PimProductSnapshot = {
        ...mockSnapshot,
        variants: [
          {
            id: 'var-001',
            sku: 'SKU-001',
            isDefault: false,
            status: 'active',
            // No basePrice
          },
        ],
      };

      expect(() => validatePimSnapshot(invalid)).toThrow('no variants with valid prices');
    });
  });
});
