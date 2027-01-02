import type { ActionSpec } from '../actions';

export const FIND_ACTIONS = {
  move: { id: 'find-move', key: 'F8', label: '다른 선반으로 옮기기' },
  label: { id: 'find-label', key: 'F9', label: '라벨 출력' },
  shelfLabel: {
    id: 'find-shelf-label',
    key: 'F10',
    label: '이 선반 라벨 출력',
  },
  count: { id: 'find-count', key: 'F11', label: '이 선반 실사하기' },
  cancel: { id: 'find-cancel', key: 'Escape', label: '옮기기 그만두기' },
} as const satisfies Record<string, ActionSpec>;
