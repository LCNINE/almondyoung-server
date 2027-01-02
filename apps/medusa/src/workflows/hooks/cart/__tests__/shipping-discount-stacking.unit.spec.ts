import { shippingTargetPromotionIds, stackedShippingMethodIds } from '../shipping-discount-stacking';

describe('배송비 할인 겹침 판정', () => {
  it('배송비 대상 프로모션만 센다', () => {
    expect(
      shippingTargetPromotionIds([
        { id: 'p1', application_method: { target_type: 'shipping_methods' } },
        { id: 'p2', application_method: { target_type: 'order' } },
        { id: 'p3', application_method: { target_type: 'items' } },
        { id: 'p4', application_method: null },
        null,
      ]),
    ).toEqual(['p1']);
    expect(shippingTargetPromotionIds(undefined)).toEqual([]);
  });

  it('조정이 둘 이상인 배송 방법만 고른다', () => {
    expect(
      stackedShippingMethodIds([
        { id: 'sm1', adjustments: [{}, {}] },
        { id: 'sm2', adjustments: [{}] },
        { id: 'sm3', adjustments: null },
      ]),
    ).toEqual(['sm1']);
    expect(stackedShippingMethodIds(null)).toEqual([]);
  });
});
