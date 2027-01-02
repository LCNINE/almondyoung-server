import 'fake-indexeddb/auto';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
import { SessionProvider } from '../app/session-context';
import { WarehouseProvider } from '../app/warehouse-context';
import type { Session } from '../core/auth/session';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import { stationPrefs } from '../stock/__fixtures__/renderStock';
import { ShipHome } from './ShipHome';

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

const waiting = (lineId: string, skuId: string) => ({
  source: 'direct',
  canPutaway: true,
  putawayBlockReason: null,
  lineId,
  skuId,
  skuName: skuId,
  skuCode: skuId,
  pendingQty: 1,
  originLocationId: 'zone',
  originLocationCode: 'INBOUND',
  receivedAt: '2026-12-22T00:00:00.000Z',
});

function setup(
  items: unknown[] = [],
  returns = 0,
  printRequests: () => unknown[] = () => [],
  newBatches: () => unknown[] = () => []
) {
  const request = async ({ path }: { path: string }) => {
    if (path.startsWith('/outbound-batches/v2?')) return newBatches();
    if (path.startsWith('/waybill-print-requests/open?'))
      return printRequests();

    return path.startsWith('/admin/customer-return-receiving?')
      ? { items: [], total: returns }
      : { items, total: items.length, nextCursor: null, truncated: false };
  };
  const client = { request: request as unknown as ApiClient['request'] };
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: ShipHome,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/stock',
        component: () => <p>재고 화면</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/stock/putaway',
        component: () => <p>적치 화면</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/returns',
        component: () => <p>반품 화면</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <SessionProvider session={session}>
      <QueryClientProvider client={new QueryClient()}>
        <ApiClientProvider client={client}>
          <WarehouseProvider prefs={stationPrefs()}>
            <ScanProvider>
              <RouterProvider router={router as never} />
            </ScanProvider>
          </WarehouseProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  return router;
}

describe('첫 메뉴', () => {
  it('2. 입고를 누르면 재고관리 화면으로 간다', async () => {
    const router = setup();

    fireEvent.click(await screen.findByRole('button', { name: /입고/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/stock'));
  });

  it('3. 적치는 선반에 안 넣은 상품 수를 보이고 적치 화면으로 간다', async () => {
    const router = setup([
      waiting('l-1', 'a'),
      waiting('l-2', 'a'),
      waiting('l-3', 'b'),
      {
        ...waiting('l-4', 'b'),
        canPutaway: false,
        putawayBlockReason: 'CANCELED',
      },
    ]);
    const item = await screen.findByRole('button', { name: /적치/ });

    await waitFor(() => expect(item).toHaveTextContent('2건'));
    expect(item).toHaveTextContent('선반에 안 넣은 물건을 넣어요');

    fireEvent.click(item);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/stock/putaway')
    );
  });

  it('4. 반품은 받을 반품 수를 보이고 반품 화면으로 간다', async () => {
    const router = setup([], 137);
    const item = await screen.findByRole('button', { name: /반품/ });

    await waitFor(() => expect(item).toHaveTextContent('137건'));
    expect(item).toHaveTextContent('돌아온 상품을 찍어 입고해요');

    fireEvent.click(item);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/returns')
    );
  });

  it('1. 발송은 CS 출력 요청이 있으면 몇 건인지 보인다', async () => {
    setup([], 0, () => [{}, {}]);
    const item = await screen.findByRole('button', { name: /발송/ });

    await waitFor(() => expect(item).toHaveTextContent('CS 출력 요청 2건'));
  });

  it('CS 출력 요청을 읽지 못하면 없는 것처럼 두지 않는다', async () => {
    setup([], 0, () => {
      throw new Error('503');
    });
    const item = await screen.findByRole('button', { name: /발송/ });

    await waitFor(() =>
      expect(item).toHaveTextContent('CS 출력 요청을 확인하지 못했어요')
    );
  });

  it('1. 발송은 시작하지 않은 배치가 있으면 몇 개인지 보인다', async () => {
    const batch = { startedAt: null, totalItems: 2, totalBoxes: 2 };
    setup(
      [],
      0,
      () => [],
      () => [
        { ...batch, id: 'b-1' },
        { ...batch, id: 'b-2' },
        { ...batch, id: 'b-empty', totalItems: 0, totalBoxes: 0 },
      ]
    );
    const item = await screen.findByRole('button', { name: /발송/ });

    await waitFor(() => expect(item).toHaveTextContent('새 배치 2개'));
  });

  it('새 배치를 읽지 못하면 없는 것처럼 두지 않는다', async () => {
    setup(
      [],
      0,
      () => [],
      () => {
        throw new Error('503');
      }
    );
    const item = await screen.findByRole('button', { name: /발송/ });

    await waitFor(
      () => expect(item).toHaveTextContent('새 배치를 확인하지 못했어요'),
      { timeout: 10_000 }
    );
  }, 15_000);

  it('남은 것이 없으면 그렇게 알린다', async () => {
    setup();

    expect(
      await screen.findByText('선반에 안 넣은 물건이 없어요')
    ).toBeInTheDocument();
    expect(await screen.findByText('받을 반품이 없어요')).toBeInTheDocument();
    expect(screen.queryByText(/CS 출력 요청/)).toBeNull();
    expect(screen.queryByText(/새 배치/)).toBeNull();
    expect(screen.getByRole('button', { name: /적치/ })).toHaveTextContent(
      '0건'
    );
    expect(screen.getByRole('button', { name: /반품/ })).toHaveTextContent(
      '0건'
    );
  });
});
