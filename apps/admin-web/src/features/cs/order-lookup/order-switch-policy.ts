export type SwitchWorkAction =
  | 'cancel'
  | 'recipient'
  | 'line_composition'
  | 'send_extra';
export type SwitchWorkStatus = {
  dirty: boolean;
  pending: boolean;
  busy?: boolean;
};
export type SwitchDialogState = { labels: string[]; unsettled: boolean };

const ACTION_LABELS: Record<SwitchWorkAction, string> = {
  cancel: '취소 입력',
  recipient: '받는 분 변경 입력',
  line_composition: '상품 바꾸기 입력',
  send_extra: '더 보내기 입력',
};

export function orderSwitchDecision(
  work: Partial<Record<SwitchWorkAction, SwitchWorkStatus>>,
  dialog: SwitchDialogState
): { kind: 'block' | 'confirm' | 'allow'; labels: string[] } {
  if (dialog.unsettled) return { kind: 'block', labels: [] };

  const labels = (Object.keys(ACTION_LABELS) as SwitchWorkAction[])
    .filter((action) => work[action]?.dirty)
    .map((action) => ACTION_LABELS[action]);
  labels.push(...dialog.labels);

  return { kind: labels.length > 0 ? 'confirm' : 'allow', labels };
}
