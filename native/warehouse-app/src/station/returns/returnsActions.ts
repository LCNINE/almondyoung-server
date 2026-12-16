import type { ActionSpec } from '../actions';

/**
 * F7 반품의 액션. 화면은 상태마다 일부만 선언한다 — 한 층에 F9·Escape 가 둘씩 오지 않게
 * (목록: 검색·검색 지우기, 반품 검수: 끝내기·덜 왔어요·바꾸기·되돌리기·나중에 하기).
 */
export const RETURNS_ACTIONS = {
  search: { id: 'returns-search', key: 'F9', label: '검색' },
  clear: { id: 'returns-clear', key: 'Escape', label: '검색 지우기' },
  mark: { id: 'returns-mark', key: 'F8', label: '불량·보류로 바꾸기' },
  undo: { id: 'returns-undo', key: 'F9', label: '방금 찍은 것 되돌리기' },
  finish: { id: 'returns-finish', key: 'F10', label: '검수 끝내기' },
  short: { id: 'returns-short', key: 'F11', label: '덜 왔어요' },
  back: { id: 'returns-back', key: 'Escape', label: '이 반품 나중에 하기' },
} as const satisfies Record<string, ActionSpec>;
