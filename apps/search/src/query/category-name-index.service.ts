import { Injectable, Logger } from '@nestjs/common';
import { OpenSearchService } from '../opensearch.service';

// 카테고리는 상품보다 드물게 바뀐다. 상품명 단어 사전과 같은 주기로 다시 읽는다.
const REFRESH_INTERVAL_MS = 30 * 60 * 1000;
// 읽기에 실패했을 때(검색 저장소 장애) 다시 두드리는 간격.
const RETRY_INTERVAL_MS = 60 * 1000;
// 집계로 받을 이름 수 상한. 지금 카테고리 이름은 수백 개다.
const NAME_LIMIT = 2000;
// 한 글자 검색어("젤")는 카테고리 전체를 끌어올 근거가 못 된다.
const MIN_KEYWORD_LENGTH = 2;

/** 검색어와 카테고리 이름을 견줄 때의 모양. 스토어프론트의 바로가기도 같은 규칙을 쓴다. */
export function normalizeCategoryName(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '');
}

function isTermsAggregate(value: unknown): value is { buckets: Array<{ key: unknown }> } {
  return typeof value === 'object' && value !== null && Array.isArray((value as { buckets?: unknown }).buckets);
}

/**
 * 색인에 있는 카테고리 이름 목록.
 *
 * 카테고리 이름은 확실한 결과의 매칭 칸이지만 nori 를 거친다. nori 가 못 읽는 이름("펌제" → 펌,
 * "고무판" → 무판)은 그 이름으로 검색해도 카테고리의 상품이 다 나오지 않는다. 검색어가 이름과
 * 통째로 같은지를 여기서 가려, 같으면 분석기를 거치지 않는 정확 일치로 찾게 한다.
 */
@Injectable()
export class CategoryNameIndexService {
  private readonly logger = new Logger(CategoryNameIndexService.name);
  // 정규화한 이름 → 색인에 적힌 그대로의 이름들("MAST 마스트", "mast 마스트").
  private namesByNormalized = new Map<string, string[]>();
  private ready = false;
  private lastBuiltAt = 0;
  private lastAttemptAt = 0;
  private building: Promise<void> | null = null;

  constructor(private readonly openSearchService: OpenSearchService) {}

  /** 색인에서 이름을 집계해 통째로 갈아 끼운다. 실패해도 검색은 그대로 간다(가진 목록을 계속 쓴다). */
  async build(): Promise<void> {
    this.lastAttemptAt = Date.now();
    try {
      const response = await this.openSearchService.getClient().search({
        index: this.openSearchService.getProductsIndex(),
        body: {
          size: 0,
          query: { term: { status: 'active' } },
          aggs: { names: { terms: { field: 'category_names.keyword', size: NAME_LIMIT } } },
        },
      });

      // 클라이언트 타입은 집계 종류를 모른다(합집합). terms 집계의 모양만 확인하고 읽는다.
      const names: unknown = response.body.aggregations?.names;
      const buckets = isTermsAggregate(names) ? names.buckets : [];
      const next = new Map<string, string[]>();
      for (const bucket of buckets) {
        if (typeof bucket.key !== 'string') continue;
        const normalized = normalizeCategoryName(bucket.key);
        if (!normalized) continue;
        next.set(normalized, [...(next.get(normalized) ?? []), bucket.key]);
      }

      this.namesByNormalized = next;
      this.ready = true;
      this.lastBuiltAt = Date.now();
    } catch (error) {
      this.logger.warn(`카테고리 이름 목록 읽기 실패: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** 오래됐으면 다시 읽는다. 읽는 중이면 그 읽기를 함께 기다린다. */
  refreshIfStale(): Promise<void> {
    if (this.building) {
      return this.building;
    }

    const now = Date.now();
    const stale = this.ready
      ? now - this.lastBuiltAt >= REFRESH_INTERVAL_MS
      : now - this.lastAttemptAt >= RETRY_INTERVAL_MS;
    if (!stale) {
      return Promise.resolve();
    }

    this.building = this.build().finally(() => {
      this.building = null;
    });
    return this.building;
  }

  /** 검색어와 통째로 같은 카테고리 이름들(색인에 적힌 그대로). 없으면 빈 배열. */
  resolve(keyword: string): string[] {
    const normalized = normalizeCategoryName(keyword);
    if (!this.ready || normalized.length < MIN_KEYWORD_LENGTH) {
      return [];
    }
    return this.namesByNormalized.get(normalized) ?? [];
  }
}
