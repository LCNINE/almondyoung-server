import { PutawayPage } from '../PutawayView';
import { StockLogPage } from '../StockLogPage';
import type { PrintRaw } from '../../core/hardware/print/labelPrinter';
import 'fake-indexeddb/auto';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import { SessionProvider } from '../../app/session-context';
import { WarehouseProvider } from '../../app/warehouse-context';
import type { Session } from '../../core/auth/session';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import {
  createMemoryPrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import type { ApiClient } from '../../core/data/httpClient';
import {
  OperationContext,
  type WorkCapabilities,
  type WorkPermissions,
} from '../../core/operations/OperationContext';
import { createOperationRunner } from '../../core/operations/operationRunner';
import type { OperationStore } from '../../core/operations/operationStore';
import {
  WorkBoundary,
  WorkNavigationBridge,
} from '../../core/operations/WorkBoundary';
import { ScanProvider } from '../../core/hardware/scan/ScanProvider';
import { StockListPage } from '../StockListPage';
import type { StockGroup, StockSku } from '../types';

const defaultSession: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

export interface Call {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

export type Reply = (call: Call) => unknown;

export const sku = (over: Partial<StockSku> = {}): StockSku => ({
  skuId: 'sku-1',
  skuName: '화이트',
  skuCode: 'C-1',
  warehouseId: 'w-1',
  warehouseName: '부천 물류창고',
  shelfPosition: 'C-03-11',
  usualShelfId: 'loc-d',
  usualShelfCode: 'D-04-12',
  canRememberUsual: false,
  currentQuantity: 3,
  onHandQuantity: 3,
  availableQuantity: 3,
  unshippedQuantity: 0,
  shortageQuantity: 0,
  safetyStock: 1,
  belowSafetyStock: false,
  variantIds: [],
  stockType: 'physical',
  barcodes: [],
  ...over,
});

export const group = (over: Partial<StockGroup> = {}): StockGroup => ({
  groupId: 'g-1',
  groupName: '프로 엣지 반영구 디자인 펜슬',
  groupCode: 'P-1',
  imageFileId: null,
  masterId: 'm-1',
  skus: [sku()],
  ...over,
});

export const page = (data: StockGroup[], total = data.length) => ({
  data,
  total,
  page: 1,
  limit: 20,
  summary: {
    unshippedProducts: 0,
    shortageQuantity: 0,
    shortageOptions: 0,
    belowSafetyOptions: 0,
    emptyOptions: 0,
    totalQuantity: 5,
    totalCostAmount: 3000,
  },
});

export function stationPrefs(): DevicePrefs {
  return createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'w-1', name: '부천 물류창고' }),
  });
}

export function renderStock(
  reply: Reply,
  opts: {
    at?: string;
    prefs?: DevicePrefs;
    print?: PrintRaw;
    session?: Session;
    queryClient?: QueryClient;
    /** 주면 실제 앱처럼 작업을 저장하며 보낸다 */
    store?: OperationStore;
    /** store 와 함께 줄 때의 권한 */
    permissions?: WorkPermissions;
    /** store 와 함께 줄 때 서버가 할 수 있는 일 */
    capabilities?: WorkCapabilities;
    beside?: ReactNode;
    /** 남은 작업을 알리는 전체 안내까지 띄운다. store 와 함께 준다 */
    boundary?: boolean;
    /** 주면 라우터 안에서 화면 대신 이것을 그린다. 겉 화면을 함께 띄울 때 쓴다 */
    shell?: ReactNode;
  } = {}
) {
  const calls: Call[] = [];
  const request = vi.fn(async (call: Call) => {
    calls.push(call);

    const answer = await reply(call);

    if (call.path === '/inventory/warehouses' && !Array.isArray(answer))
      return [{ id: 'w-1', name: '부천 물류창고', location: null }];

    return answer;
  });
  const client: ApiClient = {
    request: request as unknown as ApiClient['request'],
  };
  const prefs = opts.prefs ?? stationPrefs();
  const getScope = async () => 'worker';
  const runtime = opts.store
    ? {
        store: opts.store,
        getScope,
        getPermissions: async () => opts.permissions ?? {},
        getCapabilities: async () => opts.capabilities ?? {},
        runner: createOperationRunner({
          api: client,
          store: opts.store,
          getScope,
          wait: async () => {},
        }),
      }
    : null;
  const root = createRootRoute({
    component: () => (
      <>
        {opts.boundary && <WorkNavigationBridge station />}
        {opts.shell ?? <Outlet />}
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: () => <p>메뉴 화면</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/stock',
        component: () => <StockListPage prefs={prefs} print={opts.print} />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/stock/log',
        component: () => <StockLogPage />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/stock/putaway',
        component: () => <PutawayPage />,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [opts.at ?? '/stock'] }),
  });
  const queryClient =
    opts.queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

  const { unmount } = render(
    <SessionProvider session={opts.session ?? defaultSession}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={runtime?.runner ?? client}>
          <OperationContext.Provider value={runtime}>
            <WarehouseProvider prefs={prefs}>
              {opts.beside}
              <ScanProvider>
                {opts.boundary ? (
                  <WorkBoundary>
                    <RouterProvider router={router as never} />
                  </WorkBoundary>
                ) : (
                  <RouterProvider router={router as never} />
                )}
              </ScanProvider>
            </WarehouseProvider>
          </OperationContext.Provider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  return { calls, router, prefs, queryClient, unmount };
}

export const groupCalls = (calls: Call[]) =>
  calls.filter((c) => c.path.startsWith('/inventory/stocks/summary/by-group'));
