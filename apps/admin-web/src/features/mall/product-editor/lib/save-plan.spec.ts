import type { VariantMatchingBatchItemDto } from '@/lib/types/dto/matching';
import type {
  PricingRulesResponseDto,
  ReplacePricingRulesDto,
} from '@/lib/types/dto/products';
import type { EditorRow } from '../model/editor-row';
import { inheritMatching } from '../model/inherit-matching';
import { readSale, type FullPolicy } from '../model/sale-mode';
import {
  assignIds,
  findHeld,
  isSameContent,
  planHeld,
  planMatchings,
  planPrices,
  planStatuses,
  planVersion,
  readStored,
  type EditorForm,
  type SavedState,
} from './save-plan';
import { loadedFixture, versionFixture } from './version.fixture';

const POLICY: FullPolicy = {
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
    liveIdByKey: new Map(),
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
    versionInDoubt: false,
    rulesInDoubt: false,
    matchingsToSend: new Set(),
    unansweredMatchings: new Map(),
    conflicts: new Map(),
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

describe('예전에 무시로 표시한 매칭', () => {
  const ignored = (variantId: string): VariantMatchingBatchItemDto => ({
    variantId,
    exists: true,
    projection: null,
    hasPolicy: true,
    stockPolicy: POLICY,
    matching: {
      variantId,
      status: 'ignored',
      stockPolicy: POLICY,
      isGift: false,
      links: [{ skuId: 'old', skuName: 'old', quantity: 2 }],
      createdAt: '',
      updatedAt: '',
    },
  });
  const unset = { ...ignored('var-a'), hasPolicy: false, matching: null };
  const state = saved({
    liveIdByKey: new Map([['a', 'live-a']]),
    matchings: new Map([['var-a', { links: [], policy: POLICY }]]),
  });

  it('남아 있는 연결을 줄에 보여 주지 않는다', () => {
    expect(readStored(ignored('var-a'))).toMatchObject({
      sku: null,
      bundle: null,
      quantityPerSale: 1,
    });
    expect(readStored(inheritMatching(unset, ignored('live-a')))).toMatchObject(
      { sku: null }
    );
  });

  it('반영할 때도 연결이 없는 것으로 견줘 묻지 않고 내 연결을 보낸다', () => {
    const edited = form({
      rows: [row('a', { sku: { id: 'mine', name: 'mine' } })],
    });
    const plan = planHeld(
      { form: edited, saved: state },
      new Map([
        ['var-a', unset],
        ['live-a', ignored('live-a')],
      ])
    );

    expect(plan.refused).toEqual([]);
    expect(plan.changes).toMatchObject([
      { links: [{ skuId: 'mine', quantity: 1 }], expected: { links: [] } },
    ]);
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
        expectedPolicy: POLICY,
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
      form({
        rows: [
          row('a', { sku: { id: 's1', name: 's1' }, ...readSale(policy) }),
        ],
      }),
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

describe('isSameContent', () => {
  const image = (fileId: string, sortOrder: number, isPrimary = false) => ({
    id: `image-${fileId}`,
    versionId: 'ver-1',
    fileId,
    isPrimary,
    sortOrder,
    createdAt: '2026-01-01',
  });
  const withImages = (images: ReturnType<typeof image>[]) =>
    loadedFixture({ version: versionFixture({ images }) });
  const opened = withImages([
    image('a', 0, true),
    image('b', 0),
    image('c', 1),
  ]);

  it('같은 사진을 다시 저장해 줄 번호와 순서 값만 달라졌으면 같다고 본다', () => {
    const again = withImages(
      [image('c', 2), image('a', 0, true), image('b', 1)].map((item) => ({
        ...item,
        id: `again-${item.fileId}`,
        createdAt: '2026-02-02',
      }))
    );

    expect(isSameContent(opened, again)).toBe(true);
  });

  it.each([
    ['순서', [image('a', 0, true), image('c', 1), image('b', 2)]],
    ['대표 사진', [image('b', 0, true), image('a', 1), image('c', 2)]],
    ['파일', [image('a', 0, true), image('b', 1), image('d', 2)]],
    ['장수', [image('a', 0, true), image('b', 1)]],
  ])('%s가 달라졌으면 다르다고 본다', (_, images) => {
    expect(isSameContent(opened, withImages(images))).toBe(false);
  });

  it('같은 가격 규칙을 다시 저장해 번호와 시각만 달라졌으면 같다고 본다', () => {
    const { rules, ...rest } = loadedFixture();

    expect(
      isSameContent(
        { ...rest, rules },
        {
          ...rest,
          rules: rules && {
            ...rules,
            basePriceRules: rules.basePriceRules.map((rule) => ({
              ...rule,
              id: `again-${rule.id}`,
              createdAt: '2026-02-02',
              updatedAt: '2026-02-02',
            })),
          },
        }
      )
    ).toBe(true);
  });
});
