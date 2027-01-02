import { act } from '@testing-library/react';
import { toast } from 'sonner';

function isAction(value: unknown): value is { onClick: () => void } {
  return typeof value === 'object' && value !== null && 'onClick' in value;
}

export function undoToast(call = -1) {
  const action = jest.mocked(toast).mock.calls.at(call)?.[1]?.action;

  if (!isAction(action)) {
    throw new Error('undo action is missing');
  }

  act(() => action.onClick());
}
