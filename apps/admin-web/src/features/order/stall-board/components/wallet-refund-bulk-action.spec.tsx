/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useRecheckAllWalletRefunds } from '@/lib/services/orders/mutations';
import { WalletRefundBulkAction } from './wallet-refund-bulk-action';

let allowed = true;
jest.mock('@/components/auth/can', () => ({
  Can: ({
    children,
    fallback,
  }: {
    children: ReactNode;
    fallback: ReactNode;
  }) => (allowed ? children : fallback),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useRecheckAllWalletRefunds: jest.fn(),
}));

const mutate = jest.fn();
const reset = jest.fn();

beforeEach(() => {
  allowed = true;
  mutate.mockReset();
  reset.mockReset();
  jest.mocked(useRecheckAllWalletRefunds).mockReturnValue({
    mutate,
    reset,
    isPending: false,
    isSuccess: false,
    isError: false,
  } as unknown as ReturnType<typeof useRecheckAllWalletRefunds>);
});

it('shows the current count and requires a Wallet recovery check before bulk requeue', () => {
  render(<WalletRefundBulkAction count={3} onRefresh={async () => true} />);

  const button = screen.getByRole<HTMLButtonElement>('button', {
    name: '확인 대기 전체 다시 확인',
  });
  expect(screen.getByText('결제 확인 대기 3건')).toBeTruthy();
  expect(button.disabled).toBe(true);

  fireEvent.click(
    screen.getByRole('checkbox', {
      name: '결제 서비스가 다시 정상인 것을 확인했습니다',
    })
  );
  fireEvent.click(button);
  expect(mutate).toHaveBeenCalledTimes(1);
});

it('keeps a lost bulk response locked until the current list is read successfully', async () => {
  const onRefresh = jest
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  jest.mocked(useRecheckAllWalletRefunds).mockReturnValue({
    mutate,
    reset,
    isPending: false,
    isSuccess: false,
    isError: true,
  } as unknown as ReturnType<typeof useRecheckAllWalletRefunds>);
  render(<WalletRefundBulkAction count={3} onRefresh={onRefresh} />);

  fireEvent.click(
    screen.getByRole('checkbox', {
      name: '결제 서비스가 다시 정상인 것을 확인했습니다',
    })
  );
  const button = screen.getByRole<HTMLButtonElement>('button', {
    name: '확인 대기 전체 다시 확인',
  });
  expect(button.disabled).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: '현재 상태 다시 읽기' }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  expect(reset).not.toHaveBeenCalled();
  expect(button.disabled).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: '현재 상태 다시 읽기' }));
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
});

it('hides the bulk action without capped rows or permission', () => {
  const { rerender } = render(
    <WalletRefundBulkAction count={0} onRefresh={async () => true} />
  );
  expect(
    screen.queryByRole('button', { name: '확인 대기 전체 다시 확인' })
  ).toBeNull();

  allowed = false;
  rerender(<WalletRefundBulkAction count={2} onRefresh={async () => true} />);
  expect(screen.getByText(/주문 취소 권한이 있는 담당자/)).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: '확인 대기 전체 다시 확인' })
  ).toBeNull();
});
