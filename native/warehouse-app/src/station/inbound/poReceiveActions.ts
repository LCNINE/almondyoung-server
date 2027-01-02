import type { ActionSpec } from '../actions';

export const PO_RECEIVE_ACTIONS = {
  undo: { id: 'po-receive-undo', key: 'F9', label: '방금 찍은 것 되돌리기' },
  finish: { id: 'po-receive-finish', key: 'F10', label: '입고 끝내기' },
  short: { id: 'po-receive-short', key: 'F11', label: '덜 왔어요' },
  label: { id: 'po-receive-label', key: 'F12', label: '상품 라벨 출력' },
  back: { id: 'po-receive-back', key: 'Escape', label: '나가기' },
} as const satisfies Record<string, ActionSpec>;
