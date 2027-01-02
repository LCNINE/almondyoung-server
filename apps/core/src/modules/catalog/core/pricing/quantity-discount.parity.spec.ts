import { buildTierPrices, tiersForCombination, validateQuantityDiscount } from './quantity-discount.math';
import {
  buildTierPrices as previewTierPrices,
  tiersForCombination as previewTiersFor,
  validateQuantityDiscount as previewValidate,
} from '../../../../../../admin-web/src/lib/pricing/quantity-discount';

/**
 * 관리자 화면은 저장 전에 같은 식으로 결과 가격과 위반을 미리 보여 준다.
 * 둘이 갈리면 화면이 «저장 가능»이라 했는데 서버가 거부하거나, 미리보기 가격이 발행 가격과 다르다.
 */
describe('admin preview matches the server calculation', () => {
  const prices = [
    { basePrice: 10000, membershipPrice: 8000 },
    { basePrice: 15900, membershipPrice: 15900 },
    { basePrice: 9990, membershipPrice: 9000 },
    { basePrice: 1230, membershipPrice: 1110 },
    { basePrice: 0, membershipPrice: 9000 },
  ];
  const tierSets = [
    [{ minQuantity: 3, regularRateBp: 500, membershipRateBp: 1000 }],
    [
      { minQuantity: 5, regularRateBp: 1000, membershipRateBp: 1500 },
      { minQuantity: 3, regularRateBp: 500, membershipRateBp: 1000 },
    ],
    [{ minQuantity: 2, regularRateBp: 2000, membershipRateBp: 500 }],
    [
      { minQuantity: 2, regularRateBp: 300, membershipRateBp: 300 },
      { minQuantity: 2, regularRateBp: 300, membershipRateBp: 200 },
    ],
    [{ minQuantity: 1, regularRateBp: 150, membershipRateBp: 10000 }],
    Array.from({ length: 6 }, (_, i) => ({ minQuantity: i + 2, regularRateBp: (i + 1) * 100, membershipRateBp: (i + 1) * 100 })),
    [
      { minQuantity: 3, regularRateBp: 0, membershipRateBp: 1000 },
      { minQuantity: 6, regularRateBp: 500, membershipRateBp: 2000 },
    ],
    [{ minQuantity: 3, regularRateBp: 0, membershipRateBp: 0 }],
    [
      { minQuantity: 3, regularRateBp: 500, membershipRateBp: 1000 },
      { minQuantity: 6, regularRateBp: 0, membershipRateBp: 2000 },
    ],
    [],
  ];
  const periods: Array<[string | null, string | null]> = [
    [null, null],
    ['2026-12-31', '2026-12-01'],
    ['2026-02-30', null],
    ['2026-12-01', null],
  ];

  it('gives the same tier prices', () => {
    for (const price of prices) {
      for (const tiers of tierSets) {
        expect(previewTierPrices({ ...price, tiers })).toEqual(buildTierPrices({ ...price, tiers }));
      }
    }
  });

  it('finds the same violations', () => {
    const variants = prices.map((p, i) => ({ variantId: `v${i}`, ...p }));
    for (const tiers of tierSets) {
      for (const [startsOn, endsOn] of periods) {
        const input = { tiers, startsOn, endsOn };
        expect(previewValidate(input, variants)).toEqual(validateQuantityDiscount(input, variants));
        expect(previewValidate(input, variants, { allowUnpriced: true })).toEqual(
          validateQuantityDiscount(input, variants, { allowUnpriced: true }),
        );
      }
    }
  });

  it('picks the same table and finds the same violations with option overrides', () => {
    const variants = prices.map((p, i) => ({ variantId: `v${i}`, combination: `ov-${i % 3}`, ...p }));
    const overrideSets = [
      [],
      [{ combination: 'ov-1', tiers: [] }],
      [{ combination: 'ov-1', tiers: tierSets[0] }, { combination: 'ov-2', tiers: tierSets[2] }],
      [{ combination: 'ov-0', tiers: tierSets[6] }, { combination: 'ov-0', tiers: [] }],
      [{ combination: 'ov-9', tiers: tierSets[1] }],
      [{ combination: 'ov-2', tiers: tierSets[5] }],
    ];
    for (const tiers of [tierSets[0], tierSets[3], []]) {
      for (const variantOverrides of overrideSets) {
        const input = { tiers, variantOverrides, startsOn: null, endsOn: null };
        expect(previewValidate(input, variants)).toEqual(validateQuantityDiscount(input, variants));
        for (const v of variants) {
          expect(previewTiersFor(input, v.combination)).toEqual(tiersForCombination(input, v.combination));
        }
      }
    }
  });
});
