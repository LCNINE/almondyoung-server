/** @jest-environment jsdom */
import type { ReactNode } from 'react';
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';

jest.mock('@/lib/api/domains', () => ({
  orders: {
    fulfillmentOrder: { cancelStockHold: jest.fn() },
    picking: {},
  },
}));
jest.mock('@/lib/api/domains/orders/daily-status.shape', () => ({}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import { orders } from '@/lib/api/domains';
import { useCancelStockHold } from './mutations';

it.each([
  ['응답 유실', new Error('응답 유실')],
  [
    '409 충돌',
    Object.assign(new Error('상태가 바뀜'), { response: { status: 409 } }),
  ],
])('%s 뒤에도 Core의 현재 보류 상태를 다시 읽는다', async (_, error) => {
  jest
    .mocked(orders.fulfillmentOrder.cancelStockHold)
    .mockReset()
    .mockRejectedValue(error);

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const key = ['shipments', 'detail', 'box-1'];
  client.setQueryData(key, { excluded: true });

  const read = jest.fn().mockResolvedValue({ excluded: false });
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: read,
    staleTime: 30_000,
  });
  const unsubscribe = observer.subscribe(() => {});
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCancelStockHold(), { wrapper });

  await expect(
    result.current.mutateAsync({
      shipmentId: 'box-1',
      kind: 'allocation-exclude',
      reason: '확인 완료',
      idempotencyKey: 'same-key',
    })
  ).rejects.toBe(error);

  await waitFor(() =>
    expect(client.getQueryData(key)).toEqual({ excluded: false })
  );
  expect(read).toHaveBeenCalledTimes(1);
  expect(orders.fulfillmentOrder.cancelStockHold).toHaveBeenCalledWith(
    'box-1',
    'allocation-exclude',
    '확인 완료',
    'same-key'
  );

  unsubscribe();
});
