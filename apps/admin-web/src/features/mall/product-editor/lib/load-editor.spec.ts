import { matchingClient } from '@/lib/api/domains/matching/matching.client';
import { products } from '@/lib/api/domains';
import { loadEditor } from './load-editor';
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
});
