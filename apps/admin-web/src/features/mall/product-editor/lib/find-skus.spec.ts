import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { findSkuCandidates } from '../model/match-sku';
import { explainSkuError, findTakenNames, readSkusByName } from './find-skus';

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

it('쪽 사이에 전체 개수가 바뀌면 처음부터 한 번 더 읽는다', async () => {
  search
    .mockResolvedValueOnce({ items: names(0, 200), total: 250, q: '젤' })
    .mockResolvedValueOnce({ items: names(199, 249), total: 249, q: '젤' })
    .mockResolvedValueOnce({ items: names(0, 200), total: 249, q: '젤' })
    .mockResolvedValueOnce({ items: names(200, 249), total: 249, q: '젤' });

  expect(await readSkusByName('젤')).toHaveLength(249);
  expect(search).toHaveBeenCalledTimes(4);
});

it('두 번 다 바뀌면 실패로 알린다', async () => {
  let total = 250;
  search.mockImplementation(async ({ offset }) => ({
    items: names(offset, offset + 200),
    total: (total += 1),
    q: '젤',
  }));

  await expect(readSkusByName('젤')).rejects.toThrow();
  expect(search).toHaveBeenCalledTimes(4);
});

describe('서버처럼 이름 일부를 글자 그대로 찾을 때', () => {
  function serve(...stored: string[]) {
    search.mockImplementation(async ({ q }: { q: string }) => {
      const items = stored
        .filter((name) => name.toLowerCase().includes(q.toLowerCase()))
        .map((name) => ({ id: name, name, code: name }));

      return { items, total: items.length, q };
    });
  }

  it('맞는 재고는 모두 검색에 나온다', async () => {
    const stored = [
      '젤 Color 10ml [레드 / M]',
      '젤 color 10ML [m][레 드]',
      ' 젤 color 10ml [레드, M]',
      '젤color 10ml [레드 / M]',
      '젤 color 10ml 세트 [레드 / M]',
    ];
    const input = {
      productName: ' 젤 Color 10ml ',
      optionNames: ['레드', 'M'],
    };
    serve(...stored);
    const accepted = findSkuCandidates(
      input,
      stored.map((name) => ({ id: name, name }))
    );

    expect(accepted).toEqual(stored.slice(0, 3));
    expect(
      findSkuCandidates(input, await readSkusByName(input.productName))
    ).toEqual(accepted);
  });

  it('글자 하나의 가운데를 잘라 찾지 않는다', async () => {
    serve('젤 [😀]');

    expect(await findTakenNames(['젤 [😀]', '젤 [😁]'])).toHaveLength(1);
    expect(search.mock.calls[0][0].q).toBe('젤 [');

    await readSkusByName(`${'가'.repeat(199)}😀`);
    expect(search.mock.lastCall[0].q).toBe('가'.repeat(199));
  });

  it('이미 있는 이름만 그 재고와 함께 준다', async () => {
    serve('젤 [레드]', '젤 [레드] 구포장', '젤 [레드] ', '젤 [블루]');

    expect(await findTakenNames(['젤 [레드]', '젤 [그린]'])).toEqual([
      {
        name: '젤 [레드]',
        skus: [
          { id: '젤 [레드]', name: '젤 [레드]' },
          { id: '젤 [레드] ', name: '젤 [레드] ' },
        ],
      },
    ]);
    expect(search).toHaveBeenCalledTimes(1);
  });
});

it('검색을 모르는 서버의 목록은 결과로 쓰지 않는다', async () => {
  search.mockResolvedValue({ items: names(0, 1), total: 1 });

  const error = await readSkusByName('젤').catch((reason: unknown) => reason);

  expect(explainSkuError(error)).toBe(
    '서버가 아직 이 검색을 지원하지 않아서 재고를 찾지 못했어요.'
  );
});

it('권한이 없으면 없다고 알린다', () => {
  expect(explainSkuError({ statusCode: 403, message: '', response: {} })).toBe(
    '재고를 볼 권한이 없어서 찾지 못했어요.'
  );
});
