/** @jest-environment jsdom */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { orders } from '@/lib/api/domains';
import { useShipHold } from './mutations';

jest.mock('@/lib/api/domains', () => ({
  orders: {
    picking: { handoffV2: jest.fn() },
    fulfillmentOrder: {
      shipHold: jest.fn(),
      cancelShipHold: jest.fn(),
    },
  },
}));
jest.mock('@/lib/api/domains/orders/daily-status.shape', () => ({}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

function command() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useShipHold(), { wrapper });

  return { hook, invalidate };
}

it('보류 성공 뒤 상태 띠의 주문 작업 응답을 다시 읽는다', async () => {
  jest.mocked(orders.fulfillmentOrder.shipHold).mockResolvedValue({} as never);
  const { hook, invalidate } = command();

  await hook.result.current.mutateAsync({
    shipmentId: 'box-1',
    release: false,
    reason: '주문 수정',
    idempotencyKey: 'key-1',
  });

  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sales-orders'] });
});

it('보류 응답이 유실돼도 현재 상태를 다시 읽고, 확정 거절은 불필요한 조회를 하지 않는다', async () => {
  jest
    .mocked(orders.fulfillmentOrder.shipHold)
    .mockRejectedValueOnce(new Error('network'));
  const { hook, invalidate } = command();

  await expect(
    hook.result.current.mutateAsync({
      shipmentId: 'box-1',
      release: false,
      reason: '주문 수정',
      idempotencyKey: 'key-1',
    })
  ).rejects.toThrow('network');
  expect(invalidate).toHaveBeenCalledWith({
    queryKey: ['sales-orders', 'work-view'],
  });

  invalidate.mockClear();
  jest.mocked(orders.fulfillmentOrder.shipHold).mockRejectedValueOnce({
    statusCode: 403,
    message: 'Forbidden',
  });
  await expect(
    hook.result.current.mutateAsync({
      shipmentId: 'box-1',
      release: false,
      reason: '주문 수정',
      idempotencyKey: 'key-2',
    })
  ).rejects.toBeTruthy();
  expect(invalidate).not.toHaveBeenCalledWith({
    queryKey: ['sales-orders', 'work-view'],
  });
});
