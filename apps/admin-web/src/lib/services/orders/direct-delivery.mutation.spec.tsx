/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { directDeliveryClient } from '@/lib/api/domains/orders/direct-delivery.client';
import {
  useDirectDeliveryRefresh,
  useDirectDeliveryTakeover,
} from './direct-delivery';
import { orderQueryKeys } from './query-keys';

jest.mock('@/lib/api/domains/orders/direct-delivery.client', () => ({
  directDeliveryClient: { takeover: jest.fn() },
}));

function mountTakeover() {
  const client = new QueryClient();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useDirectDeliveryTakeover(), { wrapper });
  const request = {
    shipmentId: 'box',
    data: {
      supplierId: 'supplier',
      expectedManifestVersion: 3,
      reason: '재고 없음',
      reasonCode: 'out_of_stock_supplier_ships' as const,
    },
    idempotencyKey: 'same-key',
  };

  return { ...hook, invalidate, request };
}

it.each([
  new Error('network'),
  Object.assign(new Error('권한 없음'), {
    statusCode: 403,
    response: { code: 'FORBIDDEN' },
  }),
  Object.assign(new Error('입력 오류'), { statusCode: 400 }),
  Object.assign(new Error('경합'), { statusCode: 409 }),
])(
  '명령이 실패하면 창을 닫을 때까지 뒤쪽 목록 조회를 미룬다',
  async (error) => {
    jest.mocked(directDeliveryClient.takeover).mockRejectedValue(error);
    const { result, invalidate, request } = mountTakeover();

    await expect(result.current.mutateAsync(request)).rejects.toBe(error);

    expect(invalidate).not.toHaveBeenCalled();
  }
);

it('맡기기에 성공하면 출고 목록을 다시 읽는다', async () => {
  jest.mocked(directDeliveryClient.takeover).mockResolvedValue({} as never);
  const { result, invalidate, request } = mountTakeover();

  await result.current.mutateAsync(request);

  expect(invalidate).toHaveBeenCalledWith({
    queryKey: orderQueryKeys.fulfillments,
  });
});

it('창을 닫을 때 옛 상자 상세도 다시 읽는다', async () => {
  const client = new QueryClient();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDirectDeliveryRefresh('box'), {
    wrapper,
  });

  expect(invalidate).not.toHaveBeenCalled();
  await result.current();

  expect(invalidate).toHaveBeenCalledWith({
    queryKey: orderQueryKeys.shipment('box'),
    exact: true,
  });
});

it('성공해 닫을 때는 이미 갱신한 출고 목록을 중복해서 읽지 않는다', async () => {
  const client = new QueryClient();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDirectDeliveryRefresh('box'), {
    wrapper,
  });

  await result.current('detail');

  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith({
    queryKey: orderQueryKeys.shipment('box'),
    exact: true,
  });
});
