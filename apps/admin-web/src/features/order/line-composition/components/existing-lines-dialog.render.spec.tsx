/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { ExistingLinesDialog } from './existing-lines-dialog';
import { COMPOSITION_ERROR_MESSAGES } from '../line-composition-view';

const mockApply = jest.fn();

jest.mock('@/lib/api/domains/orders/line-composition.client', () => ({
  lineCompositionClient: { existingLinesImpact: jest.fn() },
}));

jest.mock('@/lib/services/orders/line-composition', () => ({
  useApplyToExistingLines: () => ({ mutateAsync: mockApply, isPending: false }),
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

beforeEach(() => {
  jest.clearAllMocks();
});

function showDialog() {
  const onClose = jest.fn();

  render(
    <ExistingLinesDialog
      state={{
        variantId: 'variant-1',
        step: { changeable: 1, counts: [{ label: '바꿀 수 있음', count: 1 }] },
      }}
      onClose={onClose}
    />
  );

  return onClose;
}

it('기존 출고 적용의 배정 제외 409에서 해제 또는 SKU 확인 길을 보여 준다', async () => {
  mockApply.mockRejectedValue({
    statusCode: 409,
    response: {
      code: 'ALLOCATION_EXCLUSION_LINEAGE_AMBIGUOUS',
      message: '원문 오류',
    },
  });
  const onClose = showDialog();

  fireEvent.click(screen.getByRole('button', { name: '기존 출고에도 적용' }));

  await waitFor(() => {
    expect(toast.error).toHaveBeenCalledWith(
      COMPOSITION_ERROR_MESSAGES.ALLOCATION_EXCLUSION_LINEAGE_AMBIGUOUS
    );
  });
  expect(onClose).not.toHaveBeenCalled();
});

it('다른 오류는 기존 출고 적용의 원래 서버 문구를 유지한다', async () => {
  mockApply.mockRejectedValue({
    statusCode: 409,
    response: { code: 'OTHER', message: '다른 오류' },
  });
  showDialog();

  fireEvent.click(screen.getByRole('button', { name: '기존 출고에도 적용' }));

  await waitFor(() => {
    expect(toast.error).toHaveBeenCalledWith('다른 오류');
  });
});
