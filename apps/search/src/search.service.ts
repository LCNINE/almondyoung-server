import { Injectable, Logger } from '@nestjs/common';
import { ProductSearchQueryDto } from './dto/product-search-query.dto';
import { ProductSearchResponseDto } from './dto/product-search-response.dto';
import { SuggestKeywordsQueryDto } from './dto/suggest-keywords-query.dto';
import { SearchSuggestionsResponseDto, TrendingKeywordsResponseDto } from './dto/search-keyword-response.dto';
import { TrendingKeywordsQueryDto } from './dto/trending-keywords-query.dto';
import { ProductIndexService } from './product-index.service';
import { deriveSearchId } from './behavior/search-identity';
import { SearchKeywordService, normalizeKeyword } from './search-keyword.service';

const RELATED_KEYWORDS_SIZE = 10;

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(
    private readonly productIndexService: ProductIndexService,
    private readonly searchKeywordService: SearchKeywordService,
  ) {}

  async searchProducts(query: ProductSearchQueryDto): Promise<ProductSearchResponseDto> {
    const found = await this.productIndexService.searchProducts(query);
    const hasKeyword = Boolean(query.q?.trim());
    // 페이지·track 과 무관하게 준다 — 2페이지의 누름도 같은 값을 써야 한다.
    const response =
      hasKeyword && query.visitId
        ? { ...found, searchId: deriveSearchId(query.visitId, normalizeKeyword(query.q ?? '')) }
        : found;
    const isFirstPage = (query.page || 1) === 1;

    if (hasKeyword && isFirstPage && query.track !== false) {
      // pagination.total 이 아니라 keywordMatchCount 를 남긴다 — total 에는 오타를 고쳐서 찾은 몫이
      // 섞여 있어, 안 파는 상품의 검색어가 0 건으로 안 잡힌다. 고쳐서 찾았다는 사실은 따로 적는다.
      const resultCount = response.keywordMatchCount ?? response.pagination.total;
      const corrected =
        response.resolution === 'spell' && response.correctedQuery
          ? { query: response.correctedQuery, count: response.correctedMatchCount ?? 0 }
          : undefined;
      const recording = this.searchKeywordService.recordSearchKeyword(query.q || '', resultCount, corrected, {
        shownCount: response.pagination.total,
        dictionaryApplied: response.dictionaryApplied ?? false,
        ...(query.visitId && response.searchId ? { visitId: query.visitId, searchId: response.searchId } : {}),
      });
      void recording.catch((error) => {
        this.logger.warn(`Failed to record search keyword: ${error instanceof Error ? error.message : String(error)}`);
      });
    }

    if (!hasKeyword) {
      return response;
    }

    // 교정된 검색어가 있으면 그쪽으로 연관어를 찾는다 — "tpwp" 로는 아무것도 안 걸린다.
    const relatedSource = response.correctedQuery || query.q!.trim();
    const relatedKeywords = await this.searchKeywordService
      .getRelatedKeywords(relatedSource, RELATED_KEYWORDS_SIZE)
      .catch((error) => {
        this.logger.warn(`Failed to load related keywords: ${error instanceof Error ? error.message : String(error)}`);
        return [] as string[];
      });

    return relatedKeywords.length > 0 ? { ...response, relatedKeywords } : response;
  }

  async getTrendingKeywords(query: TrendingKeywordsQueryDto): Promise<TrendingKeywordsResponseDto> {
    return this.searchKeywordService.getTrendingKeywords(query.size || 10);
  }

  async suggestKeywords(query: SuggestKeywordsQueryDto): Promise<SearchSuggestionsResponseDto> {
    return this.searchKeywordService.suggestKeywords(query.q || '', query.size || 10);
  }
}
