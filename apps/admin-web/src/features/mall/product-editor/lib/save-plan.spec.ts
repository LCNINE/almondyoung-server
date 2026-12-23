import type {
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import type {
  StockPolicyDto,
  VariantMatchingBatchItemDto,
} from '@/lib/types/dto/matching';
import type { EditorRow } from '../model/editor-row';
import { compareHeldField } from '../model/editor-diff';
import { readSaleDate, readSaleMode } from '../model/sale-mode';
import {
  assignIds,
  compareHeld,
  findHeld,
  planMatchings,
  planPrices,
  planStatuses,
  planVersion,
  type EditorForm,
  type HeldField,
  type RefusedEdits,
  type SavedState,
} from './save-plan';

const POLICY: StockPolicyDto = {
  preStockSellable: true,
  alwaysSellableZeroStock: false,
  availabilityOverride: null,
  comingSoonDate: null,
  restockDate: null,
  restockApproximate: false,
  discontinuing: false,
};

function row(value: string, patch: Partial<EditorRow> = {}): EditorRow {
  return {
    key: `existing-${value}`,
    variantId: `var-${value}`,
    label: value,
    price: 1000,
    membershipPrice: null,
    sku: null,
    bundle: null,
    quantityPerSale: 1,
    saleMode: 'backorder',
    date: null,
    discontinuing: false,
    active: true,
    ...patch,
  };
}

function form(patch: Partial<EditorForm> = {}): EditorForm {
  return {
    basics: { name: '젤', categoryIds: ['c1'], primaryCategoryId: 'c1' },
    groups: [
      {
        clientId: 'existing-g',
        id: 'g',
        displayName: '색상',
        sortOrder: 1,
        values: ['a', 'b'].map((id, index) => ({
          clientId: `existing-${id}`,
          id,
          displayName: id,
          sortOrder: index + 1,
          imageFileId: null,
        })),
      },
    ],
    rows: [row('a'), row('b')],
    ...patch,
  };
}

const RULES: PricingRulesResponseDto = {
  basePriceRules: [
    {
      id: 'r',
      order: 1,
      layer: 'base_price',
      scopeType: 'all_variants',
      scopeTargetIds: null,
      operationType: 'override',
      operationValue: 1000,
      createdAt: '',
      updatedAt: '',
    },
  ],
  membershipPriceRules: [],
};

function saved(patch: Partial<SavedState> = {}): SavedState {
  return {
    liveIds: new Set(),
    linkedKeys: new Set(),
    basics: { name: '젤', categoryIds: ['c1'], primaryCategoryId: 'c1' },
    optionGroups: [
      {
        id: 'g',
        displayName: '색상',
        sortOrder: 1,
        values: ['a', 'b'].map((id, index) => ({
          id,
          optionGroupId: 'g',
          displayName: id,
          sortOrder: index + 1,
        })),
      },
    ],
    variants: ['a', 'b'].map((id) => ({
      id: `var-${id}`,
      valueIds: [id],
      active: true,
    })),
    rules: RULES,
    matchings: new Map(),
    ids: new Map(),
    replacedByKey: new Map(),
    versionInDoubt: false,
    submittedGroups: null,
    rulesInDoubt: false,
    matchingsToSend: new Set(),
    decided: new Map(),
    unansweredMatchings: new Map(),
    linkConflicts: new Map(),
    ...patch,
  };
}

describe('planVersion', () => {
  it('바뀐 칸만 보낸다', () => {
    expect(planVersion(form(), saved())).toBeNull();
    expect(
      planVersion(
        form({ basics: { ...form().basics, name: '새 이름' } }),
        saved()
      )
    ).toEqual({ name: '새 이름' });
  });

  it('카테고리와 대표 카테고리는 함께 보낸다', () => {
    const basics = {
      name: '젤',
      categoryIds: ['c1'],
      primaryCategoryId: null,
    };

    expect(planVersion(form({ basics }), saved())).toEqual({
      categoryIds: ['c1'],
      primaryCategoryId: null,
    });
  });

  it('비운 상품명은 서버가 받지 않아 보내지 않고 남은 일로 본다', () => {
    const blank = form({ basics: { ...form().basics, name: ' ' } });

    expect(planVersion(blank, saved())).toBeNull();
    expect(findHeld(blank, saved())).toEqual(['name']);
    expect(findHeld(blank, saved({ basics: { name: '' } }))).toEqual([]);
  });

  it('이름이나 값이 빈 옵션 종류가 있으면 옵션을 보내지 않는다', () => {
    const [group] = form().groups;
    const unnamed = form({ groups: [{ ...group, displayName: '' }] });
    const empty = form({ groups: [{ ...group, values: [] }] });

    for (const held of [unnamed, empty]) {
      expect(planVersion(held, saved())).toBeNull();
      expect(findHeld(held, saved())).toEqual(['options']);
    }
  });
});

describe('assignIds', () => {
  it('바뀐 것이 없으면 같은 객체를 돌려준다', () => {
    const current = form();

    expect(assignIds(current, saved())).toBe(current);
  });

  it('바뀐 줄만 새로 만든다', () => {
    const current = form({ rows: [row('a'), row('b', { variantId: null })] });
    const next = assignIds(current, saved());

    expect(next.rows[0]).toBe(current.rows[0]);
    expect(next.rows[1].variantId).toBe('var-b');
    expect(next.groups).toBe(current.groups);
  });
});

describe('planStatuses', () => {
  it('판매 여부가 바뀐 줄만 보낸다', () => {
    expect(
      planStatuses(
        form({ rows: [row('a', { active: false }), row('b')] }),
        saved()
      )
    ).toEqual([{ id: 'var-a', status: 'inactive' }]);
  });
});

describe('planPrices', () => {
  it('가격이 그대로면 원래 규칙을 건드리지 않는다', () => {
    expect(planPrices(form(), saved())).toBeNull();
  });

  it('한 줄이 바뀌면 모든 줄의 가격을 규칙으로 만든다', () => {
    const plan: ReplacePricingRulesDto | null = planPrices(
      form({ rows: [row('a', { price: 2000 }), row('b')] }),
      saved()
    );

    expect(
      plan?.basePriceRules.map((rule) => [
        rule.operationValue,
        rule.scopeTargetIds,
      ])
    ).toEqual([
      [2000, ['var-a']],
      [1000, ['var-b']],
    ]);
  });

  it('화면에 없는 옵션이 서버에 남아 있으면 그 가격을 지키며 보낸다', () => {
    const plan = planPrices(
      form({ rows: [row('a', { price: 2000 })] }),
      saved()
    );

    expect(plan?.basePriceRules[1]).toMatchObject({
      operationValue: 1000,
      scopeTargetIds: ['var-b'],
    });
  });

  it('0원은 빈 가격과 같게 본다', () => {
    const empty = { basePriceRules: [], membershipPriceRules: [] };

    expect(
      planPrices(
        form({ rows: [row('a', { price: 0 }), row('b', { price: null })] }),
        saved({ rules: empty })
      )
    ).toBeNull();
  });
});

describe('planMatchings', () => {
  it('서버 기본값과 같은 줄은 보내지 않는다', () => {
    expect(planMatchings(form(), saved(), 'm')).toEqual([]);
  });

  it('묶음 재고는 판매 방식만 바꿔도 연결을 모두 다시 보낸다', () => {
    const links = [
      { skuId: 's1', quantity: 1 },
      { skuId: 's2', quantity: 3 },
    ];
    const bundle = links.map((link) => ({ ...link, name: link.skuId }));
    const state = saved({
      matchings: new Map([['var-a', { links, policy: POLICY }]]),
    });

    expect(
      planMatchings(form({ rows: [row('a', { bundle })] }), state, 'm')
    ).toEqual([]);
    expect(
      planMatchings(
        form({ rows: [row('a', { bundle, saleMode: 'stock' })] }),
        state,
        'm'
      )
    ).toEqual([
      {
        variantId: 'var-a',
        masterId: 'm',
        links,
        policy: { ...POLICY, preStockSellable: false },
        expectNotLive: true,
        expectedLinks: links,
      },
    ]);
  });

  it('원래 항상 판매인 줄은 재고만 바꿔도 그 값을 지킨다', () => {
    const policy = {
      ...POLICY,
      preStockSellable: false,
      alwaysSellableZeroStock: true,
    };
    const [item] = planMatchings(
      form({ rows: [row('a', { sku: { id: 's1', name: 's1' } })] }),
      saved({ matchings: new Map([['var-a', { links: [], policy }]]) }),
      'm'
    );

    expect(item.policy).toEqual(policy);
  });

  it('화면이 본 연결을 줄마다 함께 보낸다', () => {
    const links = [{ skuId: 's1', quantity: 1 }];
    const [linked, unlinked, unread] = planMatchings(
      form({
        rows: ['a', 'b', 'c'].map((key) => row(key, { saleMode: 'soldOut' })),
      }),
      saved({
        matchings: new Map([
          ['var-a', { links, policy: POLICY }],
          ['var-b', { links: [], policy: POLICY }],
        ]),
      }),
      'm'
    );

    expect(linked).toMatchObject({ links: [], expectedLinks: links });
    expect(unlinked).toMatchObject({ links: [], expectedLinks: [] });
    expect(unread).toMatchObject({ links: [], expectedLinks: [] });
  });

  it('매칭을 읽지 못했으면 보내지 않는다', () => {
    expect(
      planMatchings(
        form({ rows: [row('a', { saleMode: 'stock' })] }),
        saved({ matchings: null }),
        'm'
      )
    ).toEqual([]);
  });
});

describe('compareHeld', () => {
  type Sale = Pick<EditorRow, 'saleMode' | 'date'>;
  type LinkCase = [
    name: string,
    mine: string,
    now: string,
    sent: string | null,
    isRefused: boolean,
  ];
  type PolicyCase = [
    name: string,
    base: StockPolicyDto,
    mine: Partial<EditorRow>,
    now: StockPolicyDto,
    patch: Partial<StockPolicyDto>,
    refused: Sale | null,
  ];

  const RESTOCK = { ...POLICY, restockDate: '2027-01-01' };
  const RELEASE: StockPolicyDto = {
    ...POLICY,
    availabilityOverride: 'coming_soon',
    comingSoonDate: '2027-01-01',
  };
  const SOLD_OUT: StockPolicyDto = {
    ...POLICY,
    availabilityOverride: 'manual_out_of_stock',
  };
  const HIDDEN_RESTOCK = {
    ...RELEASE,
    restockDate: '2027-02-01',
    restockApproximate: true,
  };
  const restock = (date: string): Sale => ({ saleMode: 'backorder', date });
  const release = (date: string): Sale => ({ saleMode: 'comingSoon', date });

  const LINKS: LinkCase[] = [
    ['고치지 않았고 그대로면', 'A', 'A', null, false],
    ['고치지 않았는데 바뀌었으면', 'A', 'C', null, false],
    ['고쳤고 서버가 그대로면', 'B', 'A', 'B', false],
    ['고쳤고 서버가 이미 내 값이면', 'B', 'B', null, false],
    ['고쳤는데 서버가 다른 값이면', 'B', 'C', null, true],
  ];

  const POLICIES: PolicyCase[] = [
    ['판매 방식을 고치지 않았다', POLICY, {}, SOLD_OUT, {}, null],
    [
      '판매 방식이 서버에서 그대로다',
      POLICY,
      { saleMode: 'soldOut' },
      POLICY,
      {
        preStockSellable: true,
        alwaysSellableZeroStock: false,
        availabilityOverride: 'manual_out_of_stock',
        comingSoonDate: null,
      },
      null,
    ],
    [
      '판매 방식이 이미 내 값이다',
      POLICY,
      { saleMode: 'soldOut' },
      SOLD_OUT,
      {},
      null,
    ],
    [
      '판매 방식이 다른 값이 됐다',
      POLICY,
      { saleMode: 'soldOut' },
      RELEASE,
      {},
      { saleMode: 'soldOut', date: null },
    ],
    [
      '재입고 예정일을 고치지 않았다',
      RESTOCK,
      restock('2027-01-01'),
      { ...RESTOCK, restockDate: '2027-03-01', restockApproximate: true },
      {},
      null,
    ],
    [
      '재입고 예정일이 서버에서 그대로다',
      RESTOCK,
      restock('2027-02-01'),
      RESTOCK,
      { restockDate: '2027-02-01', restockApproximate: false },
      null,
    ],
    [
      '재입고 예정일이 이미 내 값이다',
      RESTOCK,
      restock('2027-02-01'),
      { ...RESTOCK, restockDate: '2027-02-01' },
      {},
      null,
    ],
    [
      '재입고 예정일이 다른 값이 됐다',
      RESTOCK,
      restock('2027-02-01'),
      { ...RESTOCK, restockDate: '2027-03-01' },
      {},
      restock('2027-02-01'),
    ],
    [
      '출시일을 고치지 않았다',
      RELEASE,
      release('2027-01-01'),
      { ...RELEASE, comingSoonDate: '2027-03-01' },
      {},
      null,
    ],
    [
      '출시일이 서버에서 그대로다',
      RELEASE,
      release('2027-02-01'),
      RELEASE,
      {
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-02-01',
        preStockSellable: true,
        alwaysSellableZeroStock: false,
      },
      null,
    ],
    [
      '출시일이 이미 내 값이다',
      RELEASE,
      release('2027-02-01'),
      { ...RELEASE, comingSoonDate: '2027-02-01' },
      {},
      null,
    ],
    [
      '출시일이 다른 값이 됐다',
      RELEASE,
      release('2027-02-01'),
      { ...RELEASE, comingSoonDate: '2027-03-01' },
      {},
      release('2027-02-01'),
    ],
    [
      '출시일을 고쳤는데 출시 예정이 풀렸다',
      RELEASE,
      release('2027-02-01'),
      POLICY,
      {},
      release('2027-02-01'),
    ],
    [
      '출시 예정을 푸는 동안 출시일이 바뀌었다',
      RELEASE,
      { saleMode: 'backorder', date: null },
      { ...RELEASE, comingSoonDate: '2027-03-01' },
      {},
      { saleMode: 'backorder', date: null },
    ],
    [
      '재입고 예정일을 고치는 동안 대략 표시가 바뀌었다',
      RESTOCK,
      restock('2027-02-01'),
      { ...RESTOCK, restockApproximate: true },
      {},
      restock('2027-02-01'),
    ],
    [
      '단종 예정을 고치지 않았다',
      POLICY,
      {},
      { ...POLICY, discontinuing: true },
      {},
      null,
    ],
    [
      '단종 예정이 서버에서 그대로다',
      POLICY,
      { discontinuing: true },
      POLICY,
      { discontinuing: true },
      null,
    ],
    [
      '단종 예정이 이미 내 값이다',
      POLICY,
      { discontinuing: true },
      { ...POLICY, discontinuing: true },
      {},
      null,
    ],
    [
      '출시 예정으로 바꾸며 넣은 출시일이 옛 재입고 예정일과 같아도 다른 출시일이 됐다',
      RESTOCK,
      release('2027-01-01'),
      {
        ...RESTOCK,
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-03-01',
      },
      {},
      release('2027-01-01'),
    ],
    [
      '출시 예정을 푸는 동안 보이지 않던 재입고 예정일이 바뀌었다',
      HIDDEN_RESTOCK,
      { saleMode: 'stock', date: '2027-02-01' },
      { ...HIDDEN_RESTOCK, restockDate: '2027-05-05' },
      {
        preStockSellable: false,
        alwaysSellableZeroStock: false,
        availabilityOverride: null,
        comingSoonDate: null,
      },
      null,
    ],
  ];

  const sku = (id: string) => ({ id, name: id });
  const readSale = (policy: StockPolicyDto): Sale => ({
    saleMode: readSaleMode(policy),
    date: readSaleDate(policy),
  });

  const describe = (
    { row: mine, current, policy }: RefusedEdits,
    field: HeldField
  ) =>
    compareHeldField(
      field,
      { row: current, policy: policy.current },
      { row: mine, policy: policy.mine }
    );

  function serve(skuId: string, policy: StockPolicyDto) {
    const item: VariantMatchingBatchItemDto = {
      variantId: 'var-a',
      exists: true,
      projection: null,
      stockPolicy: policy,
      matching: {
        variantId: 'var-a',
        status: 'matched',
        stockPolicy: policy,
        isGift: false,
        links: [{ skuId, skuName: skuId, quantity: 1 }],
        createdAt: '',
        updatedAt: '',
      },
    };

    return item;
  }

  it('적용하지 못한 출시일은 지금 값과 함께 판매 방식 한 줄로 알려 준다', () => {
    const [plan] = compareHeld(
      {
        form: form({
          rows: [row('a', { sku: sku('A'), ...release('2027-01-01') })],
        }),
        saved: saved({
          matchings: new Map([
            [
              'var-a',
              { links: [{ skuId: 'A', quantity: 1 }], policy: RESTOCK },
            ],
          ]),
        }),
      },
      [serve('A', { ...RELEASE, comingSoonDate: '2027-03-01' })]
    );

    expect(plan.refused?.fields).toEqual(['sale']);
    expect(plan.refused && describe(plan.refused, 'sale')).toEqual({
      label: '판매 방식',
      before: '출시 예정 (2027-03-01)',
      after: '출시 예정 (2027-01-01)',
    });
  });

  it('이름도 코드도 없는 재고끼리 바뀌어도 두 재고를 구별해 알려 준다', () => {
    const item = serve('C', POLICY);
    item.matching?.links?.forEach((link) => {
      link.skuName = '';
    });
    const [plan] = compareHeld(
      {
        form: form({ rows: [row('a', { sku: { id: 'B', name: '' } })] }),
        saved: saved({
          matchings: new Map([
            ['var-a', { links: [{ skuId: 'A', quantity: 1 }], policy: POLICY }],
          ]),
        }),
      },
      [item]
    );

    expect(plan.refused?.fields).toEqual(['links']);
    expect(plan.refused && describe(plan.refused, 'links')).toEqual({
      label: '재고 연결',
      before: '이름 없는 재고 · C:1',
      after: '이름 없는 재고 · B:1',
    });
  });

  const CASES = LINKS.flatMap((link) =>
    POLICIES.map((policy): [string, LinkCase, PolicyCase] => [
      `재고 연결을 ${link[0]}, ${policy[0]}`,
      link,
      policy,
    ])
  );

  it.each(CASES)(
    '%s',
    (
      _name,
      [, mineSku, nowSku, sentSku, isLinkRefused],
      [, base, mine, now, patch, refusedSale]
    ) => {
      const links = [{ skuId: 'A', quantity: 1 }];
      const [plan, ...others] = compareHeld(
        {
          form: form({ rows: [row('a', { sku: sku(mineSku), ...mine })] }),
          saved: saved({
            matchings: new Map([['var-a', { links, policy: base }]]),
          }),
        },
        [serve(nowSku, now)]
      );
      const hasPatch = Object.keys(patch).length > 0;
      const isComingSoon = now.availabilityOverride === 'coming_soon';
      const seenNow: Partial<StockPolicyDto> = {
        preStockSellable: now.preStockSellable,
        alwaysSellableZeroStock: now.alwaysSellableZeroStock,
        availabilityOverride: now.availabilityOverride ?? null,
        comingSoonDate: isComingSoon ? (now.comingSoonDate ?? null) : null,
        restockDate: now.restockDate ?? null,
        restockApproximate: now.restockApproximate ?? false,
        discontinuing: now.discontinuing ?? false,
      };
      const seen = Object.fromEntries(
        Object.entries(seenNow).filter(([key]) => key in patch)
      );

      expect(others).toEqual([]);
      expect(plan.change).toEqual(
        sentSku || hasPatch
          ? {
              variantId: 'var-a',
              ...(sentSku && { links: [{ skuId: sentSku, quantity: 1 }] }),
              ...(hasPatch && { policy: patch }),
              expected: {
                ...(sentSku && { links: [{ skuId: nowSku, quantity: 1 }] }),
                ...(hasPatch && { policy: seen }),
              },
            }
          : null
      );

      if (!isLinkRefused && !refusedSale) {
        expect(plan.refused).toBeNull();

        return;
      }

      const currentSku = sku(nowSku === 'A' ? mineSku : nowSku);

      expect(plan.refused?.current).toMatchObject({
        label: 'a',
        sku: currentSku,
        ...(refusedSale && readSale(now)),
      });
      expect(plan.refused?.row).toEqual({
        ...plan.refused?.current,
        sku: isLinkRefused ? sku(mineSku) : currentSku,
        ...refusedSale,
      });
    }
  );
});
