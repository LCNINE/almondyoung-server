import { KeywordDetailQuery, KeywordStatisticsQuery, ZeroHitKeywordsQuery } from '@/lib/api/domains/search';

export const searchQueryKeys = {
  all: ['search'] as const,
  keywordStatistics: (query: KeywordStatisticsQuery) =>
    [...searchQueryKeys.all, 'keyword-statistics', query] as const,
  zeroHitKeywords: (query: ZeroHitKeywordsQuery) =>
    [...searchQueryKeys.all, 'zero-hit-keywords', query] as const,
  zeroHitKeywordsAll: () => [...searchQueryKeys.all, 'zero-hit-keywords'] as const,
  keywordDetail: (query: KeywordDetailQuery) => [...searchQueryKeys.all, 'keyword-detail', query] as const,
  keywordDetailAll: () => [...searchQueryKeys.all, 'keyword-detail'] as const,
  dictionary: () => [...searchQueryKeys.all, 'dictionary'] as const,
  // 사전 키와 접두를 겹치지 않는다 — 사전 쓰기가 미리보기까지 다시 부르지 않게
  dictionaryPreview: (terms: string[]) => [...searchQueryKeys.all, 'dictionary-preview', terms] as const,
};
