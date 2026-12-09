export const DEFAULT_QUERY_EVENTS_INDEX = 'search_query_events';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const QUERY_EVENTS_INDEX_SETTINGS: Record<string, any> = {
  number_of_shards: 1,
  number_of_replicas: 1,
};

export const QUERY_EVENTS_INDEX_MAPPINGS = {
  properties: {
    keyword: { type: 'keyword' as const },
    keyword_norm: { type: 'keyword' as const },
    keyword_compact: { type: 'keyword' as const },
    searched_at: { type: 'date' as const },
    result_count: { type: 'integer' as const },
    corrected_query: { type: 'keyword' as const },
    corrected_count: { type: 'integer' as const },
    shown_count: { type: 'integer' as const },
    dictionary_applied: { type: 'boolean' as const },
    visit_id: { type: 'keyword' as const },
    search_id: { type: 'keyword' as const },
  },
} as const;

// 기존 인덱스에 additive 로 putMapping 하기 위한 필드. 교정 두 칸은 오타를 고쳐서 찾은 검색에만 값이 있고,
// 나머지 넷은 검색 뒤 행동 분석용이다.
export const QUERY_EVENTS_ADDED_MAPPINGS = {
  properties: {
    corrected_query: { type: 'keyword' as const },
    corrected_count: { type: 'integer' as const },
    shown_count: { type: 'integer' as const },
    dictionary_applied: { type: 'boolean' as const },
    visit_id: { type: 'keyword' as const },
    search_id: { type: 'keyword' as const },
  },
} as const;

export interface SearchQueryEventDocument {
  keyword: string;
  keyword_norm: string;
  keyword_compact: string;
  searched_at: string;
  /** 입력한 말(영타 변환·사전 포함)로 찾은 건수. 오타를 고쳐서 찾았으면 0 이다 */
  result_count: number;
  /** 오타를 고쳐서 찾았을 때의 그 말과 건수 */
  corrected_query?: string;
  corrected_count?: number;
  shown_count?: number;
  dictionary_applied?: boolean;
  visit_id?: string;
  search_id?: string;
}
