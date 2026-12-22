/** @jest-environment jsdom */

import { randomUUID } from 'node:crypto';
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

beforeAll(() => {
  if (!globalThis.crypto.randomUUID)
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: randomUUID,
    });
});

beforeEach(() => jest.resetAllMocks());

function receiveHook() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  return renderHook(() => useReceiveQueue(), { wrapper }).result;
}

const attempt = (hook: ReturnType<typeof receiveHook>, ids: string[]) =>
  act(async () => {
    await hook.current
      .mutateAsync({ ids, warehouseId: 'w1' })
      .catch(() => undefined);
  });

const keys = () => api.receive.mock.calls.map(([body]) => body.idempotencyKey);

it('keeps the key for the same lines in any order or case and sends them normalized', async () => {
  api.receive.mockRejectedValue(
    new CustomError({ message: '네트워크', statusCode: 500 })
  );
  const hook = receiveHook();

  await attempt(hook, [B, A]);
  await attempt(hook, [A.toLowerCase(), B, A]);

  expect(keys()[0]).toBe(keys()[1]);
  expect(api.receive.mock.calls[1][0].ids).toEqual([A.toLowerCase(), B]);
});

it('drops the key after a rejection that left nothing behind', async () => {
  api.receive
    .mockRejectedValueOnce(
      new CustomError({
        message: '교착',
        statusCode: 409,
        response: { code: 'DEADLOCK_RETRY' },
      })
    )
    .mockRejectedValueOnce(
      new CustomError({
        message: '처리 중',
        statusCode: 409,
        response: { code: 'OPERATION_IN_PROGRESS' },
      })
    )
    .mockRejectedValueOnce(
      new CustomError({
        message: '처리 중',
        statusCode: 409,
        response: { code: 'OPERATION_IN_PROGRESS' },
      })
    );
  const hook = receiveHook();

  await attempt(hook, [A]);
  await attempt(hook, [A]);
  await attempt(hook, [A]);

  expect(keys()[1]).not.toBe(keys()[0]);
  expect(keys()[2]).toBe(keys()[1]);
});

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

it('sends the copies seen sorted by id and keys a different seen copies apart', async () => {
  api.receive.mockRejectedValue(
    new CustomError({ message: '네트워크', statusCode: 500 })
  );
  const hook = receiveHook();
  const send = (copies: number) =>
    act(async () => {
      await hook.current
        .mutateAsync({
          ids: [B, A],
          warehouseId: 'w1',
          expected: [
            { id: B, copies: 2 },
            { id: A, copies },
          ],
        })
        .catch(() => undefined);
    });

  await send(3);
  await send(4);

  expect(api.receive.mock.calls[0][0].expected).toEqual([
    { id: A.toLowerCase(), copies: 3 },
    { id: B.toLowerCase(), copies: 2 },
  ]);
  expect(keys()[0]).not.toBe(keys()[1]);
});

it('does not treat a plain network error as rejected', () => {
  expect(rejectedForSure(new Error('Network Error'))).toBe(false);
});
