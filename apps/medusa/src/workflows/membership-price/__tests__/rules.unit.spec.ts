import { planMembershipPriceSync, type CurrentMembershipPrice } from '../rules';

const current = (id: string, variant_id: string, amount: number, extra: Partial<CurrentMembershipPrice> = {}) => ({
  id,
  variant_id,
  amount,
  currency_code: 'krw',
  min_quantity: null,
  max_quantity: null,
  ...extra,
});

describe('planMembershipPriceSync', () => {
  it('값이 같으면 아무것도 쓰지 않는다', () => {
    expect(planMembershipPriceSync([{ variant_id: 'v1', amount: 90 }], [current('p1', 'v1', 90)])).toEqual({
      pricesToCreate: [],
      priceIdsToDelete: [],
    });
  });

  it('바뀐 옵션만 새로 넣고 그 옵션의 옛 행을 지운다', () => {
    expect(
      planMembershipPriceSync(
        [
          { variant_id: 'v1', amount: 80 },
          { variant_id: 'v2', amount: 100 },
        ],
        [current('p1', 'v1', 90), current('p2', 'v2', 100)],
      ),
    ).toEqual({ pricesToCreate: [{ variant_id: 'v1', amount: 80 }], priceIdsToDelete: ['p1'] });
  });

  it('비어 있던 상품에는 넣기만 하고, 멤버십가가 사라지면 지우기만 한다', () => {
    expect(planMembershipPriceSync([{ variant_id: 'v1', amount: 90 }], [])).toEqual({
      pricesToCreate: [{ variant_id: 'v1', amount: 90 }],
      priceIdsToDelete: [],
    });
    expect(planMembershipPriceSync([], [current('p1', 'v1', 90)])).toEqual({
      pricesToCreate: [],
      priceIdsToDelete: ['p1'],
    });
  });

  it('같은 옵션에 쌓인 중복 행은 하나만 남긴다', () => {
    expect(
      planMembershipPriceSync(
        [{ variant_id: 'v1', amount: 90 }],
        [current('p1', 'v1', 90), current('p2', 'v1', 90), current('p3', 'v1', 70)],
      ),
    ).toEqual({ pricesToCreate: [], priceIdsToDelete: ['p2', 'p3'] });
  });

  it('금액이 같아도 통화나 수량 조건이 다르면 바꾼다', () => {
    expect(
      planMembershipPriceSync(
        [{ variant_id: 'v1', amount: 90 }],
        [current('p1', 'v1', 90, { min_quantity: 3 }), current('p2', 'v1', 90, { currency_code: 'usd' })],
      ),
    ).toEqual({ pricesToCreate: [{ variant_id: 'v1', amount: 90 }], priceIdsToDelete: ['p1', 'p2'] });
  });
});
