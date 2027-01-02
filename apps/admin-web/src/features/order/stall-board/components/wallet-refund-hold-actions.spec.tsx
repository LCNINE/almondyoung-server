/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { ProgressItem } from '@/lib/api/domains/orders/order-progress.shape';
import { useRecheckWalletRefund } from '@/lib/services/orders/mutations';
import { WalletRefundHoldActions } from './wallet-refund-hold-actions';

let mockAllowed = true;

jest.mock('@/components/auth/can', () => ({
  Can: ({
    children,
    fallback,
  }: {
    children: ReactNode;
    fallback: ReactNode;
  }) => (mockAllowed ? children : fallback),
  CanOpen: ({
    children,
    fallback,
  }: {
    children: ReactNode;
    fallback: ReactNode;
  }) => (mockAllowed ? children : fallback),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useRecheckWalletRefund: jest.fn(),
}));

const mutate = jest.fn();
const reset = jest.fn();
const base: ProgressItem = {
  salesOrderId: '11111111-1111-4111-8111-111111111111',
  orderNo: '1001',
  channelOrderId: 'medusa-order-1',
  salesChannel: 'medusa',
  customerName: null,
  orderedAt: '2026-12-15T00:00:00.000Z',
  state: null,
  stageEnteredAt: '2026-12-15T00:00:00.000Z',
  stuck: false,
  settlement: null,
  walletIntentId: null,
  shortage: null,
  cs: null,
  allocationTier: null,
  fulfillmentOrderId: null,
};

beforeEach(() => {
  mockAllowed = true;
  mutate.mockReset();
  reset.mockReset();
  jest.mocked(useRecheckWalletRefund).mockReturnValue({
    mutate,
    reset,
    isPending: false,
    isSuccess: false,
    isError: false,
  } as unknown as ReturnType<typeof useRecheckWalletRefund>);
});

it('automatically retrying Wallet reads do not offer a manual requeue', () => {
  render(
    <WalletRefundHoldActions item={{ ...base, state: 'wallet_check_wait' }} />
  );

  expect(screen.getByText(/자동 재확인 중입니다/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '결제 다시 확인' })).toBeNull();
});

it('shows pending partial refunds as an automatic fulfillment hold', () => {
  render(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_refund_pending' }}
    />
  );

  expect(screen.getByText(/일부 금액만 환불 중이어도/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '결제 다시 확인' })).toBeNull();
});

it('a capped hold offers one authorized recheck of the same order', () => {
  render(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
    />
  );

  expect(screen.getByText(/결제 서비스가 정상인지와/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '결제 다시 확인' }));
  expect(mutate).toHaveBeenCalledWith(base.salesOrderId);
});

it('after a lost response it rereads the current row before offering another request', async () => {
  const onRefresh = jest.fn().mockResolvedValue(true);
  jest.mocked(useRecheckWalletRefund).mockReturnValue({
    mutate,
    reset,
    isPending: false,
    isSuccess: false,
    isError: true,
  } as unknown as ReturnType<typeof useRecheckWalletRefund>);
  const { rerender } = render(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
      onRefresh={onRefresh}
    />
  );

  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '결제 다시 확인' })
      .disabled
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '현재 상태 다시 읽기' }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));

  rerender(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
      inList={false}
      onRefresh={onRefresh}
    />
  );
  expect(screen.getByText(/현재 정체 목록에서 빠졌습니다/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '결제 다시 확인' })).toBeNull();
});

it('keeps recheck locked when reading the current row fails', async () => {
  const onRefresh = jest.fn().mockResolvedValue(false);
  jest.mocked(useRecheckWalletRefund).mockReturnValue({
    mutate,
    reset,
    isPending: false,
    isSuccess: false,
    isError: true,
  } as unknown as ReturnType<typeof useRecheckWalletRefund>);
  render(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
      onRefresh={onRefresh}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '현재 상태 다시 읽기' }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  expect(reset).not.toHaveBeenCalled();
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '결제 다시 확인' })
      .disabled
  ).toBe(true);
});

it('a successful requeue unlocks after automatic checking returns to manual review', async () => {
  jest.mocked(useRecheckWalletRefund).mockReturnValue({
    mutate,
    reset,
    isPending: false,
    isSuccess: true,
    isError: false,
  } as unknown as ReturnType<typeof useRecheckWalletRefund>);
  const { rerender } = render(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
    />
  );

  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '결제 다시 확인' })
      .disabled
  ).toBe(true);
  expect(reset).not.toHaveBeenCalled();
  rerender(
    <WalletRefundHoldActions item={{ ...base, state: 'wallet_check_wait' }} />
  );
  rerender(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
    />
  );
  await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));

  jest.mocked(useRecheckWalletRefund).mockReturnValue({
    mutate,
    reset,
    isPending: false,
    isSuccess: false,
    isError: false,
  } as unknown as ReturnType<typeof useRecheckWalletRefund>);
  rerender(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '결제 다시 확인' }));
  expect(mutate).toHaveBeenCalledWith(base.salesOrderId);
});

it('without cancel permission it tells the operator who can recheck', () => {
  mockAllowed = false;
  render(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_review_required' }}
    />
  );

  expect(screen.queryByRole('button', { name: '결제 다시 확인' })).toBeNull();
  expect(screen.getByText(/주문 취소 권한이 있는 담당자/)).toBeTruthy();
});

it('a fully refunded Core backlog links to the existing order cancellation screen', () => {
  render(
    <WalletRefundHoldActions
      item={{ ...base, state: 'wallet_refunded_cancel_check' }}
    />
  );

  expect(screen.getByText(/출고 대기에서 뺐습니다/)).toBeTruthy();
  expect(
    screen
      .getByRole('link', { name: '주문 취소 확인하러 가기' })
      .getAttribute('href')
  ).toBe('/order/history?orderNo=medusa-order-1');
});
