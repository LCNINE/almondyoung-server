import { findCapViolations, planPromotionCap } from '../promotion-cap';

const caps = (entries: Array<[string, number]>) => new Map<string, number>(entries);

describe('planPromotionCap — 캡을 넘는 만큼만 줄인다', () => {
  it('캡이 없는 프로모션은 손대지 않는다', () => {
    const plan = planPromotionCap(
      [{ id: 'adj_1', promotion_id: 'promo_1', amount: 99999 }],
      caps([]),
    );
    expect(plan).toEqual([]);
  });

  it('합이 캡 이하면 손대지 않는다 (멱등)', () => {
    const plan = planPromotionCap(
      [
        { id: 'adj_1', promotion_id: 'promo_1', amount: 2000 },
        { id: 'adj_2', promotion_id: 'promo_1', amount: 1000 },
      ],
      caps([['promo_1', 3000]]),
    );
    expect(plan).toEqual([]);
  });

  it('단일 라인이 캡을 넘으면 캡으로 깎는다', () => {
    const plan = planPromotionCap(
      [{ id: 'adj_1', promotion_id: 'promo_1', amount: 50000 }],
      caps([['promo_1', 30000]]),
    );
    expect(plan).toEqual([{ id: 'adj_1', amount: 30000 }]);
  });

  it('여러 라인은 비례 배분하고, 합은 정확히 캡이다', () => {
    const plan = planPromotionCap(
      [
        { id: 'adj_a', promotion_id: 'promo_1', amount: 3333 },
        { id: 'adj_b', promotion_id: 'promo_1', amount: 3333 },
        { id: 'adj_c', promotion_id: 'promo_1', amount: 3334 },
      ],
      caps([['promo_1', 5000]]),
    );
    expect(plan.reduce((sum, p) => sum + p.amount, 0)).toBe(5000);
    // 버려진 소수부(.5, .5, .0)가 큰 순으로 1원을 되돌린다. 동률은 id 오름차순.
    expect([...plan].sort((x, y) => (x.id < y.id ? -1 : 1))).toEqual([
      { id: 'adj_a', amount: 1667 },
      { id: 'adj_b', amount: 1666 },
      { id: 'adj_c', amount: 1667 },
    ]);
  });

  it('라인아이템과 배송수단 adjustment 를 한 프로모션으로 묶어 캡한다', () => {
    const plan = planPromotionCap(
      [
        { id: 'li_1', promotion_id: 'promo_1', amount: 8000 },
        { id: 'sm_1', promotion_id: 'promo_1', amount: 2000 },
      ],
      caps([['promo_1', 5000]]),
    );
    expect(plan.reduce((sum, p) => sum + p.amount, 0)).toBe(5000);
    expect(plan).toEqual(
      expect.arrayContaining([
        { id: 'li_1', amount: 4000 },
        { id: 'sm_1', amount: 1000 },
      ]),
    );
  });

  it('프로모션이 여럿이면 각자의 캡을 독립적으로 적용한다', () => {
    const plan = planPromotionCap(
      [
        { id: 'adj_1', promotion_id: 'promo_1', amount: 50000 },
        { id: 'adj_2', promotion_id: 'promo_2', amount: 1000 },
      ],
      caps([
        ['promo_1', 30000],
        ['promo_2', 30000],
      ]),
    );
    expect(plan).toEqual([{ id: 'adj_1', amount: 30000 }]);
  });

  it('promotion_id 가 없는 adjustment 는 무시한다', () => {
    const plan = planPromotionCap(
      [
        { id: 'adj_1', promotion_id: null, amount: 50000 },
        { id: 'adj_2', amount: 50000 },
      ],
      caps([['promo_1', 100]]),
    );
    expect(plan).toEqual([]);
  });

  it('캡 0 은 「할인 없음」이다 — 무시하지 않는다', () => {
    const plan = planPromotionCap(
      [{ id: 'adj_1', promotion_id: 'promo_1', amount: 50000 }],
      caps([['promo_1', 0]]),
    );
    expect(plan).toEqual([{ id: 'adj_1', amount: 0 }]);
  });

  it('합이 0 이면 나눗셈을 하지 않는다', () => {
    const plan = planPromotionCap(
      [{ id: 'adj_1', promotion_id: 'promo_1', amount: 0 }],
      caps([['promo_1', 0]]),
    );
    expect(plan).toEqual([]);
  });
});

describe('planPromotionCap: 할인 합계의 원 미만을 버린다', () => {
  const sum = (plan: Array<{ amount: number }>) => plan.reduce((total, p) => total + p.amount, 0);

  it('최대 할인금액이 없는 쿠폰도 합계를 정수로 내린다', () => {
    // 59,050원의 5% = 2,952.5원
    const plan = planPromotionCap(
      [
        { id: 'adj_a', promotion_id: 'promo_1', amount: 1882.5 },
        { id: 'adj_b', promotion_id: 'promo_1', amount: 560 },
        { id: 'adj_c', promotion_id: 'promo_1', amount: 260 },
        { id: 'adj_d', promotion_id: 'promo_1', amount: 250 },
      ],
      caps([]),
    );
    expect(plan).toEqual([{ id: 'adj_a', amount: 1882 }]);
  });

  it('합계가 정수면 줄만 정수로 나누고 합계는 그대로 둔다', () => {
    const plan = planPromotionCap(
      [
        { id: 'adj_a', promotion_id: 'promo_1', amount: 10.5 },
        { id: 'adj_b', promotion_id: 'promo_1', amount: 20.5 },
      ],
      caps([]),
    );
    expect(sum(plan)).toBe(31);
    expect(plan.every((p) => Number.isInteger(p.amount))).toBe(true);
  });

  it('부동소수점 오차 때문에 정액 할인이 1원 줄지 않는다', () => {
    const plan = planPromotionCap(
      ['a', 'b', 'c'].map((id) => ({ id, promotion_id: 'promo_1', amount: 333.33333333 })),
      caps([]),
    );
    expect(sum(plan)).toBe(1000);
  });

  it('캡보다 작은 소수 할인도 정수로 내린다', () => {
    const plan = planPromotionCap(
      [{ id: 'adj_1', promotion_id: 'promo_1', amount: 2952.5 }],
      caps([['promo_1', 3000]]),
    );
    expect(plan).toEqual([{ id: 'adj_1', amount: 2952 }]);
  });

  it('쿠폰마다 따로 내리고, 한 번 내린 금액은 다시 바꾸지 않는다', () => {
    const adjustments = [
      { id: 'adj_1', promotion_id: 'promo_1', amount: 100.5 },
      { id: 'adj_2', promotion_id: 'promo_2', amount: 200.5 },
    ];
    const plan = planPromotionCap(adjustments, caps([]));
    expect(plan).toEqual([
      { id: 'adj_1', amount: 100 },
      { id: 'adj_2', amount: 200 },
    ]);
    expect(planPromotionCap(plan.map((p, i) => ({ ...adjustments[i], ...p })), caps([]))).toEqual([]);
  });

  it('쿠폰이 겹쳐도 한 상품의 할인이 상품 금액을 넘지 않는다', () => {
    // 1,000원 상품 두 개에 쿠폰 둘이 겹쳐 전액 할인된 상태
    const adjustments = [
      { id: 'a1', promotion_id: 'promo_1', line_id: 'a', amount: 499.5 },
      { id: 'b1', promotion_id: 'promo_1', line_id: 'b', amount: 499.5 },
      { id: 'a2', promotion_id: 'promo_2', line_id: 'a', amount: 500.5 },
      { id: 'b2', promotion_id: 'promo_2', line_id: 'b', amount: 500.5 },
    ];
    const amounts = new Map(planPromotionCap(adjustments, caps([])).map((p) => [p.id, p.amount]));
    expect(amounts.get('a1')! + amounts.get('a2')!).toBe(1000);
    expect(amounts.get('b1')! + amounts.get('b2')!).toBe(1000);
  });

  it('정수에 아주 가까운 할인이 여럿이어도 합계보다 더 할인하지 않는다', () => {
    const plan = planPromotionCap(
      ['a', 'b'].map((id) => ({ id, promotion_id: 'promo_1', amount: 36.9999996 })),
      caps([]),
    );
    expect(sum(plan)).toBe(73);
  });
});

describe('findCapViolations — 백스톱이 묻는 질문', () => {
  it('캡 이하면 위반이 없다', () => {
    expect(
      findCapViolations(
        [{ id: 'adj_1', promotion_id: 'promo_1', amount: 3000 }],
        caps([['promo_1', 3000]]),
      ),
    ).toEqual([]);
  });

  it('캡을 넘으면 프로모션·합·캡을 돌려준다', () => {
    expect(
      findCapViolations(
        [
          { id: 'adj_1', promotion_id: 'promo_1', amount: 3000 },
          { id: 'adj_2', promotion_id: 'promo_1', amount: 1 },
        ],
        caps([['promo_1', 3000]]),
      ),
    ).toEqual([{ promotion_id: 'promo_1', total: 3001, cap: 3000 }]);
  });
});
