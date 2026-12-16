import { BadRequestException } from '@nestjs/common';
import { PRODUCT_STREAM } from '@packages/event-contracts/streams/product.stream';
import { ProjectionSnapshotAssembler } from './projection-snapshot.assembler';

type CategoryFixture = {
  id: string;
  name: string;
  slug: string;
  path: string;
  parentId: string | null;
  isActive: boolean;
  visibility: boolean;
  showOnMainCategory: boolean;
  thumbnailFileId: string | null;
  isPrimary: boolean;
};

type VariantFixture = {
  id: string;
  variantName?: string | null;
  variantCode?: string | null;
  isDefault?: boolean;
  status?: string;
  optionValueIds?: string[];
};

type AssemblerFixtures = {
  version?: Record<string, unknown>;
  model3dFileId?: string;
  categories?: CategoryFixture[];
  variants?: VariantFixture[];
  images?: Array<Record<string, unknown>>;
  tags?: Array<Record<string, unknown>>;
  purchaseConstraint?: Record<string, unknown> | null;
  prices?: Array<Record<string, unknown>>;
  quantityDiscount?: Record<string, unknown> | null;
  optionGroups?: Array<
    Record<string, unknown> & { id: string; values: Array<Record<string, unknown> & { id: string }> }
  >;
  variantOptionValuesByVariant?: Record<string, Array<Record<string, unknown>>>;
};

// overrides 가 id 를 필수로 요구하므로(...overrides 가 뒤에 있어 어차피 덮어쓴다)
// 여기서 id 를 따로 적으면 중복이다.
const category = (overrides: Partial<CategoryFixture> & Pick<CategoryFixture, 'id'>): CategoryFixture => ({
  name: 'Lip',
  slug: 'lip',
  path: '/makeup/lip',
  parentId: 'cat-makeup',
  isActive: true,
  visibility: true,
  showOnMainCategory: false,
  thumbnailFileId: null,
  isPrimary: false,
  ...overrides,
});

function makeAssembler(fixtures: AssemblerFixtures = {}) {
  const version = {
    id: 'version-1',
    masterId: 'master-1',
    version: 3,
    status: 'active',
    name: 'Lip Tint',
    description: null,
    descriptionHtml: null,
    seoTitle: null,
    seoDescription: null,
    seoKeywords: null,
    brand: null,
    productType: 'regular_sale',
    fulfillmentKind: 'physical',
    isWholesaleOnly: false,
    hideMembershipPriceForNonMembers: false,
    isMembershipOnly: false,
    isVisibleToMembersOnly: false,
    ...fixtures.version,
  };
  const categories = fixtures.categories ?? [
    category({
      id: 'cat-lip',
      name: 'Lip',
      slug: 'lip',
      path: '/makeup/lip',
      isPrimary: true,
      showOnMainCategory: true,
      thumbnailFileId: 'file-category',
    }),
  ];
  const variants = fixtures.variants ?? [
    {
      id: 'variant-1',
      variantName: 'Default',
      variantCode: null,
      isDefault: true,
      status: 'active',
      optionValueIds: [],
    },
  ];
  const images = fixtures.images ?? [];
  const tags = fixtures.tags ?? [];
  const purchaseConstraint = fixtures.purchaseConstraint ?? null;
  const prices =
    fixtures.prices ??
    variants
      .filter((variant) => variant.status === 'active')
      .map((variant) => ({
        variantId: variant.id,
        basePrice: 10000,
        membershipPrice: 9000,
        tieredPrices: [],
      }));
  const optionGroups = fixtures.optionGroups ?? [];
  const variantOptionValuesByVariant = fixtures.variantOptionValuesByVariant ?? {};

  const versionReadLoader = {
    getVersionById: jest.fn().mockResolvedValue(version),
    getCategories: jest.fn().mockResolvedValue(categories),
    getVariants: jest.fn().mockResolvedValue(variants),
    getImages: jest.fn().mockResolvedValue(images),
    getPurchaseConstraint: jest.fn().mockResolvedValue(purchaseConstraint),
  };
  const optionReadLoader = {
    getOptionGroups: jest.fn().mockResolvedValue(optionGroups),
    getVariantOptionValues: jest.fn((_tx, variantId: string) =>
      Promise.resolve(variantOptionValuesByVariant[variantId] ?? []),
    ),
  };
  const tagReadLoader = { getTags: jest.fn().mockResolvedValue(tags) };
  const priceCacheService = { getCachedPriceSetsByVersion: jest.fn().mockResolvedValue(prices) };
  const model3dLoader = { getFileId: jest.fn().mockResolvedValue(fixtures.model3dFileId) };
  const quantityDiscountReader = { findForVersion: jest.fn().mockResolvedValue(fixtures.quantityDiscount ?? null) };

  return {
    assembler: new ProjectionSnapshotAssembler(
      versionReadLoader as any,
      optionReadLoader as any,
      tagReadLoader as any,
      priceCacheService as any,
      model3dLoader as any,
      quantityDiscountReader as any,
    ),
    optionReadLoader,
  };
}

describe('ProjectionSnapshotAssembler', () => {
  it('snapshot carries version addons sorted by sortOrder and isAddonOnly', async () => {
    const { assembler } = makeAssembler({
      version: {
        isAddonOnly: true,
        addons: [
          { masterId: 'm-b', variantId: 'v-b', label: null, sortOrder: 2 },
          { masterId: 'm-a', variantId: 'v-a', label: '선물 포장', sortOrder: 1 },
        ],
      },
    });

    const { snapshot } = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

    expect(snapshot.isAddonOnly).toBe(true);
    expect(snapshot.addons?.map((addon) => addon.variantId)).toEqual(['v-a', 'v-b']);
    expect(
      PRODUCT_STREAM.events.ProductMasterActiveVersionChanged.schema!.parse({
        masterId: 'master-1',
        versionId: 'version-1',
        previousActiveVersionId: null,
        name: snapshot.name,
        changeReason: 'published',
        changedAt: new Date().toISOString(),
        snapshot,
      }).snapshot?.addons,
    ).toHaveLength(2);
  });

  it('includes representative GLB without changing the existing thumbnail', async () => {
    const { assembler } = makeAssembler({
      model3dFileId: 'file-glb',
      images: [{ fileId: 'file-photo', isPrimary: true, sortOrder: 0 }],
    });

    const { snapshot } = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

    expect(snapshot.model3dFileId).toBe('file-glb');
    expect(snapshot.thumbnail).toBe('file-photo');
    expect(
      PRODUCT_STREAM.events.ProductMasterActiveVersionChanged.schema!.parse({
        masterId: 'master-1',
        versionId: 'version-1',
        previousActiveVersionId: null,
        name: snapshot.name,
        changeReason: 'published',
        changedAt: new Date().toISOString(),
        snapshot,
      }).snapshot?.model3dFileId,
    ).toBe('file-glb');
  });

  describe('quantity discount', () => {
    const parseSnapshot = (snapshot: unknown) =>
      PRODUCT_STREAM.events.ProductMasterActiveVersionChanged.schema!.parse({
        masterId: 'master-1',
        versionId: 'version-1',
        previousActiveVersionId: null,
        name: 'Lip Tint',
        changeReason: 'published',
        changedAt: new Date().toISOString(),
        snapshot,
      }).snapshot;

    const pricesWithTiers = [
      {
        variantId: 'variant-1',
        basePrice: 10000,
        membershipPrice: 8000,
        tieredPrices: [{ minQuantity: 3, price: 9500 }],
        membershipTieredPrices: [{ minQuantity: 3, price: 7200 }],
      },
    ];
    const table = (extra: Record<string, unknown> = {}) => ({
      id: 'qd1',
      enabled: true,
      startsOn: null,
      endsOn: null,
      tiers: [{ minQuantity: 3, regularRateBp: 500, membershipRateBp: 1000 }],
      ...extra,
    });

    it('carries member tier prices and survives the event schema', async () => {
      const { assembler } = makeAssembler({ prices: pricesWithTiers, quantityDiscount: table() });

      const { snapshot } = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);
      const parsed = parseSnapshot(snapshot);

      expect(parsed?.variants[0].membershipTieredPrices).toEqual([{ minQuantity: 3, price: 7200 }]);
      expect(parsed?.quantityDiscount).toEqual({ startsAt: null, endsAt: null });
    });

    it('turns KST dates into the start of the first day and the end of the last day', async () => {
      const { assembler } = makeAssembler({
        prices: pricesWithTiers,
        quantityDiscount: table({ startsOn: '2026-11-10', endsOn: '2026-11-12' }),
      });

      const { snapshot } = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

      expect(snapshot.quantityDiscount).toEqual({
        startsAt: '2026-11-09T15:00:00.000Z',
        endsAt: '2026-11-12T14:59:59.999Z',
      });
    });

    it('sends no period when the version has no table or the table is off', async () => {
      for (const quantityDiscount of [null, table({ enabled: false })]) {
        const { assembler } = makeAssembler({ quantityDiscount });
        const { snapshot } = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

        expect(snapshot.quantityDiscount).toBeNull();
        expect(snapshot.variants[0].membershipTieredPrices).toEqual([]);
      }
    });
  });

  it('fails when the version is not DB-visible active', async () => {
    const { assembler } = makeAssembler({ version: { status: 'draft' } });

    await expect(assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('fails when an active version has no active variants', async () => {
    const { assembler } = makeAssembler({
      variants: [{ id: 'variant-1', status: 'inactive', optionValueIds: [] }],
    });

    await expect(assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any)).rejects.toThrow(
      'requires at least one active variant',
    );
  });

  it('fails when an active variant has no calculated price cache row', async () => {
    const { assembler } = makeAssembler({ prices: [] });

    await expect(assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any)).rejects.toThrow(
      'Missing calculated price cache',
    );
  });

  it('fails when active variant option display rows are missing for ko-KR', async () => {
    const { assembler } = makeAssembler({
      variants: [{ id: 'variant-1', status: 'active', isDefault: false, optionValueIds: ['value-red'] }],
      variantOptionValuesByVariant: { 'variant-1': [] },
    });

    await expect(assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any)).rejects.toThrow(
      'Missing option display',
    );
  });

  it('assembles active variants only and keeps thumbnail/images as File UUID values', async () => {
    const { assembler } = makeAssembler({
      categories: [
        category({
          id: 'cat-lip',
          isPrimary: true,
          isActive: true,
          visibility: true,
          showOnMainCategory: true,
          thumbnailFileId: 'file-category',
        }),
      ],
      variants: [
        { id: 'variant-active', status: 'active', variantName: 'Red', isDefault: true, optionValueIds: [] },
        { id: 'variant-inactive', status: 'inactive', variantName: 'Blue', isDefault: false, optionValueIds: [] },
      ],
      images: [
        { id: 'image-1', fileId: 'file-primary', isPrimary: true, sortOrder: 1 },
        { id: 'image-2', fileId: 'file-secondary', isPrimary: false, sortOrder: 2 },
      ],
    });

    const assembly = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

    expect(assembly.categoryIds).toEqual(['cat-lip']);
    expect(assembly.primaryCategoryId).toBe('cat-lip');
    expect(assembly.snapshot.status).toBe('active');
    expect(assembly.snapshot.thumbnail).toBe('file-primary');
    expect(assembly.snapshot.images).toEqual([
      { fileId: 'file-primary', url: 'file-primary', isPrimary: true, sortOrder: 1 },
      { fileId: 'file-secondary', url: 'file-secondary', isPrimary: false, sortOrder: 2 },
    ]);
    expect(assembly.snapshot.categories).toEqual([
      {
        id: 'cat-lip',
        name: 'Lip',
        slug: 'lip',
        path: '/makeup/lip',
        parentId: 'cat-makeup',
        isActive: true,
        visibility: true,
        showOnMainCategory: true,
        thumbnail: 'file-category',
      },
    ]);
    expect(assembly.snapshot.variants.map((variant) => variant.id)).toEqual(['variant-active']);
    expect(assembly.snapshot.variants[0]).toEqual(
      expect.objectContaining({
        status: 'active',
        basePrice: 10000,
        membershipPrice: 9000,
        tieredPrices: [],
      }),
    );
  });

  it('keeps optionless products optionless', async () => {
    const { assembler, optionReadLoader } = makeAssembler({
      variants: [
        { id: 'variant-default', status: 'active', variantName: 'Default', isDefault: true, optionValueIds: [] },
      ],
      optionGroups: [
        {
          id: 'group-unused',
          displayName: 'Unused',
          values: [{ id: 'value-unused', displayName: 'Unused' }],
        },
      ],
    });

    const assembly = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

    expect(assembly.snapshot.optionGroups).toEqual([]);
    expect(assembly.snapshot.variants[0].optionCombination).toEqual([]);
    expect(optionReadLoader.getVariantOptionValues).not.toHaveBeenCalled();
  });

  it('emits only option groups and values used by active variants', async () => {
    const { assembler } = makeAssembler({
      variants: [
        { id: 'variant-red', status: 'active', variantName: 'Red', isDefault: false, optionValueIds: ['value-red'] },
        {
          id: 'variant-blue-inactive',
          status: 'inactive',
          variantName: 'Blue',
          isDefault: false,
          optionValueIds: ['value-blue'],
        },
      ],
      optionGroups: [
        {
          id: 'group-color',
          displayName: 'Color',
          values: [
            { id: 'value-red', displayName: 'Red' },
            { id: 'value-blue', displayName: 'Blue' },
            { id: 'value-green', displayName: 'Green' },
          ],
        },
        {
          id: 'group-size',
          displayName: 'Size',
          values: [{ id: 'value-large', displayName: 'Large' }],
        },
      ],
      variantOptionValuesByVariant: {
        'variant-red': [
          {
            id: 'value-red',
            optionGroupId: 'group-color',
            optionGroupName: 'Color',
            displayName: 'Red',
          },
        ],
      },
    });

    const assembly = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

    expect(assembly.snapshot.optionGroups).toEqual([
      {
        id: 'group-color',
        name: 'Color',
        values: [{ id: 'value-red', name: 'Red' }],
      },
    ]);
    expect(assembly.snapshot.variants).toEqual([
      expect.objectContaining({
        id: 'variant-red',
        optionCombination: [{ name: 'Color', value: 'Red' }],
      }),
    ]);
  });

  it('carries option value image file ids only when set', async () => {
    const { assembler } = makeAssembler({
      variants: [
        { id: 'variant-red', status: 'active', variantName: 'Red', isDefault: false, optionValueIds: ['value-red'] },
        { id: 'variant-blue', status: 'active', variantName: 'Blue', isDefault: false, optionValueIds: ['value-blue'] },
      ],
      optionGroups: [
        {
          id: 'group-color',
          displayName: 'Color',
          values: [
            { id: 'value-red', displayName: 'Red', imageUrl: 'file-red' },
            { id: 'value-blue', displayName: 'Blue', imageUrl: null },
          ],
        },
      ],
      variantOptionValuesByVariant: {
        'variant-red': [
          { id: 'value-red', optionGroupId: 'group-color', optionGroupName: 'Color', displayName: 'Red' },
        ],
        'variant-blue': [
          { id: 'value-blue', optionGroupId: 'group-color', optionGroupName: 'Color', displayName: 'Blue' },
        ],
      },
    });

    const assembly = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

    expect(assembly.snapshot.optionGroups?.[0].values).toEqual([
      { id: 'value-red', name: 'Red', imageUrl: 'file-red' },
      { id: 'value-blue', name: 'Blue' },
    ]);
  });

  it('fails when more than one category is marked primary', async () => {
    const { assembler } = makeAssembler({
      categories: [category({ id: 'cat-1', isPrimary: true }), category({ id: 'cat-2', isPrimary: true })],
    });

    await expect(assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any)).rejects.toThrow(
      'Multiple primary categories',
    );
  });

  /**
   * 이 조립 결과는 `ProductMasterActiveVersionChanged` 의 payload 로 들어가고, ADR-0029 §5 이후
   * **적재 시점에 zod 파싱을 탄다.** 그 전까지 이 스키마는 런타임에서 한 번도 실행된 적이 없었다 —
   * 이 이벤트의 발행자는 아웃박스뿐이었고 아웃박스에는 검증이 없었기 때문이다.
   *
   * 그래서 두 가지를 함께 본다:
   * - **통과하는가** — 통과하지 못하면 상품 게시 트랜잭션이 통째로 실패한다.
   * - **손실이 없는가** — zod object 는 미선언 키를 조용히 떼어내므로, 통과만 봐서는
   *   소비자가 쓰던 필드가 사라진 것을 알 수 없다. 이 워크스트림이 없애려는 무증상 실패다.
   */
  it('조립 결과는 ProductMasterActiveVersionChanged 계약을 손실 없이 통과한다', async () => {
    const { assembler } = makeAssembler({
      categories: [category({ id: 'cat-lip', isPrimary: true, thumbnailFileId: 'file-category' })],
      variants: [{ id: 'variant-active', status: 'active', variantName: 'Red', isDefault: true, optionValueIds: [] }],
      images: [{ id: 'image-1', fileId: 'file-primary', isPrimary: true, sortOrder: 1 }],
    });

    const assembly = await assembler.assembleActiveVersionSnapshot('master-1', 'version-1', {} as any);

    // product-versions.service.ts `_emitActiveVersionChangedEvent` 가 만드는 payload 그대로
    const payload = {
      masterId: 'master-1',
      versionId: 'version-1',
      name: assembly.snapshot.name,
      previousActiveVersionId: null,
      categoryIds: assembly.categoryIds,
      primaryCategoryId: assembly.primaryCategoryId,
      changeReason: 'published' as const,
      changedAt: new Date('2026-08-09T00:00:00.000Z').toISOString(),
      snapshot: assembly.snapshot,
    };

    const parsed = PRODUCT_STREAM.events.ProductMasterActiveVersionChanged.schema!.parse(payload);

    expect(parsed).toEqual(payload);
  });
});
