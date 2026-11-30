/**
 * @jest-environment jsdom
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';

jest.mock('@/lib/api/domains', () => ({
  orders: {
    deliveryMessages: { addPhrase: jest.fn(), removePhrase: jest.fn() },
    picking: {},
  },
}));
jest.mock('@/lib/api/domains/orders/daily-status.shape', () => ({}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import { orders } from '@/lib/api/domains';
import { useAddHighlightPhrase, useRemoveHighlightPhrase } from './mutations';
import { orderQueryKeys } from './query-keys';

function setup() {
  const client = new QueryClient();
  client.setQueryData(orderQueryKeys.highlightPhrases, []);
  client.setQueryData(orderQueryKeys.deliveryMessages({ from: 'x' }), {});
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const stale = () =>
    [
      orderQueryKeys.highlightPhrases,
      orderQueryKeys.deliveryMessages({ from: 'x' }),
    ].map((key) => client.getQueryState(key)?.isInvalidated);

  return { wrapper, stale };
}

it('넣으면 문구와 목록을 다시 읽는다', async () => {
  const { wrapper, stale } = setup();
  const { result } = renderHook(() => useAddHighlightPhrase(), { wrapper });

  await result.current.mutateAsync('문자');

  expect(orders.deliveryMessages.addPhrase).toHaveBeenCalledWith('문자');
  expect(stale()).toEqual([true, true]);
});

it('지우면 문구와 목록을 다시 읽는다', async () => {
  const { wrapper, stale } = setup();
  const { result } = renderHook(() => useRemoveHighlightPhrase(), { wrapper });

  await result.current.mutateAsync('p-1');

  expect(orders.deliveryMessages.removePhrase).toHaveBeenCalledWith('p-1');
  expect(stale()).toEqual([true, true]);
});

it('강조 문구 관리 권한이 있어야 한다', () => {
  for (const hook of [useAddHighlightPhrase, useRemoveHighlightPhrase]) {
    expect(hook.permission).toEqual(['order.delivery_message_phrase.write']);
  }
});
