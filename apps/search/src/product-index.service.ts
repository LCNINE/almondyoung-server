import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProductSearchQueryDto } from './dto/product-search-query.dto';
import { ProductSearchItemDto, ProductSearchResponseDto } from './dto/product-search-response.dto';
import { OpenSearchService } from './opensearch.service';
import {
  JAMO_FIELDS_MAPPINGS,
  MEMBERS_ONLY_FIELD_MAPPINGS,
  PRODUCTS_INDEX_MAPPINGS,
  PRODUCTS_INDEX_SETTINGS,
  REVIEW_FIELDS_MAPPINGS,
  ReviewStatsUpdateFields,
  SALES_FIELDS_MAPPINGS,
  SearchProductDocument,
  SEO_FIELDS_MAPPINGS,
} from './types/product-document.type';
import { EmbeddingService } from './embedding.service';
import { SpellCorrectionService } from './spell-correction.service';
import { compactText, toJamo } from './utils/text.utils';
import { buildConfidentQuery, NoriTokens } from './query/confident-query.builder';
import { buildRescueOrder, QueryRescuer } from './query/query-rescue';
import { MAX_ALTERNATIVES, SearchDictionaryService } from './query/search-dictionary.service';
import { spacingVariant } from './query/spacing';
import {
  buildTypoSimilarQuery,
  JAMO_FUZZY2_MIN_LENGTH,
  JAMO_TYPO_MIN_LENGTH,
  mergeSimilar,
  SIMILAR_DEADLINE_MS,
  SIMILAR_LIMIT,
  SIMILAR_THRESHOLD,
  SIMILAR_VECTOR_MIN_SCORE,
  SIMILAR_VECTOR_POOL,
} from './query/similar-query.builder';

/** 키워드 ↔ 상품 색인 대조 근거 — 판정 없이 재료만 */
export interface KeywordMatchEvidence {
  /** 문자열 포함 정확 일치 상품 수 */
  exactCount: number;
  /** 정확 일치 상품명 샘플 */
  exactNames: string[];
  /** 자모 유사(오타 후보) 상품명 샘플 — 무관 상품이 섞일 수 있는 참고 정보 */
  similarNames: string[];
}

const EVIDENCE_SAMPLE_SIZE = 3;

function extractHitNames(response: any): string[] {
  const hits: any[] = response?.hits?.hits ?? [];
  return hits
    .map((hit) => hit?._source?.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

const NORI_ANALYZE_CACHE_LIMIT = 2000;
// 깊은 페이지를 무한정 열어 주지 않는다. 건수도 여기서 막는다.
const RESULT_WINDOW_LIMIT = 5000;
// 검색어의 낱말마다 분석 요청과 절이 늘어난다. 공개 엔드포인트라 긴 글을 붙여 넣는 요청 하나가
// 노드 한 대에 수백 번을 보내지 않게 막는다. 사람이 치는 검색어는 이 안에 든다.
const MAX_QUERY_WORDS = 10;
const MAX_QUERY_WORD_LENGTH = 100;

function boundKeyword(raw: string | undefined): string {
  return (raw ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_QUERY_WORDS)
    .map((word) => word.slice(0, MAX_QUERY_WORD_LENGTH))
    .join(' ');
}

/** 확실한 조회 한 번의 결과. textQuery 는 비슷한 상품을 찾을 때 «이건 빼고» 로 다시 쓴다. */
interface ConfidentPage {
  hits: any[];
  total: number;
  textQuery: Record<string, unknown>;
}

// 본문·벡터는 전송하지 않고, 목록을 그릴 필드만 조회한다.
const SEARCH_ITEM_SOURCE_FIELDS = [
  'master_id',
  'version_id',
  'name',
  'thumbnail',
  'brand',
  'min_base_price',
  'max_base_price',
  'min_membership_price',
  'max_membership_price',
  'category_ids',
];

@Injectable()
export class ProductIndexService implements OnModuleInit {
  private readonly logger = new Logger(ProductIndexService.name);
  private readonly reviewScoreWeight: number;
  private readonly salesScoreWeight: number;
  private readonly reviewSortVolumeWeight: number;
  private readonly reviewSortCountSaturation: number;
  private initPromise: Promise<void> | null = null;
  private readonly noriTokenCache = new Map<string, string[]>();
  private readonly rescueOrder: QueryRescuer[];

  constructor(
    private readonly openSearchService: OpenSearchService,
    private readonly configService: ConfigService,
    private readonly embeddingService: EmbeddingService,
    private readonly spellCorrectionService: SpellCorrectionService,
    private readonly searchDictionaryService: SearchDictionaryService,
  ) {
    this.rescueOrder = buildRescueOrder(spellCorrectionService);
    this.reviewScoreWeight = this.parsePositiveNumber(configService.get<string>('REVIEW_SCORE_WEIGHT'), 0.1);
    this.salesScoreWeight = this.parsePositiveNumber(configService.get<string>('SALES_SCORE_WEIGHT'), 0.1);
    this.reviewSortVolumeWeight = this.parsePositiveNumber(
      configService.get<string>('REVIEW_SORT_VOLUME_WEIGHT') ?? configService.get<string>('REVIEW_SORT_COUNT_WEIGHT'),
      1.0,
    );
    this.reviewSortCountSaturation = this.parseStrictPositiveNumber(
      configService.get<string>('REVIEW_SORT_COUNT_SATURATION'),
      1000,
    );
  }

  async onModuleInit(): Promise<void> {
    // 인덱스 준비 실패로 부팅을 막지 않는다 (사유는 OpenSearchService.onModuleInit 참조).
    // ensureProductsIndex 는 실패를 캐시하지 않으므로 첫 검색 요청에서 다시 시도된다.
    try {
      await this.ensureProductsIndex();
    } catch (error) {
      this.logger.warn(
        `상품 인덱스 준비 실패 — 검색 요청에서 재시도한다: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    // 사전 구축은 색인을 훑느라 몇 초 걸린다. 검색은 사전 없이도 동작하므로 기다리지 않는다.
    void this.spellCorrectionService.buildDictionary();
  }

  private parsePositiveNumber(raw: string | undefined, fallback: number): number {
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  }

  private parseStrictPositiveNumber(raw: string | undefined, fallback: number): number {
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private computeReviewSortScore(bayesianReviewScore: number, reviewCount: number): number {
    const safeBayesian = Number.isFinite(bayesianReviewScore) ? bayesianReviewScore : 0;
    const safeReviewCount = Number.isFinite(reviewCount) && reviewCount > 0 ? reviewCount : 0;
    const normalizedVolume = Math.min(1, Math.log1p(safeReviewCount) / Math.log1p(this.reviewSortCountSaturation));
    const volumeBoost = normalizedVolume * this.reviewSortVolumeWeight;
    return Math.round((safeBayesian + volumeBoost) * 1000) / 1000;
  }

  async upsertProduct(masterId: string, document: SearchProductDocument): Promise<void> {
    const client = this.openSearchService.getClient();
    const index = this.openSearchService.getProductsIndex();
    await this.ensureProductsIndex();

    const doc = { ...document, ...(await this.buildNameVector(document)) };

    // doc_as_upsert: true — creates if missing, otherwise merges; review fields in existing docs are preserved
    await client.update({
      index,
      id: masterId,
      body: {
        doc,
        doc_as_upsert: true,
      },
    });
  }

  /**
   * 상품명 벡터. 실패해도 색인은 진행한다 — 벡터가 없으면 그 상품이 키워드 검색으로만 잡힐 뿐이고,
   * 나중에 백필로 채워진다. 여기서 던지면 상품 갱신 이벤트가 통째로 DLQ 로 간다.
   */
  private async buildNameVector(document: SearchProductDocument): Promise<{ name_vector?: number[] }> {
    if (!this.embeddingService.enabled || document.name_vector) {
      return {};
    }

    try {
      const [vector] = await this.embeddingService.embedProductNames([{ name: document.name, brand: document.brand }]);
      return vector ? { name_vector: vector } : {};
    } catch (error) {
      this.logger.warn(`상품명 임베딩 실패 — 벡터 없이 색인한다: ${error instanceof Error ? error.message : error}`);
      return {};
    }
  }

  async updateProductReviewStats(masterId: string, stats: ReviewStatsUpdateFields): Promise<void> {
    const client = this.openSearchService.getClient();
    const index = this.openSearchService.getProductsIndex();
    await this.ensureProductsIndex();
    const doc = {
      ...stats,
      review_sort_score:
        stats.review_sort_score ?? this.computeReviewSortScore(stats.bayesian_review_score, stats.review_count),
    };

    try {
      await client.update({
        index,
        id: masterId,
        body: { doc },
      });
    } catch (error) {
      if (error.meta?.statusCode === 404) {
        this.logger.warn(
          `updateProductReviewStats: product ${masterId} not found in index — skipping (event will not be retried)`,
        );
        return;
      }
      throw error;
    }
  }

  /**
   * Medusa 가 밀어 넣는 누적 판매 수량을 반영한다. 색인에 없는 상품은 조용히 건너뛴다
   * (판매는 있는데 아직 색인 안 된 상품 — 재색인이 오면 채워진다).
   *
   * @returns 실제로 반영된 건수
   */
  async updateProductSalesCounts(entries: Array<{ masterId: string; salesCount: number }>): Promise<number> {
    if (entries.length === 0) return 0;

    const client = this.openSearchService.getClient();
    const index = this.openSearchService.getProductsIndex();
    await this.ensureProductsIndex();

    const updatedAt = new Date().toISOString();
    const body = entries.flatMap((entry) => [
      { update: { _index: index, _id: entry.masterId } },
      { doc: { sales_count: entry.salesCount, sales_count_updated_at: updatedAt } },
    ]);

    const response = await client.bulk({ body });
    const items: any[] = response.body?.items ?? [];

    let applied = 0;
    for (const item of items) {
      const status = item.update?.status;
      if (status !== undefined && status < 300) applied += 1;
      else if (status !== 404) {
        this.logger.warn(`updateProductSalesCounts failed for one doc: ${JSON.stringify(item.update?.error)}`);
      }
    }
    return applied;
  }

  async deleteProduct(masterId: string): Promise<void> {
    const client = this.openSearchService.getClient();
    const index = this.openSearchService.getProductsIndex();
    await this.ensureProductsIndex();

    try {
      await client.delete({
        index,
        id: masterId,
      });
    } catch (error) {
      if (error.meta?.statusCode === 404) {
        this.logger.debug(`Product ${masterId} not found in index`);
        return;
      }
      throw error;
    }
  }

  /**
   * 본 목록과 건수는 «확실한 결과»만 쓴다 — 어떤 정렬이든 같다. 닮은 글자·뜻이 가까운 상품은
   * 확실한 결과가 한 화면을 못 채울 때만 similarItems 로 따로 준다.
   */
  async searchProducts(query: ProductSearchQueryDto): Promise<ProductSearchResponseDto> {
    const index = this.openSearchService.getProductsIndex();
    await this.ensureProductsIndex();

    const page = query.page || 1;
    const size = query.size || 20;
    const from = (page - 1) * size;
    const sort = this.buildSort(query);
    const keyword = boundKeyword(query.q);
    const pagination = (total: number) => ({ page, size, total, totalPages: Math.ceil(total / size) });

    if (!keyword) {
      const response = await this.executeSearch({
        index,
        query: { bool: { filter: this.buildFilterClauses(query) } },
        sort,
        from,
        size,
      });
      const total = this.extractTotal(response.body.hits.total);
      return {
        items: (response.body.hits.hits as any[]).map((hit) => this.toItem(hit)),
        pagination: pagination(total),
        keywordMatchCount: total,
      };
    }

    // 기다리지 않는다 — 이번 검색은 지금 가진 사전으로 간다.
    void this.spellCorrectionService.refreshIfStale().catch(() => undefined);

    let found = await this.searchConfident(index, query, keyword, sort, from, size);
    let usedKeyword = keyword;
    let rescuedBy: QueryRescuer | null = null;

    const originalTotal = found.total;
    // 한 화면도 못 채웠으면 고쳐 찾아 본다. 0건이면 처음 결과가 나온 말을 쓰고, 몇 건이라도 있으면
    // 고친 말이 그 결과를 다 품으면서 더 많이 찾을 때만 바꾼다.
    if (found.total < SIMILAR_THRESHOLD && query.correct !== false) {
      const rescued = await this.rescue(index, query, keyword, found, sort, from, size);
      if (rescued) {
        found = rescued.page;
        usedKeyword = rescued.keyword;
        rescuedBy = rescued.rescuer;
      }
    }

    const similarHits = await this.searchSimilar(index, query, usedKeyword, found);
    if (rescuedBy) {
      this.logger.log(`검색어 교정(${rescuedBy.name}): "${keyword}" → "${usedKeyword}" (${found.total}건)`);
    }

    // 추측으로 고쳐 찾은 건수는 원래 검색어의 몫이 아니다 — 그래야 "바리깡" 이 소싱 후보에 남는다.
    const guessed = rescuedBy !== null && !rescuedBy.countsAsFound;

    return {
      items: found.hits.map((hit) => this.toItem(hit)),
      pagination: pagination(found.total),
      resolution: rescuedBy?.name ?? 'original',
      ...(rescuedBy ? { correctedQuery: usedKeyword } : {}),
      // 추측으로 고쳤으면 원래 말이 찾은 건수(대개 0)를 남긴다.
      keywordMatchCount: guessed ? originalTotal : found.total,
      ...(guessed ? { correctedMatchCount: found.total } : {}),
      ...(similarHits.length > 0 ? { similarItems: similarHits.map((hit) => this.toItem(hit)) } : {}),
    };
  }

  private toItem(hit: any): ProductSearchItemDto {
    const source = hit._source as SearchProductDocument;
    return {
      productId: source.master_id,
      versionId: source.version_id,
      name: source.name,
      thumbnail: source.thumbnail,
      brand: source.brand,
      minBasePrice: source.min_base_price,
      maxBasePrice: source.max_base_price,
      minMembershipPrice: source.min_membership_price,
      maxMembershipPrice: source.max_membership_price,
      categoryIds: source.category_ids || [],
      score: hit._score ?? null,
    };
  }

  /** 확실한 결과 한 페이지와 건수. 조회는 한 번이다. */
  private async searchConfident(
    index: string,
    query: ProductSearchQueryDto,
    keyword: string,
    sort: any[],
    from: number,
    size: number,
  ): Promise<ConfidentPage> {
    const { alternatives, sameWordsCount } = this.alternativesOf(keyword);
    const noriByAlternative = new Map<string, NoriTokens>();
    await Promise.all(
      alternatives.map(async (alternative) => {
        noriByAlternative.set(alternative, await this.analyzeWords(alternative));
      }),
    );

    const textQuery = buildConfidentQuery(alternatives, noriByAlternative, sameWordsCount);
    const boolQuery = { bool: { must: [textQuery], filter: this.buildFilterClauses(query) } };
    // 창 밖의 페이지는 문서를 가져오지 않고 건수만 센다 — 저장소가 거절(=500)하게 두지 않는다.
    const outOfWindow = from + size > RESULT_WINDOW_LIMIT;

    const response = await this.executeSearch({
      index,
      // 리뷰·판매량 가점은 관련도순에서만 섞는다. 다른 정렬은 정렬 필드가 순서를 정한다.
      query: query.sort === 'relevance' ? this.wrapWithReviewBoost(boolQuery) : boolQuery,
      sort,
      from: outOfWindow ? 0 : from,
      size: outOfWindow ? 0 : size,
    });

    return {
      hits: outOfWindow ? [] : (response.body.hits.hits as any[]),
      total: Math.min(RESULT_WINDOW_LIMIT, this.extractTotal(response.body.hits.total)),
      textQuery,
    };
  }

  /**
   * 같은 뜻으로 찾을 말들. 첫 번째는 입력한 그대로다.
   * 붙여 쓴 말을 띄어 읽은 것("노몬드글루" → "노몬드 글루")과 사전으로 푼 것을 더한다 —
   * 어느 쪽도 글자를 고친 게 아니라서 「고쳐 찾기」가 아니라 확실한 결과로 친다.
   */
  private alternativesOf(keyword: string): { alternatives: string[]; sameWordsCount: number } {
    const spaced = spacingVariant(keyword, (word) => this.spellCorrectionService.segment(word));
    const forms = [...new Set(spaced ? [keyword, spaced] : [keyword])];
    const fromDictionary = forms.flatMap((form) => this.searchDictionaryService.expand(form).slice(1));

    // 입력한 말, 띄어 읽은 말, 그다음에 사전으로 푼 말 순서로 둔다.
    const alternatives = [...new Set([...forms, ...fromDictionary])].slice(0, MAX_ALTERNATIVES);
    return { alternatives, sameWordsCount: forms.length };
  }

  /**
   * 순서대로 고쳐 찾는다. 쓸 만한 제안이 끝까지 없으면 null — "닮은 말" 을 찾았다는 것만으로
   * 화면에 다른 검색어를 띄우면 안 된다.
   *
   * 원래 말이 0건이면 처음 결과가 나온 제안을 쓴다. 원래 말이 몇 건이라도 찾았으면 더 엄격하다:
   * 제안이 더 많이 찾고, 원래 결과를 하나도 빠뜨리지 않아야 한다. 상품 몇 개의 SEO 키워드 칸에 오타·영타가
   * 적혀 있으면 그 말이 그 상품들에만 걸리는데("shahsem" 1건, "헨나" 1건), 그 상품들은 고친 말로도 나온다.
   * 반대로 일부러 적어 둔 다른 이름("마잘")은 닮은 말("마찰")의 결과에 들어 있지 않다 — 그러면 건드리지 않는다.
   */
  private async rescue(
    index: string,
    query: ProductSearchQueryDto,
    keyword: string,
    current: ConfidentPage,
    sort: any[],
    from: number,
    size: number,
  ): Promise<{ page: ConfidentPage; keyword: string; rescuer: QueryRescuer } | null> {
    for (const rescuer of this.rescueOrder) {
      for (const candidate of rescuer.propose(keyword)) {
        const page = await this.searchConfident(index, query, candidate, sort, from, size);
        if (page.total <= current.total) {
          continue;
        }
        if (current.total === 0 || (await this.covers(index, query, page, current))) {
          return { page, keyword: candidate, rescuer };
        }
      }
    }
    return null;
  }

  /** wider 의 결과가 narrower 의 결과를 하나도 빠뜨리지 않는가. */
  private async covers(
    index: string,
    query: ProductSearchQueryDto,
    wider: ConfidentPage,
    narrower: ConfidentPage,
  ): Promise<boolean> {
    const response = await this.executeSearch({
      index,
      query: {
        bool: {
          must: [narrower.textQuery],
          must_not: [wider.textQuery],
          filter: this.buildFilterClauses(query),
        },
      },
      sort: [],
      from: 0,
      size: 0,
    });
    return this.extractTotal(response.body.hits.total) === 0;
  }

  /**
   * 비슷한 상품. 확실한 결과가 한 화면을 못 채운 1페이지 관련도순 검색에만 붙인다.
   * 여기서 나는 실패는 전부 삼킨다 — 덤이 본 목록을 죽이면 안 된다.
   */
  private async searchSimilar(
    index: string,
    query: ProductSearchQueryDto,
    keyword: string,
    found: ConfidentPage,
  ): Promise<any[]> {
    const isFirstPage = (query.page || 1) === 1;
    if (!isFirstPage || query.sort !== 'relevance' || query.correct === false || found.total >= SIMILAR_THRESHOLD) {
      return [];
    }

    const filter = this.buildFilterClauses(query);
    const lookups = Promise.all([
      this.searchSimilarByTypo(index, keyword, filter, found.textQuery),
      this.searchSimilarByVector(index, keyword, filter, found.textQuery),
    ]);

    // 임베딩 API 는 바깥 서비스다. 느려진 날 본 목록이 같이 느려지면 안 된다.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SIMILAR_DEADLINE_MS);
    });
    const settled = await Promise.race([lookups, deadline]);
    clearTimeout(timer);

    if (!settled) {
      this.logger.warn(`비슷한 상품 조회가 ${SIMILAR_DEADLINE_MS}ms 를 넘겼다 — 본 목록만 쓴다: "${keyword}"`);
      return [];
    }

    const [typoHits, vectorHits] = settled;
    return mergeSimilar(typoHits, vectorHits, new Set(found.hits.map((hit) => hit._id as string)));
  }

  private async searchSimilarByTypo(
    index: string,
    keyword: string,
    filter: any[],
    confidentQuery: Record<string, unknown>,
  ): Promise<any[]> {
    const typoQuery = buildTypoSimilarQuery(keyword);
    if (!typoQuery) {
      return [];
    }

    try {
      const response = await this.executeSearch({
        index,
        query: { bool: { must: [typoQuery], filter, must_not: [confidentQuery] } },
        sort: [{ _score: { order: 'desc' } }],
        from: 0,
        size: SIMILAR_LIMIT,
        trackTotalHits: false,
      });
      return response.body.hits.hits as any[];
    } catch (error) {
      this.logger.warn(
        `비슷한 상품(오타) 조회 실패 — 본 목록만 쓴다: ${error instanceof Error ? error.message : error}`,
      );
      return [];
    }
  }

  private async searchSimilarByVector(
    index: string,
    keyword: string,
    filter: any[],
    confidentQuery: Record<string, unknown>,
  ): Promise<any[]> {
    if (!this.embeddingService.enabled) {
      return [];
    }

    try {
      const vector = await this.embeddingService.embedQuery(keyword);
      if (!vector) {
        return [];
      }

      const response = await this.openSearchService.getClient().search({
        index,
        body: {
          size: SIMILAR_VECTOR_POOL,
          // k-NN 은 하한이 없으면 항상 k 개를 채워 온다. 점수로 끊는다.
          min_score: SIMILAR_VECTOR_MIN_SCORE,
          _source: SEARCH_ITEM_SOURCE_FIELDS,
          query: {
            bool: {
              must: [{ knn: { name_vector: { vector, k: SIMILAR_VECTOR_POOL } } }],
              filter,
              must_not: [confidentQuery],
            },
          },
        },
      });
      return response.body.hits.hits as any[];
    } catch (error) {
      this.logger.warn(
        `비슷한 상품(벡터) 조회 실패 — 본 목록만 쓴다: ${error instanceof Error ? error.message : error}`,
      );
      return [];
    }
  }

  /**
   * 키워드 ↔ 상품 색인 대조 **근거** — 자동 "판정"에 쓰지 않는다.
   * 사람이 개발/MD 를 판단할 재료로, (1) 문자열 포함 정확 일치(오타보정·fuzzy 없음 —
   * scripts/ops/search-zero-hit/collect.py 의 index_match 와 같은 절)와 (2) 자모 유사
   * 상품명(검색 엔진의 오타 절과 같은 name_jamo/brand_jamo fuzzy)을 함께 돌려준다.
   * 유사 매칭은 무관 상품이 걸릴 수 있으므로 화면에서 "유사" 라벨로만 보여줄 것.
   */
  async getKeywordMatchEvidence(keywords: string[]): Promise<Map<string, KeywordMatchEvidence>> {
    const result = new Map<string, KeywordMatchEvidence>();
    if (keywords.length === 0) return result;

    const client = this.openSearchService.getClient();
    const index = this.openSearchService.getProductsIndex();
    await this.ensureProductsIndex();

    const escapeWildcard = (value: string) => value.replace(/([*?\\])/g, '\\$1');
    // 키워드당 msearch 2건(정확·유사)이라 배치를 절반으로 줄인다.
    const batchSize = 20;
    for (let start = 0; start < keywords.length; start += batchSize) {
      const chunk = keywords.slice(start, start + batchSize);
      const lines: Record<string, unknown>[] = [];
      for (const keyword of chunk) {
        const compactRaw = compactText(keyword).toLowerCase();
        const compact = escapeWildcard(compactRaw);
        lines.push({ index });
        lines.push({
          size: EVIDENCE_SAMPLE_SIZE,
          track_total_hits: true,
          _source: ['name'],
          query: {
            bool: {
              should: [
                { wildcard: { name_compact: { value: `*${compact}*` } } },
                { wildcard: { 'brand.keyword': { value: `*${escapeWildcard(keyword)}*` } } },
                { match_phrase: { brand: keyword } },
                { match_phrase: { seo_keywords: keyword } },
                { match_phrase: { tags: keyword } },
              ],
              minimum_should_match: 1,
            },
          },
        });
        lines.push({ index });
        // 자모 유사 — 비슷한 상품의 자모 오타 절(buildTypoSimilarQuery)과 같은 필드·fuzziness 규칙.
        // 너무 짧은 키워드는 편집거리 1도 헐거워서 아예 안 돌린다 (match_none).
        lines.push({
          size: EVIDENCE_SAMPLE_SIZE,
          _source: ['name'],
          query:
            compactRaw.length >= JAMO_TYPO_MIN_LENGTH
              ? {
                  multi_match: {
                    query: toJamo(keyword),
                    fields: ['name_jamo^6', 'brand_jamo^4'],
                    fuzziness: compactRaw.length >= JAMO_FUZZY2_MIN_LENGTH ? 2 : 1,
                    prefix_length: 0,
                    max_expansions: 25,
                    minimum_should_match: '100%',
                  },
                }
              : { match_none: {} },
        });
      }
      const response = await client.msearch({ body: lines });
      const responses: any[] = (response.body as any)?.responses ?? [];
      chunk.forEach((keyword, offset) => {
        const exact = responses[offset * 2];
        const similar = responses[offset * 2 + 1];
        const totalRaw = exact?.hits?.total;
        const exactNames = extractHitNames(exact);
        result.set(keyword, {
          exactCount: Number((typeof totalRaw === 'number' ? totalRaw : totalRaw?.value) ?? 0),
          exactNames,
          // 정확 일치에 이미 나온 이름은 유사 목록에서 뺀다 — 화면 중복 방지
          similarNames: extractHitNames(similar).filter((name) => !exactNames.includes(name)),
        });
      });
    }
    return result;
  }

  // 거절된 promise 를 «들고 있으면» 안 된다. OpenSearch 가 돌아와도 캐시된 거절이 그대로
  // 돌아와 이 프로세스가 사는 동안 영영 색인을 못 연다. 예전엔 부팅에서 죽고 새로 뜨는 덕에
  // 가려져 있던 함정이다 — 부팅이 살아남게 된 지금은 여기서 비워야 재연결이 성립한다.
  private ensureProductsIndex(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initIndex().catch((error) => {
        this.initPromise = null;
        throw error;
      });
    }
    return this.initPromise;
  }

  private async initIndex(): Promise<void> {
    const client = this.openSearchService.getClient();
    const index = this.openSearchService.getProductsIndex();
    const existsResponse = await client.indices.exists({ index });

    if (!existsResponse.body) {
      try {
        await client.indices.create({
          index,
          body: {
            settings: PRODUCTS_INDEX_SETTINGS,
            mappings: PRODUCTS_INDEX_MAPPINGS,
          },
        });
        this.logger.log(`Created products index: ${index}`);
      } catch (error) {
        // initPromise 비우기는 ensureProductsIndex 의 catch 가 «모든» 실패 경로에 대해 한다.
        // 여기서만 비우면 위 indices.exists() 가 던지는 경우(=접속 불가)가 빠진다.
        if (error.meta?.body?.error?.type !== 'resource_already_exists_exception') {
          throw error;
        }
      }
    }

    // Ensure review field mappings exist (additive PUT — safe to call on every startup)
    try {
      await client.indices.putMapping({
        index,
        body: REVIEW_FIELDS_MAPPINGS,
      });
    } catch (error) {
      this.logger.warn(`putMapping for review fields failed (non-fatal): ${error.message}`);
    }

    // 판매량 필드도 additive PUT — 재색인 없이 기존 인덱스에 붙는다.
    try {
      await client.indices.putMapping({
        index,
        body: SALES_FIELDS_MAPPINGS,
      });
    } catch (error) {
      this.logger.warn(`putMapping for sales fields failed (non-fatal): ${error.message}`);
    }

    // Ensure members-only visibility field mapping exists (additive PUT — 기존 인덱스에도 적용)
    try {
      await client.indices.putMapping({
        index,
        body: MEMBERS_ONLY_FIELD_MAPPINGS,
      });
    } catch (error) {
      this.logger.warn(`putMapping for members-only field failed (non-fatal): ${error.message}`);
    }

    // 재색인 전까지 기존 문서는 값이 비어 자모 절만 안 걸린다.
    try {
      await client.indices.putMapping({
        index,
        body: JAMO_FIELDS_MAPPINGS,
      });
    } catch (error) {
      this.logger.warn(`putMapping for jamo fields failed (non-fatal): ${error.message}`);
    }

    // 자모와 마찬가지로 기존 문서는 재색인 전까지 값이 비어 있다.
    try {
      await client.indices.putMapping({
        index,
        body: SEO_FIELDS_MAPPINGS,
      });
    } catch (error) {
      this.logger.warn(`putMapping for seo fields failed (non-fatal): ${error.message}`);
    }
  }

  private async executeSearch(params: {
    index: string;
    query: any;
    sort: any[];
    from: number;
    size: number;
    trackTotalHits?: boolean;
  }): Promise<any> {
    const client = this.openSearchService.getClient();
    return client.search({
      index: params.index,
      // 색인 refresh 시 OpenSearch 가 자동 무효화한다.
      request_cache: true,
      body: {
        query: params.query,
        sort: params.sort,
        from: params.from,
        size: params.size,
        track_total_hits: params.trackTotalHits ?? true,
        _source: SEARCH_ITEM_SOURCE_FIELDS,
      },
    });
  }

  private extractTotal(totalField: unknown): number {
    if (typeof totalField === 'object' && totalField !== null) {
      const value = (totalField as { value?: unknown }).value;
      return typeof value === 'number' ? value : 0;
    }
    return typeof totalField === 'number' ? totalField : 0;
  }

  /** 검색어의 낱말마다 nori 토큰을 구한다. 분석을 못 한 낱말은 빠진다 — 절 빌더가 보수적으로 다룬다. */
  private async analyzeWords(text: string): Promise<NoriTokens> {
    const words = [...new Set(text.trim().split(/\s+/).filter(Boolean))];
    const tokens = new Map<string, string[]>();

    await Promise.all(
      words.map(async (word) => {
        const analyzed = await this.analyzeNori(word);
        if (analyzed) {
          tokens.set(word, analyzed);
        }
      }),
    );

    return tokens;
  }

  // 실패는 null — 토큰 정보는 절을 다듬는 재료일 뿐이라 없어도 검색은 간다. 실패는 캐시하지 않는다.
  private async analyzeNori(word: string): Promise<string[] | null> {
    const cached = this.noriTokenCache.get(word);
    if (cached) {
      return cached;
    }

    try {
      const response = await this.openSearchService.getClient().indices.analyze({
        index: this.openSearchService.getProductsIndex(),
        body: { analyzer: 'nori', text: word },
      });
      const tokens = ((response.body?.tokens ?? []) as { token: string }[]).map((item) => item.token);

      if (this.noriTokenCache.size >= NORI_ANALYZE_CACHE_LIMIT) {
        this.noriTokenCache.clear();
      }
      this.noriTokenCache.set(word, tokens);
      return tokens;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`nori analyze failed for "${word}" (non-fatal): ${reason}`);
      return null;
    }
  }

  // final_score = text_relevance_score
  //             + (bayesian_review_score * reviewScoreWeight)
  //             + (ln(1 + sales_count) * salesScoreWeight)
  //
  // 두 가중치 모두 일부러 작다 — 텍스트 점수는 1000 단위라 이 항들은 «텍스트가 거의 같을 때만»
  // 순서를 뒤집는 동점 처리로 동작한다. 실제로 "메가 액상 색소"/"메가 펌핑 색소"처럼 점수가
  // 소수점까지 같은 경우가 흔해서 뒤집을 여지는 충분하다.
  //
  // 판매량에 log 를 씌우는 이유: 누적 판매는 0~수천으로 자릿수가 벌어져 선형으로 더하면
  // 베스트셀러가 텍스트 관련도를 통째로 덮는다. 그러면 잘 팔린 상품이 더 위로 → 더 팔림 →
  // 더 위로 가 되어 신상품이 영영 안 올라온다. ln(1+n) 이면 1000개 팔린 상품이 10개 팔린
  // 상품보다 2.9배가 아니라 ~2.9점 만큼만 앞선다.
  private wrapWithReviewBoost(boolQuery: any): any {
    return {
      function_score: {
        query: boolQuery,
        functions: [
          {
            field_value_factor: {
              field: 'bayesian_review_score',
              factor: this.reviewScoreWeight,
              modifier: 'none',
              missing: 3.5,
            },
          },
          {
            // field_value_factor 는 modifier(factor × 값) 순서다. factor 에 가중치를
            // 넣으면 ln(1 + w×n) 이 되어 log 안으로 들어가버리므로, factor 는 1 로 두고
            // 가중치는 function 의 weight 로 곱한다 → ln(1+n) × w.
            field_value_factor: {
              field: 'sales_count',
              factor: 1,
              modifier: 'ln1p',
              missing: 0,
            },
            weight: this.salesScoreWeight,
          },
        ],
        score_mode: 'sum',
        boost_mode: 'sum',
      },
    };
  }

  private buildFilterClauses(query: ProductSearchQueryDto): any[] {
    const filters: any[] = [{ term: { status: 'active' } }];

    if (query.categoryIds?.length) {
      filters.push({
        terms: { category_ids: query.categoryIds },
      });
    }

    if (query.brands?.length) {
      filters.push({
        terms: { 'brand.keyword': query.brands },
      });
    }

    if (query.minPrice !== undefined) {
      filters.push({
        range: { max_base_price: { gte: query.minPrice } },
      });
    }

    if (query.maxPrice !== undefined) {
      filters.push({
        range: { min_base_price: { lte: query.maxPrice } },
      });
    }

    // 멤버십 아닌 사용자에겐 멤버십 전용 노출 상품을 제외한다.
    // filter 안에서 걸러야 pagination.total/totalPages 가 소스에서 정확해진다(사후 필터의 count 불일치 방지).
    // 플래그 미지정 시 fail-closed(제외)로 동작. must_not term(true) 이라 아직 backfill 안 된
    // 기존 문서(필드 없음)는 제외되지 않음 — 하위호환.
    if (!query.includeMembersOnly) {
      filters.push({
        bool: { must_not: [{ term: { is_visible_to_members_only: true } }] },
      });
    }

    return filters;
  }

  private buildSort(query: ProductSearchQueryDto): any[] {
    switch (query.sort) {
      case 'newest':
        return [{ updated_at: { order: 'desc' } }];
      case 'price_asc':
        return [{ min_base_price: { order: 'asc', missing: '_last' } }];
      case 'price_desc':
        return [{ min_base_price: { order: 'desc', missing: '_last' } }];
      case 'review':
        // Explicit review sort: quality confidence + diminishing review-count volume.
        // review_sort_score = bayesian_review_score
        //   + min(1, log1p(review_count) / log1p(REVIEW_SORT_COUNT_SATURATION)) * REVIEW_SORT_VOLUME_WEIGHT.
        return [
          { review_sort_score: { order: 'desc', missing: 0 } },
          { review_count: { order: 'desc', missing: 0 } },
          { updated_at: { order: 'desc' } },
        ];
      case 'relevance':
      default:
        if (query.q?.trim()) {
          // 관련도순은 리뷰·판매량 가점이 섞인 _score 로 정렬한다.
          return [{ _score: { order: 'desc' } }, { updated_at: { order: 'desc' } }];
        }
        return [{ updated_at: { order: 'desc' } }];
    }
  }
}
