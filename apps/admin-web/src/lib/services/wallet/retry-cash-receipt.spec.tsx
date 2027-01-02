/** @jest-environment jsdom */
import { createElement, type ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { walletApi } from '@/lib/api/domains/wallet';
import { useRetryCashReceipt } from './mutations';

jest.mock('@/lib/api/domains/wallet', () => ({
  walletApi: { retryCashReceipt: jest.fn(), retryCashReceiptAudit: jest.fn() },
}));

const api = jest.mocked(walletApi);

const run = async (item: Parameters<ReturnType<typeof useRetryCashReceipt>['mutateAsync']>[0]) => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const { result } = renderHook(() => useRetryCashReceipt(), { wrapper });

  return result.current.mutateAsync(item);
};

const receipt = { source: 'RECEIPT' as const, receiptId: 'r1', providerReceiptId: 'P1' };

it('a new receipt still PENDING is not done', async () => {
  api.retryCashReceipt.mockResolvedValue({ receiptId: 'r2', status: 'PENDING', attentionReason: null });

  await expect(run(receipt)).resolves.toEqual({ outcome: 'pending' });
});

it('an issued receipt with no flag is done', async () => {
  api.retryCashReceipt.mockResolvedValue({ receiptId: 'r2', status: 'ISSUED', attentionReason: null });

  await expect(run(receipt)).resolves.toEqual({ outcome: 'done' });
});

it('a receipt still flagged is not resolved', async () => {
  api.retryCashReceipt.mockResolvedValue({ receiptId: 'r1', status: 'CANCELED', attentionReason: 'REISSUE_PENDING' });

  await expect(run(receipt)).resolves.toEqual({ outcome: 'not-resolved' });
});

it('an audit maps resolved to done and not resolved', async () => {
  api.retryCashReceiptAudit.mockResolvedValueOnce({ providerReceiptId: 'P1', resolved: true });
  api.retryCashReceiptAudit.mockResolvedValueOnce({ providerReceiptId: 'P1', resolved: false });

  await expect(run({ ...receipt, source: 'AUDIT' })).resolves.toEqual({ outcome: 'done' });
  await expect(run({ ...receipt, source: 'AUDIT' })).resolves.toEqual({ outcome: 'not-resolved' });
});
