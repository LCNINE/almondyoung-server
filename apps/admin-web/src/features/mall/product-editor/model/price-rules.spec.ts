import type {
  PricingRuleInput,
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import { readTablePrices, toPricingRules } from './price-rules';

function override(patch: Partial<PricingRuleInput> = {}): PricingRuleInput {
  return {
    order: 1,
    layer: 'base_price',
    scopeType: 'all_variants',
    operationType: 'override',
    operationValue: 1000,
    ...patch,
  };
}

function rules(
  patch: Partial<ReplacePricingRulesDto> = {}
): ReplacePricingRulesDto {
  return { basePriceRules: [], membershipPriceRules: [], ...patch };
}

describe('toPricingRules', () => {
  it('같은 가격의 옵션은 규칙 하나로 묶고 층마다 order 를 1부터 매긴다', () => {
    expect(
      toPricingRules([
        { variantId: 'a', price: 1800, membershipPrice: 1500 },
        { variantId: 'b', price: 2000, membershipPrice: 1500 },
        { variantId: 'c', price: 1800, membershipPrice: 1700 },
      ])
    ).toEqual({
      basePriceRules: [
        {
          order: 1,
          layer: 'base_price',
          scopeType: 'variants',
          scopeTargetIds: ['a', 'c'],
          operationType: 'override',
          operationValue: 1800,
        },
        {
          order: 2,
          layer: 'base_price',
          scopeType: 'variants',
          scopeTargetIds: ['b'],
          operationType: 'override',
          operationValue: 2000,
        },
      ],
      membershipPriceRules: [
        {
          order: 1,
          layer: 'membership_price',
          scopeType: 'variants',
          scopeTargetIds: ['a', 'b'],
          operationType: 'override',
          operationValue: 1500,
        },
        {
          order: 2,
          layer: 'membership_price',
          scopeType: 'variants',
          scopeTargetIds: ['c'],
          operationType: 'override',
          operationValue: 1700,
        },
      ],
    });
  });

  it('가격이 없는 층은 규칙에 넣지 않는다', () => {
    const result = toPricingRules([
      { variantId: 'a', price: null, membershipPrice: 1500 },
      { variantId: 'b', price: 2000, membershipPrice: null },
      { variantId: 'c', price: null, membershipPrice: null },
    ]);

    expect(result.basePriceRules.map((rule) => rule.scopeTargetIds)).toEqual([
      ['b'],
    ]);
    expect(
      result.membershipPriceRules.map((rule) => rule.scopeTargetIds)
    ).toEqual([['a']]);
  });

  it('0 이하 가격은 그 층의 규칙만 만들지 않는다', () => {
    const result = toPricingRules([
      { variantId: 'a', price: 0, membershipPrice: 1500 },
      { variantId: 'b', price: 2000, membershipPrice: 0 },
      { variantId: 'c', price: -1, membershipPrice: -1 },
    ]);

    expect(
      result.basePriceRules.map((rule) => [
        rule.operationValue,
        rule.scopeTargetIds,
      ])
    ).toEqual([[2000, ['b']]]);
    expect(
      result.membershipPriceRules.map((rule) => [
        rule.operationValue,
        rule.scopeTargetIds,
      ])
    ).toEqual([[1500, ['a']]]);
  });

  it('아직 저장하지 않은 옵션은 건너뛴다', () => {
    expect(
      toPricingRules([{ variantId: null, price: 1800, membershipPrice: 1500 }])
    ).toEqual(rules());
  });

  it('줄이 없으면 빈 규칙이다', () => {
    expect(toPricingRules([])).toEqual(rules());
  });

  it('바꾼 규칙을 다시 읽으면 같은 가격이다', () => {
    const rows = [
      { variantId: 'a', price: 1800, membershipPrice: 1500 },
      { variantId: 'b', price: 2000, membershipPrice: null },
      { variantId: 'c', price: null, membershipPrice: 900 },
      { variantId: 'd', price: null, membershipPrice: null },
      { variantId: 'e', price: 1800, membershipPrice: 1500 },
    ];

    expect(
      readTablePrices(
        toPricingRules(rows),
        rows.map((row) => row.variantId)
      )
    ).toEqual({
      editable: true,
      prices: new Map(
        rows.map(({ variantId, price, membershipPrice }) => [
          variantId,
          { price, membershipPrice },
        ])
      ),
    });
  });
});

describe('readTablePrices', () => {
  it('order 가 늦은 override 가 앞의 것을 덮는다', () => {
    const result = readTablePrices(
      rules({
        basePriceRules: [
          override({
            order: 2,
            scopeType: 'variants',
            scopeTargetIds: ['b', 'gone'],
            operationValue: 2000,
          }),
          override({ order: 1, operationValue: 1000 }),
        ],
        membershipPriceRules: [
          override({ layer: 'membership_price', operationValue: 900 }),
          override({
            order: 2,
            layer: 'membership_price',
            scopeType: 'variants',
            scopeTargetIds: ['a'],
            operationValue: 800,
          }),
        ],
      }),
      ['a', 'b']
    );

    expect(result).toEqual({
      editable: true,
      prices: new Map([
        ['a', { price: 1000, membershipPrice: 800 }],
        ['b', { price: 2000, membershipPrice: 900 }],
      ]),
    });
  });

  it('맞는 규칙이 없는 옵션은 0 이 아니라 null 이다', () => {
    expect(readTablePrices(rules(), ['a'])).toEqual({
      editable: true,
      prices: new Map([['a', { price: null, membershipPrice: null }]]),
    });
  });

  it('서버가 준 응답 모양도 읽는다', () => {
    const response: PricingRulesResponseDto = {
      basePriceRules: [
        {
          id: 'r1',
          layer: 'base_price',
          order: 1,
          scopeType: 'all_variants',
          scopeTargetIds: null,
          operationType: 'override',
          operationValue: 1000,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      membershipPriceRules: [],
    };

    expect(readTablePrices(response, ['a'])).toEqual({
      editable: true,
      prices: new Map([['a', { price: 1000, membershipPrice: null }]]),
    });
  });

  const unsupported: [string, Partial<PricingRuleInput>][] = [
    ['scale', { operationType: 'scale', operationValue: -100 }],
    ['offset', { operationType: 'offset', operationValue: 100 }],
    ['with_option', { scopeType: 'with_option', scopeTargetIds: ['v'] }],
  ];

  it.each(unsupported)('판매가에 %s 가 있으면 표에서 못 고친다', (_, patch) => {
    expect(
      readTablePrices(
        rules({ basePriceRules: [override(), override(patch)] }),
        ['a']
      )
    ).toEqual({ editable: false });
  });

  it.each(unsupported)(
    '멤버십가에 %s 가 있으면 표에서 못 고친다',
    (_, patch) => {
      expect(
        readTablePrices(
          rules({
            membershipPriceRules: [
              override({ ...patch, layer: 'membership_price' }),
            ],
          }),
          ['a']
        )
      ).toEqual({ editable: false });
    }
  );
});
