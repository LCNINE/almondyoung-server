import { isFixedSaleFlagPair, isStockOnlyUpsert, keepSaleFlags, withoutSaleFlags } from './stock-only-save';

const FIXED = { preStockSellable: true, alwaysSellableZeroStock: false };
const SKU_ID = '22222222-2222-4222-8222-222222222222';
const MASTER_ID = '33333333-3333-4333-8333-333333333333';
const links = [{ skuId: SKU_ID, quantity: 1 }];

describe('주문 화면이 늘 보내던 고정 판매 값', () => {
  it('두 값만 있고 재고 없어도 주문 받기, 항상 판매 아님이면 고정 값이다', () => {
    expect(isFixedSaleFlagPair(FIXED)).toBe(true);
    expect(
      isFixedSaleFlagPair({
        ...FIXED,
        availabilityOverride: undefined,
        restockDate: undefined,
        discontinuing: undefined,
      }),
    ).toBe(true);
  });

  it.each([
    ['정책이 없으면', undefined],
    ['재고만큼만 팔기면', { preStockSellable: false, alwaysSellableZeroStock: false }],
    ['항상 판매면', { preStockSellable: true, alwaysSellableZeroStock: true }],
    ['값 하나만 있으면', { preStockSellable: true }],
    ['품절 표시를 null 로 함께 보내면', { ...FIXED, availabilityOverride: null }],
    ['재입고일을 함께 보내면', { ...FIXED, restockDate: null }],
    ['단종 예정을 함께 보내면', { ...FIXED, discontinuing: false }],
  ])('%s 고정 값이 아니다', (_name, policy) => {
    expect(isFixedSaleFlagPair(policy)).toBe(false);
  });

  it('상품을 적지 않고 고정 값만 보낸 저장은 재고만 바꾸는 저장이다', () => {
    expect(isStockOnlyUpsert({ links, policy: FIXED })).toBe(true);
    expect(isStockOnlyUpsert({ links: [], policy: FIXED })).toBe(true);
  });

  it('상품을 적었거나 다른 판매 값을 함께 보내면 사람이 고른 저장이다', () => {
    expect(isStockOnlyUpsert({ masterId: MASTER_ID, links, policy: FIXED })).toBe(false);
    expect(isStockOnlyUpsert({ masterId: null, links, policy: FIXED })).toBe(false);
    expect(isStockOnlyUpsert({ links, policy: { ...FIXED, availabilityOverride: null } })).toBe(false);
    expect(isStockOnlyUpsert({ links })).toBe(false);
  });

  it('고정 값을 지워도 다른 판매 값은 남긴다', () => {
    expect(withoutSaleFlags({ ...FIXED, discontinuing: true })).toEqual({
      preStockSellable: undefined,
      alwaysSellableZeroStock: undefined,
      discontinuing: true,
    });
  });
});

describe('판매 값을 고르지 않은 저장이 따르는 값', () => {
  const stored = { preStockSellable: false, alwaysSellableZeroStock: true };

  it('보낸 값이 먼저다', () => {
    expect(keepSaleFlags({ preStockSellable: true }, stored)).toEqual({
      preStockSellable: true,
      alwaysSellableZeroStock: true,
    });
  });

  it('보내지 않으면 매칭, 그다음 판매 정책 순서로 지금 값을 쓴다', () => {
    expect(keepSaleFlags(undefined, stored, FIXED)).toEqual(stored);
    expect(keepSaleFlags({}, null, stored)).toEqual(stored);
    expect(keepSaleFlags({ preStockSellable: undefined }, undefined, stored)).toEqual(stored);
  });

  it('매칭도 판매 정책도 없을 때만 기본값이다', () => {
    expect(keepSaleFlags(undefined, null, undefined)).toEqual(FIXED);
  });
});
