import 'fake-indexeddb/auto';
import { useState, useSyncExternalStore } from 'react';
import { useAdjustStock } from '../../domains/inventory/useAdjustStock';
import { errorMessage } from '../data/errorMessage';
import { useWorkRuntime } from './OperationContext';
import { unsentCount } from '../../station/status/statusBarItems';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Session } from '../auth/session';
import { SessionProvider } from '../../app/session-context';
import { ApiClientProvider, useApiClient } from '../data/ApiClientProvider';
import { apiBaseUrl } from '../../app/config';
import { createOperationStore } from './operationStore';
import { WorkArea, WorkNavigationBridge } from './WorkBoundary';
import { useUnsavedWork } from './useUnsavedWork';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';

const DEFAULT_OPERATION_DB = 'almondwms-work-v2';
const openDatabases = new Set<IDBDatabase>();

type FetchArgs = [input: RequestInfo | URL, init?: RequestInit];
type FetchHandler = (...args: FetchArgs) => Promise<Response>;
let fetchHandler: FetchHandler;
const fetchMock = vi.fn((...args: FetchArgs) => fetchHandler(...args));

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: (...args: FetchArgs) => fetchMock(...args),
}));

let authed = false;
let activeToken = 'worker-token';
const listeners = new Set<() => void>();
const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => authed,
  getAccessToken: async () => {
    if (!authed) throw new Error('not logged in');
    return activeToken;
  },
  login: async () => {
    authed = true;
    listeners.forEach((fn) => fn());
  },
  logout: async () => {
    authed = false;
    listeners.forEach((fn) => fn());
  },
  subscribe: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

function trackOpenedDatabases() {
  const open = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
    const request = version === undefined ? open(name) : open(name, version);
    request.addEventListener('success', () =>
      openDatabases.add(request.result)
    );
    return request;
  });
}

async function deleteDefaultOperationDb() {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DEFAULT_OPERATION_DB);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('operation DB remained open'));
  });
}

beforeEach(async () => {
  authed = false;
  activeToken = 'worker-token';
  listeners.clear();
  fetchMock.mockClear();
  fetchHandler = async (...args) => {
    const token =
      new Headers(args[1]?.headers)
        .get('Authorization')
        ?.replace('Bearer ', '') ?? '';
    return Response.json({
      actorId:
        token === 'token-a'
          ? 'worker-a'
          : token === 'token-b'
            ? 'worker-b'
            : 'worker',
      operationContractVersion: 2,
      capabilities: { inboundWorkflowConsistency: true },
    });
  };
  await deleteDefaultOperationDb();
  trackOpenedDatabases();
});

afterEach(async () => {
  cleanup();
  openDatabases.forEach((database) => database.close());
  openDatabases.clear();
  vi.restoreAllMocks();
  await deleteDefaultOperationDb();
});

function renderBoundary(children: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <SessionProvider session={session}>
        <ApiClientProvider>{children}</ApiClientProvider>
      </SessionProvider>
    </QueryClientProvider>
  );
}

it('unlocks work after an initially signed-out session logs in successfully', async () => {
  renderBoundary(
    <WorkArea kind="inbound">
      <button>입고 실행</button>
    </WorkArea>
  );

  await act(async () => {});
  await act(async () => {
    await session.login();
  });

  await waitFor(() =>
    expect(screen.getByText('입고 실행').closest('[inert]')).toBeNull()
  );
  expect(
    screen.queryByText(
      '작업 저장소나 서버 연결을 확인하지 못했어요. 연결을 확인해 주세요.'
    )
  ).toBeNull();
});

it('tells a signed-in account without warehouse permission to switch accounts instead of checking the connection', async () => {
  authed = true;
  fetchHandler = async () =>
    Response.json({ code: 'FORBIDDEN' }, { status: 403 });
  const signOut = vi.fn(async () => {});
  session.signOut = signOut;
  renderBoundary(
    <WorkArea kind="outbound">
      <button>출고 실행</button>
    </WorkArea>
  );

  expect(
    await screen.findByText(
      '이 계정은 물류앱을 쓸 권한이 없어요. 관리자에게 요청하거나 다른 계정으로 로그인해 주세요.'
    )
  ).toBeInTheDocument();
  expect(
    screen.queryByText(
      '작업 저장소나 서버 연결을 확인하지 못했어요. 연결을 확인해 주세요.'
    )
  ).toBeNull();
  expect(screen.queryByRole('button', { name: '다시 연결' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '다른 계정으로 로그인' }));

  expect(signOut).toHaveBeenCalledOnce();
  delete session.signOut;
});

it('recovers from a transient IndexedDB open failure after scope succeeds', async () => {
  authed = true;
  vi.mocked(indexedDB.open).mockImplementationOnce(() => {
    throw new Error('indexeddb unavailable');
  });
  renderBoundary(
    <WorkArea kind="inbound">
      <button>입고 실행</button>
    </WorkArea>
  );

  expect(
    await screen.findByText(
      '작업 저장소나 서버 연결을 확인하지 못했어요. 연결을 확인해 주세요.'
    )
  ).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.getByText('입고 실행').closest('[inert]')).not.toBeNull();

  await userEvent.click(screen.getByRole('button', { name: '다시 연결' }));

  await waitFor(() =>
    expect(screen.getByText('입고 실행').closest('[inert]')).toBeNull()
  );
  expect(
    screen.queryByText(
      '작업 저장소나 서버 연결을 확인하지 못했어요. 연결을 확인해 주세요.'
    )
  ).toBeNull();
});

it('다시 연결을 눌러도 안 되면 아직 안 된다고 말한다', async () => {
  authed = true;
  vi.mocked(indexedDB.open)
    .mockImplementationOnce(() => {
      throw new Error('indexeddb unavailable');
    })
    .mockImplementationOnce(() => {
      throw new Error('indexeddb unavailable');
    });
  renderBoundary(
    <WorkArea kind="inbound">
      <button>입고 실행</button>
    </WorkArea>
  );

  const again = await screen.findByRole('button', { name: '다시 연결' });
  expect(screen.queryByText(/아직 연결이 안 돼요/)).toBeNull();
  await userEvent.click(again);

  expect(await screen.findByText(/아직 연결이 안 돼요/)).toBeInTheDocument();
});

it('rechecks readiness on reconnect after a transient IndexedDB failure', async () => {
  authed = true;
  vi.mocked(indexedDB.open).mockImplementationOnce(() => {
    throw new Error('indexeddb unavailable');
  });
  renderBoundary(
    <WorkArea kind="inbound">
      <button>입고 실행</button>
    </WorkArea>
  );
  expect(
    await screen.findByText(
      '작업 저장소나 서버 연결을 확인하지 못했어요. 연결을 확인해 주세요.'
    )
  ).toBeInTheDocument();

  act(() => window.dispatchEvent(new Event('online')));

  await waitFor(() =>
    expect(screen.getByText('입고 실행').closest('[inert]')).toBeNull()
  );
});

function UnsavedPage() {
  useUnsavedWork(true);
  return <p>입력 중인 화면</p>;
}

function renderWithRouter(start: string, station: boolean) {
  const root = createRootRoute({
    component: () => (
      <>
        <WorkNavigationBridge station={station} />
        <Outlet />
      </>
    ),
  });
  const page = (path: string, text: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => <p>{text}</p>,
    });
  const router = createRouter({
    routeTree: root.addChildren([
      page('/outbound', '출고 검수 화면'),
      page('/inbound/quick', '간편입고 화면'),
      createRoute({
        getParentRoute: () => root,
        path: '/movement',
        component: UnsavedPage,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  renderBoundary(<RouterProvider router={router} />);
}

async function rememberUncertainInbound() {
  const store = createOperationStore();
  await store.begin({
    id: 'inbound-denied',
    scope: JSON.stringify([apiBaseUrl, 'worker']),
    resource: '/inbound/simple:warehouse-1',
    method: 'POST',
    path: '/inbound/simple',
    bodyJson: JSON.stringify({
      warehouseId: 'warehouse-1',
      items: [{ skuId: 'sku-1', quantity: 3 }],
      idempotencyKey: 'inbound-denied',
    }),
    createdAt: Date.now(),
    summary: '데모 상품 11 ×3',
  });
  await store.finish('inbound-denied', 'uncertain');
  // 서버는 이 입고를 받지 못한다 — 결과를 모른 채 남는다
  const readiness = fetchHandler;
  fetchHandler = async (...args) => {
    if (String(args[0]).endsWith('/inbound/simple'))
      throw new TypeError('connection lost');
    return readiness(...args);
  };
}

it('다른 화면에서 막혀도 남은 작업의 이름을 말하고 그 작업 화면으로 한 번에 간다', async () => {
  await rememberUncertainInbound();
  renderWithRouter('/outbound', true);
  await act(async () => {
    await session.login();
  });

  expect(
    await screen.findByText(
      '입고 1건(데모 상품 11 ×3)의 처리 여부를 확인하고 있어요. 이 입고를 다시 등록하지 마세요.'
    )
  ).toBeInTheDocument();
  await userEvent.click(
    screen.getByRole('button', { name: 'F3 입고 화면으로 가기' })
  );
  expect(await screen.findByText('간편입고 화면')).toBeInTheDocument();
  // 이미 그 화면이면 가는 단추는 없고 확인 단추는 남는다
  expect(screen.queryByRole('button', { name: /화면으로 가기/ })).toBeNull();
  expect(
    screen.getByRole('button', { name: '처리 내역 확인' })
  ).toBeInTheDocument();
});

it('지금 화면이 저장 안 한 입력으로 이동을 막으면 그 이유를 안내에 쓴다', async () => {
  await rememberUncertainInbound();
  renderWithRouter('/movement', true);
  await act(async () => {
    await session.login();
  });

  await userEvent.click(
    await screen.findByRole('button', { name: 'F3 입고 화면으로 가기' })
  );
  expect(
    await screen.findByText(
      '옮기지 못했어요. 이 화면에 저장하지 않은 입력이 있었어요 — 입력을 마치거나 지운 뒤 다시 눌러 주세요.'
    )
  ).toBeInTheDocument();
  expect(screen.getByText('입력 중인 화면')).toBeInTheDocument();
});

it('핸드헬드에서는 기능키 없이 화면 이름으로 간다', async () => {
  await rememberUncertainInbound();
  renderWithRouter('/outbound', false);
  await act(async () => {
    await session.login();
  });
  expect(
    await screen.findByRole('button', { name: '입고 화면으로 가기' })
  ).toBeInTheDocument();
});

it('preserves an uncertain outbound operation when login restores saved work', async () => {
  const scope = JSON.stringify([apiBaseUrl, 'worker']);
  const store = createOperationStore();
  await store.begin({
    id: 'uncertain-outbound',
    scope,
    resource: '/shipments/shipment-1',
    method: 'POST',
    path: '/shipments/shipment-1/location-outbound-scans',
    bodyJson: JSON.stringify({
      warehouseId: 'warehouse-1',
      sourceLocationId: 'location-1',
      barcode: '8801',
      quantity: 1,
    }),
    createdAt: Date.now(),
  });
  await store.finish('uncertain-outbound', 'uncertain');
  renderBoundary(
    <>
      <WorkArea kind="outbound" shipmentId="shipment-1">
        <button>출고 실행</button>
      </WorkArea>
      <WorkArea kind="outbound">
        <button>다른 상자 찾기</button>
      </WorkArea>
    </>
  );

  await act(async () => {
    await session.login();
  });

  // 박스에 묶인 결과 모름 — 그 박스만 막고, 기기 전체 안내 대신 «확인할 일» 로 보인다
  expect(
    await screen.findByRole('button', { name: '확인할 일 1' })
  ).toBeInTheDocument();
  expect(screen.queryByText(/처리 여부를 확인하고 있어요/)).toBeNull();
  expect(screen.getByText('출고 실행').closest('[inert]')).not.toBeNull();
  expect(screen.getByText('다른 상자 찾기').closest('[inert]')).toBeNull();
  expect(await store.get('uncertain-outbound')).toMatchObject({
    status: 'uncertain',
    attempts: 0,
  });
});

it('확인할 일에서 상자별로 다시 확인하고, 결과를 보인 뒤 목록과 저장된 스캔에서 뺀다', async () => {
  const scope = JSON.stringify([apiBaseUrl, 'worker']);
  const store = createOperationStore();
  for (const [id, shipment] of [
    ['scan-a', 'shipment-a'],
    ['scan-b', 'shipment-b'],
  ]) {
    await store.begin({
      id,
      scope,
      resource: `/shipments/${shipment}`,
      method: 'POST',
      path: `/shipments/${shipment}/simple-outbound-scans`,
      bodyJson: JSON.stringify({ barcode: '8801', quantity: 2 }),
      createdAt: Date.now(),
    });
    await store.finish(id, 'uncertain');
  }
  await store.draft(`${scope}:scan:outbound:shipment-a`, () => [
    { id: 'scan-a', data: { barcode: '8801', quantity: 2 } },
    { id: 'later', data: { barcode: '8802', quantity: 1 } },
  ]);
  await store.draft(`${scope}:box-check-labels`, () => ({
    'shipment-a': { trackingNo: '421033881907' },
  }));
  const defaultHandler = fetchHandler;
  const sent: string[] = [];
  fetchHandler = async (...args) => {
    const url = String(args[0]);
    if (url.endsWith('/simple-outbound-scans')) {
      sent.push(url);
      return Response.json({
        shipmentId: 'shipment-a',
        status: 'in_progress',
        workItemStatus: 'picking',
        lines: [],
      });
    }
    return defaultHandler(...args);
  };
  authed = true;
  renderBoundary(<p>화면</p>);

  await userEvent.click(
    await screen.findByRole('button', { name: '확인할 일 2' })
  );
  const dialog = await screen.findByRole('dialog', { name: '확인할 일' });
  expect(dialog).toHaveTextContent('421033881907');
  expect(dialog).toHaveTextContent('송장을 모르는 상자');
  expect(dialog).toHaveTextContent('상품 바코드 8801 ×2');

  await userEvent.click(
    screen.getAllByRole('button', { name: '다시 확인' })[0]
  );

  expect(
    await screen.findByText('반영됐어요. 이 상품은 다시 찍지 마세요.')
  ).toBeInTheDocument();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('/shipments/shipment-a/');
  expect(await store.get('scan-a')).toMatchObject({ status: 'confirmed' });
  expect((await store.get('scan-b'))?.status).toBe('uncertain');
  // 박스를 다시 열 때 이미 반영된 스캔은 재생하지 않고, 뒤에 줄 선 것만 남는다
  expect(
    await store.draft<Array<{ id: string }>>(
      `${scope}:scan:outbound:shipment-a`
    )
  ).toEqual([{ id: 'later', data: { barcode: '8802', quantity: 1 } }]);
  expect(
    screen.getByRole('button', { name: '확인할 일 1' })
  ).toBeInTheDocument();
});

it('keeps account B scan allowance after a late account A scope result', async () => {
  let resolveAccountA!: (response: Response) => void;
  const accountA = new Promise<Response>((resolve) => {
    resolveAccountA = resolve;
  });
  const accountBScope = JSON.stringify([apiBaseUrl, 'worker-b']);
  const store = createOperationStore();
  await store.begin({
    id: 'account-b-scan',
    scope: accountBScope,
    resource: '/shipments/shipment-b',
    method: 'POST',
    path: '/shipments/shipment-b/location-outbound-scans',
    bodyJson: JSON.stringify({
      warehouseId: 'warehouse-b',
      sourceLocationId: 'location-b',
      barcode: '8801',
      quantity: 1,
    }),
    createdAt: Date.now(),
  });
  fetchHandler = async (...args) => {
    const authorization = new Headers(args[1]?.headers).get('Authorization');
    if (authorization === 'Bearer token-a') return accountA;
    return Response.json({
      actorId: 'worker-b',
      operationContractVersion: 2,
      capabilities: { inboundWorkflowConsistency: true },
    });
  };
  activeToken = 'token-a';
  renderBoundary(
    <WorkArea
      kind="outbound"
      scanAllowance={{
        path: '/shipments/shipment-b/location-outbound-scans',
        operationId: 'account-b-scan',
        warehouseId: 'warehouse-b',
        sourceLocationId: 'location-b',
      }}
    >
      <button>계정 B 스캔</button>
    </WorkArea>
  );

  await act(async () => {
    await session.login();
  });
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).endsWith('/inventory/work-context')
      )
    ).toBe(true)
  );
  await act(async () => {
    await session.logout();
    activeToken = 'token-b';
    await session.login();
  });
  await waitFor(() =>
    expect(screen.getByText('계정 B 스캔').closest('[inert]')).toBeNull()
  );

  await act(async () => {
    resolveAccountA(
      Response.json({
        actorId: 'worker-a',
        operationContractVersion: 2,
        capabilities: { inboundWorkflowConsistency: true },
      })
    );
    await accountA;
  });

  expect(screen.getByText('계정 B 스캔').closest('[inert]')).toBeNull();
  expect(await store.get('account-b-scan')).toMatchObject({
    scope: accountBScope,
    status: 'queued',
  });
  expect(
    screen.queryByText(
      '작업 저장소나 서버 연결을 확인하지 못했어요. 연결을 확인해 주세요.'
    )
  ).toBeNull();
});

function ScanRequest() {
  const api = useApiClient();
  return (
    <WorkArea
      kind="outbound"
      scanAllowance={{
        path: '/shipments/shipment-1/location-outbound-scans',
        operationId: 'scan-1',
        warehouseId: 'warehouse-1',
        sourceLocationId: 'location-1',
      }}
    >
      <button
        onClick={() => {
          void api.request({
            method: 'POST',
            path: '/shipments/shipment-1/location-outbound-scans',
            idempotencyKey: 'scan-1',
            body: {
              warehouseId: 'warehouse-1',
              sourceLocationId: 'location-1',
              barcode: '8801',
              quantity: 1,
            },
          });
        }}
      >
        연속 스캔
      </button>
    </WorkArea>
  );
}

it('allows matching scans while sending and blocks them after the result becomes uncertain', async () => {
  let resolveScan!: (response: Response) => void;
  const scanResponse = new Promise<Response>((resolve) => {
    resolveScan = resolve;
  });
  const defaultHandler = fetchHandler;
  fetchHandler = async (...args) =>
    String(args[0]).endsWith('/shipments/shipment-1/location-outbound-scans')
      ? scanResponse
      : defaultHandler(...args);
  authed = true;
  renderBoundary(<ScanRequest />);
  await waitFor(() =>
    expect(screen.getByText('연속 스캔').closest('[inert]')).toBeNull()
  );

  await userEvent.click(screen.getByRole('button', { name: '연속 스캔' }));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).endsWith(
          '/shipments/shipment-1/location-outbound-scans'
        )
      )
    ).toBe(true)
  );
  expect(screen.getByText('연속 스캔').closest('[inert]')).toBeNull();

  resolveScan(Response.json({ error: 'Unauthorized' }, { status: 401 }));

  await waitFor(() =>
    expect(screen.getByText('연속 스캔').closest('[inert]')).not.toBeNull()
  );
  expect(await createOperationStore().get('scan-1')).toMatchObject({
    status: 'uncertain',
    attempts: 1,
  });

  await userEvent.click(
    await screen.findByRole('button', { name: '다시 로그인' })
  );
  expect(authed).toBe(false);
});

function SimpleScanRequest() {
  const api = useApiClient();
  return (
    <WorkArea
      kind="outbound"
      scanAllowance={{
        path: '/shipments/shipment-1/simple-outbound-scans',
        operationId: 'simple-1',
      }}
    >
      <button
        onClick={() => {
          void api.request({
            method: 'POST',
            path: '/shipments/shipment-1/simple-outbound-scans',
            idempotencyKey: 'simple-1',
            body: { barcode: '8801', quantity: 1 },
          });
        }}
      >
        단순 스캔
      </button>
    </WorkArea>
  );
}

it('단순출고 스캔도 첫 전송 중엔 막지 않고, 결과가 불확실해지면 막는다', async () => {
  let resolveScan!: (response: Response) => void;
  const scanResponse = new Promise<Response>((resolve) => {
    resolveScan = resolve;
  });
  const defaultHandler = fetchHandler;
  fetchHandler = async (...args) =>
    String(args[0]).endsWith('/shipments/shipment-1/simple-outbound-scans')
      ? scanResponse
      : defaultHandler(...args);
  authed = true;
  renderBoundary(<SimpleScanRequest />);
  await waitFor(() =>
    expect(screen.getByText('단순 스캔').closest('[inert]')).toBeNull()
  );

  await userEvent.click(screen.getByRole('button', { name: '단순 스캔' }));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).endsWith('/shipments/shipment-1/simple-outbound-scans')
      )
    ).toBe(true)
  );
  expect(screen.getByText('단순 스캔').closest('[inert]')).toBeNull();

  resolveScan(Response.json({ error: 'Unauthorized' }, { status: 401 }));

  await waitFor(() =>
    expect(screen.getByText('단순 스캔').closest('[inert]')).not.toBeNull()
  );
  expect(await createOperationStore().get('simple-1')).toMatchObject({
    status: 'uncertain',
    attempts: 1,
  });
});

function AdjustmentThenInbound() {
  const runtime = useWorkRuntime()!;
  const adjust = useAdjustStock();
  const api = useApiClient();
  const operations = useSyncExternalStore(
    runtime.runner.subscribe,
    runtime.runner.getSnapshot
  );
  const [received, setReceived] = useState(false);

  return (
    <>
      <span>미전송 {unsentCount(operations, Date.now())}</span>
      <WorkArea kind="adjust">
        <button
          onClick={() =>
            adjust.mutate({
              skuId: 's',
              warehouseId: 'w',
              locationId: 'l',
              delta: 1,
              reason: '발견',
              idempotencyKey: 'adjust-denied',
            })
          }
        >
          재고 조정 실행
        </button>
      </WorkArea>
      {adjust.isError && (
        <p role="alert">{errorMessage(adjust.error, 'adjust')}</p>
      )}
      <WorkArea kind="inbound">
        <button
          onClick={async () => {
            if ((await runtime.store.pending(await runtime.getScope())).length)
              return;

            await api.request({
              method: 'POST',
              path: '/inbound/simple',
              body: { warehouseId: 'w' },
              idempotencyKey: 'next-inbound',
            });
            setReceived(true);
          }}
        >
          입고 실행
        </button>
      </WorkArea>
      {received && <p>입고했어요.</p>}
    </>
  );
}

it('403 adjustment leaves no unsent notice or login prompt and permits the next inbound', async () => {
  const defaultHandler = fetchHandler;
  fetchHandler = async (...args) => {
    const url = String(args[0]);

    if (url.endsWith('/inventory/stocks/adjust'))
      return Response.json({}, { status: 403 });
    if (url.endsWith('/inbound/simple'))
      return Response.json({
        id: 'receipt',
        lines: [{ id: 'line', skuId: 's', quantity: 1 }],
      });

    return defaultHandler(...args);
  };
  authed = true;
  renderBoundary(<AdjustmentThenInbound />);
  await waitFor(() =>
    expect(screen.getByText('재고 조정 실행').closest('[inert]')).toBeNull()
  );
  await userEvent.click(screen.getByText('재고 조정 실행'));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '재고 조정 권한이 없어요. 관리자에게 요청해 주세요.'
  );
  await waitFor(() => expect(screen.getByText('미전송 0')).toBeInTheDocument());
  expect(
    screen.queryByRole('button', { name: '다시 로그인' })
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: '처리 내역 확인' })
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByText('입고 실행'));
  expect(await screen.findByText('입고했어요.')).toBeInTheDocument();
});
