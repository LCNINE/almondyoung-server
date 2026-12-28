import { versionsClient } from './versions.client';
import { client } from '../../client';

jest.mock('../../client', () => ({
  client: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
  },
}));

jest.mock(
  '@/const',
  () => ({
    ALMONDYOUNG_API_BASE_URL: '/api',
  }),
  { virtual: true }
);

describe('versionsClient variant editing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .mocked(client.put)
      .mockResolvedValue({ data: { variantId: 'variant-new', cowed: true } });
  });

  it('updates a draft variant through the version-scoped endpoint', async () => {
    await versionsClient.updateVariant('master-1', 'version-1', 'variant-1', {
      variantName: 'Edited',
      status: 'inactive',
      displayOrder: 2,
    });

    expect(client.put).toHaveBeenCalledWith(
      expect.stringContaining(
        '/masters/master-1/versions/version-1/variants/variant-1'
      ),
      {
        variantName: 'Edited',
        status: 'inactive',
        displayOrder: 2,
      }
    );
  });

  it('bulk updates draft variants through the version-scoped endpoint', async () => {
    await versionsClient.bulkUpdateVariants('master-1', 'version-1', {
      updates: [
        { id: 'variant-1', status: 'inactive' },
        { id: 'variant-2', status: 'inactive' },
      ],
    });

    expect(client.put).toHaveBeenCalledWith(
      expect.stringContaining(
        '/masters/master-1/versions/version-1/variants/bulk'
      ),
      {
        updates: [
          { id: 'variant-1', status: 'inactive' },
          { id: 'variant-2', status: 'inactive' },
        ],
      }
    );
  });
});

describe('versionsClient lifecycle actions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(client.patch).mockResolvedValue({
      data: { message: 'Version published successfully' },
    });
    jest.mocked(client.delete).mockResolvedValue({
      data: { success: true, message: 'Draft version deleted successfully' },
    });
  });

  it('publishes a version through the Core lifecycle endpoint', async () => {
    await versionsClient.publish('master-1', 'version-1');

    expect(client.patch).toHaveBeenCalledWith(
      expect.stringContaining('/masters/master-1/versions/version-1/publish')
    );
  });

  it('비교한 판매 중 버전을 함께 보내 그 사이 바뀌었으면 발행을 막는다', async () => {
    await versionsClient.publish('master-1', 'version-1', {
      expectedActiveVersionId: 'active-1',
    });

    expect(client.patch).toHaveBeenCalledWith(
      expect.stringContaining('/masters/master-1/versions/version-1/publish'),
      { expectedActiveVersionId: 'active-1' }
    );
  });

  it('첫 판매는 판매 중인 버전이 없어야 한다는 뜻으로 null 을 보낸다', async () => {
    await versionsClient.publish('master-1', 'version-1', {
      expectedActiveVersionId: null,
    });

    expect(client.patch).toHaveBeenCalledWith(expect.any(String), {
      expectedActiveVersionId: null,
    });
  });

  it('미뤄 둔 재고 연결과 판매 방식을 같은 요청에 싣고, 빈 목록도 그대로 보내 다시 보낼 수 있는 요청임을 알린다', async () => {
    const heldStock = [
      {
        variantId: 'variant-1',
        policy: { discontinuing: true },
        expected: { policy: { discontinuing: false } },
      },
    ];

    await versionsClient.publish('master-1', 'version-1', {
      expectedActiveVersionId: 'active-1',
      heldStock,
    });
    await versionsClient.publish('master-1', 'version-1', {
      expectedActiveVersionId: 'active-1',
      heldStock: [],
    });

    expect(
      jest.mocked(client.patch).mock.calls.map(([, body]) => body)
    ).toEqual([
      { expectedActiveVersionId: 'active-1', heldStock },
      { expectedActiveVersionId: 'active-1', heldStock: [] },
    ]);
  });

  it('화면에서 본 드래프트 작성자를 함께 보내고, 모르면 보내지 않는다', async () => {
    for (const expectedOwnerId of ['me', null, undefined]) {
      await versionsClient.publish('master-1', 'version-1', {
        expectedActiveVersionId: null,
        expectedOwnerId,
      });
    }

    expect(
      jest.mocked(client.patch).mock.calls.map(([, body]) => body)
    ).toEqual([
      { expectedActiveVersionId: null, expectedOwnerId: 'me' },
      { expectedActiveVersionId: null, expectedOwnerId: null },
      { expectedActiveVersionId: null },
    ]);
  });

  it('화면에서 본 작성자를 보내 다른 직원의 드래프트를 이어받는다', async () => {
    jest
      .mocked(client.post)
      .mockResolvedValue({ data: { id: 'version-1', draftOwnerId: 'me' } });

    await expect(
      versionsClient.takeOver('master-1', 'version-1', 'staff-1')
    ).resolves.toEqual({ id: 'version-1', draftOwnerId: 'me' });
    await versionsClient.takeOver('master-1', 'version-1', null);

    expect(jest.mocked(client.post).mock.calls).toEqual([
      [
        expect.stringContaining(
          '/masters/master-1/versions/version-1/take-over'
        ),
        { expectedOwnerId: 'staff-1' },
      ],
      [expect.any(String), { expectedOwnerId: null }],
    ]);
  });

  it('deletes a draft version through the Core draft delete endpoint', async () => {
    await versionsClient.deleteDraft('master-1', 'version-1');

    expect(client.delete).toHaveBeenCalledWith(
      expect.stringContaining('/masters/master-1/versions/version-1')
    );
  });
});

describe('versionsClient.listMyDrafts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(client.get).mockResolvedValue({
      data: { data: [], total: 0, page: 1, limit: 20 },
    });
  });

  it('lists my drafts through the versions/my-drafts endpoint with query params', async () => {
    await versionsClient.listMyDrafts({
      page: 2,
      q: '가방',
      sort: 'updatedAt',
      order: 'desc',
    });

    expect(client.get).toHaveBeenCalledWith(
      expect.stringContaining('/versions/my-drafts'),
      {
        params: {
          page: 2,
          limit: undefined,
          q: '가방',
          sort: 'updatedAt',
          order: 'desc',
        },
      }
    );
  });
});
