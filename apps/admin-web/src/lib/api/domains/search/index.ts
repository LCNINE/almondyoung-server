import { client } from '@/lib/api/client';
import { SEARCH_SERVICE_BASE_URL } from '@/const/api-const';

export interface KeywordStatisticsQuery {
  from: string;
  to: string;
  limit?: number;
}

export interface KeywordVolumeBucket {
  /** KST 달력 날짜 (YYYY-MM-DD) */
  bucket: string;
  count: number;
  zeroCount: number;
}

export interface TopKeyword {
  keyword: string;
  keywordNorm: string;
  count: number;
  /** 이 키워드 검색 중 결과 0건이었던 횟수 */
  zeroCount: number;
  lastSearchedAt: string;
  /** 직전 동일 길이 기간의 검색 횟수 */
  previousCount: number;
}

export interface ZeroResultKeyword {
  keyword: string;
  keywordNorm: string;
  count: number;
  lastSearchedAt: string;
}

export interface KeywordStatistics {
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  totalSearches: number;
  zeroResultSearches: number;
  series: KeywordVolumeBucket[];
  top: TopKeyword[];
  /** 결과 0건 검색어 순위 — 수요는 있는데 상품이 없는 키워드 */
  zeroTop: ZeroResultKeyword[];
  /** 전기간 대비 검색량 급상승 키워드 */
  rising: TopKeyword[];
}

// ─── 키워드 운영 (0건 방치 추적·담당·메모) ───

export const KEYWORD_ISSUE_STATUSES = ['new', 'dev', 'md', 'in_progress', 'resolved', 'ignored'] as const;
export type KeywordIssueStatus = (typeof KEYWORD_ISSUE_STATUSES)[number];

export interface KeywordIssue {
  keywordNorm: string;
  keyword: string;
  status: KeywordIssueStatus;
  assigneeId: string | null;
  assigneeName: string | null;
  memo: string | null;
  updatedAt: string;
}

export interface ZeroHitKeywordRow {
  keyword: string;
  keywordNorm: string;
  zeroCount: number;
  lastSearchedAt: string;
  lastPositiveAt: string | null;
  firstZeroAt: string | null;
  /** 마지막 결과 있음(없으면 최초 0건)부터 오늘까지의 일수 — "N일 지연" 배지 */
  neglectDays: number;
  /** 0건 이후 결과가 다시 나오기 시작했으면 true (자동 해소) */
  resolvedByIndex: boolean;
  /** 색인 대조 근거 — 자동 판정 없음, 개발/MD 판단 재료 */
  matchedProductsCount: number;
  matchedProductNames: string[];
  /** 자모 유사(오타 후보) 상품명 — 무관 상품이 섞일 수 있는 참고 정보 */
  similarProductNames: string[];
  correctedQuery: string | null;
  /** 가장 최근 검색이 오타를 고쳐서 찾은 것이면 그 말과 건수 — 소싱 후보가 아니라 사전 후보 */
  foundByCorrection?: { query: string; count: number } | null;
  issue: KeywordIssue | null;
}

/** 담당자 한 명이 맡고 있는 0건 검색어 종수 */
export interface KeywordAssigneeLoad {
  assigneeId: string;
  assigneeName: string | null;
  count: number;
}

/** 방치 일수 구간별 검색어 종수 — 자동 해소분 제외 */
export interface NeglectBuckets {
  under7: number;
  from7to13: number;
  from14to29: number;
  over30: number;
}

/**
 * 아래 값은 전부 **검색어 종수**이지 검색 횟수가 아니다.
 * status 필터를 걸어도 요약은 기간 전체 기준으로 내려온다.
 */
export interface ZeroHitSummary {
  zeroKeywordCount: number;
  /** 사람이 지정한 처리 상태와 무관한 방치 종수 */
  neglectedOver7Days: number;
  /** 그중 아직 안 닫힌 것 — "오늘의 할 일" 자리에 쓰는 값 */
  openNeglectedOver7Days: number;
  maxNeglectDays: number;
  neglectBuckets: NeglectBuckets;
  byStatus: Record<KeywordIssueStatus, number>;
  unassignedCount: number;
  /** 담당자별 검색어 종수 — 많이 맡은 순. 미지정은 unassignedCount 로 따로 나온다. */
  byAssignee: KeywordAssigneeLoad[];
  resolvedByIndexCount: number;
}

/** 목록 필터 — 6개 처리 상태 + 'open'(아직 처리할 일만) */
export const KEYWORD_ISSUE_FILTERS = [...KEYWORD_ISSUE_STATUSES, 'open'] as const;
export type KeywordIssueFilter = (typeof KEYWORD_ISSUE_FILTERS)[number];

export interface ZeroHitKeywordsQuery {
  from: string;
  to: string;
  page?: number;
  limit?: number;
  status?: KeywordIssueFilter;
}

export interface ZeroHitKeywordsResult {
  range: { from: string; to: string };
  page: number;
  limit: number;
  totalItems: number;
  summary: ZeroHitSummary;
  items: ZeroHitKeywordRow[];
}

export interface KeywordDetailQuery {
  keyword: string;
  from: string;
  to: string;
}

export interface KeywordDetail {
  keyword: string;
  keywordNorm: string;
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  /** 기간 내 검색 횟수 — 0 이면 "검색 이력 없음" 정상 케이스 */
  count: number;
  zeroCount: number;
  previousCount: number;
  series: KeywordVolumeBucket[];
  lastSearchedAt: string | null;
  lastPositiveAt: string | null;
  firstZeroAt: string | null;
  neglectDays: number | null;
  matchedProductsCount: number;
  matchedProductNames: string[];
  similarProductNames: string[];
  correctedQuery: string | null;
  issue: KeywordIssue | null;
}

export interface UpsertKeywordIssueInput {
  keywordNorm: string;
  keyword: string;
  status?: KeywordIssueStatus;
  assigneeId?: string | null;
  assigneeName?: string | null;
  memo?: string | null;
}

// ─── 검색 사전 (손님 말 → 찾을 말) ───

export type DictionaryEntryKind = 'one_way' | 'group';
export type DictionaryEntryStatus = 'candidate' | 'active' | 'rejected';
export type DictionaryEntryOrigin = 'human' | 'log' | 'ai';

export interface DictionaryEntry {
  id: string;
  kind: DictionaryEntryKind;
  /** 묶음이면 null */
  sourceTerm: string | null;
  terms: string[];
  status: DictionaryEntryStatus;
  origin: DictionaryEntryOrigin;
  evidenceCount: number | null;
  memo: string | null;
  updatedAt: string;
}

export interface DictionaryEntryInput {
  kind: DictionaryEntryKind;
  sourceTerm?: string | null;
  terms: string[];
  memo?: string | null;
}

export interface DictionaryPreviewRow {
  term: string;
  count: number;
  names: string[];
}

export const searchAdminApi = {
  getKeywordStatistics: async (query: KeywordStatisticsQuery): Promise<KeywordStatistics> => {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    if (query.limit) params.set('limit', String(query.limit));
    const res = await client.get(
      `${SEARCH_SERVICE_BASE_URL}/search/admin/keywords/statistics?${params.toString()}`
    );
    return res.data;
  },

  getZeroHitKeywords: async (query: ZeroHitKeywordsQuery): Promise<ZeroHitKeywordsResult> => {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    if (query.page) params.set('page', String(query.page));
    if (query.limit) params.set('limit', String(query.limit));
    if (query.status) params.set('status', query.status);
    const res = await client.get(
      `${SEARCH_SERVICE_BASE_URL}/search/admin/keywords/zero-hit?${params.toString()}`
    );
    return res.data;
  },

  getKeywordDetail: async (query: KeywordDetailQuery): Promise<KeywordDetail> => {
    const params = new URLSearchParams({ keyword: query.keyword, from: query.from, to: query.to });
    const res = await client.get(
      `${SEARCH_SERVICE_BASE_URL}/search/admin/keywords/detail?${params.toString()}`
    );
    return res.data;
  },

  upsertKeywordIssue: async ({ keywordNorm, ...body }: UpsertKeywordIssueInput): Promise<KeywordIssue> => {
    const res = await client.patch(
      `${SEARCH_SERVICE_BASE_URL}/search/admin/keywords/issues/${encodeURIComponent(keywordNorm)}`,
      body
    );
    return res.data;
  },

  listDictionary: async (status?: DictionaryEntryStatus): Promise<DictionaryEntry[]> => {
    const res = await client.get(`${SEARCH_SERVICE_BASE_URL}/search/admin/dictionary`, {
      params: status ? { status } : undefined,
    });
    return res.data;
  },

  previewDictionary: async (terms: string[]): Promise<DictionaryPreviewRow[]> => {
    const params = new URLSearchParams();
    terms.forEach((term) => params.append('terms', term));
    const res = await client.get(
      `${SEARCH_SERVICE_BASE_URL}/search/admin/dictionary/preview?${params.toString()}`
    );
    return res.data;
  },

  createDictionaryEntry: async (input: DictionaryEntryInput): Promise<DictionaryEntry> => {
    const res = await client.post(`${SEARCH_SERVICE_BASE_URL}/search/admin/dictionary`, input);
    return res.data;
  },

  updateDictionaryEntry: async (id: string, input: DictionaryEntryInput): Promise<DictionaryEntry> => {
    const res = await client.patch(
      `${SEARCH_SERVICE_BASE_URL}/search/admin/dictionary/${encodeURIComponent(id)}`,
      input
    );
    return res.data;
  },

  deleteDictionaryEntry: async (id: string): Promise<void> => {
    await client.delete(`${SEARCH_SERVICE_BASE_URL}/search/admin/dictionary/${encodeURIComponent(id)}`);
  },
};
