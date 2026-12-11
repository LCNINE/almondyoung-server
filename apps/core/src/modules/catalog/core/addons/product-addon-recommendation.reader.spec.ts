import {
  ADDON_RECOMMENDATION_LIMIT,
  AddonRecommendationCandidate,
  mergeRecommendations,
} from './product-addon-recommendation.reader';

function coOrdered(variantId: string, coOrderCount: number): AddonRecommendationCandidate {
  return { masterId: `m-${variantId}`, variantId, reason: 'co_ordered', coOrderCount };
}

function sameCategory(variantId: string, masterId = `m-${variantId}`): AddonRecommendationCandidate {
  return { masterId, variantId, reason: 'same_category', coOrderCount: null };
}

describe('mergeRecommendations', () => {
  it('puts co-ordered items first by order count and fills the rest from the same category', () => {
    const merged = mergeRecommendations(
      [coOrdered('c1', 1), coOrdered('c2', 5), coOrdered('c3', 3)],
      Array.from({ length: 12 }, (_, i) => sameCategory(`s${i}`)),
      ADDON_RECOMMENDATION_LIMIT,
    );

    expect(merged).toHaveLength(10);
    expect(merged.slice(0, 3).map((c) => [c.variantId, c.reason, c.coOrderCount])).toEqual([
      ['c2', 'co_ordered', 5],
      ['c3', 'co_ordered', 3],
      ['c1', 'co_ordered', 1],
    ]);
    expect(merged.slice(3).map((c) => c.variantId)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 's6']);
  });

  it('keeps an item found on both sides once, as co-ordered', () => {
    const merged = mergeRecommendations([coOrdered('x', 2)], [sameCategory('x'), sameCategory('y')], 10);

    expect(merged).toEqual([coOrdered('x', 2), sameCategory('y')]);
  });

  it('keeps only the first variant of a many-option product from the same category', () => {
    const merged = mergeRecommendations(
      [],
      [sameCategory('red', 'many'), sameCategory('blue', 'many'), sameCategory('green', 'many'), sameCategory('z')],
      10,
    );

    expect(merged.map((c) => c.variantId)).toEqual(['red', 'z']);
  });

  it('returns an empty list when both sides are empty', () => {
    expect(mergeRecommendations([], [], 10)).toEqual([]);
  });
});
