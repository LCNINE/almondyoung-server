import type { ProductAddonRecommendation } from '@/lib/types/dto/products';
import {
  addonEditState,
  ADDON_RECOMMENDATION_HEADING,
  addonKindLabel,
  resolveAddonVersionId,
  toRecommendedPicks,
} from './addons-model';

const base = {
  canEdit: true,
  initialized: true,
  loadFailed: false,
  pending: false,
  saving: false,
  dirty: true,
};

describe('addonEditState', () => {
  it('allows everything once loaded and idle', () => {
    expect(addonEditState(base)).toEqual({
      canAdd: true,
      canSave: true,
      canReorder: true,
    });
  });

  it('blocks add, save and reorder before the first load finishes', () => {
    expect(addonEditState({ ...base, initialized: false })).toEqual({
      canAdd: false,
      canSave: false,
      canReorder: false,
    });
  });

  it('blocks everything while the current version query is pending', () => {
    const state = addonEditState({ ...base, pending: true });

    expect(state.canAdd || state.canSave || state.canReorder).toBe(false);
  });

  it('blocks everything when the load failed', () => {
    const state = addonEditState({ ...base, loadFailed: true });

    expect(state.canAdd || state.canSave || state.canReorder).toBe(false);
  });

  it('blocks add, save and reorder while saving', () => {
    expect(addonEditState({ ...base, saving: true })).toEqual({
      canAdd: false,
      canSave: false,
      canReorder: false,
    });
  });

  it('disables save when nothing changed', () => {
    expect(addonEditState({ ...base, dirty: false }).canSave).toBe(false);
  });

  it('blocks everything on a non-draft version', () => {
    const state = addonEditState({ ...base, canEdit: false });

    expect(state.canAdd || state.canSave || state.canReorder).toBe(false);
  });
});

describe('resolveAddonVersionId', () => {
  it('keeps the version from the url', () => {
    expect(resolveAddonVersionId('v-draft', 'v-active')).toBe('v-draft');
  });

  it('falls back to the active version when opened without one', () => {
    expect(resolveAddonVersionId(null, 'v-active')).toBe('v-active');
  });

  it('resolves nothing while the active version is unknown', () => {
    expect(resolveAddonVersionId(null, undefined)).toBeNull();
    expect(resolveAddonVersionId(null, null)).toBeNull();
  });
});

const recommendation = (
  overrides: Partial<ProductAddonRecommendation>
): ProductAddonRecommendation => ({
  masterId: 'm1',
  variantId: 'v1',
  productName: '추천 상품',
  optionText: '빨강',
  price: 1000,
  thumbnail: 'file-1',
  isAddonOnly: false,
  reason: 'co_ordered',
  coOrderCount: 4,
  ...overrides,
});

describe('ADDON_RECOMMENDATION_HEADING', () => {
  it('상품명 없이 정해진 안내 문구를 쓴다', () => {
    expect(ADDON_RECOMMENDATION_HEADING).toBe(
      '추천 · 이 상품과 함께 주문된 적이 많은 순서입니다. 검색하면 전체 상품에서 찾습니다.'
    );
  });
});

describe('toRecommendedPicks', () => {
  it('함께 주문 건수와 같은 카테고리를 이유로 적고 순서를 지킨다', () => {
    expect(
      toRecommendedPicks([
        recommendation({}),
        recommendation({
          masterId: 'm2',
          variantId: 'v2',
          productName: '같은 분류 상품',
          optionText: '',
          price: null,
          thumbnail: null,
          reason: 'same_category',
          coOrderCount: null,
        }),
      ])
    ).toEqual([
      {
        masterId: 'm1',
        variantId: 'v1',
        name: '추천 상품',
        optionText: '빨강',
        price: 1000,
        thumbnail: 'file-1',
        reason: '함께 주문 4건',
      },
      {
        masterId: 'm2',
        variantId: 'v2',
        name: '같은 분류 상품',
        optionText: '',
        price: null,
        thumbnail: null,
        reason: '같은 카테고리',
      },
    ]);
  });

  it('함께 주문 건수가 많으면 천 단위로 끊는다', () => {
    expect(
      toRecommendedPicks([recommendation({ coOrderCount: 1200 })])[0].reason
    ).toBe('함께 주문 1,200건');
  });
});

describe('addonKindLabel', () => {
  it('저장된 줄은 상품 종류를, 저장 전 줄은 아무것도 보이지 않는다', () => {
    expect(addonKindLabel(false)).toBe('일반 상품');
    expect(addonKindLabel(true)).toBe('추가 상품 전용');
    expect(addonKindLabel(undefined)).toBeNull();
  });
});
