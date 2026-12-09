export const DEFAULT_CLICK_EVENTS_INDEX = 'search_click_events';

// 검색 기록(search_query_events)과 같은 설정을 쓴다.
export { QUERY_EVENTS_INDEX_SETTINGS as CLICK_EVENTS_INDEX_SETTINGS } from './query-keyword-document.type';

export const CLICK_EVENTS_INDEX_MAPPINGS = {
  properties: {
    search_id: { type: 'keyword' as const },
    product_id: { type: 'keyword' as const },
    position: { type: 'integer' as const },
    section: { type: 'keyword' as const },
    kind: { type: 'keyword' as const },
    clicked_at: { type: 'date' as const },
  },
};

/** 누름 기록. 방문 값·검색어·계정·접속 정보는 싣지 않는다 — 검색 기록과는 search_id 로 잇는다. */
export interface SearchClickEventDocument {
  search_id: string;
  product_id: string;
  position: number;
  section: string;
  kind: string;
  clicked_at: string;
}
