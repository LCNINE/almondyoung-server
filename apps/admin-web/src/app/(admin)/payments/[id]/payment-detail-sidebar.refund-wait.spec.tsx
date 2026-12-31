/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import type { RefundWait } from '@/lib/api/domains/orders/refund-wait.shape';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import { recoverRefundedMedusaOrder } from '@/lib/services/wallet/refund-order-recovery';
import { PaymentDetailSidebar } from './payment-detail-sidebar';

const calls: string[] = [];
const start = jest.fn();
const refund = jest.fn();
const check = jest.fn();
const release = jest.fn();
let waitView: RefundWait | null = null;
const intent = {
  id: 'intent-1',
  userId: null,
  status: 'SUCCEEDED',
  payableAmount: 1000,
  currency: 'KRW',
  metadata: { medusaSessionId: 'session-1' },
  charges: [{ id: 'charge-1', status: 'SUCCEEDED', operation: 'CAPTURE', amount: 1000 }],
  refunds: [],
  paymentMethod: { type: 'CARD' },
};
const mutation = (mutateAsync: jest.Mock) => () => ({ mutateAsync, isPending: false });

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
}));
jest.mock('@/app/(admin)/users/[id]/user-detail-general', () => ({
  UserDetailGeneralContent: () => null,
}));
jest.mock('@/components/table/table-cells/wallet/payment-method-type-cell', () => ({
  PaymentMethodTypeCell: () => null,
}));
jest.mock('@/lib/services/wallet/refund-order-recovery', () => ({
  recoverRefundedMedusaOrder: jest.fn(),
}));
jest.mock('@/lib/services/wallet', () => {
  const print = { hasActivePrint: false, channelOrderId: 'order-1', salesOrderId: 'so-1' };
  return {
    ...jest.requireActual('@/lib/services/wallet/refund-print-gate'),
    ...jest.requireActual('@/lib/services/wallet/refund-wait'),
    usePaymentIntentDetail: () => ({
      data: intent,
      refetch: () => Promise.resolve({ data: intent, isError: false }),
    }),
    usePrintStatusByIntent: () => ({
      data: print,
      refetch: () => Promise.resolve({ data: print, isError: false }),
    }),
    useMedusaOrderBySession: () => ({ data: undefined, refetch: jest.fn() }),
    useCaptureIntent: () => ({ isPending: false }),
    useCancelIntent: () => ({ isPending: false }),
    useApproveRefundRequest: () => ({ isPending: false }),
    useRefundIntent: () => mutation(refund)(),
    useStartRefundWait: () => mutation(start)(),
    useCheckRefundWait: () => mutation(check)(),
    useReleaseRefundWait: () => mutation(release)(),
    useRefundWait: () => ({ data: waitView, isError: false, refetch: jest.fn() }),
  };
});

const view: RefundWait = {
  salesOrderId: 'so-1',
  requestedAt: '2026-01-01T00:00:00Z',
  refundState: 'pending',
  outcome: null,
  held: true,
  runningBatches: [],
  shipsElsewhere: false,
  lastError: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  waitView = null;
  start.mockImplementation(() => (calls.push('start'), Promise.resolve(view)));
  refund.mockImplementation(() => (calls.push('refund'), Promise.resolve({ status: 'PENDING' })));
  check.mockImplementation(() => (calls.push('check'), Promise.resolve(view)));
  release.mockResolvedValue({ ...view, outcome: 'released' });
  jest.mocked(recoverRefundedMedusaOrder).mockResolvedValue({ status: 'not_fully_refunded', skipped: undefined });
});

async function submit(amount: string) {
  const user = userEvent.setup();
  render(<PaymentDetailSidebar intentId="intent-1" />);
  await user.click(screen.getByRole('button', { name: /환불/ }));
  await user.type(screen.getByPlaceholderText('환불 금액'), amount);
  const kind = screen.getAllByRole('combobox').at(-1) as HTMLSelectElement;
  await user.selectOptions(kind, kind.options[1].value);
  await user.click(screen.getByRole('button', { name: '환불 실행' }));
}

it('전액이면 출고를 먼저 멈춘 뒤 환불하고, 처리 중이면 주문이 자동 취소된다고 알린다', async () => {
  await submit('1000');
  await waitFor(() => expect(calls).toEqual(['start', 'refund', 'check']));
  expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('주문을 자동으로 취소'));
});

it('출고를 멈추지 못하면 환불을 보내지 않는다', async () => {
  start.mockRejectedValue(new Error('연결 실패'));
  await submit('1000');
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('환불을 보내지 않았습니다')));
  expect(refund).not.toHaveBeenCalled();
});

it('출고를 멈췄는지 모르면 환불은 보내지 않았다는 것만 알린다', async () => {
  start.mockRejectedValue(new Error(UNKNOWN_RESULT_MESSAGE));
  await submit('1000');
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      '출고를 멈췄는지 확인하지 못해 환불을 보내지 않았습니다. 다시 눌러 주세요.'
    )
  );
  expect(refund).not.toHaveBeenCalled();
});

it('서버가 이유를 알려 주면 그 이유를 함께 보여 준다', async () => {
  start.mockRejectedValue(new Error('환불 상태가 방금 바뀌었습니다.'));
  await submit('1000');
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('환불 상태가 방금 바뀌었습니다.'))
  );
  expect(refund).not.toHaveBeenCalled();
});

it('출고를 멈춘 뒤 오래 지나서 이어지면 환불을 보내지 않는다', async () => {
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now');
  start.mockImplementation(() => {
    clock.mockReturnValue(now + 11 * 60_000);
    return Promise.resolve(view);
  });
  await submit('1000');
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('시간이 많이 지나'))
  );
  clock.mockRestore();
  expect(refund).not.toHaveBeenCalled();
});

it('일부 금액이면 출고를 멈추지 않고 CS 취소로 안내한다', async () => {
  await submit('400');
  await waitFor(() => expect(calls).toEqual(['refund']));
  expect(toast.info).toHaveBeenCalledWith(expect.not.stringContaining('주문을 자동으로 취소'));
});

it('일부 금액을 적으면 그 주문의 CS 화면으로 가는 길을 보여 준다', async () => {
  const user = userEvent.setup();
  render(<PaymentDetailSidebar intentId="intent-1" />);
  await user.click(screen.getByRole('button', { name: /환불/ }));
  await user.type(screen.getByPlaceholderText('환불 금액'), '400');
  expect(screen.getByRole('link', { name: 'CS에서 상품을 취소' }).getAttribute('href')).toBe(
    '/cs/management?orderId=so-1'
  );
});

it('응답을 잃어도 환불을 다시 보내지 않고 상태를 확인한다', async () => {
  refund.mockRejectedValue(new Error('timeout'));
  await submit('1000');
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  expect(refund).toHaveBeenCalledTimes(1);
});

it('실패한 환불은 보류를 풀 수 있고, 배치에 든 상자는 배치로 보낸다', async () => {
  waitView = { ...view, refundState: 'failed', runningBatches: [{ id: 'batch-1', batchNumber: 'B-1' }] };
  render(<PaymentDetailSidebar intentId="intent-1" />);
  expect(screen.getByRole('link', { name: '배치 B-1 열기' }).getAttribute('href')).toBe(
    '/order/outbound-batches?batchId=batch-1'
  );
  await userEvent.click(screen.getByRole('button', { name: '환불 안 함, 보류 풀기' }));
  expect(release).toHaveBeenCalledTimes(1);
});
