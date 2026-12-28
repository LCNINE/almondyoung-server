import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
import { SessionProvider } from '../../app/session-context';
import { WarehouseProvider } from '../../app/warehouse-context';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import { ApiError, type ApiClient } from '../../core/data/httpClient';
import {
  ScanProvider,
  useScanBus,
} from '../../core/hardware/scan/ScanProvider';
import {
  createTestWorkRuntime,
  receiptFixture,
  TestWorkProvider,
} from './__fixtures__/workRuntime';
import { PutawayQueueScreen } from './PutawayQueueScreen';
import type { ReceiptSource } from './types';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

interface Sent {
  path: string;
  body?: unknown;
  idempotencyKey?: string;
}

async function open(
  opts: {
    source?: ReceiptSource;
    reply?: (sent: Sent) => unknown;
  } = {}
) {
  const sent: Sent[] = [];
  let canceled = false;
  let barcodes = 0;
  const source = opts.source ?? 'direct';
  const api: ApiClient = {
    request: (async (o: Sent) => {
      if (o.path.startsWith('/inbound/lines/'))
        return receiptFixture({
          lineId: 'l-1',
          source,
          quantity: 5,
          pendingQty: 5,
          cancelableQty: 5,
        });
      if (o.path.startsWith('/inbound/putaway/pending'))
        return {
          total: canceled ? 0 : 1,
          truncated: false,
          nextCursor: null,
          items: canceled
            ? []
            : [
                {
                  source,
                  canPutaway: true,
                  putawayBlockReason: null,
                  lineId: 'l-1',
                  skuId: 's1',
                  skuName: '시험 상품',
                  skuCode: 'T-1',
                  pendingQty: 5,
                  originLocationId: 'l-origin',
                  originLocationCode: '입고존',
                  receivedAt: new Date().toISOString(),
                },
              ],
        };
      if (o.path.startsWith('/inventory/stocks/return-zone'))
        return {
          locationId: 'r',
          locationCode: 'R',
          warehouseId: 'w-1',
          items: [],
        };
      if (o.path.startsWith('/waiting-orders?')) return { items: [] };
      if (o.path.startsWith('/inventory/skus?barcode=')) {
        barcodes++;
        return [];
      }
      if (
        o.path === '/inbound/cancel' ||
        o.path.startsWith('/purchase-orders/receipt-lines/')
      ) {
        sent.push(o);
        const result = opts.reply
          ? await opts.reply(o)
          : source === 'purchase_order'
            ? { receiptLineId: 'l-1', poId: 'po', skuId: 's1', quantity: 5 }
            : { success: true };
        canceled = true;
        return result;
      }
      throw new Error(`unexpected ${o.path}`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(api);
  let bus: ReturnType<typeof useScanBus> | null = null;
  function GrabBus() {
    bus = useScanBus();
    return null;
  }
  const root = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: () => (
          <>
            <GrabBus />
            <PutawayQueueScreen />
          </>
        ),
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/inbound/history',
        component: () => <p>내역 화면</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <SessionProvider session={session}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TestWorkProvider runtime={runtime}>
          <WarehouseProvider
            prefs={createMemoryPrefs({
              'almondwms.warehouse': JSON.stringify({
                id: 'w-1',
                name: '창고',
              }),
            })}
          >
            <ScanProvider>
              <RouterProvider router={router} />
            </ScanProvider>
          </WarehouseProvider>
        </TestWorkProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  const open = await screen.findByRole('button', { name: '잘못 입고 · 취소' });
  await waitFor(() => expect(open).toBeEnabled());
  await userEvent.click(open);
  const dialog = await screen.findByRole('dialog', { name: '입고 취소' });
  return {
    sent,
    dialog,
    barcodes: () => barcodes,
    scan: (code: string) =>
      act(() => bus?.emit({ code, source: 'hid', at: 1 })),
  };
}

const submitOf = async (dialog: HTMLElement) => {
  const submit = await within(dialog).findByRole('button', {
    name: '취소하기',
  });
  await waitFor(() => expect(submit).toBeEnabled());

  return submit;
};

const toastOf = (text: string) =>
  screen.findByText(
    (_, el) => el?.getAttribute('role') === 'status' && el.textContent === text
  );

describe('적치 대기에서 입고 취소', () => {
  it('그 줄을 모두 취소하고 목록에서 사라진다', async () => {
    const { sent, dialog } = await open();
    const submit = await submitOf(dialog);
    expect(dialog).toHaveTextContent('시험 상품');
    await userEvent.click(submit);
    expect(await toastOf('입고 취소시험 상품 5개')).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      path: '/inbound/cancel',
      body: { lineId: 'l-1', quantity: 5 },
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '잘못 입고 · 취소' })
      ).not.toBeInTheDocument()
    );
  });

  it('발주 입고는 발주 취소 경로로 보낸다', async () => {
    const { sent, dialog } = await open({ source: 'purchase_order' });
    await userEvent.click(await submitOf(dialog));
    await waitFor(() =>
      expect(sent[0]?.path).toBe('/purchase-orders/receipt-lines/l-1/cancel')
    );
    expect(sent[0].body).toMatchObject({ quantity: 5 });
  });

  it('서버가 거절하면 이유를 알리고 목록을 다시 읽는다', async () => {
    const { dialog } = await open({
      reply: () => {
        throw new ApiError('x', 409, 'CONFLICT');
      },
    });
    await userEvent.click(await submitOf(dialog));
    expect(
      await screen.findByText(
        '이 재고를 잡은 주문 때문에 취소하지 못했어요. 입고내역에서 다시 열어 확인해 주세요.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '잘못 입고 · 취소' })
    ).toBeInTheDocument();
  });

  it('창이 열린 동안 찍은 상품은 적치로 넘기지 않는다', async () => {
    const { dialog, scan, barcodes } = await open();
    await submitOf(dialog);
    await scan('8801234567890');
    expect(barcodes()).toBe(0);
  });
});
