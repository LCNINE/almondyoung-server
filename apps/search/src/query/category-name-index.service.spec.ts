import { OpenSearchService } from '../opensearch.service';
import { CategoryNameIndexService, normalizeCategoryName } from './category-name-index.service';

function bucketsOf(names: string[]) {
  return { body: { aggregations: { names: { buckets: names.map((key) => ({ key })) } } } };
}

describe('CategoryNameIndexService', () => {
  const NAMES = ['펌제', '립 브러쉬', 'MAST 마스트', 'mast 마스트', '젤'];
  let search: jest.Mock;
  let service: CategoryNameIndexService;

  beforeEach(() => {
    search = jest.fn().mockResolvedValue(bucketsOf(NAMES));
    const openSearch = { getProductsIndex: () => 'idx', getClient: () => ({ search }) } as unknown as OpenSearchService;
    service = new CategoryNameIndexService(openSearch);
  });

  it('소문자로 바꾸고 공백을 없앤다', () => {
    expect(normalizeCategoryName(' MAST  마스트 ')).toBe('mast마스트');
  });

  it('ready 전에는 빈 배열', () => {
    expect(service.resolve('펌제')).toEqual([]);
  });

  it('통째로 같은 이름을 돌려준다', async () => {
    await service.build();
    expect(service.resolve('펌제')).toEqual(['펌제']);
  });

  it('공백·대소문자를 무시한다', async () => {
    await service.build();
    expect(service.resolve('립브러쉬')).toEqual(['립 브러쉬']);
  });

  it('정규화가 같은 이름을 전부 돌려준다', async () => {
    await service.build();
    expect(service.resolve('Mast마스트').sort()).toEqual(['MAST 마스트', 'mast 마스트']);
  });

  it('부분 일치는 안 한다', async () => {
    await service.build();
    expect(service.resolve('브러쉬')).toEqual([]);
  });

  it('2글자 미만은 안 맞춘다', async () => {
    await service.build();
    expect(service.resolve('젤')).toEqual([]);
  });

  it('집계 실패는 삼키고 기존 목록을 지킨다', async () => {
    await service.build();
    search.mockRejectedValueOnce(new Error('down'));
    await expect(service.build()).resolves.toBeUndefined();
    expect(service.resolve('펌제')).toEqual(['펌제']);
  });

  it('집계 요청은 status=active 인 문서의 category_names.keyword terms 다', async () => {
    await service.build();
    const request = search.mock.calls[0][0];
    expect(request.index).toBe('idx');
    expect(request.body.size).toBe(0);
    expect(request.body.query).toEqual({ term: { status: 'active' } });
    expect(request.body.aggs.names.terms.field).toBe('category_names.keyword');
    expect(request.body.aggs.names.terms.size).toBeGreaterThanOrEqual(2000);
  });

  it('방금 읽었으면 다시 읽지 않고, 실패했으면 1분 뒤 다시 읽는다', async () => {
    jest.useFakeTimers();
    try {
      search.mockRejectedValueOnce(new Error('down'));
      await service.refreshIfStale();
      await service.refreshIfStale();
      expect(search).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(60 * 1000);
      await service.refreshIfStale();
      expect(search).toHaveBeenCalledTimes(2);
      expect(service.resolve('펌제')).toEqual(['펌제']);

      jest.advanceTimersByTime(29 * 60 * 1000);
      await service.refreshIfStale();
      expect(search).toHaveBeenCalledTimes(2);

      jest.advanceTimersByTime(60 * 1000);
      await service.refreshIfStale();
      expect(search).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });
});
