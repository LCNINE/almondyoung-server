import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ProductIndexService } from './product-index.service';
import { CategoryNameIndexService } from './query/category-name-index.service';
import { SearchDictionaryService } from './query/search-dictionary.service';
import { SearchDictionaryRepository } from './dictionary/search-dictionary.repository';
import { OpenSearchService } from './opensearch.service';
import { EmbeddingService } from './embedding.service';
import { SpellCorrectionService } from './spell-correction.service';

// 사전은 읽기 전엔 비어 있다 — 풀이가 필요한 스펙만 load() 로 채운다.
const dictionaryRows = [
  { kind: 'group', sourceTerm: null, terms: ['알콜', '알코올', '에탄올'] },
  { kind: 'group', sourceTerm: null, terms: ['글루', '접착제'] },
];
const dictionaryRepository = {
  provide: SearchDictionaryRepository,
  useValue: { findActive: jest.fn().mockResolvedValue(dictionaryRows) },
};

// 교정 없음이 기본 — 0건 재검색 경로가 다른 스펙에 끼어들지 않게 한다.
function makeCategoryNameIndexService(resolve: (keyword: string) => string[] = () => []) {
  return {
    build: jest.fn().mockResolvedValue(undefined),
    refreshIfStale: jest.fn().mockResolvedValue(undefined),
    resolve: jest.fn(resolve),
  };
}

function makeSpellCorrectionService(suggestion: string | null = null) {
  return {
    buildDictionary: jest.fn().mockResolvedValue(undefined),
    suggest: jest.fn().mockReturnValue(suggestion),
    segment: jest.fn().mockReturnValue(null),
    refreshIfStale: jest.fn().mockResolvedValue(undefined),
  };
}

// 벡터 없음이 기본 — 키워드 경로만 검증하는 스펙들이 벡터 융합에 영향받지 않게 한다.
function makeEmbeddingService(vector: number[] | null = null) {
  return { enabled: vector !== null, embedQuery: jest.fn().mockResolvedValue(vector) };
}

const MASTER_ID = '550e8400-e29b-41d4-a716-446655440000';

// nori 토큰을 흉내낸다 — 기본은 뭉갬 없음(원문 그대로 한 토큰).
function makeAnalyzeMock(tokens?: string[]) {
  return jest.fn(({ body }: any) => {
    const text: string = body.text;
    const result = tokens ?? [text.replace(/\s+/g, '')];
    return Promise.resolve({ body: { tokens: result.map((token) => ({ token })) } });
  });
}

function searchResponse(hits: any[], total = hits.length, keywordTotal = total) {
  return {
    body: {
      hits: { hits, total: { value: total } },
      aggregations: { keyword_pool: { matches: { doc_count: keywordTotal } } },
    },
  };
}

function makeOpenSearchClient(
  overrides: Partial<{
    exists: any;
    create: any;
    update: any;
    delete: any;
    search: any;
    putMapping: any;
    analyze: any;
  }> = {},
) {
  const client = {
    indices: {
      exists: jest.fn().mockResolvedValue({ body: true }),
      create: jest.fn().mockResolvedValue({}),
      putMapping: jest.fn().mockResolvedValue({}),
      analyze: overrides.analyze ?? makeAnalyzeMock(),
    },
    update: jest.fn().mockResolvedValue({}),
    delete: jest.fn().mockResolvedValue({}),
    search: jest.fn().mockResolvedValue(searchResponse([])),
    mget: jest.fn(),
    ...overrides,
  };
  client.mget.mockImplementation(async ({ body }) => {
    const responses = await Promise.all(client.search.mock.results.map((result) => result.value));
    const hits = responses.flatMap((response) => response.body.hits.hits);
    return {
      body: {
        docs: body.docs.map(({ _id }) => {
          const hit = hits.find((candidate) => candidate._id === _id);
          return { _id, found: Boolean(hit), _source: hit?._source };
        }),
      },
    };
  });
  return client;
}

function makeOpenSearchService(client: ReturnType<typeof makeOpenSearchClient>) {
  return {
    getClient: jest.fn().mockReturnValue(client),
    getProductsIndex: jest.fn().mockReturnValue('search_products'),
  };
}

function makeConfigService(values?: string | Record<string, string>) {
  const configValues = typeof values === 'string' ? { REVIEW_SCORE_WEIGHT: values } : (values ?? {});
  return {
    get: jest.fn((key: string) => configValues[key]),
  };
}

describe('ProductIndexService.updateProductReviewStats', () => {
  let service: ProductIndexService;
  let client: ReturnType<typeof makeOpenSearchClient>;

  beforeEach(async () => {
    client = makeOpenSearchClient();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService() },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();
    service = module.get(ProductIndexService);
  });

  const reviewStats = {
    review_count: 10,
    average_rating: 4.2,
    bayesian_review_score: 3.97,
    review_stats_updated_at: '2026-06-08T00:00:00.000Z',
  };

  it('calls client.update with doc body (no doc_as_upsert)', async () => {
    await service.updateProductReviewStats(MASTER_ID, reviewStats);

    expect(client.update).toHaveBeenCalledWith({
      index: 'search_products',
      id: MASTER_ID,
      body: {
        doc: {
          ...reviewStats,
          review_sort_score: 4.317,
        },
      },
    });
  });

  it('warns and returns (no throw) when product not in index (404)', async () => {
    const notFoundError = Object.assign(new Error('Not found'), { meta: { statusCode: 404 } });
    client.update.mockRejectedValueOnce(notFoundError);

    await expect(service.updateProductReviewStats(MASTER_ID, reviewStats)).resolves.toBeUndefined();
  });

  it('rethrows non-404 OpenSearch errors', async () => {
    const serverError = Object.assign(new Error('service unavailable'), { meta: { statusCode: 503 } });
    client.update.mockRejectedValueOnce(serverError);

    await expect(service.updateProductReviewStats(MASTER_ID, reviewStats)).rejects.toThrow('service unavailable');
  });
});

describe('ProductIndexService.upsertProduct', () => {
  let service: ProductIndexService;
  let client: ReturnType<typeof makeOpenSearchClient>;

  beforeEach(async () => {
    client = makeOpenSearchClient();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService() },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();
    service = module.get(ProductIndexService);
  });

  it('uses client.update with doc_as_upsert to preserve review fields', async () => {
    const doc = {
      master_id: MASTER_ID,
      version_id: 'v1',
      name: '테스트 상품',
      name_compact: '테스트상품',
      name_jamo: 'ㅌㅔㅅㅡㅌㅡ ㅅㅏㅇㅍㅜㅁ',
      brand_jamo: '',
      description: null,
      thumbnail: null,
      brand: null,
      category_ids: [],
      category_names: [],
      tags: [],
      seo_keywords: '',
      min_base_price: null,
      max_base_price: null,
      min_membership_price: null,
      max_membership_price: null,
      status: 'active',
      // 회원 전용 노출 플래그. 색인 문서 계약의 필수 필드이고 검색 필터가 이걸 본다.
      is_visible_to_members_only: false,
      is_addon_only: false,
      changed_at: '2026-06-08T00:00:00.000Z',
      updated_at: '2026-06-08T00:00:00.000Z',
    };

    await service.upsertProduct(MASTER_ID, doc);

    expect(client.update).toHaveBeenCalledWith({
      index: 'search_products',
      id: MASTER_ID,
      body: {
        doc,
        doc_as_upsert: true,
      },
    });
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Phase 4 — sort & relevance+review blending
// ────────────────────────────────────────────────────────────────────────────

describe('ProductIndexService.searchProducts - sort=review', () => {
  let service: ProductIndexService;
  let client: ReturnType<typeof makeOpenSearchClient>;

  beforeEach(async () => {
    client = makeOpenSearchClient();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService() },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();
    service = module.get(ProductIndexService);
  });

  it('no keyword: sorts by review_sort_score desc → review_count desc → updated_at desc', async () => {
    await service.searchProducts({ sort: 'review', page: 1, size: 20 } as any);

    expect(client.search).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          sort: [
            { review_sort_score: { order: 'desc', missing: 0 } },
            { review_count: { order: 'desc', missing: 0 } },
            { updated_at: { order: 'desc' } },
          ],
        }),
      }),
    );
  });

  it('with keyword: 확실한 조회 한 번으로 리뷰순 정렬과 건수를 구한다', async () => {
    await service.searchProducts({ q: '글루', sort: 'review', page: 1, size: 20 } as any);

    expect(client.search).toHaveBeenCalledTimes(1);
    for (const [callArg] of client.search.mock.calls.filter(([arg]) => arg.body.size > 0)) {
      expect(callArg.body.sort).toEqual([
        { review_sort_score: { order: 'desc', missing: 0 } },
        { review_count: { order: 'desc', missing: 0 } },
        { updated_at: { order: 'desc' } },
      ]);
    }
  });

  it('REVIEW_SORT_VOLUME_WEIGHT env changes computed review_sort_score', async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService({ REVIEW_SORT_VOLUME_WEIGHT: '0.9' }) },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();
    service = module.get(ProductIndexService);

    await service.updateProductReviewStats(MASTER_ID, {
      review_count: 10,
      average_rating: 4.2,
      bayesian_review_score: 3.97,
      review_stats_updated_at: '2026-06-08T00:00:00.000Z',
    });

    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          doc: expect.objectContaining({
            review_sort_score: 4.282,
          }),
        }),
      }),
    );
  });

  it('caps review volume boost at REVIEW_SORT_COUNT_SATURATION', async () => {
    await service.updateProductReviewStats(MASTER_ID, {
      review_count: 1000,
      average_rating: 3.4,
      bayesian_review_score: 3.4,
      review_stats_updated_at: '2026-06-08T00:00:00.000Z',
    });

    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          doc: expect.objectContaining({
            review_sort_score: 4.4,
          }),
        }),
      }),
    );
  });

  it('with keyword: query is plain bool (no function_score)', async () => {
    await service.searchProducts({ q: '글루', sort: 'review', page: 1, size: 20 } as any);

    const [firstCallArg] = client.search.mock.calls[0];
    expect(firstCallArg.body.query).not.toHaveProperty('function_score');
    expect(firstCallArg.body.query).toHaveProperty('bool');
  });
});

describe('ProductIndexService.searchProducts - addon-only exclusion', () => {
  async function buildService() {
    const client = makeOpenSearchClient();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService() },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();

    return { service: module.get(ProductIndexService), client };
  }

  it('query always excludes is_addon_only true', async () => {
    const { service, client } = await buildService();

    await service.searchProducts({ q: '글루', sort: 'relevance', page: 1, size: 20 } as any);
    await service.searchProducts({ q: '글루', sort: 'relevance', page: 1, size: 20, includeMembersOnly: true } as any);

    const queries = client.search.mock.calls.map((call) => JSON.stringify(call[0].body.query));

    expect(queries.length).toBeGreaterThan(1);
    expect(queries.every((query) => query.includes('{"term":{"is_addon_only":true}}'))).toBe(true);
  });

  it('adds the is_addon_only mapping on startup without failing when it errors', async () => {
    const { service, client } = await buildService();
    client.indices.putMapping.mockRejectedValueOnce(new Error('boom'));

    await service.onModuleInit();

    const bodies = client.indices.putMapping.mock.calls.map((call) => JSON.stringify(call[0].body));
    expect(bodies.some((body) => body.includes('is_addon_only'))).toBe(true);
  });
});

describe('ProductIndexService.searchProducts - relevance with keyword (function_score)', () => {
  let service: ProductIndexService;
  let client: ReturnType<typeof makeOpenSearchClient>;

  beforeEach(async () => {
    client = makeOpenSearchClient();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService() },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();
    service = module.get(ProductIndexService);
  });

  it('wraps bool query in function_score with review and sales field_value_factors', async () => {
    await service.searchProducts({ q: '글루', sort: 'relevance', page: 1, size: 20 } as any);

    // strict call is the first client.search invocation
    const [strictCallArg] = client.search.mock.calls[0];
    expect(strictCallArg.body.query).toMatchObject({
      function_score: {
        functions: [
          {
            field_value_factor: {
              field: 'bayesian_review_score',
              factor: 0.1,
              modifier: 'none',
              missing: 3.5,
            },
          },
          {
            // 누적 판매는 자릿수가 벌어져 log 없이 더하면 베스트셀러가 관련도를 덮는다.
            // factor 는 1 — 가중치를 factor 에 넣으면 modifier(factor × 값) 순서 때문에
            // ln(1 + w×n) 이 되어 log 안으로 들어간다. 가중치는 weight 로 곱한다.
            field_value_factor: {
              field: 'sales_count',
              factor: 1,
              modifier: 'ln1p',
              missing: 0,
            },
            weight: 0.1,
          },
        ],
        score_mode: 'sum',
        boost_mode: 'sum',
      },
    });
  });

  it('inner query inside function_score is a bool query', async () => {
    await service.searchProducts({ q: '글루', sort: 'relevance', page: 1, size: 20 } as any);

    const [strictCallArg] = client.search.mock.calls[0];
    expect(strictCallArg.body.query.function_score.query).toMatchObject({
      bool: expect.any(Object),
    });
  });

  it('sort is by _score desc then updated_at desc', async () => {
    await service.searchProducts({ q: '글루', sort: 'relevance', page: 1, size: 20 } as any);

    const [strictCallArg] = client.search.mock.calls[0];
    expect(strictCallArg.body.sort).toEqual([{ _score: { order: 'desc' } }, { updated_at: { order: 'desc' } }]);
  });

  it('REVIEW_SCORE_WEIGHT env overrides the default factor of 0.1', async () => {
    const customModule: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService('0.25') },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();
    const customService = customModule.get(ProductIndexService);

    await customService.searchProducts({ q: '선크림', sort: 'relevance', page: 1, size: 20 } as any);

    const [callArg] = client.search.mock.calls[0];
    expect(callArg.body.query.function_score.functions[0].field_value_factor.factor).toBe(0.25);
  });
});

describe('ProductIndexService.searchProducts - relevance without keyword', () => {
  let service: ProductIndexService;
  let client: ReturnType<typeof makeOpenSearchClient>;

  beforeEach(async () => {
    client = makeOpenSearchClient();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductIndexService,
        { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
        { provide: ConfigService, useValue: makeConfigService() },
        { provide: EmbeddingService, useValue: makeEmbeddingService() },
        { provide: SpellCorrectionService, useValue: makeSpellCorrectionService() },
        dictionaryRepository,
        SearchDictionaryService,
        { provide: CategoryNameIndexService, useValue: makeCategoryNameIndexService() },
      ],
    }).compile();
    service = module.get(ProductIndexService);
  });

  it('no keyword: sort is by updated_at desc only', async () => {
    await service.searchProducts({ sort: 'relevance', page: 1, size: 20 } as any);

    const [callArg] = client.search.mock.calls[0];
    expect(callArg.body.sort).toEqual([{ updated_at: { order: 'desc' } }]);
  });

  it('no keyword: query is plain bool without function_score', async () => {
    await service.searchProducts({ sort: 'relevance', page: 1, size: 20 } as any);

    const [callArg] = client.search.mock.calls[0];
    expect(callArg.body.query).not.toHaveProperty('function_score');
  });

  it('empty string keyword is treated as no keyword (no function_score)', async () => {
    await service.searchProducts({ q: '   ', sort: 'relevance', page: 1, size: 20 } as any);

    const [callArg] = client.search.mock.calls[0];
    expect(callArg.body.query).not.toHaveProperty('function_score');
  });
});

// ─── 확실한 결과 / 고쳐 찾기 / 비슷한 상품 ───────────────────────────────

type SearchKind = 'confident' | 'typo' | 'knn' | 'leftover';

// 요청 본문의 모양으로 어떤 조회인지 가른다 — 호출 순서에 기대면 흐름을 조금만 바꿔도 스펙이 깨진다.
function kindOf(body: any): SearchKind {
  const text = JSON.stringify(body.query);
  if (text.includes('"knn"')) return 'knn';
  if (text.includes('"fuzziness"')) return 'typo';
  // 「원래 말로는 찾는데 고친 말로는 못 찾는 상품」을 세는 조회 — 문서는 안 받고 must_not 이 있다.
  if (body.size === 0 && body.query?.bool?.must_not) return 'leftover';
  return 'confident';
}

function hit(id: string, name = `상품 ${id}`, score = 10) {
  return {
    _id: id,
    _score: score,
    _source: { master_id: id, version_id: 'v1', name, thumbnail: null, brand: null, category_ids: [] },
  };
}

function hits(count: number, prefix = 'p') {
  return Array.from({ length: count }, (_, i) => hit(`${prefix}${i}`));
}

/** 확실한 조회는 «검색어»로, 나머지는 종류로 응답을 고른다. */
function routedSearch(routes: {
  confident?: (q: string, body: any) => any[] | { hits: any[]; total: number };
  typo?: () => any[];
  knn?: () => any[];
  /** 고친 말이 품지 못한 원래 결과의 수. 기본 0(다 품는다) */
  leftover?: () => number;
}) {
  return jest.fn(async ({ body }: any) => {
    const kind = kindOf(body);
    if (kind === 'typo') return searchResponse(routes.typo?.() ?? []);
    if (kind === 'knn') return searchResponse(routes.knn?.() ?? []);
    if (kind === 'leftover') return searchResponse([], routes.leftover?.() ?? 0);
    const result = routes.confident?.(confidentQueryText(body), body) ?? [];
    return Array.isArray(result) ? searchResponse(result) : searchResponse(result.hits, result.total);
  });
}

// 확실한 절이 어떤 검색어로 만들어졌는지 — 전체 가점 절(name.standard match_phrase)의 query 를 읽는다.
function confidentQueryText(body: any): string {
  const found = JSON.stringify(body.query).match(/"match_phrase":\{"name\.standard":\{"query":"([^"]+)","boost":25\}/);
  return found ? found[1] : '';
}

async function makeService(options: {
  search: jest.Mock;
  spell?: (q: string) => string | null;
  segment?: (word: string) => string[] | null;
  vector?: number[] | null;
  embedQuery?: jest.Mock;
  categoryNames?: (keyword: string) => string[];
}) {
  const client = makeOpenSearchClient({ search: options.search });
  const embedding = {
    enabled: options.vector !== undefined && options.vector !== null,
    embedQuery: options.embedQuery ?? jest.fn().mockResolvedValue(options.vector ?? null),
  };
  const spell = {
    buildDictionary: jest.fn().mockResolvedValue(undefined),
    suggest: jest.fn((q: string) => options.spell?.(q) ?? null),
    segment: jest.fn((word: string) => options.segment?.(word) ?? null),
    refreshIfStale: jest.fn().mockResolvedValue(undefined),
  };
  const categoryNameIndex = makeCategoryNameIndexService(options.categoryNames);
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      ProductIndexService,
      { provide: OpenSearchService, useValue: makeOpenSearchService(client) },
      { provide: ConfigService, useValue: makeConfigService() },
      { provide: EmbeddingService, useValue: embedding },
      { provide: SpellCorrectionService, useValue: spell },
      dictionaryRepository,
      SearchDictionaryService,
      { provide: CategoryNameIndexService, useValue: categoryNameIndex },
    ],
  }).compile();
  const dictionary = module.get(SearchDictionaryService);
  await dictionary.load();
  return { service: module.get(ProductIndexService), client, embedding, spell, categoryNameIndex, dictionary };
}

const kindsCalled = (client: { search: jest.Mock }): SearchKind[] =>
  client.search.mock.calls.map(([arg]) => kindOf(arg.body));

describe('ProductIndexService.searchProducts - 확실한 결과', () => {
  it('건수와 본 목록은 확실한 조회 한 번에서 나온다', async () => {
    const { service, client } = await makeService({
      search: routedSearch({ confident: () => ({ hits: [hit('a'), hit('b')], total: 46 }) }),
    });

    const result = await service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 2 } as any);

    expect(kindsCalled(client).filter((kind) => kind === 'confident')).toHaveLength(1);
    expect(result.items.map((item) => item.productId)).toEqual(['a', 'b']);
    expect(result.pagination).toEqual({ page: 1, size: 2, total: 46, totalPages: 23 });
    expect(result.keywordMatchCount).toBe(46);
    expect(result.resolution).toBe('original');
    expect(result.correctedQuery).toBeUndefined();
  });

  it('요청한 페이지를 저장소에 그대로 넘긴다', async () => {
    const { service, client } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });

    await service.searchProducts({ q: '테이프', sort: 'relevance', page: 3, size: 20 } as any);

    const [arg] = client.search.mock.calls[0];
    expect(arg.body.from).toBe(40);
    expect(arg.body.size).toBe(20);
  });

  it('가격순에서도 같은 확실한 절을 쓴다 — 오타 허용·상세설명 없음', async () => {
    const { service, client } = await makeService({ search: routedSearch({ confident: () => hits(3) }) });

    await service.searchProducts({ q: '테이프', sort: 'price_asc', page: 1, size: 20 } as any);

    expect(client.search).toHaveBeenCalledTimes(1);
    const text = JSON.stringify(client.search.mock.calls[0][0].body.query);
    expect(text).not.toContain('fuzz');
    expect(text).not.toContain('description');
  });

  it('검색어가 카테고리 이름과 같으면 그 이름의 정확 일치가 같은 요청에 들어간다', async () => {
    const { service, client, categoryNameIndex } = await makeService({
      search: routedSearch({ confident: () => hits(20) }),
      categoryNames: (keyword) => (keyword === '펌제' ? ['펌제'] : []),
    });

    await service.searchProducts({ q: '펌제', sort: 'relevance', page: 1, size: 20 } as any);

    expect(JSON.stringify(client.search.mock.calls[0][0].body.query)).toContain('"category_names.keyword":["펌제"]');
    expect(categoryNameIndex.refreshIfStale).toHaveBeenCalled();
  });

  it('카테고리 이름과 안 맞는 검색어의 요청에는 카테고리 정확 일치가 없다', async () => {
    const { service, client } = await makeService({
      search: routedSearch({ confident: () => hits(20) }),
      categoryNames: (keyword) => (keyword === '펌제' ? ['펌제'] : []),
    });

    await service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 20 } as any);

    expect(JSON.stringify(client.search.mock.calls[0][0].body.query)).not.toContain('category_names.keyword');
  });

  it('검색어가 있으면 사전을 다시 읽을 때가 됐는지 보고, 그 읽기가 거절돼도 검색은 나간다', async () => {
    const { service, dictionary } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });
    const refresh = jest.spyOn(dictionary, 'refreshIfStale').mockRejectedValue(new Error('db down'));

    const result = await service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 20 } as any);

    expect(refresh).toHaveBeenCalled();
    expect(result.items).toHaveLength(20);
  });

  it('사전으로 푼 대안이 같은 요청에 들어간다', async () => {
    const { service, client } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });

    await service.searchProducts({ q: '알콜', sort: 'relevance', page: 1, size: 20 } as any);

    expect(JSON.stringify(client.search.mock.calls[0][0].body.query)).toContain('에탄올');
  });

  it('사전에 든 말로 찾으면 dictionaryApplied 가 true 다', async () => {
    const { service } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });

    const result = await service.searchProducts({ q: '알콜', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.dictionaryApplied).toBe(true);
    expect(result.resolution).toBe('original');
  });

  it('사전에 없는 말이면 dictionaryApplied 가 false 다', async () => {
    const { service } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });

    const result = await service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.dictionaryApplied).toBe(false);
  });

  it('검색어가 없으면 dictionaryApplied 를 넣지 않는다', async () => {
    const { service } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });

    const result = await service.searchProducts({ sort: 'relevance', page: 1, size: 20 } as any);

    expect(result).not.toHaveProperty('dictionaryApplied');
  });

  it('붙여 쓴 검색어는 띄어 쓴 대안과 함께 찾는다', async () => {
    const { service, client } = await makeService({
      search: routedSearch({ confident: () => hits(20) }),
      segment: (word) => (word === '노몬드글루' ? ['노몬드', '글루'] : null),
    });

    const result = await service.searchProducts({ q: '노몬드글루', sort: 'relevance', page: 1, size: 20 } as any);

    const text = JSON.stringify(client.search.mock.calls[0][0].body.query);
    expect(text).toContain('"query":"노몬드 글루"');
    expect(text).toContain('"query":"노몬드글루"');
    // 띄어 읽은 말은 입력한 말과 같은 급이다 — 사전으로 푼 말처럼 뒤로 밀지 않는다.
    const boosts = client.search.mock.calls[0][0].body.query.function_score.query.bool.must[0].dis_max.queries.map(
      (q: any) => q.bool.boost,
    );
    expect(boosts.slice(0, 2)).toEqual([1, 1]);
    // 그 뒤는 사전이 푼 말(글루 → 접착제)이다.
    expect(boosts.slice(2).every((boost: number) => boost < 1)).toBe(true);
    // 같은 글자를 띄어 읽었을 뿐이다 — 고쳐 찾은 것이 아니다.
    expect(result.resolution).toBe('original');
    expect(result.correctedQuery).toBeUndefined();
  });

  it('검색할 때마다 교정 사전이 낡았는지 살핀다 — 기다리지는 않는다', async () => {
    const { service, spell } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });
    (spell as any).refreshIfStale = jest.fn(() => new Promise(() => undefined)); // 끝나지 않는 재구축
    (service as any).spellCorrectionService.refreshIfStale = (spell as any).refreshIfStale;

    const result = await service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 20 } as any);

    expect((spell as any).refreshIfStale).toHaveBeenCalled();
    expect(result.items).toHaveLength(20);
  });

  it('낱말이 아주 많은 검색어는 앞의 열 낱말만 쓴다 — 요청 하나가 분석 수백 번으로 불어나지 않게', async () => {
    const { service, client } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });
    const analyze = (service as any).openSearchService.getClient().indices.analyze as jest.Mock;
    const many = Array.from({ length: 200 }, (_, i) => `낱말${i}`).join(' ');

    await service.searchProducts({ q: many, sort: 'relevance', page: 1, size: 20 } as any);

    expect(analyze.mock.calls.length).toBeLessThanOrEqual(10);
    expect(client.search.mock.calls[0][0].body.query.function_score.query.bool.must[0].bool.must).toHaveLength(10);
  });

  it('아주 긴 한 낱말은 100자에서 자른다', async () => {
    const { service, client } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });

    await service.searchProducts({ q: '가'.repeat(5000), sort: 'relevance', page: 1, size: 20 } as any);

    expect(JSON.stringify(client.search.mock.calls[0][0].body.query).length).toBeLessThan(10000);
  });

  it('건수는 5000 에서 막는다', async () => {
    const { service } = await makeService({
      search: routedSearch({ confident: () => ({ hits: hits(20), total: 9000 }) }),
    });

    const result = await service.searchProducts({ q: '젤', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.pagination.total).toBe(5000);
  });

  it('from+size 가 5000 을 넘으면 건수만 조회한다 — 500 을 내지 않는다', async () => {
    const { service, client } = await makeService({
      search: routedSearch({ confident: () => ({ hits: [], total: 9000 }) }),
    });

    const result = await service.searchProducts({ q: '젤', sort: 'relevance', page: 251, size: 20 } as any);

    expect(client.search.mock.calls[0][0].body.size).toBe(0);
    expect(client.search.mock.calls[0][0].body.from).toBe(0);
    expect(result.items).toEqual([]);
    expect(result.pagination.total).toBe(5000);
  });

  it('특수문자뿐인 검색어는 예외 없이 0건', async () => {
    const { service } = await makeService({ search: routedSearch({}) });

    const result = await service.searchProducts({ q: '!!!', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.items).toEqual([]);
    expect(result.pagination.total).toBe(0);
  });

  it('뭉개지는 낱말은 nori 필드에 걸지 않는다 (오샤레 → 오)', async () => {
    const client = routedSearch({ confident: () => hits(20) });
    const { service } = await makeService({ search: client });
    // makeService 의 analyze 기본값은 뭉갬 없음 — 이 사례만 뭉갠 토큰을 준다.
    (service as any).openSearchService.getClient().indices.analyze = makeAnalyzeMock(['오']);

    await service.searchProducts({ q: '오샤레', sort: 'relevance', page: 1, size: 20 } as any);

    expect(JSON.stringify(client.mock.calls[0][0].body.query)).not.toContain('cross_fields');
  });

  it('토큰 분석이 실패해도 검색은 간다', async () => {
    const client = routedSearch({ confident: () => hits(20) });
    const { service } = await makeService({ search: client });
    (service as any).openSearchService.getClient().indices.analyze = jest.fn().mockRejectedValue(new Error('boom'));

    const result = await service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.items).toHaveLength(20);
  });

  it('같은 낱말은 한 번만 분석한다', async () => {
    const { service } = await makeService({ search: routedSearch({ confident: () => hits(20) }) });
    const analyze = (service as any).openSearchService.getClient().indices.analyze as jest.Mock;

    await service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 20 } as any);
    await service.searchProducts({ q: '테이프', sort: 'relevance', page: 2, size: 20 } as any);

    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it('본 목록 조회가 실패하면 예외가 그대로 올라간다 — 0건으로 위장하지 않는다', async () => {
    const { service } = await makeService({ search: jest.fn().mockRejectedValue(new Error('search down')) });

    await expect(service.searchProducts({ q: '테이프', sort: 'relevance', page: 1, size: 20 } as any)).rejects.toThrow(
      'search down',
    );
  });
});

describe('ProductIndexService.searchProducts - 0건일 때 고쳐 찾기', () => {
  const found = (target: string) => (q: string) => (q === target ? { hits: hits(3), total: 3 } : []);

  it('영타로 찾으면 고쳐 찾은 말이 붙고, 찾은 건수를 그대로 센다', async () => {
    const { service } = await makeService({ search: routedSearch({ confident: found('테이프') }) });

    const result = await service.searchProducts({ q: 'xpdlvm', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.resolution).toBe('qwerty');
    expect(result.correctedQuery).toBe('테이프');
    expect(result.pagination.total).toBe(3);
    expect(result.keywordMatchCount).toBe(3);
    expect(result.correctedMatchCount).toBeUndefined();
  });

  it('오타 교정으로 찾으면 원래 검색어의 몫은 0 이고, 고쳐 찾은 건수를 따로 준다', async () => {
    const { service } = await makeService({
      search: routedSearch({ confident: found('테이프') }),
      spell: (q) => (q === '테잎' ? '테이프' : null),
    });

    const result = await service.searchProducts({ q: '테잎', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.resolution).toBe('spell');
    expect(result.correctedQuery).toBe('테이프');
    expect(result.pagination.total).toBe(3);
    expect(result.keywordMatchCount).toBe(0);
    expect(result.correctedMatchCount).toBe(3);
  });

  it('낱말 하나만 틀린 검색어도 고쳐 찾는다', async () => {
    const { service } = await makeService({
      search: routedSearch({ confident: found('노몬드 글루') }),
      spell: (q) => (q === '굴루' ? '글루' : null),
    });

    const result = await service.searchProducts({ q: '노몬드 굴루', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.correctedQuery).toBe('노몬드 글루');
  });

  it('영타가 먼저다 — 영타로 찾으면 오타 교정을 부르지 않는다', async () => {
    const { service, spell } = await makeService({ search: routedSearch({ confident: found('테이프') }) });

    await service.searchProducts({ q: 'xpdlvm', sort: 'relevance', page: 1, size: 20 } as any);

    expect(spell.suggest).not.toHaveBeenCalled();
  });

  it('진짜 영문 검색어는 결과가 적어도 고쳐 찾지 않는다 (led)', async () => {
    const { service, client } = await makeService({
      search: routedSearch({ confident: (q) => (q === 'led' ? [hit('a')] : []) }),
    });

    const result = await service.searchProducts({ q: 'led', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.resolution).toBe('original');
    expect(result.correctedQuery).toBeUndefined();
    // 고칠 말이 없으니 조회도 늘지 않는다.
    expect(kindsCalled(client).filter((kind) => kind === 'confident')).toHaveLength(1);
  });

  // 상품 몇 개의 SEO 키워드 칸에 오타·영타가 적혀 있으면 그 말이 그 상품들에만 「확실」로 걸린다.
  // 그것만 보여 주면 "shahsem" 이 노몬드 78개가 아니라 1개가 된다.
  describe('확실한 결과가 몇 건뿐일 때', () => {
    const few = (original: string, fixed: string, fixedCount: number) => (q: string) =>
      q === original ? [hit('seo-only')] : q === fixed ? { hits: hits(fixedCount), total: fixedCount } : [];

    it('고친 말이 그 결과를 다 품으면서 더 많이 찾으면 고친 말을 쓴다 (헨나 → 헤나)', async () => {
      const { service } = await makeService({
        search: routedSearch({ confident: few('헨나', '헤나', 9), leftover: () => 0 }),
        spell: (q) => (q === '헨나' ? '헤나' : null),
      });

      const result = await service.searchProducts({ q: '헨나', sort: 'relevance', page: 1, size: 20 } as any);

      expect(result.resolution).toBe('spell');
      expect(result.correctedQuery).toBe('헤나');
      expect(result.pagination.total).toBe(9);
      // 통계: 원래 말로 찾은 것은 1건이었다.
      expect(result.keywordMatchCount).toBe(1);
      expect(result.correctedMatchCount).toBe(9);
    });

    it('영타도 같다 — 찾은 건수는 그대로 센다 (shahsem → 노몬드)', async () => {
      const { service } = await makeService({
        search: routedSearch({ confident: few('shahsem', '노몬드', 78) }),
      });

      const result = await service.searchProducts({ q: 'shahsem', sort: 'relevance', page: 1, size: 20 } as any);

      expect(result.resolution).toBe('qwerty');
      expect(result.correctedQuery).toBe('노몬드');
      expect(result.keywordMatchCount).toBe(78);
    });

    it('고친 말이 원래 결과를 품지 못하면 그대로 둔다 — 일부러 적어 둔 다른 이름일 수 있다 (마잘)', async () => {
      const { service } = await makeService({
        search: routedSearch({ confident: few('마잘', '마찰', 30), leftover: () => 1 }),
        spell: (q) => (q === '마잘' ? '마찰' : null),
      });

      const result = await service.searchProducts({ q: '마잘', sort: 'relevance', page: 1, size: 20 } as any);

      expect(result.resolution).toBe('original');
      expect(result.correctedQuery).toBeUndefined();
      expect(result.pagination.total).toBe(1);
    });

    it('고친 말이 더 많이 찾지 못하면 그대로 둔다', async () => {
      const { service, client } = await makeService({
        search: routedSearch({ confident: few('헨나', '헤나', 1) }),
        spell: (q) => (q === '헨나' ? '헤나' : null),
      });

      const result = await service.searchProducts({ q: '헨나', sort: 'relevance', page: 1, size: 20 } as any);

      expect(result.resolution).toBe('original');
      expect(kindsCalled(client)).not.toContain('leftover');
    });

    it('한 화면을 채웠으면 겨루지 않는다', async () => {
      const { service, spell, client } = await makeService({
        search: routedSearch({ confident: (q) => (q === '테잎' ? hits(20) : hits(46)) }),
        spell: () => '테이프',
      });

      const result = await service.searchProducts({ q: '테잎', sort: 'relevance', page: 1, size: 20 } as any);

      expect(result.resolution).toBe('original');
      expect(spell.suggest).not.toHaveBeenCalled();
      expect(kindsCalled(client)).toEqual(['confident']);
    });
  });

  it('correct=false 면 고쳐 찾지 않는다 — 입력한 그대로 보겠다고 한 것이다', async () => {
    const { service, client, spell } = await makeService({
      search: routedSearch({ confident: found('테이프'), typo: () => [hit('t')] }),
      spell: () => '테이프',
      vector: [0.1],
    });

    const result = await service.searchProducts({
      q: '테잎',
      sort: 'relevance',
      page: 1,
      size: 20,
      correct: false,
    } as any);

    expect(result.pagination.total).toBe(0);
    expect(result.correctedQuery).toBeUndefined();
    expect(spell.suggest).not.toHaveBeenCalled();
    expect(kindsCalled(client)).toEqual(['confident']);
  });

  it('고친 말도 0건이면 원래의 빈 결과를 준다', async () => {
    const { service } = await makeService({ search: routedSearch({}), spell: () => '없는말' });

    const result = await service.searchProducts({ q: '바리깡', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.pagination.total).toBe(0);
    expect(result.resolution).toBe('original');
    expect(result.correctedQuery).toBeUndefined();
    expect(result.keywordMatchCount).toBe(0);
  });

  it('고쳐 찾을 때도 같은 페이지·정렬·필터로 찾는다', async () => {
    const { service, client } = await makeService({ search: routedSearch({ confident: found('테이프') }) });

    await service.searchProducts({ q: 'xpdlvm', sort: 'price_asc', page: 1, size: 20, brands: ['유키반'] } as any);

    const retried = client.search.mock.calls[1][0].body;
    expect(retried.sort).toEqual([{ min_base_price: { order: 'asc', missing: '_last' } }]);
    expect(JSON.stringify(retried.query)).toContain('유키반');
  });
});

describe('ProductIndexService.searchProducts - 덤으로 붙이는 결과는 없다', () => {
  // 닮은 글자·유사도로 찾은 「비슷한 상품」은 무관한 상품이 섞여 뺐다(2026-12-08 실측).
  // 그 자리는 카테고리 기준 구획으로 다시 설계한다 — 그때까지 검색은 확실한 결과만 준다.
  it('확실한 결과가 적어도 다른 조회를 보내지 않고 임베딩도 부르지 않는다', async () => {
    const { service, client, embedding } = await makeService({
      search: routedSearch({ confident: () => hits(3), typo: () => [hit('t1')], knn: () => [hit('k1')] }),
      vector: [0.1],
    });

    const result = await service.searchProducts({ q: '얼리밤', sort: 'relevance', page: 1, size: 20 } as any);

    expect(kindsCalled(client)).toEqual(['confident']);
    expect(embedding.embedQuery).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('similarItems');
    expect(result.pagination.total).toBe(3);
  });

  it('0건이고 고쳐 찾기도 실패하면 빈 결과만 준다', async () => {
    const { service, client, embedding } = await makeService({
      search: routedSearch({ knn: () => [hit('k1')] }),
      vector: [0.1],
    });

    const result = await service.searchProducts({ q: '바리깡', sort: 'relevance', page: 1, size: 20 } as any);

    expect(result.items).toEqual([]);
    expect(result).not.toHaveProperty('similarItems');
    expect(kindsCalled(client)).toEqual(['confident']);
    expect(embedding.embedQuery).not.toHaveBeenCalled();
  });
});

describe('ProductIndexService.previewTerms', () => {
  const twelveHits = () => ({
    hits: Array.from({ length: 6 }, (_, i) => hit(`n${i}`, `이름${i + 1}`)),
    total: 12,
  });
  const byTerm = (q: string) => (q === '쌍꺼풀 테이프' ? twelveHits() : []);

  it('낱말마다 건수와 상품명 다섯 개까지를 돌려준다', async () => {
    const { service } = await makeService({ search: routedSearch({ confident: byTerm }) });

    expect(await service.previewTerms(['쌍테', '쌍꺼풀 테이프'])).toEqual([
      { term: '쌍테', count: 0, names: [] },
      { term: '쌍꺼풀 테이프', count: 12, names: ['이름1', '이름2', '이름3', '이름4', '이름5'] },
    ]);
  });

  it('사전으로 풀지 않고 띄어 읽지도 않는다', async () => {
    const { service, dictionary, spell, client } = await makeService({ search: routedSearch({ confident: byTerm }) });
    const expand = jest.spyOn(dictionary, 'expand');

    await service.previewTerms(['알콜']);

    expect(expand).not.toHaveBeenCalled();
    expect(spell.segment).not.toHaveBeenCalled();
    expect(client.search).toHaveBeenCalledTimes(1);
  });

  it('낱말을 다듬어 받은 순서대로 돌려준다', async () => {
    const { service } = await makeService({ search: routedSearch({ confident: byTerm }) });

    const rows = await service.previewTerms(['  쌍꺼풀 테이프 ', '쌍테']);

    expect(rows.map((row) => row.term)).toEqual(['쌍꺼풀 테이프', '쌍테']);
  });

  it('낱말이 카테고리 이름과 같으면 실제 검색처럼 그 이름의 정확 일치가 들어간다', async () => {
    const { service, client } = await makeService({
      search: routedSearch({ confident: () => hits(2) }),
      categoryNames: (keyword) => (keyword === '펌제' ? ['펌제'] : []),
    });

    await service.previewTerms(['펌제']);

    expect(JSON.stringify(client.search.mock.calls[0][0].body.query)).toContain('"category_names.keyword":["펌제"]');
  });

  it('검색 기록을 남기지 않는다 — 상품 색인 읽기 말고는 나가지 않는다', async () => {
    const { service, client } = await makeService({ search: routedSearch({ confident: byTerm }) });
    const msearch = jest.fn().mockResolvedValue({ body: { responses: [] } });
    const writes = { index: jest.fn(), bulk: jest.fn() };
    Object.assign(client, { msearch, ...writes });

    await service.previewTerms(['알콜', '쌍꺼풀 테이프']);

    expect(client.search.mock.calls.length).toBeGreaterThan(0);
    for (const [arg] of client.search.mock.calls) expect(arg.index).toBe('search_products');
    expect(msearch).not.toHaveBeenCalled();
    expect(writes.index).not.toHaveBeenCalled();
    expect(writes.bulk).not.toHaveBeenCalled();
    expect(client.update).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });
});
