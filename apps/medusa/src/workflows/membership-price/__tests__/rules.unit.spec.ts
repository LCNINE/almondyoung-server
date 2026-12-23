import { planMembershipPriceSync, type CurrentMembershipPrice } from '../rules';

const current = (id: string, variant_id: string, amount: number, extra: Partial<CurrentMembershipPrice> = {}) => ({
  id,
  variant_id,
  amount,
  currency_code: 'krw',
  min_quantity: null,
  max_quantity: null,
  rules_count: 0,
  ...extra,
});

describe('planMembershipPriceSync', () => {
  it('값이 같으면 아무것도 쓰지 않는다', () => {
    expect(planMembershipPriceSync([{ variant_id: 'v1', amount: 90 }], [current('p1', 'v1', 90)])).toEqual({
      pricesToCreate: [],
      pricesToUpdate: [],
      priceIdsToDelete: [],
    });
  });

  it('바뀐 옵션은 행을 지우지 않고 금액만 고친다', () => {
    expect(
      planMembershipPriceSync(
        [
          { variant_id: 'v1', amount: 80 },
          { variant_id: 'v2', amount: 100 },
        ],
        [current('p1', 'v1', 90), current('p2', 'v2', 100)],
      ),
    ).toEqual({
      pricesToCreate: [],
      pricesToUpdate: [{ id: 'p1', variant_id: 'v1', amount: 80 }],
      priceIdsToDelete: [],
    });
  });

  it('비어 있던 상품에는 넣기만 하고, 멤버십가가 사라지면 지우기만 한다', () => {
    expect(planMembershipPriceSync([{ variant_id: 'v1', amount: 90 }], [])).toEqual({
      pricesToCreate: [{ variant_id: 'v1', amount: 90 }],
      pricesToUpdate: [],
      priceIdsToDelete: [],
    });
    expect(planMembershipPriceSync([], [current('p1', 'v1', 90)])).toEqual({
      pricesToCreate: [],
      pricesToUpdate: [],
      priceIdsToDelete: ['p1'],
    });
  });

  it('같은 옵션에 쌓인 중복 행은 하나만 남긴다', () => {
    expect(
      planMembershipPriceSync(
        [{ variant_id: 'v1', amount: 90 }],
        [current('p1', 'v1', 90), current('p2', 'v1', 90), current('p3', 'v1', 70)],
      ),
    ).toEqual({ pricesToCreate: [], pricesToUpdate: [], priceIdsToDelete: ['p2', 'p3'] });
  });

  it('중복 행이 모두 옛 금액이면 하나만 고치고 나머지를 지운다', () => {
    expect(
      planMembershipPriceSync(
        [{ variant_id: 'v1', amount: 90 }],
        [current('p1', 'v1', 80), current('p2', 'v1', 70)],
      ),
    ).toEqual({
      pricesToCreate: [],
      pricesToUpdate: [{ id: 'p1', variant_id: 'v1', amount: 90 }],
      priceIdsToDelete: ['p2'],
    });
  });

  it('남기는 행은 원하는 금액과 상관없이 같다', () => {
    const rows = [current('p1', 'v1', 700), current('p2', 'v1', 900)];
    for (const amount of [700, 900]) {
      expect(planMembershipPriceSync([{ variant_id: 'v1', amount }], rows).priceIdsToDelete).toEqual(['p2']);
    }
  });

  it.each([
    ['수량 조건', { min_quantity: 3 }],
    ['다른 통화', { currency_code: 'usd' }],
    ['개별 조건', { rules_count: 1 }],
    ['비어 있는 조건 수', { rules_count: null }],
  ])('금액이 같아도 %s 이 붙은 행은 상시 멤버십가로 치지 않는다', (_name, extra) => {
    expect(planMembershipPriceSync([{ variant_id: 'v1', amount: 90 }], [current('p1', 'v1', 90, extra)])).toEqual({
      pricesToCreate: [{ variant_id: 'v1', amount: 90 }],
      pricesToUpdate: [],
      priceIdsToDelete: ['p1'],
    });
  });
});
