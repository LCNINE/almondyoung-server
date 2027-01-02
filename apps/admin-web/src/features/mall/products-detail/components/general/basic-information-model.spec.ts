import {
  addSeoKeywords,
  canEditBasicInformation,
  toProductInfoDto,
  flattenCategoryTree,
  formatSelectedCategories,
  toBasicInformationFormValues,
  toBasicInformationUpdateDto,
  type ProductInfoValues,
} from './basic-information-model';

describe('basic information editing model', () => {
  const detail = {
    source: 'version' as const,
    versionId: 'ver-draft',
    status: 'draft' as const,
    name: 'Draft Product',
    brand: 'Almond',
    seoTitle: 'SEO title',
    seoDescription: 'SEO description',
    seoKeywords: ['almond', 'young'],
    isWholesaleOnly: true,
    isOverseas: true,
    isAddonOnly: false,
    hideMembershipPriceForNonMembers: null,
    isVisibleToMembersOnly: false,
    isMembershipOnly: null,
    fulfillmentKind: null,
    shippingGroupCode: null,
    productInfo: null,
    categories: [
      {
        id: 'cat-primary',
        name: 'Cream',
        slug: 'cream',
        path: 'cat-root/cat-primary',
        parentId: 'cat-parent',
        isActive: true,
        isPrimary: true,
      },
      {
        id: 'cat-secondary',
        name: 'Serum',
        slug: 'serum',
        path: 'cat-root/cat-secondary',
        parentId: 'cat-parent',
        isActive: true,
        isPrimary: false,
      },
    ],
  };

  it('allows editing only for draft version detail views', () => {
    expect(
      canEditBasicInformation({
        ...detail,
      })
    ).toBe(true);

    expect(
      canEditBasicInformation({
        ...detail,
        source: 'master',
        versionId: null,
        status: 'active',
      })
    ).toBe(false);

    expect(
      canEditBasicInformation({
        ...detail,
        source: 'version',
        versionId: 'ver-active',
        status: 'active',
      })
    ).toBe(false);

    expect(
      canEditBasicInformation({
        ...detail,
        source: 'version',
        versionId: 'ver-inactive',
        status: 'inactive',
      })
    ).toBe(false);
  });

  it('normalizes draft detail values for the edit form', () => {
    expect(toBasicInformationFormValues(detail)).toEqual({
      name: 'Draft Product',
      brand: 'Almond',
      supplierId: null,
      supplyPriceText: '',
      marketPriceText: '',
      seoTitle: 'SEO title',
      seoDescription: 'SEO description',
      seoKeywordsText: 'almond, young',
      isWholesaleOnly: true,
      isOverseas: true,
      isAddonOnly: false,
      hideMembershipPriceForNonMembers: false,
      isVisibleToMembersOnly: false,
      fulfillmentKind: 'physical',
      shippingGroupCode: '',
      productInfo: {},
      categoryIds: ['cat-primary', 'cat-secondary'],
      primaryCategoryId: 'cat-primary',
    });
  });

  it('builds a trimmed version update payload with SEO and category fields', () => {
    expect(
      toBasicInformationUpdateDto({
        name: '  Edited Product  ',
        brand: '  Almond Young  ',
        supplyPriceText: '',
        marketPriceText: '',
        seoTitle: '  Custom SEO title  ',
        seoDescription: '  Custom SEO description  ',
        seoKeywordsText: ' glow, skincare\n glow, serum ',
        isWholesaleOnly: true,
        isOverseas: true,
        isAddonOnly: false,
        hideMembershipPriceForNonMembers: false,
        isVisibleToMembersOnly: true,
        fulfillmentKind: 'physical',
        shippingGroupCode: ' meal ',
        productInfo: {},
        categoryIds: ['cat-secondary', 'cat-primary'],
        primaryCategoryId: 'cat-primary',
      })
    ).toEqual({
      name: 'Edited Product',
      brand: 'Almond Young',
      supplierId: null,
      supplyPrice: null,
      marketPrice: null,
      seoTitle: 'Custom SEO title',
      seoDescription: 'Custom SEO description',
      seoKeywords: ['glow', 'skincare', 'serum'],
      isWholesaleOnly: true,
      isOverseas: true,
      isAddonOnly: false,
      hideMembershipPriceForNonMembers: false,
      isMembershipOnly: false,
      isVisibleToMembersOnly: true,
      fulfillmentKind: 'physical',
      shippingGroupCode: 'meal',
      productInfo: null,
      categoryIds: ['cat-secondary', 'cat-primary'],
      primaryCategoryId: 'cat-primary',
    });

    expect(
      toBasicInformationUpdateDto({
        name: 'Edited Product',
        brand: '   ',
        supplyPriceText: '  12,000 ',
        marketPriceText: '   ',
        seoTitle: '   ',
        seoDescription: '   ',
        seoKeywordsText: ' ,  ',
        isWholesaleOnly: false,
        isOverseas: false,
        isAddonOnly: false,
        hideMembershipPriceForNonMembers: true,
        isVisibleToMembersOnly: false,
        fulfillmentKind: 'digital',
        shippingGroupCode: '   ',
        productInfo: {},
        categoryIds: [],
        primaryCategoryId: 'cat-not-selected',
      })
    ).toMatchObject({
      brand: null,
      supplyPrice: 12000,
      marketPrice: null,
      seoTitle: null,
      seoDescription: null,
      seoKeywords: [],
      isWholesaleOnly: false,
      isOverseas: false,
      isAddonOnly: false,
      hideMembershipPriceForNonMembers: true,
      isMembershipOnly: true,
      isVisibleToMembersOnly: false,
      fulfillmentKind: 'digital',
      shippingGroupCode: null,
      categoryIds: [],
      primaryCategoryId: null,
    });
  });

  describe('toProductInfoDto', () => {
    it('keeps only the filled rows, trimmed', () => {
      expect(
        toProductInfoDto({
          capacity: '  50ml  ',
          manufacturer: '',
          origin: '  대한민국  ',
        })
      ).toEqual({ capacity: '50ml', origin: '대한민국' });
    });

    it('저장돼 있던 상품정보는 한 칸도 빠지지 않는다', () => {
      const stored: Required<ProductInfoValues> = {
        productNumber: 'MG-1',
        weight: '79.1g',
        dimensions: '21.5mm',
        origin: '대한민국',
        capacity: '50ml',
        composition: '1EA',
        expirationDate: '30개월',
        manufacturer: '제조사',
        material: '티타늄',
        usage: '① 바른다\n② 말린다',
      };

      expect(toProductInfoDto({ ...stored, capacity: '100ml' })).toEqual({
        ...stored,
        capacity: '100ml',
      });
    });

    it('returns null when nothing is filled — 이름만 고치고 저장해도 «변경됨» 으로 잡히지 않게', () => {
      // 버전 비교가 JSON.stringify 라 `null` 과 `{}` 는 다르다. 여기서 {} 를 돌려주면
      // productInfo 를 건드리지 않은 저장마다 diff 에 노이즈가 쌓인다.
      expect(toProductInfoDto({})).toBeNull();
      expect(toProductInfoDto({ capacity: '   ', usage: '' })).toBeNull();
    });

    it('returns null when every row is cleared — 그래야 실제로 지워진다', () => {
      // undefined 를 돌려주면 요청 바디에서 키가 빠져 옛 값이 그대로 남는다(= 못 지운다).
      expect(toProductInfoDto({ capacity: '', manufacturer: '' })).toBeNull();
    });
  });

  it('formats selected category names for display without exposing raw path ids', () => {
    expect(formatSelectedCategories(detail.categories)).toBe('Cream, Serum');
    expect(formatSelectedCategories([])).toBe('-');
  });

  it('flattens a nested category tree with searchable path labels', () => {
    expect(
      flattenCategoryTree([
        {
          id: 'cat-root',
          name: 'Beauty',
          slug: 'beauty',
          parentId: null,
          isActive: true,
          children: [
            {
              id: 'cat-child',
              name: 'Skin Care',
              slug: 'skin-care',
              parentId: 'cat-root',
              isActive: true,
              children: [
                {
                  id: 'cat-leaf',
                  name: 'Cream',
                  slug: 'cream',
                  parentId: 'cat-child',
                  isActive: false,
                },
              ],
            },
          ],
        },
      ])
    ).toEqual([
      {
        id: 'cat-root',
        name: 'Beauty',
        slug: 'beauty',
        pathLabel: 'Beauty',
        pathSegments: ['Beauty'],
        depth: 0,
        parentId: null,
        isActive: true,
      },
      {
        id: 'cat-child',
        name: 'Skin Care',
        slug: 'skin-care',
        pathLabel: 'Beauty / Skin Care',
        pathSegments: ['Beauty', 'Skin Care'],
        depth: 1,
        parentId: 'cat-root',
        isActive: true,
      },
      {
        id: 'cat-leaf',
        name: 'Cream',
        slug: 'cream',
        pathLabel: 'Beauty / Skin Care / Cream',
        pathSegments: ['Beauty', 'Skin Care', 'Cream'],
        depth: 2,
        parentId: 'cat-child',
        isActive: false,
      },
    ]);
  });
});

describe('검색 키워드에 말 더하기', () => {
  it('이미 있는 말은 대소문자가 달라도 다시 넣지 않는다', () => {
    expect(
      addSeoKeywords('펌, PMU\n브러쉬', ['pmu', ' 속눈썹 ', '브러쉬', '속눈썹'])
    ).toBe('펌, PMU, 브러쉬, 속눈썹');
  });

  it('새 말이 없으면 쓰던 글을 그대로 둔다', () => {
    expect(addSeoKeywords('펌,\n', ['펌', ' '])).toBe('펌,\n');
  });

  it('비어 있던 칸에도 넣는다', () => {
    expect(addSeoKeywords('', ['펌', '속눈썹'])).toBe('펌, 속눈썹');
  });
});
