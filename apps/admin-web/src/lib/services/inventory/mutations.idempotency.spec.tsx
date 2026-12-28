/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { CustomError } from '@/lib/api/customError';
import {
  useCancelInbound,
  useCancelPurchaseOrderReceiptLine,
  useIndividualInbound,
  useMoveImmediately,
  useReceivePurchaseOrder,
  useReturnInbound,
  useSimpleFullscanInbound,
  useSimpleInbound,
  useUpdateInboundLineMemo,
  useUpdateStockEvent,
} from './mutations';

type Sent = { idempotencyKey: string };

const mockSend = jest.fn<Promise<unknown>, [Sent]>();

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: {
    simple: (data: Sent) => mockSend(data),
    simpleFullscan: (data: Sent) => mockSend(data),
    individual: (data: Sent) => mockSend(data),
    return: (data: Sent) => mockSend(data),
    cancel: (data: Sent) => mockSend(data),
    lines: { memo: async () => ({ success: true }) },
  },
}));

jest.mock('@/lib/api/domains/inventory/purchase-orders.client', () => ({
  purchaseOrdersClient: {
    receive: (_id: string, data: Sent) => mockSend(data),
    cancelReceiptLine: (data: Sent) => mockSend(data),
  },
}));

jest.mock('@/lib/api/domains/inventory/movement.client', () => ({
  movementClient: { moveImmediately: (data: Sent) => mockSend(data) },
}));

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { updateStockEvent: (data: Sent) => mockSend(data) },
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

type UseSend = () => (skuId: string) => Promise<unknown>;

const RECEIVING: [string, UseSend][] = [
  [
    '발주 입고',
    () => {
      const { mutateAsync } = useReceivePurchaseOrder();

      return (skuId) =>
        mutateAsync({
          poId: 'po-1',
          warehouseId: 'w-1',
          lines: [{ skuId, quantity: 1 }],
        });
    },
  ],
  [
    '간편 입고',
    () => {
      const { mutateAsync } = useSimpleInbound();

      return (skuId) =>
        mutateAsync({ warehouseId: 'w-1', items: [{ skuId, quantity: 1 }] });
    },
  ],
  [
    '전수조사 입고',
    () => {
      const { mutateAsync } = useSimpleFullscanInbound();

      return (skuId) =>
        mutateAsync({ warehouseId: 'w-1', items: [{ skuId, quantity: 1 }] });
    },
  ],
  [
    '개별 입고',
    () => {
      const { mutateAsync } = useIndividualInbound();

      return (skuId) => mutateAsync({ warehouseId: 'w-1', skuId, quantity: 1 });
    },
  ],
];

const OTHERS: [string, UseSend][] = [
  [
    '입출고 기록 수정',
    () => {
      const { mutateAsync } = useUpdateStockEvent();

      return (eventId) =>
        mutateAsync({
          eventId,
          lastEditId: null,
          seenMemo: null,
          seenNoteStatus: 'none',
          quantity: 1,
        });
    },
  ],
  [
    '발주 입고 취소',
    () => {
      const { mutateAsync } = useCancelPurchaseOrderReceiptLine();

      return (receiptLineId) => mutateAsync({ receiptLineId });
    },
  ],
  [
    '회송',
    () => {
      const { mutateAsync } = useReturnInbound();

      return (lineId) => mutateAsync({ lineId, quantity: 1 });
    },
  ],
  [
    '직접 입고 취소',
    () => {
      const { mutateAsync } = useCancelInbound();

      return (lineId) => mutateAsync({ lineId, quantity: 1 });
    },
  ],
  [
    '즉시 이동',
    () => {
      const { mutateAsync } = useMoveImmediately();

      return (skuId) =>
        mutateAsync({
          warehouseId: 'w-1',
          lines: [
            { skuId, fromLocationId: 'a', toLocationId: 'b', quantity: 1 },
          ],
        });
    },
  ],
];

let client: QueryClient;

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

const lost = () => new CustomError({ message: '응답 없음', statusCode: 500 });
const refused = () => new CustomError({ message: '거절', statusCode: 409 });

function start(useSend: UseSend) {
  const { result } = renderHook(useSend, { wrapper });

  return async (id: string) => {
    await act(async () => {
      await result.current(id).catch(() => undefined);
    });

    return mockSend.mock.calls.at(-1)?.[0].idempotencyKey;
  };
}

beforeEach(() => {
  mockSend.mockReset();
  mockSend.mockResolvedValue({});
  client = new QueryClient();
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe.each([...RECEIVING, ...OTHERS])('%s 멱등 키', (_name, useSend) => {
  it('응답을 못 받고 같은 내용을 다시 보내면 같은 키다', async () => {
    mockSend.mockRejectedValueOnce(lost());

    const send = start(useSend);
    const first = await send('a');

    expect(first).toEqual(expect.any(String));
    expect(await send('a')).toBe(first);
  });

  it('응답을 못 받고 다른 내용을 보내면 다른 키다', async () => {
    mockSend.mockRejectedValueOnce(lost());

    const send = start(useSend);
    const first = await send('a');

    expect(await send('b')).not.toBe(first);
  });

  it('성공하거나 거절된 뒤에는 같은 내용도 새 키다', async () => {
    const send = start(useSend);
    const first = await send('a');

    mockSend.mockRejectedValueOnce(refused());

    const second = await send('a');
    const third = await send('a');

    expect(new Set([first, second, third]).size).toBe(3);
  });
});

it.each(RECEIVING)('%s 뒤 입출고 목록을 다시 읽게 한다', async (_name, use) => {
  const invalidate = jest.spyOn(client, 'invalidateQueries');

  await start(use)('a');

  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stocks'] });
});

it.each([
  ['성공한', () => Promise.resolve({})],
  ['거절된', () => Promise.reject(refused())],
])(
  '%s 입출고 기록 수정 뒤 목록, 입고 상세, 발주, 상품 재고 요약을 다시 읽게 한다',
  async (_name, answer) => {
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const [, useSend] = OTHERS[0];

    client.setQueryData(['skus', 'sku-1', 'stock-summary'], {});
    mockSend.mockImplementationOnce(answer);
    await start(useSend)('e-1');

    expect(
      invalidate.mock.calls.flatMap(([filter]) =>
        filter?.queryKey ? [filter.queryKey] : []
      )
    ).toEqual([
      ['purchase-orders'],
      ['inbounds'],
      ['expected-arrivals'],
      ['stocks'],
    ]);
    expect(
      client.getQueryState(['skus', 'sku-1', 'stock-summary'])?.isInvalidated
    ).toBe(true);
  }
);

it.each(OTHERS.slice(1, 4))(
  '%s 뒤 목록과 상세, 상품 재고 요약을 다시 읽게 한다',
  async (_name, useSend) => {
    client.setQueryData(['stocks', 'events', 'detail', 'e-1'], {});
    client.setQueryData(['inbounds', 'line-state', 'l-1', 'w-1'], {});
    client.setQueryData(['skus', 'sku-1', 'stock-summary'], {});
    await start(useSend)('a');

    expect(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.isInvalidated)
    ).toEqual([true, true, true]);
  }
);

it('응답을 기다리다 끊긴 408 뒤에는 같은 키로 다시 보낸다', async () => {
  const send = start(OTHERS[2][1]);

  mockSend.mockRejectedValueOnce(
    new CustomError({ message: '시간 초과', statusCode: 408 })
  );

  const first = await send('a');

  expect(await send('a')).toBe(first);
});

it('입고 상세에서 고친 메모는 작업메모 창에도 다시 읽게 한다', async () => {
  const { result } = renderHook(useUpdateInboundLineMemo, { wrapper });

  client.setQueryData(['stocks', 'events', 'detail', 'e-1'], {});
  await act(() =>
    result.current.mutateAsync({ lineId: 'l-1', data: { memo: '메모' } })
  );

  expect(
    client.getQueryState(['stocks', 'events', 'detail', 'e-1'])?.isInvalidated
  ).toBe(true);
});
