import { salesOrders } from '@/lib/api/domains/orders';
import { walletApi } from '@/lib/api/domains/wallet';
import type { PaymentIntentDetail } from '@/lib/types/dto/wallet';
import {
  isFullyRefundedMedusaOrder,
  recoverRefundedMedusaOrder,
} from './refund-order-recovery';

jest.mock('@/lib/api/domains/orders', () => ({
  salesOrders: { cancelSalesOrderByIntent: jest.fn() },
}));
jest.mock('@/lib/api/domains/wallet', () => ({
  walletApi: { getPaymentIntentDetail: jest.fn() },
}));

const detail = (
  refundedAmount: number,
  metadata: Record<string, unknown> = { medusaSessionId: 'session' }
) =>
  ({ payableAmount: 10_000, refundedAmount, metadata }) as PaymentIntentDetail;

beforeEach(() => jest.clearAllMocks());

it('only a fully succeeded Medusa refund qualifies for order cancellation', () => {
  expect(isFullyRefundedMedusaOrder(detail(10_000))).toBe(true);
  expect(isFullyRefundedMedusaOrder(detail(9_999))).toBe(false);
  expect(isFullyRefundedMedusaOrder(detail(10_000, {}))).toBe(false);
});

it('re-reads the Wallet ledger and cancels once without issuing another refund', async () => {
  jest
    .mocked(walletApi.getPaymentIntentDetail)
    .mockResolvedValue(detail(10_000));
  jest
    .mocked(salesOrders.cancelSalesOrderByIntent)
    .mockResolvedValue({ status: 'requested', requestId: 'request' });

  await expect(recoverRefundedMedusaOrder('intent')).resolves.toEqual({
    status: 'requested',
    requestId: 'request',
  });
  expect(salesOrders.cancelSalesOrderByIntent).toHaveBeenCalledWith('intent');
});

it('holds pending or partial refunds and propagates a read failure', async () => {
  jest
    .mocked(walletApi.getPaymentIntentDetail)
    .mockResolvedValueOnce(detail(5_000));
  await expect(recoverRefundedMedusaOrder('intent')).resolves.toEqual({
    status: 'not_fully_refunded',
  });
  expect(salesOrders.cancelSalesOrderByIntent).not.toHaveBeenCalled();

  jest
    .mocked(walletApi.getPaymentIntentDetail)
    .mockRejectedValueOnce(new Error('unavailable'));
  await expect(recoverRefundedMedusaOrder('intent')).rejects.toThrow(
    'unavailable'
  );
  expect(salesOrders.cancelSalesOrderByIntent).not.toHaveBeenCalled();
});
