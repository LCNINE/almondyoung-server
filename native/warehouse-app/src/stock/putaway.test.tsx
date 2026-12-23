import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  OperationContext,
  type WorkRuntime,
} from '../core/operations/OperationContext';
import type { StoredOperation } from '../core/operations/operationStore';
import { LABEL_QUEUE_RECEIVE_PATH } from './labelQueue';
import { isInboundOf, PUTAWAY_BATCH_PATH, useReceipts } from './putaway';

const NOW = new Date('2026-12-23T03:00:00Z').getTime();
const DAY = 86_400_000;

const putaway = (over: Partial<StoredOperation> = {}): StoredOperation => ({
  id: 'old',
  scope: 'worker',
  resource: PUTAWAY_BATCH_PATH,
  method: 'POST',
  path: PUTAWAY_BATCH_PATH,
  bodyJson: '{}',
  createdAt: NOW,
  status: 'uncertain',
  attempts: 4,
  ...over,
});

function watch(operations: StoredOperation[]) {
  const runtime = {
    runner: { getSnapshot: () => operations, subscribe: () => () => {} },
  } as unknown as WorkRuntime;

  const client = new QueryClient();
  const { result } = renderHook(() => useReceipts(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <OperationContext.Provider value={runtime}>
          {children}
        </OperationContext.Provider>
      </QueryClientProvider>
    ),
  });

  return {
    note: (next: Parameters<(typeof result.current)[1]>[0]) =>
      act(() => result.current[1](next)),
    states: () => result.current[0].map((r) => [r.key, r.state]),
    receipts: () => result.current[0],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => void vi.useRealTimers());

it('29일이 지난 적치는 입고를 막지 않는다', () => {
  const { states } = watch([
    putaway({ createdAt: NOW - 29 * DAY }),
    putaway({ id: 'recent', createdAt: NOW - 29 * DAY + 60_000 }),
  ]);

  expect(states()).toEqual([['recent', 'sent']]);
});

it('막고 있던 적치가 켜 둔 사이 29일을 넘기면 저절로 풀린다', () => {
  const { states } = watch([putaway({ createdAt: NOW - 28 * DAY })]);
  expect(states()).toEqual([['old', 'sent']]);

  act(() => void vi.advanceTimersByTime(DAY - 60_000));
  expect(states()).toEqual([['old', 'sent']]);

  act(() => void vi.advanceTimersByTime(2 * 60_000));
  expect(states()).toEqual([['old', 'received']]);
});

it('이 화면이 보낸 적치도 29일을 넘기면 풀린다', () => {
  const operations: StoredOperation[] = [];
  const { note, states } = watch(operations);
  note({ key: 'old', state: 'sent', warehouseId: 'w-1', skuIds: ['sku-1'] });
  operations.push(putaway({ createdAt: NOW - 28 * DAY }));

  act(() => void vi.advanceTimersByTime(DAY - 60_000));
  expect(states()).toEqual([['old', 'sent']]);

  act(() => void vi.advanceTimersByTime(2 * 60_000));
  expect(states()).toEqual([['old', 'received']]);
});

it('남은 인쇄대기 입고는 그 창고를 막고, 29일이 지났거나 상품 입고면 막지 않는다', () => {
  const receive = {
    path: LABEL_QUEUE_RECEIVE_PATH,
    bodyJson: JSON.stringify({ ids: ['q1'], warehouseId: 'w-1' }),
  };
  const { receipts } = watch([
    putaway(receive),
    putaway({ ...receive, id: 'aged', createdAt: NOW - 29 * DAY }),
    putaway({ id: 'typed', path: '/inbound/simple' }),
  ]);

  expect(receipts()).toEqual([
    { key: 'old', state: 'sent', warehouseId: 'w-1', skuIds: null },
  ]);
});

it('상품 입고는 창고와 상품이 같고 29일이 안 지났을 때만 같은 상품의 입고로 본다', () => {
  const typed = putaway({
    path: '/inbound/simple',
    bodyJson: JSON.stringify({
      warehouseId: 'w-1',
      items: [{ skuId: 'sku-1', quantity: 1 }],
    }),
  });

  expect(isInboundOf(typed, 'w-1', ['sku-1'])).toBe(true);
  expect(isInboundOf(typed, 'w-2', ['sku-1'])).toBe(false);
  expect(isInboundOf(typed, 'w-1', ['sku-2'])).toBe(false);
  expect(
    isInboundOf({ ...typed, createdAt: NOW - 29 * DAY }, 'w-1', ['sku-1'])
  ).toBe(false);
});
