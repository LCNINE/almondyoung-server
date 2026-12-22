import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { explainSkuError, readSkusByName } from './find-skus';

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { searchAdvanced: jest.fn() },
}));

const search = jest.fn();

beforeEach(() => {
  search.mockReset();
  jest.mocked(skusClient.searchAdvanced).mockImplementation(search);
});

function names(from: number, to: number) {
  return Array.from({ length: to - from }, (_, index) => ({
    id: `s${from + index}`,
    name: `젤 [${from + index}]`,
    code: `C${from + index}`,
  }));
}

it('200개를 넘으면 끝까지 읽는다', async () => {
  search.mockImplementation(async ({ offset, limit }) => ({
    items: names(offset, Math.min(offset + limit, 450)),
    total: 450,
    q: '젤',
  }));

  const skus = await readSkusByName(' 젤 ');

  expect(skus).toHaveLength(450);
  expect(search.mock.calls.map(([query]) => query)).toEqual(
    [0, 200, 400].map((offset) => ({
      q: '젤',
      limit: 200,
      offset,
      sortBy: 'code',
      sortOrder: 'asc',
    }))
  );
});

it('중간 쪽을 읽지 못하면 읽은 만큼을 결과로 주지 않는다', async () => {
  search
    .mockResolvedValueOnce({ items: names(0, 200), total: 450, q: '젤' })
    .mockRejectedValueOnce(new Error('timeout'));

  await expect(readSkusByName('젤')).rejects.toThrow('timeout');
});

it('쪽이 겹쳐서 모자라면 다 읽은 것으로 치지 않는다', async () => {
  search
    .mockResolvedValueOnce({ items: names(0, 200), total: 201, q: '젤' })
    .mockResolvedValue({ items: names(199, 200), total: 201, q: '젤' });

  await expect(readSkusByName('젤')).rejects.toThrow();
});

it('검색을 모르는 서버의 목록은 결과로 쓰지 않는다', async () => {
  search.mockResolvedValue({ items: names(0, 1), total: 1 });

  const error = await readSkusByName('젤').catch((reason: unknown) => reason);

  expect(explainSkuError(error)).toBe(
    '서버가 아직 이 검색을 지원하지 않아서 재고를 찾지 못했어요.'
  );
});

it('권한이 없으면 없다고 알린다', () => {
  expect(explainSkuError({ response: { status: 403 } })).toBe(
    '재고를 볼 권한이 없어서 찾지 못했어요.'
  );
});
