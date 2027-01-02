import type { ActionSpec } from '../actions';

export const PUTAWAY_ACTIONS = {
  part: { id: 'putaway-part', key: 'F8', label: '일부만 올리기' },
  undo: { id: 'putaway-undo', key: 'F9', label: '방금 올린 것 되돌리기' },
  more: { id: 'putaway-more', key: 'F12', label: '다른 적치 보기' },
  cancel: { id: 'putaway-cancel', key: 'Escape', label: '일부만 올리기 취소' },
} as const satisfies Record<string, ActionSpec>;
