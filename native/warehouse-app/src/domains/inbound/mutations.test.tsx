import { describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../../app/session-context';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import type { ApiClient } from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import {
  useCancelInbound,
  useCancelPurchaseOrderReceipt,
  usePutaway,
  useSimpleInbound,
} from './mutations';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

interface Call {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

function setup(calls: Call[]) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidated: unknown[][] = [];
  const original = qc.invalidateQueries.bind(qc);
  vi.spyOn(qc, 'invalidateQueries').mockImplementation((filters) => {
    invalidated.push((filters as { queryKey?: unknown[] })?.queryKey ?? []);
    return original(filters);
  });
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      return {
        success: true,
        receiptId: 'r-1',
        lineId: 'ln-1',
        id: 'r-1',
        poId: 'po-1',
        lines: [{ receiptLineId: 'rl-1', skuId: 'sku-1', quantity: 12 }],
      };
    }) as unknown as ApiClient['request'],
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <ApiClientProvider client={client}>{children}</ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  return { wrapper, invalidated };
}

describe('useCancelPurchaseOrderReceipt', () => {
  it('발주 입고 취소는 receiptLineId 를 경로에 넣고 수량을 본문에, 멱등키를 본문과 헤더에 싣는다', async () => {
    const calls: Call[] = [];
    const { wrapper } = setup(calls);
    const { result } = renderHook(() => useCancelPurchaseOrderReceipt(), {
      wrapper,
    });

    result.current.mutate({
      receiptLineId: 'rl-1',
      quantity: 3,
      expectedWarehouseId: 'w-1',
      idempotencyKey: 'cancel-key-1',
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls[0].path).toBe('/purchase-orders/receipt-lines/rl-1/cancel');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].idempotencyKey).toBe('cancel-key-1');
    expect(calls[0].body).toEqual({
      quantity: 3,
      expectedWarehouseId: 'w-1',
      idempotencyKey: 'cancel-key-1',
    });
  });
});

describe('나머지 뮤테이션 경로', () => {
  it('useSimpleInbound 는 /inbound/simple 로 간다', async () => {
    const calls: Call[] = [];
    const { wrapper } = setup(calls);
    const { result } = renderHook(() => useSimpleInbound(), { wrapper });

    result.current.mutate({
      warehouseId: 'w-1',
      items: [{ skuId: 's1', quantity: 3 }],
      idempotencyKey: 'k',
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls[0].path).toBe('/inbound/simple');
    // 멱등키는 본문과 헤더 옵션 양쪽에 실려야 한다 — 서버는 본문을, 클라이언트 컨벤션은 헤더를 본다.
    expect(calls[0].idempotencyKey).toBe('k');
    expect(calls[0].body).toMatchObject({
      warehouseId: 'w-1',
      items: [{ skuId: 's1', quantity: 3 }],
      idempotencyKey: 'k',
    });
  });

  it('usePutaway 는 /inbound/putaway 로 간다', async () => {
    const calls: Call[] = [];
    const { wrapper } = setup(calls);
    const { result } = renderHook(() => usePutaway(), { wrapper });

    result.current.mutate({
      lineId: 'ln-1',
      toLocationId: 'l-9',
      quantity: 3,
      idempotencyKey: 'k',
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls[0].path).toBe('/inbound/putaway');
    // 멱등키는 본문과 헤더 옵션 양쪽에 실려야 한다 — 서버는 본문을, 클라이언트 컨벤션은 헤더를 본다.
    expect(calls[0].idempotencyKey).toBe('k');
    expect(calls[0].body).toMatchObject({
      lineId: 'ln-1',
      toLocationId: 'l-9',
      quantity: 3,
      idempotencyKey: 'k',
    });
  });

  it('적치 성공 후 putaway-pending 을 무효화한다', async () => {
    const calls: Call[] = [];
    const { wrapper, invalidated } = setup(calls);
    const { result } = renderHook(() => usePutaway(), { wrapper });

    result.current.mutate({
      lineId: 'ln-1',
      toLocationId: 'loc-1',
      quantity: 3,
      idempotencyKey: 'k-1',
    });

    await waitFor(() =>
      expect(invalidated).toContainEqual(['putaway-pending'])
    );
  });

  it('useCancelInbound 는 /inbound/cancel 로 간다', async () => {
    const calls: Call[] = [];
    const { wrapper } = setup(calls);
    const { result } = renderHook(() => useCancelInbound(), { wrapper });

    result.current.mutate({ lineId: 'ln-1', quantity: 3, idempotencyKey: 'k' });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls[0].path).toBe('/inbound/cancel');
    // 멱등키는 본문과 헤더 옵션 양쪽에 실려야 한다 — 서버는 본문을, 클라이언트 컨벤션은 헤더를 본다.
    expect(calls[0].idempotencyKey).toBe('k');
    expect(calls[0].body).toMatchObject({
      lineId: 'ln-1',
      quantity: 3,
      idempotencyKey: 'k',
    });
  });
});
