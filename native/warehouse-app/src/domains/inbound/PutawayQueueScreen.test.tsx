import {
  createTestWorkRuntime,
  TestWorkProvider,
  receiptFixture,
} from './__fixtures__/workRuntime';
import type { WorkPermissions } from '../../core/operations/OperationContext';
import { describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createRouter,
  createRootRoute,
  createRoute,
  createMemoryHistory,
  RouterProvider,
  Outlet,
} from '@tanstack/react-router';
import { SessionProvider } from '../../app/session-context';
import { WarehouseProvider, useWarehouse } from '../../app/warehouse-context';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import {
  ScanProvider,
  useScanBus,
} from '../../core/hardware/scan/ScanProvider';
import { NetworkError, type ApiClient } from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import type { PutawayPendingResult } from './types';
import type { ReturnGoods } from './returnGoods';
import type { ReturnBinContents } from '../returns/returnBinApi';
import { PutawayQueueScreen } from './PutawayQueueScreen';
import { scanHid } from '../../core/hardware/scan/__fixtures__/hid';

vi.mock('../../app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/config')>()),
  filePublicBaseUrl: 'https://file.tenant-2.example',
}));

it('적치 대기에서 고른 상품을 선반 찍기 → 확인으로 적치한다', async () => {
  renderScreen(SELECTED, {
    locations: {
      DST01: [
        {
          id: 'loc-dst',
          code: 'DST01',
          displayName: 'DST01',
          isActive: true,
          isSystem: false,
        },
      ],
    },
  });
  await userEvent.click(
    await screen.findByRole('button', { name: /무선마우스 블랙/ })
  );
  const dialog = await screen.findByRole('dialog', { name: '적치' });
  await userEvent.click(
    await within(dialog).findByRole('button', { name: '다음: 선반 찍기' })
  );
  await within(dialog).findByText('선반 바코드를 찍으세요');
  scanHid(dialog, 'DST01');
  await userEvent.click(
    await within(dialog).findByRole('button', { name: '여기에 올리기' })
  );
  expect(
    screen.queryByText('등록되지 않은 바코드예요.')
  ).not.toBeInTheDocument();
  await userEvent.click(
    await within(dialog).findByRole('button', {
      name: /DST01에 \d+개 적치 완료/,
    })
  );
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
});

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

const QUEUE: PutawayPendingResult = {
  total: 2,
  truncated: false,
  items: [
    {
      source: 'direct',
      canPutaway: true,
      putawayBlockReason: null,
      lineId: 'l-1',
      skuId: 's-1',
      skuName: '무선마우스 블랙',
      skuCode: 'MOUSE-BK-01',
      pendingQty: 20,
      originLocationId: 'loc-origin',
      originLocationCode: 'zone-inbound-default',
      receivedAt: '2026-07-26T00:14:00.000Z',
    },
    {
      source: 'direct',
      canPutaway: true,
      putawayBlockReason: null,
      lineId: 'l-2',
      skuId: 's-2',
      skuName: 'USB-C 케이블 1m',
      skuCode: 'CBL-C-1M',
      pendingQty: 50,
      originLocationId: 'loc-origin',
      originLocationCode: 'zone-inbound-default',
      receivedAt: '2026-07-26T00:20:00.000Z',
    },
  ],
};

const SELECTED = {
  'almondwms.warehouse': JSON.stringify({ id: 'w-1', name: '한국창고' }),
};

/** ScanEvent 는 at 이 필수다. */
function ScanButton({ code }: { code: string }) {
  const bus = useScanBus();
  return (
    <button
      type="button"
      onClick={() => bus.emit({ code, source: 'hid', at: 1 })}
    >
      scan-{code}
    </button>
  );
}

/**
 * 필터(days)와 달리 창고 전환은 어떤 이펙트도 안내/오류 배너를 정리하지 않는다
 * — 그 갭을 재현하려면 실제로 warehouseId 를 바꿔야 한다.
 */
function SwitchWarehouseButton() {
  const { setWarehouse } = useWarehouse();
  return (
    <button
      type="button"
      onClick={() => setWarehouse({ id: 'w-2', name: '다른창고' })}
    >
      switch-warehouse
    </button>
  );
}

interface RenderOpts {
  search?: { skuId?: string; originLocationId?: string };
  queue?: PutawayPendingResult;
  scanQueue?: PutawayPendingResult;
  scanQueueError?: boolean;
  scanQueuePending?: Promise<PutawayPendingResult>;
  scanQueueSequence?: Array<
    PutawayPendingResult | Promise<PutawayPendingResult>
  >;
  pageFailures?: number;
  pages?: Record<string, PutawayPendingResult>;
  calls?: string[];
  /** 큐 응답을 즉시 주지 않고 이 프라미스가 풀릴 때까지 pending 상태로 둔다 — 로딩 중 스캔 재현용. */
  queuePending?: Promise<PutawayPendingResult>;
  /** 큐 조회 자체가 실패하는 시나리오 — 조회 실패 중 스캔 재현용. */
  queueError?: boolean;
  /**
   * /inbound/putaway/pending 호출 순서대로 응답을 하나씩 소비한다(마지막 항목은
   * 그 뒤 호출에도 반복 사용) — 필터 변경으로 재조회가 일어나는 시점을 정밀하게
   * 제어해야 하는 시나리오(바코드 왕복 중 필터가 바뀌는 경우)용. queue/queuePending
   * 보다 우선한다.
   */
  queueSequence?: Array<PutawayPendingResult | Promise<PutawayPendingResult>>;
  barcode?: Record<
    string,
    Array<{ id: string }> | Promise<Array<{ id: string }>>
  >;
  /** 검색어(부분 문자열)로 대상 로케이션 후보를 내려주는 목 — 적치 완료 시나리오용. */
  /** GET /inventory/stocks/return-zone 응답 — 없으면 빈 목록, 'error' 면 실패 */
  returnGoods?: ReturnGoods | 'error';
  /** GET /waiting-orders 응답 — 없으면 기다리는 주문 없음 */
  waiting?: Array<{ skuId: string; orders: number; qty: number }>;
  /** GET /ready-shipments 의 상자 줄 — 없으면 없음 */
  ready?: unknown[];
  /** GET /ready-shipments 경로를 모은다 */
  readyCalls?: string[];
  /** POST /movement/move 본문을 모은다 */
  moves?: unknown[];
  /** POST /movement/move 멱등키를 모은다 */
  moveKeys?: string[];
  /** 앞의 N번 이동은 응답을 받지 못한 것처럼 실패한다 */
  moveFailures?: number;
  /** POST /movement/move 응답 — 없으면 { success: true } */
  moveResponse?: unknown;
  /** 반품 양품 조회를 차례로 소비한다(마지막 항목 반복) — 'error' 는 실패 */
  returnGoodsSequence?: Array<ReturnGoods | 'error'>;
  permissions?: WorkPermissions;
  /** GET /return-bins/mine 응답 — 없으면 빈 선반 복귀 대기, 'error' 면 실패 */
  returnBin?: ReturnBinContents | 'error';
  locations?: Record<
    string,
    Array<{
      id: string;
      code: string;
      displayName: string;
      isActive: boolean;
      isSystem: boolean;
    }>
  >;
}

function renderScreen(prefsSeed?: Record<string, string>, opts?: RenderOpts) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let queueCallCount = 0;
  let scanCallCount = 0;
  let pageFailures = opts?.pageFailures ?? 0;
  let moveFailures = opts?.moveFailures ?? 0;
  let returnGoodsCalls = 0;
  const putDone: { body?: { quantity?: number } }[] = [];
  const client: ApiClient = {
    request: (async (o: { path: string }) => {
      if (o.path.startsWith('/inbound/lines/')) {
        opts?.calls?.push(o.path);
        const id = o.path.split('/')[3];
        const line =
          [
            ...(opts?.queue ?? QUEUE).items,
            ...(opts?.scanQueue?.items ?? []),
          ].find((i) => i.lineId === id) ?? QUEUE.items[0];
        return receiptFixture({
          ...line,
          lineId: id,
          quantity: line.pendingQty,
        });
      }
      if (o.path.startsWith('/inbound/putaway/pending')) {
        opts?.calls?.push(o.path);
        const params = new URL(o.path, 'http://localhost').searchParams;
        const cursor = params.get('cursor');
        if (cursor) {
          if (pageFailures-- > 0) throw new Error('GET next page → 500');
          if (!opts?.pages?.[cursor]) throw new Error('Unknown cursor');
          return opts.pages[cursor];
        }
        const skuIds = params.get('skuIds');
        if (skuIds) {
          if (opts?.scanQueueSequence) {
            const idx = Math.min(
              scanCallCount++,
              opts.scanQueueSequence.length - 1
            );
            return opts.scanQueueSequence[idx];
          }
          if (params.has('days'))
            throw new Error('Scans must search all dates');
          if (opts?.scanQueueError) throw new Error('GET putaway scan → 500');
          if (opts?.scanQueuePending) return opts.scanQueuePending;
          if (opts?.scanQueue) return opts.scanQueue;
          const items = (opts?.queue ?? QUEUE).items.filter((i) =>
            skuIds.split(',').includes(i.skuId)
          );
          return {
            total: items.length,
            truncated: false,
            nextCursor: null,
            items,
          };
        }
        if (opts?.queueSequence) {
          const idx = Math.min(queueCallCount, opts.queueSequence.length - 1);
          queueCallCount += 1;
          return opts.queueSequence[idx];
        }
        if (opts?.queuePending) return opts.queuePending;
        if (opts?.queueError)
          throw new Error('GET /inbound/putaway/pending → 500');
        return opts?.queue ?? QUEUE;
      }
      if (o.path.startsWith('/inventory/skus?barcode=')) {
        const code = decodeURIComponent(o.path.split('barcode=')[1]);
        const hit = opts?.barcode?.[code];
        if (!hit) throw new Error(`GET ${o.path} → 404`);
        return hit;
      }
      if (o.path.startsWith('/locations/warehouses/')) {
        const path = decodeURIComponent(o.path);
        const found = Object.entries(opts?.locations ?? {}).find(([term]) =>
          path.includes(term)
        );
        if (found) return { items: found[1], total: found[1].length };
        return { items: [], total: 0 };
      }
      if (o.path.startsWith('/waiting-orders?'))
        return { items: opts?.waiting ?? [] };
      if (o.path.startsWith('/ready-shipments?')) {
        opts?.readyCalls?.push(o.path);
        return { items: opts?.ready ?? [], waitingOnOtherSkus: 0 };
      }
      if (o.path === '/inbound/putaway') {
        putDone.push(o as { body?: { quantity?: number } });

        return { success: true };
      }
      if (o.path.startsWith('/inbound/putaway/today'))
        return {
          items: putDone.map((call, index) => ({
            workLogId: `log-${index}`,
            at: '2026-12-14T05:00:00.000Z',
            lineId: 'l-1',
            skuId: 's-1',
            skuName: '무선마우스 블랙',
            skuCode: 'MS-01',
            quantity: call.body?.quantity ?? 0,
            toLocationId: 'loc-dst',
            toLocationCode: 'DST01',
            shelfInput: 'scan',
            canceled: false,
            canCancel: true,
          })),
        };
      if (o.path.startsWith('/inventory/stocks/return-zone')) {
        opts?.calls?.push(o.path);
        if (opts?.returnGoodsSequence) {
          const next =
            opts.returnGoodsSequence[
              Math.min(returnGoodsCalls++, opts.returnGoodsSequence.length - 1)
            ];
          if (next === 'error')
            throw new Error('GET /inventory/stocks/return-zone → 500');
          return next;
        }
        if (opts?.returnGoods === 'error')
          throw new Error('GET /inventory/stocks/return-zone → 500');
        return (
          opts?.returnGoods ?? {
            locationId: 'loc-return',
            locationCode: 'zone-return-default',
            warehouseId: 'w-1',
            items: [],
          }
        );
      }
      if (o.path.startsWith('/return-bins/mine')) {
        if (opts?.returnBin === 'error')
          throw new Error('GET /return-bins/mine → 500');
        return (
          opts?.returnBin ?? {
            id: null,
            barcode: 'RB-ME',
            warehouseId: 'w-1',
            items: [],
          }
        );
      }
      if (o.path === '/movement/move') {
        const { body, idempotencyKey } = o as {
          body?: unknown;
          idempotencyKey?: string;
        };
        if (idempotencyKey) opts?.moveKeys?.push(idempotencyKey);
        if (moveFailures-- > 0)
          throw new NetworkError(new TypeError('Failed to fetch'));
        opts?.moves?.push(body);
        return opts?.moveResponse ?? { success: true };
      }
      throw new Error(`GET ${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client, undefined, opts?.permissions);
  const prefs = createMemoryPrefs(prefsSeed);
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <>
        <ScanButton code="8801" />
        <ScanButton code="9999" />
        <ScanButton code="5555" />
        <SwitchWarehouseButton />
        <PutawayQueueScreen {...opts?.search} />
      </>
    ),
  });
  const stubRoutes = [
    ['/returns/putaway', '선반 복귀 화면'],
    ['/putaway/location-labels', '로케이션 라벨 화면'],
  ].map(([path, title]) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => <h1>{title}</h1>,
    })
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, ...stubRoutes]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <TestWorkProvider runtime={runtime}>
          <WarehouseProvider prefs={prefs}>
            <ScanProvider>{children}</ScanProvider>
          </WarehouseProvider>
        </TestWorkProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  render(<RouterProvider router={router} />, { wrapper });
  return qc;
}

const READY_BOX = {
  shipmentId: 'sh-1',
  status: 'planned',
  orderNos: ['A-1001'],
  recipientMasked: '김*영',
  skuCount: 1,
  totalQty: 2,
  readiness: 'putaway_required',
};

describe('PutawayQueueScreen', () => {
  it('미발송 주문 칸을 그 화면의 입고 줄로 보인다', async () => {
    const calls: string[] = [];
    renderScreen(SELECTED, { ready: [READY_BOX], readyCalls: calls });
    await screen.findByText('무선마우스 블랙');

    expect(await screen.findByText('미발송 주문')).toBeInTheDocument();
    expect(screen.getByText('적치하면 나갈 수 있어요')).toBeInTheDocument();
    const read = calls.find((path) => path.startsWith('/ready-shipments?'));
    expect(
      new URL(read!, 'http://localhost').searchParams.get('receiptLineIds')
    ).toBe('l-1,l-2');
  });

  it('200건 목록 밖·기간 밖 상품도 서버 검색으로 적치한다', async () => {
    const calls: string[] = [];
    renderScreen(SELECTED, {
      queue: { total: 200, truncated: true, items: [QUEUE.items[0]] },
      barcode: { '5555': [{ id: 's-2' }] },
      scanQueue: {
        total: 1,
        truncated: false,
        nextCursor: null,
        items: [QUEUE.items[1]],
      },
      calls,
    });
    await screen.findByText('무선마우스 블랙');
    await userEvent.click(screen.getByRole('button', { name: 'scan-5555' }));
    expect(
      await screen.findByRole('dialog', { name: '적치' })
    ).toHaveTextContent('USB-C 케이블 1m');
    const lookup = calls.find((path) => path.includes('skuIds='));
    expect(lookup).toBeDefined();
    expect(new URL(lookup!, 'http://localhost').searchParams.has('days')).toBe(
      false
    );
  });

  it('더 보기로 목록 밖 입고 건을 선택할 수 있다', async () => {
    renderScreen(SELECTED, {
      queue: {
        total: 1,
        truncated: true,
        nextCursor: 'next-page',
        items: [QUEUE.items[0]],
      },
      pages: {
        'next-page': {
          total: 1,
          truncated: false,
          nextCursor: null,
          items: [QUEUE.items[1]],
        },
      },
    });
    await userEvent.click(
      await screen.findByRole('button', { name: '더 보기' })
    );
    await userEvent.click(
      await screen.findByRole('button', { name: /USB-C 케이블/ })
    );
    expect(
      await screen.findByRole('dialog', { name: '적치' })
    ).toHaveTextContent('USB-C 케이블 1m');
  });

  it('같은 상품의 다음 페이지 입고 건도 선택할 수 있다', async () => {
    const calls: string[] = [];
    renderScreen(SELECTED, {
      calls,
      barcode: { '8801': [{ id: 's-1' }] },
      scanQueue: {
        total: 1,
        truncated: true,
        nextCursor: 'scan-next',
        items: [QUEUE.items[0]],
      },
      pages: {
        'scan-next': {
          total: 1,
          truncated: false,
          nextCursor: null,
          items: [
            {
              ...QUEUE.items[0],
              lineId: 'later-line',
              originLocationCode: 'LATER-ZONE',
            },
          ],
        },
      },
    });
    await screen.findByText('무선마우스 블랙');
    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));
    const dialog = await screen.findByRole('dialog', {
      name: '적치 대상 선택',
    });
    await userEvent.click(
      within(dialog).getByRole('button', { name: '더 보기' })
    );
    await userEvent.click(
      await within(dialog).findByRole('button', { name: /LATER-ZONE/ })
    );
    await screen.findByRole('dialog', { name: '적치' });
    await waitFor(() =>
      expect(
        calls.some((path) => path.startsWith('/inbound/lines/later-line'))
      ).toBe(true)
    );
  });

  it('상품별 대기 조회가 실패하면 없음으로 처리하지 않고 다시 확인할 수 있다', async () => {
    renderScreen(SELECTED, {
      barcode: { '8801': [{ id: 's-1' }] },
      scanQueueError: true,
    });
    await screen.findByText('무선마우스 블랙');
    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));
    expect(
      await screen.findByRole('button', { name: '다시 확인' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: '적치' })
    ).not.toBeInTheDocument();
  });

  it('상품 검색 중 새 스캔을 하면 앞선 상품 응답은 화면을 열지 않는다', async () => {
    let resolveFirst!: (result: PutawayPendingResult) => void;
    const pending = new Promise<PutawayPendingResult>((resolve) => {
      resolveFirst = resolve;
    });
    renderScreen(SELECTED, {
      barcode: { '8801': [{ id: 's-1' }] },
      scanQueuePending: pending,
    });
    await screen.findByText('무선마우스 블랙');
    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));
    await screen.findByText('적치 대기를 확인하고 있어요.');
    await userEvent.click(screen.getByRole('button', { name: 'scan-9999' }));
    await screen.findByText('등록되지 않은 바코드예요.');
    await act(async () => {
      resolveFirst({
        total: 1,
        truncated: false,
        nextCursor: null,
        items: [QUEUE.items[0]],
      });
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('구형 서버가 상품 필터를 무시해도 다른 상품의 적치 화면을 열지 않는다', async () => {
    renderScreen(SELECTED, {
      barcode: { '5555': [{ id: 's-2' }] },
      scanQueue: { total: 1, truncated: false, items: [QUEUE.items[0]] },
    });
    await screen.findByText('무선마우스 블랙');
    await userEvent.click(screen.getByRole('button', { name: 'scan-5555' }));
    expect(
      await screen.findByRole('button', { name: '다시 확인' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: '적치' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();
  });

  it('다음 페이지 실패 시 기존 목록을 유지하고 같은 페이지를 다시 조회한다', async () => {
    renderScreen(SELECTED, {
      queue: {
        total: 1,
        truncated: true,
        nextCursor: 'retry-page',
        items: [QUEUE.items[0]],
      },
      pages: {
        'retry-page': {
          total: 1,
          truncated: false,
          nextCursor: null,
          items: [QUEUE.items[1]],
        },
      },
      pageFailures: 1,
    });
    await userEvent.click(
      await screen.findByRole('button', { name: '더 보기' })
    );
    const retry = await screen.findByRole('button', { name: '다시 확인' });
    expect(
      screen.getByRole('button', { name: /무선마우스 블랙/ })
    ).toBeInTheDocument();
    expect(screen.queryByText(/적치할 항목이 없어요/)).not.toBeInTheDocument();
    await userEvent.click(retry);
    expect(
      await screen.findByRole('button', { name: /USB-C 케이블/ })
    ).toBeInTheDocument();
  });

  it('같은 상품을 다시 스캔하면 이전 잔량 대신 서버 재확인을 기다린다', async () => {
    let resolveSecond!: (result: PutawayPendingResult) => void;
    const pending = new Promise<PutawayPendingResult>((resolve) => {
      resolveSecond = resolve;
    });
    renderScreen(SELECTED, {
      barcode: { '8801': [{ id: 's-1' }] },
      scanQueueSequence: [
        {
          total: 1,
          truncated: false,
          nextCursor: null,
          items: [QUEUE.items[0]],
        },
        pending,
      ],
    });
    await screen.findByText('무선마우스 블랙');
    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));
    await screen.findByRole('dialog', { name: '적치' });
    await userEvent.click(
      screen.getByRole('button', { name: /적치 목록으로/ })
    );
    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));
    await screen.findByText('적치 대기를 확인하고 있어요.');
    expect(
      screen.queryByRole('dialog', { name: '적치' })
    ).not.toBeInTheDocument();
    await act(async () => {
      resolveSecond({
        total: 0,
        truncated: false,
        nextCursor: null,
        items: [],
      });
    });
    expect(
      await screen.findByText('이 상품은 적치 대기가 없어요.')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: '적치' })
    ).not.toBeInTheDocument();
  });

  it('빈 목록의 재조회가 실패하면 과거 결과로 대기 없음을 단정하지 않는다', async () => {
    const opts: RenderOpts = {
      queue: { total: 0, truncated: false, nextCursor: null, items: [] },
    };
    const qc = renderScreen(SELECTED, opts);
    await screen.findByText(/적치할 항목이 없어요/);
    opts.queueError = true;
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['putaway-pending'] });
    });
    await screen.findByRole('alert');
    expect(screen.queryByText(/적치할 항목이 없어요/)).not.toBeInTheDocument();
  });

  it('창고가 없으면 창고 선택을 요구한다', async () => {
    renderScreen();
    expect(
      await screen.findByText('창고를 먼저 선택해 주세요.')
    ).toBeInTheDocument();
  });

  it('대기 라인을 잔여수량·출발지와 함께 보여준다', async () => {
    renderScreen(SELECTED);
    expect(await screen.findByText('무선마우스 블랙')).toBeInTheDocument();
    expect(screen.getByText('잔여 20개')).toBeInTheDocument();
    expect(screen.getAllByText(/zone-inbound-default/)[0]).toBeInTheDocument();
  });

  it('큐에 1건인 상품을 스캔하면 시트가 바로 열린다', async () => {
    renderScreen(SELECTED, { barcode: { '8801': [{ id: 's-1' }] } });
    await screen.findByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));

    expect(
      await screen.findByRole('dialog', { name: '적치' })
    ).toBeInTheDocument();
  });

  it('큐에 여러 건인 상품을 스캔하면 후보 목록을 보여준다', async () => {
    // 같은 SKU 로 두 라인이 내려오는 응답
    renderScreen(SELECTED, {
      queue: {
        total: 2,
        truncated: false,
        items: [
          { ...QUEUE.items[0] },
          {
            ...QUEUE.items[0],
            lineId: 'l-3',
            pendingQty: 50,
            receivedAt: '2026-07-26T05:02:00.000Z',
          },
        ],
      },
      barcode: { '8801': [{ id: 's-1' }] },
    });
    // 같은 SKU 이름을 가진 두 줄이 함께 내려오므로 단수 매칭(findByText)은
    // "복수 일치"로 실패한다 — 로딩 완료를 기다리는 게 목적이니 복수형으로 기다린다.
    await screen.findAllByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));

    expect(
      await screen.findByText('어느 건을 적치할까요?')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: '적치' })
    ).not.toBeInTheDocument();
  });

  it('큐에 없는 상품을 스캔하면 없다고 알린다', async () => {
    renderScreen(SELECTED, { barcode: { '9999': [{ id: 's-none' }] } });
    await screen.findByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-9999' }));

    expect(
      await screen.findByText('이 상품은 적치 대기가 없어요.')
    ).toBeInTheDocument();
  });

  it('큐가 비면 기간 필터가 걸려 있음을 함께 알린다', async () => {
    renderScreen(SELECTED, {
      queue: { total: 0, truncated: false, items: [] },
    });
    expect(await screen.findByText(/적치할 항목이 없어요/)).toBeInTheDocument();
    expect(
      await screen.findByText(/기간 필터를 넓혀 보세요/)
    ).toBeInTheDocument();
  });

  it("'전체' 필터에서 큐가 비면 기간을 넓히라는 말은 하지 않는다", async () => {
    renderScreen(SELECTED, {
      queue: { total: 0, truncated: false, items: [] },
    });
    // 기본 필터(최근 1일)에서 '전체'로 바꾼 뒤에도 빈 결과라면 더 넓힐 기간이 없다.
    await userEvent.click(await screen.findByRole('button', { name: '전체' }));

    expect(await screen.findByText(/적치할 항목이 없어요/)).toBeInTheDocument();
    expect(
      screen.queryByText(/기간 필터를 넓혀 보세요/)
    ).not.toBeInTheDocument();
  });

  it('후보 목록이 떠 있는 동안 재스캔으로 1건이 좁혀지면 후보 목록이 닫히고 시트만 남는다', async () => {
    // s-1 두 라인(l-1, l-3)으로 첫 스캔이 후보 목록을 띄우고, s-2(l-2, 유일)로
    // 두 번째 스캔이 단건으로 좁혀지는 상황 — 두 오버레이가 동시에 켜지면 안 된다.
    renderScreen(SELECTED, {
      queue: {
        total: 3,
        truncated: false,
        items: [
          { ...QUEUE.items[0] },
          {
            ...QUEUE.items[0],
            lineId: 'l-3',
            pendingQty: 50,
            receivedAt: '2026-07-26T05:02:00.000Z',
          },
          { ...QUEUE.items[1] },
        ],
      },
      barcode: { '8801': [{ id: 's-1' }], '5555': [{ id: 's-2' }] },
    });
    await screen.findAllByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));
    expect(
      await screen.findByText('어느 건을 적치할까요?')
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'scan-5555' }));

    expect(
      await screen.findByRole('dialog', { name: '적치' })
    ).toBeInTheDocument();
    expect(screen.queryByText('어느 건을 적치할까요?')).not.toBeInTheDocument();

    // 시트를 닫아도 낡은 후보 목록이 되살아나지 않는다.
    await userEvent.click(
      screen.getByRole('button', { name: /적치 목록으로/ })
    );
    expect(screen.queryByText('어느 건을 적치할까요?')).not.toBeInTheDocument();
  });

  it('안내 문구가 뜬 뒤 목록에서 직접 골라 적치를 마치면 문구가 다시 나타나지 않는다', async () => {
    renderScreen(SELECTED, {
      barcode: { '9999': [{ id: 's-none' }] },
      locations: {
        DST01: [
          {
            id: 'loc-dst',
            code: 'DST01',
            displayName: 'DST01',
            isActive: true,
            isSystem: false,
          },
        ],
      },
    });
    await screen.findByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-9999' }));
    expect(
      await screen.findByText('이 상품은 적치 대기가 없어요.')
    ).toBeInTheDocument();

    // 안내 대신 목록에서 다른 항목을 직접 골라 적치를 진행한다.
    await userEvent.click(
      screen.getByRole('button', { name: /무선마우스 블랙/ })
    );
    expect(
      await screen.findByRole('dialog', { name: '적치' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();

    await userEvent.click(
      await screen.findByRole('button', { name: '다음: 선반 찍기' })
    );
    await userEvent.type(
      await screen.findByLabelText('선반 코드 입력'),
      'DST01{Enter}'
    );
    await userEvent.click(
      await screen.findByRole('button', { name: '여기에 올리기' })
    );
    await userEvent.click(
      await screen.findByRole('button', { name: /DST01에 \d+개 적치 완료/ })
    );

    // 적치 완료로 시트가 닫힌 뒤에도 방금 끝낸 작업에 낡은 안내가 붙어 보이면 안 된다.
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: '적치' })
      ).not.toBeInTheDocument()
    );
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();
  });

  it('기간 필터를 바꾸면 낡은 안내가 지워진다', async () => {
    renderScreen(SELECTED, { barcode: { '9999': [{ id: 's-none' }] } });
    await screen.findByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-9999' }));
    expect(
      await screen.findByText('이 상품은 적치 대기가 없어요.')
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '최근 7일' }));
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();
  });

  it('기간 필터를 바꾸면 미등록 바코드 오류 배너도 지워진다', async () => {
    // '9999' 는 barcode 맵에 없으므로 404 → 미등록 바코드 오류 배너가 뜬다.
    // (notice 안내가 아니라 byBarcode.isError 배너라는 점이 위 테스트와 다르다.)
    renderScreen(SELECTED, {});
    await screen.findByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-9999' }));
    expect(
      await screen.findByText('등록되지 않은 바코드예요.')
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '최근 7일' }));
    expect(
      screen.queryByText('등록되지 않은 바코드예요.')
    ).not.toBeInTheDocument();
  });

  it('바코드 조회가 왕복하는 중에 창고가 바뀌면 "적치 대기가 없어요"라고 단언하지 않는다', async () => {
    // 시나리오: 스캔 시점엔 큐가 준비돼 있었지만(무선마우스 블랙 보유), 바코드
    // 조회가 서버를 왕복하는 동안 작업자가 창고를 바꿔서 새 쿼리가 도착 전
    // (pending)이 된다. 필터(days) 변경과 달리 창고 변경은 어떤 이펙트도
    // notice/오류 배너를 정리하지 않으므로, 이 갭은 오직 onSuccess 진입부의
    // 재확인으로만 막을 수 있다 — 응답이 도착한 시점의 실제 준비 상태를 봐야 한다.
    let resolveBarcode!: (v: Array<{ id: string }>) => void;
    const barcodePending = new Promise<Array<{ id: string }>>((res) => {
      resolveBarcode = res;
    });
    let resolveOtherWarehouseQueue!: (v: PutawayPendingResult) => void;
    const otherWarehouseQueuePending = new Promise<PutawayPendingResult>(
      (res) => {
        resolveOtherWarehouseQueue = res;
      }
    );

    renderScreen(SELECTED, {
      queueSequence: [QUEUE, otherWarehouseQueuePending],
      barcode: { '8801': barcodePending },
    });
    await screen.findByText('무선마우스 블랙');

    // 스캔 — 이 시점엔 원래 창고의 큐가 이미 성공 상태다. 바코드 응답은 아직 안 왔다.
    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));

    // 바코드 왕복 중에 창고를 바꾼다 — 새 창고의 쿼리가 나가고, 아직 안 풀려서
    // pending 상태로 들어간다(placeholderData 가 없으므로 items 도 일시적으로 빈다).
    await userEvent.click(
      screen.getByRole('button', { name: 'switch-warehouse' })
    );

    // 이제야 바코드 응답이 도착한다 — onSuccess 시점엔 큐가 다시 "준비 안 됨"이다.
    await act(async () => {
      resolveBarcode([{ id: 's-1' }]);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();

    resolveOtherWarehouseQueue(QUEUE);
  });

  it('일반 목록 로딩 중에도 상품별 서버 조회로 적치할 수 있다', async () => {
    let resolveQueue!: (v: PutawayPendingResult) => void;
    const queuePending = new Promise<PutawayPendingResult>((res) => {
      resolveQueue = res;
    });
    renderScreen(SELECTED, {
      queuePending,
      barcode: { '8801': [{ id: 's-1' }] },
    });

    // 큐가 아직 도착하지 않은 채로 스캔한다 — 이 시점의 items 는 빈 배열이다.
    // findByRole 로 라우터 마운트를 기다린 뒤 클릭한다(큐 응답 자체는 여전히 pending).
    await userEvent.click(
      await screen.findByRole('button', { name: 'scan-8801' })
    );

    expect(
      await screen.findByRole('dialog', { name: '적치' })
    ).toHaveTextContent('무선마우스 블랙');
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();

    resolveQueue(QUEUE);
    await screen.findByText('무선마우스 블랙');
  });

  it('일반 목록 조회 실패와 관계없이 상품별 서버 조회로 적치할 수 있다', async () => {
    renderScreen(SELECTED, {
      queueError: true,
      barcode: { '8801': [{ id: 's-1' }] },
    });
    await screen.findByRole('alert');

    await userEvent.click(screen.getByRole('button', { name: 'scan-8801' }));

    expect(
      await screen.findByRole('dialog', { name: '적치' })
    ).toHaveTextContent('무선마우스 블랙');
    expect(
      screen.queryByText('이 상품은 적치 대기가 없어요.')
    ).not.toBeInTheDocument();
  });

  it('로딩 중에는 건수를 감춘다', async () => {
    let resolveQueue!: (v: PutawayPendingResult) => void;
    const queuePending = new Promise<PutawayPendingResult>((res) => {
      resolveQueue = res;
    });
    renderScreen(SELECTED, { queuePending });

    // 라우터 마운트를 기다린 뒤 확인한다 — 그 전에는 화면 자체가 아직 없어
    // "0건"의 부재가 우연이 아니라 의도한 결과인지 알 수 없다.
    await screen.findByText('상품 바코드를 스캔하거나 목록에서 고르세요.');
    const column = screen.getByRole('region', { name: '입고 기본존' });
    expect(within(column).getByRole('heading')).toHaveTextContent(
      /^입고 기본존$/
    );

    resolveQueue(QUEUE);
    expect(
      await within(column).findByRole('heading', { name: '입고 기본존 2' })
    ).toBeInTheDocument();
  });

  it('미등록 바코드 오류 배너는 목록에서 직접 고르면 지워진다', async () => {
    renderScreen(SELECTED, {}); // '9999' 가 barcode 맵에 없으므로 404
    await screen.findByText('무선마우스 블랙');

    await userEvent.click(screen.getByRole('button', { name: 'scan-9999' }));
    expect(
      await screen.findByText('등록되지 않은 바코드예요.')
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: /무선마우스 블랙/ })
    );
    await screen.findByRole('dialog', { name: '적치' });
    expect(
      screen.queryByText('등록되지 않은 바코드예요.')
    ).not.toBeInTheDocument();
  });
});

it('이동 링크는 전체 기간과 원위치를 유지하며 후보 선택 없이 전송하지 않는다', async () => {
  const calls: string[] = [];
  renderScreen(SELECTED, {
    calls,
    search: { skuId: 's-1', originLocationId: 'loc-origin' },
    queue: {
      ...QUEUE,
      items: [{ ...QUEUE.items[0], receivedAt: '2024-01-01T00:00:00.000Z' }],
    },
  });
  await screen.findByText('무선마우스 블랙');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(calls).toHaveLength(1);
  const params = new URL(calls[0], 'http://local').searchParams;
  expect(params.has('days')).toBe(false);
  expect(params.get('skuIds')).toBe('s-1');
  expect(params.get('originLocationId')).toBe('loc-origin');
});
it('원위치가 없는 구형 입고를 숨기지 않고 조작을 막는다', async () => {
  renderScreen(SELECTED, {
    queue: {
      ...QUEUE,
      items: [
        {
          ...QUEUE.items[0],
          originLocationId: null,
          originLocationCode: null,
          canPutaway: false,
          putawayBlockReason: 'MISSING_ORIGIN_OR_EVENT',
        },
      ],
    },
  });
  const row = await screen.findByRole('button', { name: /무선마우스 블랙/ });
  expect(row).toBeDisabled();
  expect(row).toHaveTextContent('원위치 확인 필요');
});
it('잘못된 출처를 받은 후보로 상세 적치를 열지 않는다', async () => {
  renderScreen(SELECTED, {
    queue: {
      ...QUEUE,
      items: [{ ...QUEUE.items[0], source: 'unknown' as never }],
    },
  });
  const row = await screen.findByRole('button', { name: /무선마우스 블랙/ });
  await userEvent.click(row);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('distinguishes all-period candidates by their Seoul date and time', async () => {
  await renderScreen(SELECTED, {
    search: { skuId: 's-1', originLocationId: 'loc-origin' },
    queue: {
      ...QUEUE,
      items: [
        { ...QUEUE.items[0], receivedAt: '2026-07-25T15:14:00.000Z' },
        {
          ...QUEUE.items[0],
          lineId: 'another-day',
          receivedAt: '2026-07-26T15:14:00.000Z',
        },
      ],
    },
  });
  expect(await screen.findByText(/2026.07.26 00:14/)).toBeInTheDocument();
  expect(screen.getByText(/2026.07.27 00:14/)).toBeInTheDocument();
});

it('opens the putaway sheet for an inbound_shipment line', async () => {
  renderScreen(SELECTED, {
    queue: {
      ...QUEUE,
      items: [{ ...QUEUE.items[0], source: 'inbound_shipment' }],
    },
  });
  const row = await screen.findByRole('button', { name: /무선마우스 블랙/ });
  await userEvent.click(row);
  expect(
    await screen.findByRole('dialog', { name: '적치' })
  ).toBeInTheDocument();
});

describe('반품 양품', () => {
  const RETURN_GOODS: ReturnGoods = {
    locationId: 'loc-return',
    locationCode: 'zone-return-default',
    warehouseId: 'w-1',
    items: [
      {
        skuId: 's-9',
        skuCode: 'PAD-01',
        skuName: '마우스패드',
        quantity: 2,
        usualLocationId: 'loc-a1',
        usualLocationCode: 'A-01-01',
      },
      {
        skuId: 's-8',
        skuCode: 'CASE-01',
        skuName: '파우치',
        quantity: 1,
        usualLocationId: null,
        usualLocationCode: null,
      },
    ],
  };

  it('반품 자리에 남은 양품을 평소 선반과 함께 입고 목록 위에 보인다', async () => {
    renderScreen(SELECTED, { returnGoods: RETURN_GOODS });
    const group = await screen.findByRole('region', { name: '반품 양품' });
    expect(group).toHaveTextContent('zone-return-default에서 선반으로');
    expect(
      within(group).getByRole('button', { name: /마우스패드/ })
    ).toHaveTextContent('평소 선반 A-01-01');
    expect(
      within(group).getByRole('button', { name: /파우치/ })
    ).toHaveTextContent('평소 선반 없음');
    expect(await screen.findByText('무선마우스 블랙')).toBeInTheDocument();
  });

  it('평소 선반이 미리 들어간 시트에서 적치하면 반품 자리에서 그 선반으로 옮긴다', async () => {
    const moves: unknown[] = [];
    renderScreen(SELECTED, { returnGoods: RETURN_GOODS, moves });
    await userEvent.click(
      await screen.findByRole('button', { name: /마우스패드/ })
    );
    const dialog = await screen.findByRole('dialog', {
      name: '반품 양품 적치',
    });
    expect(dialog).toHaveTextContent('A-01-01평소 선반');
    await userEvent.click(within(dialog).getByRole('button', { name: '적치' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(moves).toEqual([
      expect.objectContaining({
        warehouseId: 'w-1',
        lines: [
          expect.objectContaining({
            skuId: 's-9',
            fromLocationId: 'loc-return',
            toLocationId: 'loc-a1',
            quantity: 2,
          }),
        ],
      }),
    ]);
    expect(
      await screen.findByText('마우스패드 2개를 A-01-01에 넣었어요.')
    ).toBeInTheDocument();
  });

  it('평소 선반이 없으면 찍은 선반으로 옮기고, 반품 자리는 후보에서 뺀다', async () => {
    const moves: unknown[] = [];
    renderScreen(SELECTED, {
      returnGoods: RETURN_GOODS,
      moves,
      locations: {
        B02: [
          {
            id: 'loc-return',
            code: 'zone-return-default',
            displayName: '반품',
            isActive: true,
            isSystem: false,
          },
          {
            id: 'loc-b2',
            code: 'B02',
            displayName: 'B02',
            isActive: true,
            isSystem: false,
          },
        ],
      },
    });
    await userEvent.click(
      await screen.findByRole('button', { name: /파우치/ })
    );
    const dialog = await screen.findByRole('dialog', {
      name: '반품 양품 적치',
    });
    expect(dialog).toHaveTextContent('평소 선반이 정해지지 않은 상품이에요');
    const submit = within(dialog).getByRole('button', { name: '적치' });
    expect(submit).toBeDisabled();
    scanHid(submit, 'B02');
    await waitFor(() => expect(submit).toBeEnabled());
    await userEvent.click(submit);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(moves).toEqual([
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            fromLocationId: 'loc-return',
            toLocationId: 'loc-b2',
            quantity: 1,
          }),
        ],
      }),
    ]);
  });

  const B02 = {
    B02: [
      {
        id: 'loc-b2',
        code: 'B02',
        displayName: 'B02',
        isActive: true,
        isSystem: false,
      },
    ],
  };
  const NO_SHELF_YET: ReturnGoods = {
    ...RETURN_GOODS,
    items: [{ ...RETURN_GOODS.items[1], canRememberUsual: true }],
  };

  async function putPouchOnB02() {
    await userEvent.click(
      await screen.findByRole('button', { name: /파우치/ })
    );
    const dialog = await screen.findByRole('dialog', {
      name: '반품 양품 적치',
    });
    const submit = within(dialog).getByRole('button', { name: '적치' });
    scanHid(submit, 'B02');
    await waitFor(() => expect(submit).toBeEnabled());
    return { dialog, submit };
  }

  it('평소 선반이 비어 있으면 찍은 선반을 평소 선반으로 정하자고 켜 두고, 정했으면 알린다', async () => {
    const moves: unknown[] = [];
    renderScreen(SELECTED, {
      returnGoods: NO_SHELF_YET,
      moves,
      locations: B02,
      moveResponse: { usualShelfSkuIds: ['s-8'] },
    });
    const { dialog, submit } = await putPouchOnB02();
    expect(
      within(dialog).getByRole('checkbox', {
        name: /이 선반을 평소 선반으로 정하기/,
      })
    ).toBeChecked();
    await userEvent.click(submit);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(moves).toEqual([
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            toLocationId: 'loc-b2',
            rememberAsUsual: true,
          }),
        ],
      }),
    ]);
    expect(
      await screen.findByText(
        '파우치 1개를 B02에 넣었어요. 평소 선반으로 정했어요: B02'
      )
    ).toBeInTheDocument();
  });

  it('끄고 적치하면 평소 선반을 정하자고 보내지 않는다', async () => {
    const moves: unknown[] = [];
    renderScreen(SELECTED, {
      returnGoods: NO_SHELF_YET,
      moves,
      locations: B02,
    });
    const { dialog, submit } = await putPouchOnB02();
    await userEvent.click(
      within(dialog).getByRole('checkbox', {
        name: /이 선반을 평소 선반으로 정하기/,
      })
    );
    await userEvent.click(submit);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const [move] = moves as Array<{ lines: Array<Record<string, unknown>> }>;
    expect(move.lines[0]).not.toHaveProperty('rememberAsUsual');
    expect(
      await screen.findByText('파우치 1개를 B02에 넣었어요.')
    ).toBeInTheDocument();
  });

  it('평소 선반이 이미 있거나 서버가 정할 수 있다고 하지 않으면 묻지 않는다', async () => {
    renderScreen(SELECTED, { returnGoods: RETURN_GOODS, locations: B02 });
    const { dialog } = await putPouchOnB02();
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('입고 대기가 없고 반품 양품만 있으면 «적치할 항목이 없어요» 대신 입고 쪽만 비었다고 말한다', async () => {
    renderScreen(SELECTED, {
      returnGoods: RETURN_GOODS,
      queue: { total: 0, truncated: false, items: [] },
    });
    expect(
      await screen.findByText(/입고 적치 대기는 없어요/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/적치할 항목이 없어요/)).not.toBeInTheDocument();
  });

  it('상품·원위치로 좁힌 화면에서는 반품 양품을 묻지도 보이지도 않는다', async () => {
    const calls: string[] = [];
    renderScreen(SELECTED, {
      search: { skuId: 's-1' },
      returnGoods: RETURN_GOODS,
      calls,
    });
    expect(await screen.findByText('무선마우스 블랙')).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: '반품 양품' })
    ).not.toBeInTheDocument();
    expect(calls.some((path) => path.includes('return-zone'))).toBe(false);
  });

  it('반품 양품을 못 불러오면 그렇다고 알리고 입고 목록은 그대로 보인다', async () => {
    renderScreen(SELECTED, { returnGoods: 'error' });
    expect(
      await screen.findByText(/반품 양품을 불러오지 못했어요/)
    ).toBeInTheDocument();
    expect(screen.getByText('무선마우스 블랙')).toBeInTheDocument();
  });

  it('보낸 이동의 결과를 기다리는 동안 대상지·수량을 바꾸거나 다시 보낼 수 없다', async () => {
    const moves: unknown[] = [];
    const moveKeys: string[] = [];
    renderScreen(SELECTED, {
      returnGoods: RETURN_GOODS,
      moves,
      moveKeys,
      moveFailures: 1000,
    });
    await userEvent.click(
      await screen.findByRole('button', { name: /마우스패드/ })
    );
    const dialog = await screen.findByRole('dialog', {
      name: '반품 양품 적치',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: '적치' }));
    expect(
      await within(dialog).findByText('A-01-01에 2개 옮기는 중이에요')
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: '변경' })
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: '전량' })
    ).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '적치' })).toBeDisabled();
    expect(moves).toEqual([]);
    expect(new Set(moveKeys).size).toBe(1);
  });

  it('적치 뒤 다시 읽기에 실패하면 옛 줄을 고를 수 없게 숨기고 다시 확인을 준다', async () => {
    renderScreen(SELECTED, {
      returnGoodsSequence: [RETURN_GOODS, 'error'],
    });
    await userEvent.click(
      await screen.findByRole('button', { name: /마우스패드/ })
    );
    const dialog = await screen.findByRole('dialog', {
      name: '반품 양품 적치',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: '적치' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(
      await screen.findByText(/반품 양품을 불러오지 못했어요/)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /파우치/ })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '다시 확인' })
    ).toBeInTheDocument();
  });
});

it('기다리는 주문이 있는 상품 줄에만 건수와 수량을 보인다', async () => {
  renderScreen(SELECTED, { waiting: [{ skuId: 's-2', orders: 1, qty: 3 }] });
  expect(
    await screen.findByRole('button', {
      name: /USB-C 케이블 1m.*기다리는 주문 1건 · 3개/,
    })
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: /무선마우스 블랙/ })
  ).not.toHaveTextContent('기다리는 주문');
});

describe('적치 보드', () => {
  const BIN: ReturnBinContents = {
    id: 'bin-1',
    barcode: 'RB-ME',
    warehouseId: 'w-1',
    items: [
      {
        skuId: 's-7',
        skuCode: 'TINT-01',
        skuName: '틴트 로즈',
        sourceLocationId: 'loc-b1',
        locationCode: 'B-01-02',
        qty: 3,
      },
    ],
  };

  it('입고 기본존·선반 복귀 대기를 보이고, 오늘 적치한 것은 없으면 감춘다', async () => {
    renderScreen(SELECTED, { returnBin: BIN });
    const inbound = await screen.findByRole('region', { name: '입고 기본존' });
    const returns = screen.getByRole('region', { name: '선반 복귀 대기' });
    expect(
      await within(inbound).findByRole('heading', { name: '입고 기본존 2' })
    ).toBeInTheDocument();
    expect(
      await within(returns).findByRole('heading', { name: '선반 복귀 대기 3' })
    ).toBeInTheDocument();
    expect(
      within(returns).getByRole('link', { name: '틴트 로즈 3개 선반 복귀' })
    ).toHaveTextContent('B-01-02');
    expect(screen.queryByRole('region', { name: '오늘 적치한 것' })).toBeNull();
    expect(
      within(inbound).getByRole('button', { name: /무선마우스 블랙/ })
    ).toBeInTheDocument();
  });

  it('입고 카드를 누르면 적치 3단계가 열리고, 마치면 오늘 적치한 것에 쌓인다', async () => {
    renderScreen(SELECTED, {
      locations: {
        DST01: [
          {
            id: 'loc-dst',
            code: 'DST01',
            displayName: 'DST01',
            isActive: true,
            isSystem: false,
          },
        ],
      },
    });
    const inbound = await screen.findByRole('region', { name: '입고 기본존' });
    await userEvent.click(
      await within(inbound).findByRole('button', { name: /무선마우스 블랙/ })
    );
    const dialog = await screen.findByRole('dialog', { name: '적치' });
    await userEvent.click(
      await within(dialog).findByRole('button', { name: '다음: 선반 찍기' })
    );
    await within(dialog).findByText('선반 바코드를 찍으세요');
    scanHid(dialog, 'DST01');
    await userEvent.click(
      await within(dialog).findByRole('button', { name: '여기에 올리기' })
    );
    await userEvent.click(
      await within(dialog).findByRole('button', {
        name: 'DST01에 20개 적치 완료',
      })
    );
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    const done = screen.getByRole('region', { name: '오늘 적치한 것' });
    const row = await within(done).findByRole('listitem', {
      name: '무선마우스 블랙',
    });
    expect(row).toHaveTextContent('20개');
    expect(row).toHaveTextContent('DST01');
  });

  it('복귀 대기가 없으면 없다고 말하고, 선반 복귀 작업 열기로 선반 복귀 화면에 간다', async () => {
    renderScreen(SELECTED);
    const returns = await screen.findByRole('region', {
      name: '선반 복귀 대기',
    });
    expect(
      await within(returns).findByText('복귀 대기 상품이 없습니다.')
    ).toBeInTheDocument();

    await userEvent.click(
      within(returns).getByRole('link', { name: '선반 복귀 작업 열기 →' })
    );
    expect(
      await screen.findByRole('heading', { name: '선반 복귀 화면' })
    ).toBeInTheDocument();
  });

  it('선반 복귀 대기를 못 불러오면 비었다고 말하지 않고 다시 불러올 수 있다', async () => {
    renderScreen(SELECTED, { returnBin: 'error' });
    const returns = await screen.findByRole('region', {
      name: '선반 복귀 대기',
    });
    expect(
      await within(returns).findByText(/선반 복귀 대기를 불러오지 못했어요/)
    ).toBeInTheDocument();
    expect(
      within(returns).queryByText('복귀 대기 상품이 없습니다.')
    ).not.toBeInTheDocument();
    expect(
      within(returns).getByRole('button', { name: '다시 불러오기' })
    ).toBeInTheDocument();
  });

  it('반품 양품은 선반 복귀 대기 칸에 섞지 않고 보드 아래 따로 센다', async () => {
    renderScreen(SELECTED, {
      returnGoods: {
        locationId: 'loc-return',
        locationCode: 'zone-return-default',
        warehouseId: 'w-1',
        items: [
          {
            skuId: 's-9',
            skuCode: 'PAD-01',
            skuName: '마우스패드',
            quantity: 2,
            usualLocationId: null,
            usualLocationCode: null,
          },
        ],
      },
    });
    const group = await screen.findByRole('region', { name: '반품 양품' });
    expect(
      within(group).getByRole('heading', {
        name: '반품 양품 — zone-return-default에서 선반으로 2',
      })
    ).toBeInTheDocument();
    const returns = screen.getByRole('region', { name: '선반 복귀 대기' });
    expect(returns).not.toContainElement(group);
    expect(
      await within(returns).findByRole('heading', { name: '선반 복귀 대기 0' })
    ).toBeInTheDocument();
    expect(
      within(returns).getByText('복귀 대기 상품이 없습니다.')
    ).toBeInTheDocument();
  });

  it('입고 카드에 상품 사진과 자주 놓는 위치를 보이고, 없으면 회색 자리와 현재 위치만 보인다', async () => {
    renderScreen(SELECTED, {
      queue: {
        ...QUEUE,
        items: [
          {
            ...QUEUE.items[0],
            imageFileIds: ['main-file', 'extra-file'],
            usualLocationCode: 'A-01-01',
          },
          { ...QUEUE.items[1], imageFileIds: [], usualLocationCode: null },
        ],
      },
    });
    const withFacts = await screen.findByRole('button', {
      name: /무선마우스 블랙/,
    });
    const without = screen.getByRole('button', { name: /USB-C 케이블 1m/ });

    expect(withFacts.querySelector('img')?.getAttribute('src')).toBe(
      'https://file.tenant-2.example/files/public/main-file'
    );
    expect(withFacts).toHaveTextContent('자주 놓는 위치 A-01-01');
    expect(without.querySelector('img')).toBeNull();
    expect(
      within(without).getByTestId('sku-thumbnail-empty')
    ).toBeInTheDocument();
    expect(without).not.toHaveTextContent('자주 놓는 위치');
    expect(without).toHaveTextContent('zone-inbound-default');
  });

  it('조회 권한만 있으면 잘못 입고 · 취소가 보이지 않는다', async () => {
    renderScreen(SELECTED, { permissions: { inboundShipmentOperate: false } });

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /무선마우스 블랙/ })
      ).toBeEnabled()
    );
    expect(screen.queryByRole('button', { name: /잘못 입고/ })).toBeNull();
  });

  it('로케이션 라벨 버튼은 로케이션 라벨 화면으로 간다', async () => {
    renderScreen(SELECTED);
    await userEvent.click(
      await screen.findByRole('link', { name: '로케이션 라벨' })
    );
    expect(
      await screen.findByRole('heading', { name: '로케이션 라벨 화면' })
    ).toBeInTheDocument();
  });
});
