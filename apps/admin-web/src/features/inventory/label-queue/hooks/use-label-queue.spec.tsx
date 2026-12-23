/** @jest-environment jsdom */

import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { CustomError } from '@/lib/api/customError';
import { labelQueueClient } from '@/lib/api/domains/inventory/label-queue.client';
import { rejectedForSure, useReceiveQueue } from './use-label-queue';

jest.mock('@/lib/api/domains/inventory/label-queue.client', () => ({
  labelQueueClient: { receive: jest.fn(), list: jest.fn() },
}));

const api = jest.mocked(labelQueueClient);
const A = 'AAAAAAAA-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';

beforeEach(() => jest.resetAllMocks());

function receiveHook() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  return renderHook(() => useReceiveQueue(), { wrapper }).result;
}

it.each([
  [400, undefined, true],
  [403, undefined, true],
  [404, undefined, true],
  [409, 'DEADLOCK_RETRY', true],
  [409, 'STOCK_ALLOCATION_BUSY', true],
  [409, 'LABEL_QUEUE_CHANGED', true],
  [409, 'OPERATION_IN_PROGRESS', false],
  [409, 'OPERATION_PAYLOAD_MISMATCH', false],
  [409, undefined, false],
  [401, undefined, false],
  [408, undefined, false],
  [429, undefined, false],
  [500, undefined, false],
])('classifies %s %s as rejected=%s', (statusCode, code, rejected) => {
  expect(
    rejectedForSure(
      new CustomError({
        message: 'x',
        statusCode,
        response: code ? { code } : undefined,
      })
    )
  ).toBe(rejected);
});

it('sends the lines, copies and shelves sorted with the key it was given', async () => {
  api.receive.mockResolvedValue({ received: 2, lineIds: [] });
  const hook = receiveHook();

  await act(async () => {
    await hook.current.mutateAsync({
      ids: [B, A, A.toLowerCase()],
      warehouseId: 'W1',
      expected: [
        { id: B, copies: 2 },
        { id: A, copies: 3 },
      ],
      shelves: [
        { id: B, locationId: 'loc-b' },
        { id: A, locationId: 'loc-a', rememberAsUsual: true },
      ],
      idempotencyKey: 'k-1',
    });
  });

  expect(api.receive).toHaveBeenCalledWith({
    ids: [A.toLowerCase(), B],
    warehouseId: 'w1',
    expected: [
      { id: A.toLowerCase(), copies: 3 },
      { id: B, copies: 2 },
    ],
    shelves: [
      { id: A.toLowerCase(), locationId: 'loc-a', rememberAsUsual: true },
      { id: B, locationId: 'loc-b' },
    ],
    idempotencyKey: 'k-1',
  });
});

it('does not treat a plain network error as rejected', () => {
  expect(rejectedForSure(new Error('Network Error'))).toBe(false);
});
