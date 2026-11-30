/** @jest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { toast } from 'sonner';
import { useReconcileReservations } from '@/lib/services/inventory';
import { ReconcileReservationsButton } from './reconcile-reservations-button';

jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/lib/services/inventory', () => ({
  useReconcileReservations: jest.fn(),
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn() } }));

const mutateAsync = jest.fn();

function openConfirmation() {
  render(<ReconcileReservationsButton />);
  fireEvent.click(screen.getByRole('button', { name: '예약 정합성 정리' }));
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useReconcileReservations).mockReturnValue({
    mutateAsync,
    isPending: false,
  } as unknown as ReturnType<typeof useReconcileReservations>);
});

afterEach(cleanup);

it('explains the scope and cancellation does not send a request', () => {
  openConfirmation();

  expect(
    screen.getByText(/전체 창고에서 출고·완료·취소된 출고주문/)
  ).toBeTruthy();
  expect(screen.getByText(/실물 재고 원장은 바꾸지 않습니다/)).toBeTruthy();
  expect(mutateAsync).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '취소' }));

  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('sends one request despite repeated confirmation and shows the returned counts', async () => {
  let resolveRequest!: (value: {
    healedFos: number;
    healedReservations: number;
  }) => void;
  mutateAsync.mockReturnValue(
    new Promise((resolve) => {
      resolveRequest = resolve;
    })
  );
  openConfirmation();

  const confirm = screen.getByRole('button', { name: '예약 정리 실행' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);

  expect(mutateAsync).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: '취소' })).toHaveProperty(
    'disabled',
    true
  );
  fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
  expect(screen.getByRole('alertdialog')).toBeTruthy();

  resolveRequest({ healedFos: 2, healedReservations: 3 });

  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(toast.success).toHaveBeenCalledWith(
    '정리 결과: 완료된 출고주문 2건에서 예약 3건을 해제했습니다.'
  );
});

it('keeps the dialog open and makes an uncertain failure visible', async () => {
  mutateAsync.mockRejectedValueOnce(new Error('response lost'));
  openConfirmation();

  fireEvent.click(screen.getByRole('button', { name: '예약 정리 실행' }));

  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    expect.stringContaining('정리 결과를 확인하지 못했습니다')
  );
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(mutateAsync).toHaveBeenCalledTimes(1);
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '결과 확인 필요' })).toHaveProperty(
    'disabled',
    true
  );

  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
});
