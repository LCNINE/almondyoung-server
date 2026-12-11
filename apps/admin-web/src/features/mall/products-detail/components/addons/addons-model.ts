import type { RecommendedPick } from '@/features/order/input/add-window/product-picker';
import type { ProductAddonRecommendation } from '@/lib/types/dto/products';

export type AddonEditInput = {
  canEdit: boolean;
  initialized: boolean;
  loadFailed: boolean;
  pending: boolean;
  saving: boolean;
  dirty: boolean;
};

export type AddonEditState = {
  canAdd: boolean;
  canSave: boolean;
  canReorder: boolean;
};

export function addonEditState(input: AddonEditInput): AddonEditState {
  const ready = input.canEdit && input.initialized && !input.pending && !input.loadFailed;

  return {
    canAdd: ready && !input.saving,
    canSave: ready && !input.saving && input.dirty,
    canReorder: ready && !input.saving,
  };
}

export function resolveAddonVersionId(
  versionId: string | null,
  activeVersionId: string | null | undefined
): string | null {
  return versionId ?? activeVersionId ?? null;
}

export function addonRecommendationHeading(productName: string): string {
  return `추천 · ${productName}과 함께 주문된 적이 많은 순서입니다. 검색하면 전체 상품에서 찾습니다.`;
}

function recommendationReason(recommendation: ProductAddonRecommendation): string {
  if (recommendation.reason === 'same_category') return '같은 카테고리';

  return `함께 주문 ${(recommendation.coOrderCount ?? 0).toLocaleString()}건`;
}

export function toRecommendedPicks(
  recommendations: ProductAddonRecommendation[]
): RecommendedPick[] {
  return recommendations.map((recommendation) => ({
    masterId: recommendation.masterId,
    variantId: recommendation.variantId,
    name: recommendation.productName,
    optionText: recommendation.optionText,
    price: recommendation.price,
    thumbnail: recommendation.thumbnail,
    reason: recommendationReason(recommendation),
  }));
}

export function addonKindLabel(isAddonOnly: boolean | undefined): string | null {
  if (isAddonOnly === undefined) return null;

  return isAddonOnly ? '추가 상품 전용' : '일반 상품';
}
