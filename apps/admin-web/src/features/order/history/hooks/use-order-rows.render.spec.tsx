/** @jest-environment jsdom */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { customerApi, orders } from '@/lib/api/domains';
import { orderWorkViewClient } from '@/lib/api/domains/orders/order-work-view.client';
import {
  useOrderWorkView,
  workViewKey,
} from '@/lib/services/orders/order-work-view';
import { refundOfTimeline } from './refund-link.utils';
import { useSalesOrderRows } from './use-order-rows';

jest.mock('@/lib/api/domains', () => ({
  orders: {
    salesOrders: { searchSalesOrders: jest.fn(), getSalesOrder: jest.fn() },
  },
  customerApi: { getCustomersByIds: jest.fn() },
}));
jest.mock('@/lib/api/domains/orders/order-work-view.client', () => ({
  orderWorkViewClient: { batch: jest.fn() },
}));
jest.mock('@/lib/services/products', () => ({
  useVariantsBatch: () => ({ data: new Map(), isLoading: false }),
}));

const searchSalesOrders = jest.mocked(orders.salesOrders.searchSalesOrders);
const getSalesOrder = jest.mocked(orders.salesOrders.getSalesOrder);
const getCustomersByIds = jest.mocked(customerApi.getCustomersByIds);

const refundLink = {
  id: 'link-1',
  relationName: 'cancellation_linked_wallet_refund',
  createdAt: '2026-12-03T00:00:00.000Z',
  metadata: { refundStatus: 'manual_pending', manualReason: 'PARTIAL' },
};

const order = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  status: 'confirmed',
  salesChannel: 'medusa',
  channelOrderId: `ch-${id}`,
  customerId: `u-${id.slice(-1)}`,
  orderDate: '2026-12-03T00:00:00.000Z',
  lines: [
    {
      id: `${id}-l`,
      variantId: 'v1',
      quantity: 1,
      warehouseCancelPendingQty: 0,
    },
  ],
  cancelRequest: null,
  refundLinks: [],
  ...extra,
});

const page = (
  ids: string[],
  extra: Record<string, Record<string, unknown>> = {}
) => ({
  data: ids.map((id) => order(id, extra[id])),
  total: ids.length,
  page: 1,
  limit: 50,
  totalPages: 1,
  works: ids.map((id) => ({
    salesOrderId: id,
    fulfillmentOrderId: `fo-${id}`,
    boxes: [],
  })),
});

let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  searchSalesOrders.mockReset();
  getSalesOrder.mockReset();
  getCustomersByIds.mockReset().mockResolvedValue([
    {
      id: 'u-1',
      username: '김회원',
      loginId: 'kim',
      email: 'k@example.test',
      phoneNumber: '010',
    },
  ]);
});

afterEach(() => {
  jest.useRealTimers();
  client.clear();
});

it('목록 한 번으로 행을 만들고 주문마다 상세를 부르지 않는다', async () => {
  searchSalesOrders.mockResolvedValue(
    page(['o1', 'o2'], { o1: { refundLinks: [refundLink] } }) as never
  );

  const { result } = renderHook(
    () => useSalesOrderRows({ limit: 50, offset: 0 }),
    { wrapper }
  );

  await waitFor(() => expect(result.current.data.items).toHaveLength(2));
  expect(getSalesOrder).not.toHaveBeenCalled();
  expect(searchSalesOrders).toHaveBeenCalledWith(
    expect.objectContaining({ include: 'detail,work' })
  );

  const [first] = result.current.data.items;
  expect(first.refundStatus).toBe(refundOfTimeline([refundLink]).refundStatus);
  expect(first.fulfillmentOrderId).toBe('fo-o1');
  expect(first.memoLoaded).toBe(true);
});

it('연락처 조건과 상세 포함값을 POST 검색 본문으로 넘긴다', async () => {
  searchSalesOrders.mockResolvedValue(page(['o1']) as never);

  const { result } = renderHook(
    () =>
      useSalesOrderRows({
        keywordType: 'phone',
        keyword: 'private-phone',
        limit: 50,
        offset: 0,
      }),
    { wrapper }
  );

  await waitFor(() => expect(result.current.data.items).toHaveLength(1));
  expect(searchSalesOrders).toHaveBeenCalledWith({
    keywordType: 'phone',
    keyword: 'private-phone',
    limit: 50,
    offset: 0,
    include: 'detail,work',
  });
});

it('통합검색 범위는 현재 응답에서만 알리고 이전 결과를 재사용할 때는 숨긴다', async () => {
  searchSalesOrders
    .mockResolvedValueOnce({
      ...page(['o1']),
      keywordScope: 'order-product',
    } as never)
    .mockImplementationOnce(
      () => new Promise<Awaited<ReturnType<typeof searchSalesOrders>>>(() => {})
    );

  const { result, rerender } = renderHook(
    ({ keyword }) =>
      useSalesOrderRows({ keywordType: 'all', keyword, limit: 50, offset: 0 }),
    { wrapper, initialProps: { keyword: 'first' } }
  );

  await waitFor(() =>
    expect(result.current.keywordScope).toBe('order-product')
  );

  rerender({ keyword: 'second' });
  await waitFor(() => expect(searchSalesOrders).toHaveBeenCalledTimes(2));
  expect(result.current.keywordScope).toBeUndefined();
});

it('응답의 상자 정보를 화면이 쓰는 캐시 키에 넣는다', async () => {
  searchSalesOrders
    .mockResolvedValueOnce(page(['o1', 'o2']) as never)
    .mockResolvedValueOnce(page(['o3']) as never);

  const { result, rerender } = renderHook(
    ({ offset }) => useSalesOrderRows({ limit: 50, offset }),
    {
      wrapper,
      initialProps: { offset: 0 },
    }
  );

  await waitFor(() =>
    expect(client.getQueryData(workViewKey(['o1', 'o2']))).toHaveLength(2)
  );
  rerender({ offset: 50 });
  await waitFor(() =>
    expect(client.getQueryData(workViewKey(['o3']))).toEqual(page(['o3']).works)
  );
  expect(result.current.data.items.map((r) => r.orderId)).toEqual(['o3']);
});

it('회원은 고유 id 로 한 번에 읽는다', async () => {
  searchSalesOrders.mockResolvedValue(page(['o1', 'a1', 'o2']) as never);

  const { result } = renderHook(
    () => useSalesOrderRows({ limit: 50, offset: 0 }),
    { wrapper }
  );

  await waitFor(() =>
    expect(result.current.data.items[0]?.memberLoginId).toBe('kim')
  );
  expect(getCustomersByIds).toHaveBeenCalledTimes(1);
  expect([...getCustomersByIds.mock.calls[0][0]].sort()).toEqual([
    'u-1',
    'u-2',
  ]);
});

it('정산 결과를 기다리는 취소 요청이 있으면 3초 뒤 목록을 다시 읽는다', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-03T00:00:10.000Z') });
  const settling = {
    id: 'cr1',
    status: 'settling',
    scope: 'full',
    requestedAt: '2026-12-03T00:00:00.000Z',
    settlement: {
      requestId: 'r1',
      phase: 'in_progress',
      mode: 'auto',
      confirmedAt: '2026-12-03T00:00:05.000Z',
      deadlineAt: '2026-12-03T00:30:05.000Z',
    },
    lines: [],
  };
  searchSalesOrders.mockResolvedValue(
    page(['o1'], { o1: { cancelRequest: settling } }) as never
  );

  renderHook(() => useSalesOrderRows({ limit: 50, offset: 0 }), { wrapper });

  await waitFor(() => expect(searchSalesOrders).toHaveBeenCalledTimes(1));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(3100);
  });
  expect(searchSalesOrders).toHaveBeenCalledTimes(2);
});

it('주문을 바꾼 뒤 다시 읽을 때도 상자 정보는 목록 응답으로만 받는다', async () => {
  const batch = jest.mocked(orderWorkViewClient.batch).mockReset();
  searchSalesOrders.mockResolvedValue(page(['o1', 'o2']) as never);

  const { result } = renderHook(
    () => {
      const rows = useSalesOrderRows({ limit: 50, offset: 0 });
      const ids = [...new Set(rows.data.items.map((r) => r.orderId))];

      return { rows, work: useOrderWorkView(ids, { seededByList: true }) };
    },
    { wrapper }
  );

  await waitFor(() => expect(result.current.work.ready).toBe(true));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['sales-orders'] });
  });

  expect(searchSalesOrders).toHaveBeenCalledTimes(2);
  expect(batch).not.toHaveBeenCalled();
  expect(result.current.work.works.get('o1')?.fulfillmentOrderId).toBe('fo-o1');
});
