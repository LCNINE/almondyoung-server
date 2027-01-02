/** @jest-environment jsdom */
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { orderCsClient } from '@/lib/api/domains/orders/order-cs.client';
import { useCreateOrderContact } from './order-cs';

jest.mock('@/lib/api/domains/orders/order-cs.client', () => ({
  orderCsClient: { createContact: jest.fn() },
}));

it('연락을 저장하면 연락 본문과 처리 기록을 모두 다시 읽도록 한다', async () => {
  jest.mocked(orderCsClient.createContact).mockResolvedValue();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidated = jest.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCreateOrderContact(), { wrapper });

  result.current.mutate({
    id: 'contact-a',
    salesOrderId: 'order-a',
    outcome: 'reached',
    body: '연락 내용',
    followUpOn: null,
  });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(invalidated).toHaveBeenCalledWith({
    queryKey: ['order-contacts', 'order-a'],
  });
  expect(invalidated).toHaveBeenCalledWith({
    queryKey: ['sales-orders', 'work-view'],
  });
});
