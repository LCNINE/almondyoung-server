import type { ChannelVariantRowDto } from '@/lib/types/dto/products';
import { fetchAllRows } from './export-xlsx';

const row = (i: number) => ({ variantId: `v${i}` }) as ChannelVariantRowDto;

describe('fetchAllRows', () => {
  it('200건씩 넘겨 가며 전체를 모은다', async () => {
    const all = Array.from({ length: 450 }, (_, i) => row(i));
    const fetchPage = jest.fn(
      async (q: { limit?: number; offset?: number }) => ({
        items: all.slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 0)),
        total: all.length,
        unlinkedCount: 0,
      })
    );

    const rows = await fetchAllRows(
      { salesChannelId: 'c1', sort: 'recent' },
      fetchPage
    );

    expect(rows).toHaveLength(450);
    expect(fetchPage.mock.calls.map(([q]) => q.offset)).toEqual([0, 200, 400]);
    expect(fetchPage.mock.calls[0][0]).toMatchObject({
      salesChannelId: 'c1',
      sort: 'recent',
      limit: 200,
    });
  });

  it('빈 결과면 한 번만 부른다', async () => {
    const fetchPage = jest.fn(async () => ({
      items: [],
      total: 0,
      unlinkedCount: 0,
    }));

    expect(await fetchAllRows({ salesChannelId: 'c1' }, fetchPage)).toEqual([]);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

describe('fetchAllRows 상한', () => {
  it('늘 꽉 찬 페이지가 오면 100쪽에서 멈추고 실패한다', async () => {
    const full = Array.from({ length: 200 }, (_, i) => row(i));
    const fetchPage = jest.fn(async () => ({
      items: full,
      total: Number.MAX_SAFE_INTEGER,
      unlinkedCount: 0,
    }));

    await expect(
      fetchAllRows({ salesChannelId: 'c1' }, fetchPage)
    ).rejects.toThrow('20000건');
    expect(fetchPage).toHaveBeenCalledTimes(100);
  });
});
