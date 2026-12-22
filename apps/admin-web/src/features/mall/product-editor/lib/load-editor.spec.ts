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

function node(id: string, status: 'draft' | 'active') {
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

function mockTree(status: 'draft' | 'active') {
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
    mockTree('active');

    await expect(loadEditor('m-1', 'ver-1')).resolves.toBeNull();
    expect(getById).not.toHaveBeenCalled();
  });

  it('읽는 사이에 이 버전이 판매를 시작했으면 지금 화면을 쓴다', async () => {
    getById.mockResolvedValue(versionFixture({ status: 'active' }));

    await expect(loadEditor('m-1', 'ver-1')).resolves.toBeNull();
  });

  it('읽는 사이에 다른 버전이 판매를 시작했으면 지금 화면을 쓴다', async () => {
    listByMaster.mockResolvedValueOnce([node('ver-1', 'draft')]);
    listByMaster.mockResolvedValueOnce([
      node('ver-1', 'draft'),
      node('ver-2', 'active'),
    ]);

    await expect(loadEditor('m-1', 'ver-1')).resolves.toBeNull();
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
