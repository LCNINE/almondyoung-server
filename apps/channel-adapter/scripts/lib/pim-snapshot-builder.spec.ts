import { PimSnapshotBuilder } from './pim-snapshot-builder';

type FakePimDb = ((strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>) & {
  end: jest.Mock;
};

const masterRows = [
  {
    master_id: 'master-1',
    version_id: 'version-1',
    version: 7,
    name: 'Constrained Product',
    status: 'active',
    is_wholesale_only: false,
    hide_membership_price_for_non_members: true,
    is_visible_to_members_only: true,
    is_membership_only: false,
  },
];

const variantRows = [
  {
    master_id: 'master-1',
    version_id: 'version-1',
    variant_id: 'variant-1',
    variant_name: 'Default',
    variant_code: 'SKU-1',
    is_default: true,
    status: 'active',
    base_price: '10000',
    option_combination: [],
  },
];

function createFakePimDb(purchaseConstraintRows: unknown[] = [], masterOverrides: Record<string, unknown> = {}): FakePimDb {
  const query = jest.fn(async (strings: TemplateStringsArray, ..._values: unknown[]): Promise<unknown[]> => {
    const sql = strings.join(' ');

    // queryMasters 의 targetMasterIds 조건부 필터는 조회가 아니라 *SQL 조각*으로
    // 들어온다 — targetMasterIds 가 없으면 빈 태그드 템플릿(pimDb``)이다.
    // 아래 throw 는 남겨 둔다: 그게 다음번 쿼리 드리프트를 잡아주는 안전망이다.
    if (sql.trim() === '' || sql.includes('AND pm.id = ANY')) {
      return [];
    }

    if (sql.includes('FROM product_masters pm')) {
      return masterRows.map((row) => ({ ...row, ...masterOverrides }));
    }

    if (sql.includes('FROM product_master_categories pmc')) {
      return [];
    }

    if (sql.includes('FROM product_master_variants pmv')) {
      return variantRows;
    }

    if (sql.includes('FROM product_master_option_groups pmog')) {
      return [];
    }

    if (sql.includes('FROM product_master_purchase_constraints pmpc')) {
      return purchaseConstraintRows;
    }

    throw new Error(`Unexpected query: ${sql}`);
  });

  // 호출 시그니처와 end 를 한 번에 갖춘 객체를 만든 뒤 좁힌다.
  // jest.fn() 결과에 나중에 end 를 붙이면 캐스트 시점에 형태가 안 맞는다.
  return Object.assign(query, { end: jest.fn() }) as unknown as FakePimDb;
}

describe('PimSnapshotBuilder', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('includes purchaseConstraint when DB rows exist', async () => {
    const pimDb = createFakePimDb([
      {
        master_id: 'master-1',
        version_id: 'version-1',
        requires_membership: true,
        lifetime_quantity_limit: 3,
      },
    ]);
    const builder = new PimSnapshotBuilder(pimDb as any);

    const snapshots = await builder.fetchActiveMasters(10, 0);

    expect(snapshots[0].purchaseConstraint).toEqual({
      requiresMembership: true,
      lifetimeQuantityLimit: 3,
    });
    expect(snapshots[0].hideMembershipPriceForNonMembers).toBe(true);
    expect(snapshots[0].isMembershipOnly).toBe(true);
    expect(snapshots[0].isVisibleToMembersOnly).toBe(true);
  });

  it('leaves purchaseConstraint undefined when no purchase constraint row exists', async () => {
    const pimDb = createFakePimDb();
    const builder = new PimSnapshotBuilder(pimDb as any);

    const snapshots = await builder.fetchActiveMasters(10, 0);

    expect(snapshots[0].purchaseConstraint).toBeUndefined();
  });

  it('carries version addons sorted by sortOrder and isAddonOnly', async () => {
    const pimDb = createFakePimDb([], {
      is_addon_only: true,
      addons: [
        { masterId: 'm-b', variantId: 'v-b', label: null, sortOrder: 2 },
        { masterId: 'm-a', variantId: 'v-a', label: '선물 포장', sortOrder: 1 },
      ],
    });
    const builder = new PimSnapshotBuilder(pimDb as any);

    const snapshots = await builder.fetchActiveMasters(10, 0);

    expect(snapshots[0].isAddonOnly).toBe(true);
    expect(snapshots[0].addons?.map((addon) => addon.variantId)).toEqual(['v-a', 'v-b']);
  });
});
