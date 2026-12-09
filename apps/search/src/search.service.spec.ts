import { Test, TestingModule } from '@nestjs/testing';
import { ProductIndexService } from './product-index.service';
import { SearchKeywordService } from './search-keyword.service';
import { deriveSearchId } from './behavior/search-identity';
import { SearchService } from './search.service';

describe('SearchService', () => {
  let service: SearchService;
  let productIndexService: jest.Mocked<ProductIndexService>;
  let searchKeywordService: jest.Mocked<SearchKeywordService>;

  const mockSearchResponse = {
    items: [],
    pagination: {
      page: 1,
      size: 20,
      total: 3,
      totalPages: 1,
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        {
          provide: ProductIndexService,
          useValue: {
            searchProducts: jest.fn().mockResolvedValue(mockSearchResponse),
          },
        },
        {
          provide: SearchKeywordService,
          useValue: {
            recordSearchKeyword: jest.fn().mockResolvedValue(undefined),
            getTrendingKeywords: jest.fn(),
            suggestKeywords: jest.fn(),
            getRelatedKeywords: jest.fn().mockResolvedValue([]),
          },
        },
      ],
    }).compile();

    service = module.get(SearchService);
    productIndexService = module.get(ProductIndexService);
    searchKeywordService = module.get(SearchKeywordService);
  });

  it('records keyword when q exists and page is first page', async () => {
    await expect(service.searchProducts({ q: '선크림', page: 1, size: 20 } as any)).resolves.toEqual(
      mockSearchResponse,
    );

    expect(productIndexService.searchProducts).toHaveBeenCalled();
    expect(searchKeywordService.recordSearchKeyword).toHaveBeenCalledWith('선크림', 3, undefined, {
      shownCount: 3,
      dictionaryApplied: false,
    });
  });

  it('does not record keyword when q is empty', async () => {
    await service.searchProducts({ q: '   ', page: 1, size: 20 } as any);
    expect(searchKeywordService.recordSearchKeyword).not.toHaveBeenCalled();
  });

  it('오타를 고쳐서 찾은 검색은 0건과 함께 고쳐 찾은 말·건수를 남긴다', async () => {
    productIndexService.searchProducts.mockResolvedValue({
      ...mockSearchResponse,
      resolution: 'spell',
      correctedQuery: '테이프',
      keywordMatchCount: 0,
      correctedMatchCount: 46,
    } as any);

    await service.searchProducts({ q: '테잎', page: 1, size: 20 } as any);

    expect(searchKeywordService.recordSearchKeyword).toHaveBeenCalledWith(
      '테잎',
      0,
      { query: '테이프', count: 46 },
      { shownCount: 3, dictionaryApplied: false },
    );
  });

  it('영타로 찾은 검색은 찾은 건수만 남긴다 — 찾을 줄 아는 말이다', async () => {
    productIndexService.searchProducts.mockResolvedValue({
      ...mockSearchResponse,
      resolution: 'qwerty',
      correctedQuery: '테이프',
      keywordMatchCount: 46,
    } as any);

    await service.searchProducts({ q: 'xpdlvm', page: 1, size: 20 } as any);

    expect(searchKeywordService.recordSearchKeyword).toHaveBeenCalledWith('xpdlvm', 46, undefined, {
      shownCount: 3,
      dictionaryApplied: false,
    });
  });

  it('track=false 면 남기지 않는다', async () => {
    await service.searchProducts({ q: '선크림', page: 1, size: 20, track: false } as any);
    expect(searchKeywordService.recordSearchKeyword).not.toHaveBeenCalled();
  });

  it('does not record keyword on pages after first page', async () => {
    await service.searchProducts({ q: '선크림', page: 2, size: 20 } as any);
    expect(searchKeywordService.recordSearchKeyword).not.toHaveBeenCalled();
  });

  it('연관검색어를 조회해 응답에 붙인다', async () => {
    searchKeywordService.getRelatedKeywords.mockResolvedValue(['선크림추천', '수분선크림']);

    const response = await service.searchProducts({ q: '선크림', page: 1, size: 20 } as any);

    expect(searchKeywordService.getRelatedKeywords).toHaveBeenCalledWith('선크림', expect.any(Number));
    expect(response.relatedKeywords).toEqual(['선크림추천', '수분선크림']);
  });

  // 교정 전 "tpwp" 로는 아무것도 안 걸린다 — 교정어로 찾아야 한다.
  it('교정된 검색어가 있으면 그쪽으로 연관검색어를 찾는다', async () => {
    productIndexService.searchProducts.mockResolvedValue({
      ...mockSearchResponse,
      correctedQuery: '세제',
    } as any);
    searchKeywordService.getRelatedKeywords.mockResolvedValue(['세탁세제']);

    await service.searchProducts({ q: 'tpwp', page: 1, size: 20 } as any);

    expect(searchKeywordService.getRelatedKeywords).toHaveBeenCalledWith('세제', expect.any(Number));
  });

  it('연관검색어가 없으면 필드를 붙이지 않는다', async () => {
    searchKeywordService.getRelatedKeywords.mockResolvedValue([]);

    const response = await service.searchProducts({ q: '선크림', page: 1, size: 20 } as any);

    expect(response).not.toHaveProperty('relatedKeywords');
  });

  // 연관검색어는 부가 정보라 실패해도 검색 결과는 나가야 한다.
  it('연관검색어 조회가 실패해도 검색 결과를 반환한다', async () => {
    searchKeywordService.getRelatedKeywords.mockRejectedValue(new Error('opensearch down'));

    const response = await service.searchProducts({ q: '선크림', page: 1, size: 20 } as any);

    expect(response).toEqual(mockSearchResponse);
  });

  it('키워드가 없으면 연관검색어를 조회하지 않는다', async () => {
    await service.searchProducts({ q: '   ', page: 1, size: 20 } as any);
    expect(searchKeywordService.getRelatedKeywords).not.toHaveBeenCalled();
  });

  describe('검색 식별값', () => {
    const VISIT = '3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90';

    it('방문 값이 있으면 검색 식별값을 돌려주고 기록에 함께 남긴다', async () => {
      productIndexService.searchProducts.mockResolvedValue({
        items: [],
        pagination: { page: 1, size: 20, total: 7, totalPages: 1 },
        resolution: 'original',
        keywordMatchCount: 7,
        dictionaryApplied: true,
      });
      const res = await service.searchProducts({ q: ' 테이프 ', page: 1, size: 20, sort: 'relevance', visitId: VISIT });
      expect(res.searchId).toBe(deriveSearchId(VISIT, '테이프'));
      expect(searchKeywordService.recordSearchKeyword).toHaveBeenCalledWith(' 테이프 ', 7, undefined, {
        shownCount: 7,
        dictionaryApplied: true,
        visitId: VISIT,
        searchId: res.searchId,
      });
    });

    it('오타를 고쳐 찾으면 result 는 0 이어도 shownCount 는 손님이 본 건수다', async () => {
      productIndexService.searchProducts.mockResolvedValue({
        items: [],
        pagination: { page: 1, size: 20, total: 46, totalPages: 3 },
        resolution: 'spell',
        correctedQuery: '테이프',
        keywordMatchCount: 0,
        correctedMatchCount: 46,
      });
      await service.searchProducts({ q: '테잎', page: 1, size: 20, sort: 'relevance' });
      expect(searchKeywordService.recordSearchKeyword).toHaveBeenCalledWith(
        '테잎',
        0,
        { query: '테이프', count: 46 },
        { shownCount: 46, dictionaryApplied: false },
      );
    });

    it('방문 값이 없으면 searchId 가 없고 검색은 그대로다', async () => {
      const res = await service.searchProducts({ q: '테이프', page: 1, size: 20, sort: 'relevance' });
      expect(res.searchId).toBeUndefined();
    });

    it('2페이지도 같은 searchId 를 돌려주지만 기록은 남기지 않는다', async () => {
      const res = await service.searchProducts({ q: '테이프', page: 2, size: 20, sort: 'relevance', visitId: VISIT });
      expect(res.searchId).toBe(deriveSearchId(VISIT, '테이프'));
      expect(searchKeywordService.recordSearchKeyword).not.toHaveBeenCalled();
    });

    it('검색어가 없으면 방문 값이 있어도 searchId 가 없다', async () => {
      const res = await service.searchProducts({ page: 1, size: 20, sort: 'relevance', visitId: VISIT });
      expect(res.searchId).toBeUndefined();
    });
  });
});
