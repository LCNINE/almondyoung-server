import type { MasterVersionDetailDto } from '@/lib/services/products/products-detail.types';
import type { StockPolicyDto } from '@/lib/types/dto/matching';
import type { LoadedEditor } from './save-plan';

const POLICY: StockPolicyDto = {
  preStockSellable: false,
  alwaysSellableZeroStock: false,
  availabilityOverride: null,
  comingSoonDate: null,
  restockDate: null,
  restockApproximate: false,
  discontinuing: false,
};

const VARIANT = {
  variantName: null,
  imageId: null,
  displayOrder: null,
  status: 'active',
  isDefault: false,
  createdAt: '',
  updatedAt: '',
};

export function versionFixture(
  overrides: Partial<MasterVersionDetailDto> = {}
): MasterVersionDetailDto {
  return {
    id: 'ver-1',
    masterId: 'm-1',
    version: 1,
    status: 'draft',
    name: '젤 네일',
    description: '설명',
    descriptionHtml: null,
    brand: '브랜드',
    seoTitle: null,
    seoDescription: null,
    seoKeywords: null,
    isWholesaleOnly: null,
    isMembershipOnly: null,
    parentVersionId: null,
    draftOwnerId: null,
    createdAt: '',
    updatedAt: '',
    categories: [
      {
        id: 'cat-1',
        name: '젤',
        slug: 'gel',
        path: 'gel',
        parentId: null,
        isActive: true,
        isPrimary: true,
      },
    ],
    images: ['p1', 'p2', 'p3'].map((fileId, index) => ({
      id: `image-${fileId}`,
      fileId,
      isPrimary: index === 0,
      sortOrder: index,
    })),
    optionGroups: [
      {
        id: 'g-1',
        displayName: '색상',
        sortOrder: 1,
        values: ['v-1', 'v-2'].map((id, index) => ({
          id,
          optionGroupId: 'g-1',
          displayName: `값${index + 1}`,
          sortOrder: index + 1,
        })),
      },
    ],
    variants: ['1', '2'].map((suffix) => ({
      ...VARIANT,
      id: `var-${suffix}`,
      optionValues: [{ id: `v-${suffix}`, optionGroupId: 'g-1' }],
    })),
    ...overrides,
  };
}

export function loadedFixture(
  overrides: Partial<LoadedEditor> = {}
): LoadedEditor {
  const version = overrides.version ?? versionFixture();

  return {
    version,
    rules: {
      basePriceRules: version.variants.map((variant, index) => ({
        id: `rule-${variant.id}`,
        layer: 'base_price' as const,
        scopeType: 'variants' as const,
        scopeTargetIds: [variant.id],
        operationType: 'override' as const,
        operationValue: 1000 * (index + 1),
        order: index + 1,
        createdAt: '',
        updatedAt: '',
      })),
      membershipPriceRules: [],
    },
    matchings: version.variants.map((variant) => ({
      variantId: variant.id,
      exists: true,
      matching: {
        variantId: variant.id,
        status: 'matched' as const,
        stockPolicy: POLICY,
        isGift: false,
        links: [{ skuId: `sku-${variant.id}`, skuName: '재고', quantity: 2 }],
        createdAt: '',
        updatedAt: '',
      },
      stockPolicy: POLICY,
      projection: null,
    })),
    ...overrides,
  };
}
