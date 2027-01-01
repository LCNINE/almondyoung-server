import { matchingClient } from '@/lib/api/domains/matching/matching.client';
import { products } from '@/lib/api/domains';
import { loadEditor } from './load-editor';
import { trackWrite } from './open-writes';
import { loadedFixture, versionFixture } from './version.fixture';

jest.mock('@/lib/api/domains', () => ({
  products: {
    versions: { listByMaster: jest.fn(), getById: jest.fn() },
    pricing: { versions: { getRules: jest.fn() } },
  },
}));
jest.mock('@/lib/api/domains/matching/matching.client', () => ({
  matchingClient: { getVariantMatchingBatch: jest.fn() },
}));

const listByMaster = jest.mocked(products.versions.listByMaster);
const getById = jest.mocked(products.versions.getById);
const getRules = jest.mocked(products.pricing.versions.getRules);
const getMatchings = jest.mocked(matchingClient.getVariantMatchingBatch);
const loaded = loadedFixture();
const denied = Object.assign(new Error('denied'), {
  response: { status: 403 },
});

function node(id: string, status: 'draft' | 'active' | 'inactive') {
  return {
    id,
    masterId: 'm-1',
    version: 1,
    status,
    name: '',
    parentVersionId: null,
    children: [],
    createdAt: '',
    updatedAt: '',
  };
}

function mockTree(status: 'draft' | 'active' | 'inactive') {
  listByMaster.mockResolvedValue([node('ver-1', status)]);
}

beforeEach(() => {
  jest.resetAllMocks();
  mockTree('draft');
  getById.mockResolvedValue(loaded.version);
  getRules.mockResolvedValue(loaded.rules ?? Promise.reject(denied));
  getMatchings.mockResolvedValue({ data: loaded.matchings ?? [] });
});

describe('loadEditor', () => {
  it('버전, 가격, 재고 연결을 함께 읽는다', async () => {
    await expect(loadEditor('m-1', 'ver-1')).resolves.toEqual(loaded);
  });

  it('새 화면을 쓰지 않는 버전이면 나머지를 읽지 않는다', async () => {
    mockTree('inactive');

    await expect(loadEditor('m-1', 'ver-1')).resolves.toBeNull();
    expect(getById).not.toHaveBeenCalled();
  });

  it.each([
    ['디지털 상품', { fulfillmentKind: 'digital' as const }],
    ['일괄 세션 드래프트', { bulkSessionId: 'bulk-1' }],
  ])('판매 중 버전이 없어도 %s는 새 화면을 쓰지 않는다', async (_, change) => {
    getById.mockResolvedValue(versionFixture(change));

    await expect(loadEditor('m-1', 'ver-1')).resolves.toBeNull();
  });

  it('읽는 사이에 판매 중 버전이 바뀌면 섞인 내용을 열지 않는다', async () => {
    listByMaster.mockResolvedValueOnce([node('ver-1', 'draft')]);
    listByMaster.mockResolvedValueOnce([
      node('ver-1', 'draft'),
      node('ver-2', 'active'),
    ]);

    await expect(loadEditor('m-1', 'ver-1')).rejects.toThrow();

    mockTree('draft');
    getById.mockResolvedValue(versionFixture({ status: 'active' }));

    await expect(loadEditor('m-1', 'ver-1')).rejects.toThrow();
  });

  it('떠난 편집 화면이 이미 보낸 저장이 끝난 뒤에 읽는다', async () => {
    let fail: (error: Error) => void = () => undefined;
    const write = trackWrite(
      'm-1',
      () => undefined,
      () =>
        new Promise((_, reject) => {
          fail = reject;
        })
    ).catch(() => undefined);
    const loading = loadEditor('m-1', 'ver-1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listByMaster).not.toHaveBeenCalled();

    fail(new Error('timeout'));
    await write;

    await expect(loading).resolves.toEqual(loaded);
  });

  it('볼 권한이 없는 것은 null 로 두고, 다른 실패는 실패로 알린다', async () => {
    getMatchings.mockRejectedValueOnce(denied);

    await expect(loadEditor('m-1', 'ver-1')).resolves.toMatchObject({
      matchings: null,
    });

    getMatchings.mockRejectedValueOnce(new Error('network'));

    await expect(loadEditor('m-1', 'ver-1')).rejects.toThrow('network');
  });

  it('재고 연결은 500개씩 나눠 읽는다', async () => {
    const [variant] = versionFixture().variants;
    const variants = Array.from({ length: 501 }, (_, index) => ({
      ...variant,
      id: `var-${index}`,
    }));

    getById.mockResolvedValue(versionFixture({ variants }));

    await loadEditor('m-1', 'ver-1');

    expect(getMatchings.mock.calls.map(([ids]) => ids.length)).toEqual([
      500, 1,
    ]);
  });
});

describe('판매 중 상품', () => {
  const DEFAULT_POLICY = {
    preStockSellable: true,
    alwaysSellableZeroStock: false,
  };
  const active = versionFixture({ status: 'active' });

  function mockLive(draft = versionFixture({ id: 'ver-2' })) {
    listByMaster.mockResolvedValue([
      { ...node('ver-1', 'active'), children: [node('ver-2', 'draft')] },
    ]);
    getById.mockImplementation(async (_masterId, versionId) =>
      versionId === 'ver-1' ? active : draft
    );
  }

  it('버전을 고르지 않으면 판매 중 버전을 열고 드래프트를 알려 준다', async () => {
    mockLive();
    const result = await loadEditor('m-1', null);

    expect(result?.version.id).toBe('ver-1');
    expect(result?.live?.version.id).toBe('ver-1');
    expect(result?.drafts?.map((draft) => draft.id)).toEqual(['ver-2']);
  });

  it('드래프트를 열면 판매 중 버전도 함께 읽는다', async () => {
    mockLive();
    const result = await loadEditor('m-1', 'ver-2');

    expect(result?.version.id).toBe('ver-2');
    expect(result?.live?.version.id).toBe('ver-1');
  });

  it('디지털 상품과 일괄 세션이 잠근 드래프트는 지금 화면을 쓴다', async () => {
    mockLive(versionFixture({ id: 'ver-2', fulfillmentKind: 'digital' }));
    await expect(loadEditor('m-1', 'ver-2')).resolves.toBeNull();

    mockLive(versionFixture({ id: 'ver-2', bulkSessionId: 'bulk-1' }));
    await expect(loadEditor('m-1', 'ver-2')).resolves.toBeNull();
  });

  it('연결이 없는 복제 옵션은 반영할 때 물려받을 연결을 보여 준다', async () => {
    const [first, second] = active.variants;
    mockLive(
      versionFixture({
        id: 'ver-2',
        variants: [{ ...first, id: 'clone-1' }, second],
      })
    );
    getMatchings.mockImplementation(async (ids) => ({
      data: ids.map((variantId) => {
        const item = loaded.matchings?.find(
          (matching) => matching.variantId === variantId
        );

        return (
          item ?? {
            variantId,
            exists: true,
            matching: null,
            stockPolicy: DEFAULT_POLICY,
            projection: null,
          }
        );
      }),
    }));

    const result = await loadEditor('m-1', 'ver-2');
    const [clone] = result?.matchings ?? [];

    expect(clone.variantId).toBe('clone-1');
    expect(clone.matching?.links?.[0].skuId).toBe('sku-var-1');
    expect(clone.stockPolicy).toEqual(loaded.matchings?.[0].stockPolicy);
  });

  describe('복제 옵션이 반영할 때 물려받을 판매 방식', () => {
    const SOLD_OUT = {
      ...DEFAULT_POLICY,
      availabilityOverride: 'manual_out_of_stock' as const,
      comingSoonDate: null,
      restockDate: '2099-01-01',
      restockApproximate: false,
      discontinuing: false,
    };
    const BACKORDER = {
      ...SOLD_OUT,
      availabilityOverride: null,
      restockDate: null,
    };
    const STOCK_BOUND = { ...BACKORDER, preStockSellable: false };
    const [first, second] = active.variants;
    const [liveMatching] = loaded.matchings ?? [];

    type Served = Partial<NonNullable<typeof loaded.matchings>[number]>;

    async function loadClone(clone: Served, live: Served) {
      mockLive(
        versionFixture({
          id: 'ver-2',
          variants: [{ ...first, id: 'clone-1' }, second],
        })
      );
      getMatchings.mockImplementation(async (ids) => ({
        data: ids.map((variantId) => ({
          variantId,
          exists: true,
          matching: null,
          stockPolicy: BACKORDER,
          projection: null,
          ...(variantId === 'clone-1' ? clone : {}),
          ...(variantId === first.id ? live : {}),
        })),
      }));

      const result = await loadEditor('m-1', 'ver-2');

      return result?.matchings?.[0];
    }

    it('직접 저장한 기본 판매 방식은 판매 중 옵션의 품절 표시로 덮지 않는다', async () => {
      const clone = await loadClone(
        { hasPolicy: true, stockPolicy: BACKORDER },
        { hasPolicy: true, stockPolicy: SOLD_OUT }
      );

      expect(clone?.stockPolicy).toEqual(BACKORDER);
    });

    it('판매 정책을 저장한 적이 없으면 판매 중 옵션의 것을 물려받는다', async () => {
      const clone = await loadClone(
        { hasPolicy: false, stockPolicy: BACKORDER },
        { hasPolicy: true, stockPolicy: SOLD_OUT }
      );

      expect(clone?.stockPolicy).toEqual(SOLD_OUT);
    });

    it('판매 중 옵션에도 판매 정책이 없으면 그대로 둔다', async () => {
      const clone = await loadClone(
        { hasPolicy: false, stockPolicy: BACKORDER },
        { hasPolicy: false, stockPolicy: STOCK_BOUND }
      );

      expect(clone?.stockPolicy).toEqual(BACKORDER);
    });

    it('연결이 이미 있어도 판매 정책은 따로 물려받고, 재고 없이 파는 값은 자기 연결의 것을 쓴다', async () => {
      const clone = await loadClone(
        {
          hasPolicy: false,
          matching: liveMatching.matching,
          stockPolicy: STOCK_BOUND,
        },
        { hasPolicy: true, stockPolicy: SOLD_OUT }
      );

      expect(clone?.stockPolicy).toEqual({
        ...SOLD_OUT,
        preStockSellable: false,
      });
    });

    it('연결을 물려받으면 재고 없이 파는 값은 그 연결의 것이고 나머지는 직접 저장한 값이다', async () => {
      const clone = await loadClone(
        { hasPolicy: true, stockPolicy: BACKORDER },
        {
          hasPolicy: true,
          matching: liveMatching.matching,
          stockPolicy: { ...SOLD_OUT, preStockSellable: false },
        }
      );

      expect(clone?.matching?.variantId).toBe('clone-1');
      expect(clone?.stockPolicy).toEqual(STOCK_BOUND);
    });

    it('서버가 행이 있는지 알려 주지 않으면 지금처럼 기본값일 때만 물려받는다', async () => {
      const inherited = await loadClone(
        { stockPolicy: BACKORDER },
        { stockPolicy: SOLD_OUT }
      );
      const kept = await loadClone(
        { stockPolicy: STOCK_BOUND },
        { stockPolicy: SOLD_OUT }
      );

      expect(inherited?.stockPolicy).toEqual(SOLD_OUT);
      expect(kept?.stockPolicy).toEqual(STOCK_BOUND);
    });
  });
});
