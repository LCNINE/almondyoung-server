import { describe, it, expect, vi } from 'vitest';
import {
  render,
  screen,
  act,
  waitFor,
  fireEvent,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createRouter,
  createMemoryHistory,
} from '@tanstack/react-router';
import { SessionProvider } from './session-context';
import { WarehouseProvider } from './warehouse-context';
import { createMemoryPrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import { routeTree } from './routeTree';
import type { Session } from '../core/auth/session';

vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'windows' }));

function makeStub() {
  let authed = false;
  const ls = new Set<() => void>();
  const session: Session = {
    bootstrap: async () => {},
    isAuthenticated: () => authed,
    getAccessToken: async () => 'tok',
    login: async () => {
      authed = true;
      ls.forEach((l) => l());
    },
    logout: async () => {
      authed = false;
      ls.forEach((l) => l());
    },
    subscribe: (fn: () => void) => {
      ls.add(fn);
      return () => {
        ls.delete(fn);
      };
    },
  } satisfies Session;
  return {
    session,
    setAuthed: (v: boolean) => {
      authed = v;
      ls.forEach((l) => l());
    },
  };
}

// 창고를 고른 작업대로 렌더한다 — 목록은 모두 비어 있다.
const client: ApiClient = {
  request: (async (opts: { path: string }) =>
    opts.path === '/inventory/warehouses' ||
    opts.path.startsWith('/outbound-batches') ||
    opts.path.startsWith('/outbound-refills')
      ? []
      : opts.path.startsWith('/admin/customer-return-receiving')
        ? { items: [], total: 0 }
        : opts.path.startsWith('/return-bins/mine')
          ? { id: 'bin-1', barcode: 'RB-1', items: [] }
          : { data: [], total: 0 }) as unknown as ApiClient['request'],
};

function renderAppRouter(
  initialEntries: string[],
  session: Session,
  prefs: DevicePrefs = createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'w1', name: '부천 물류창고' }),
  }),
  api: ApiClient = client
) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries }),
    context: { session },
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <ApiClientProvider client={api}>
          <WarehouseProvider prefs={prefs}>
            <ScanProvider>
              <RouterProvider router={router} />
            </ScanProvider>
          </WarehouseProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  return router;
}

const renderApp = (session: Session) => renderAppRouter(['/'], session);

describe('router guard integration (스테이션)', () => {
  it('로그인했는데 고른 창고가 없으면 작업 화면 대신 창고 고르기', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    renderAppRouter(['/'], session, createMemoryPrefs());

    expect(
      await screen.findByRole('heading', { name: /어느 창고에서\s*일하나요/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '작업' })).toBeNull();
  });

  it('창고를 고르면 어느 경로에서 왔든 출고 화면이다', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    const api: ApiClient = {
      request: (async (opts: { path: string }) =>
        opts.path === '/inventory/warehouses'
          ? [{ id: 'w1', name: '부천 물류창고', location: null }]
          : client.request(opts as never)) as unknown as ApiClient['request'],
    };
    const router = renderAppRouter(
      ['/inbound/quick'],
      session,
      createMemoryPrefs(),
      api
    );

    fireEvent.click(
      await screen.findByRole('button', { name: /부천 물류창고/ })
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/outbound')
    );
  });

  it('반품에서 창고를 고르면 반품 화면으로 이어진다', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    const api: ApiClient = {
      request: (async (opts: { path: string }) =>
        opts.path === '/inventory/warehouses'
          ? [{ id: 'w1', name: '부천 물류창고', location: null }]
          : opts.path.startsWith('/inventory/stocks/return-zone')
            ? { items: [] }
            : client.request(opts as never)) as unknown as ApiClient['request'],
    };
    const router = renderAppRouter(
      ['/returns'],
      session,
      createMemoryPrefs(),
      api
    );

    fireEvent.click(
      await screen.findByRole('button', { name: /부천 물류창고/ })
    );

    expect(
      await screen.findByRole('heading', { name: '반품 0건' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/returns');
  });

  it('sends an unauthenticated user to the login screen', async () => {
    const { session } = makeStub();
    renderApp(session);
    expect(
      await screen.findByRole('button', { name: '로그인' })
    ).toBeInTheDocument();
  });

  it('로그인 뒤 첫 화면은 번호 메뉴이고, 1 을 누르면 발송 화면이다', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    const router = renderApp(session);
    expect(
      await screen.findByRole('navigation', { name: '메뉴' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('navigation', { name: '작업' })).toBeNull();
    fireEvent.keyDown(window, { key: '1' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/ship'));
    expect(
      await screen.findByRole('textbox', { name: '바코드' })
    ).toBeInTheDocument();
    expect(screen.queryByText('Almond WMS')).toBeNull();
  });

  it('4 를 누르면 겉 화면 없이 반품 화면이고, 반품 적치 화면은 그대로 열린다', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    const router = renderApp(session);
    await screen.findByRole('navigation', { name: '메뉴' });
    fireEvent.keyDown(window, { key: '4' });

    expect(
      await screen.findByRole('heading', { name: '반품 0건' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/returns');
    expect(screen.queryByRole('navigation', { name: '작업' })).toBeNull();

    await act(() => router.navigate({ to: '/returns/putaway' }));

    expect(router.state.location.pathname).toBe('/returns/putaway');
    expect(
      await screen.findByRole('navigation', { name: '작업' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '반품 0건' })).toBeNull();
  });

  it('메뉴 화면에서 찍은 바코드의 숫자는 메뉴 번호로 받지 않는다', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    const router = renderApp(session);
    await screen.findByRole('navigation', { name: '메뉴' });
    act(() => {
      for (const key of [...'1234567', 'Enter'])
        window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(router.state.location.pathname).toBe('/');
  });

  it('redirects to login when the session logs out', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    renderApp(session);
    expect(
      await screen.findByRole('navigation', { name: '메뉴' })
    ).toBeInTheDocument();
    await act(async () => {
      setAuthed(false);
    });
    expect(
      await screen.findByRole('button', { name: '로그인' })
    ).toBeInTheDocument();
  });

  it('keeps diagnostics off the ordinary work shell', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    renderApp(session);
    expect(
      await screen.findByRole('navigation', { name: '메뉴' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /진단/ })
    ).not.toBeInTheDocument();
  });

  it('/picking 과 /packing 은 /outbound 로 보낸다', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    const router = renderAppRouter(['/picking'], session);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/outbound')
    );
  });

  it('F5 는 웹뷰 새로고침 대신 실사 탭이다', async () => {
    const { session, setAuthed } = makeStub();
    setAuthed(true);
    const router = renderAppRouter(['/outbound'], session);
    await screen.findByRole('navigation', { name: '작업' });
    expect(fireEvent.keyDown(window, { key: 'F5' })).toBe(false);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/stocktaking')
    );
  });
});

it('예전 스테이션 작업에 기능키·아래 띠·더 보기로 모두 닿는다(U3)', async () => {
  const { session, setAuthed } = makeStub();
  setAuthed(true);
  const router = renderAppRouter(['/outbound'], session);
  await screen.findByRole('navigation', { name: '작업' });
  const keys: Array<[string, string]> = [
    ['F6', '/inventory'],
    ['F3', '/inbound/quick'],
    ['F4', '/putaway'],
    ['F5', '/stocktaking'],
    ['F1', '/outbound'],
    ['F2', '/outbound/batches'],
    ['F7', '/customer-returns'],
  ];
  for (const [key, path] of keys) {
    fireEvent.keyDown(window, { key });
    await waitFor(() => expect(router.state.location.pathname).toBe(path));
  }
  const more = [
    ['선반 복귀', '/returns/putaway'],
    ['재고 이동', '/movement'],
    ['제조 완료 등록', '/inventory/manufacture'],
    ['로케이션', '/locations'],
    ['라벨 출력', '/putaway/location-labels'],
  ];
  for (const [title, path] of more) {
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    const panel = await screen.findByRole('dialog', { name: '더 보기' });
    fireEvent.click(
      within(panel).getByRole('link', { name: new RegExp(`^${title}`) })
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(path));
  }
  fireEvent.click(screen.getByRole('button', { name: /내 계정$/ }));
  fireEvent.click(
    within(
      await screen.findByRole('dialog', { name: '계정과 창고' })
    ).getByRole('link', { name: /^송장 프린터/ })
  );
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings'));
});

it('F3 은 간편입고로 열리고, 세그먼트로 입고내역·입고 첫 화면을 오간다', async () => {
  const { session, setAuthed } = makeStub();
  setAuthed(true);
  const router = renderAppRouter(['/outbound'], session);
  await screen.findByRole('navigation', { name: '작업' });
  fireEvent.keyDown(window, { key: 'F3' });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/inbound/quick')
  );
  const segment = () => screen.getByRole('navigation', { name: '입고 화면' });
  await waitFor(() =>
    expect(
      within(segment()).getByRole('link', { name: '간편입고' })
    ).toHaveAttribute('aria-current', 'page')
  );
  expect(screen.queryByRole('link', { name: '뒤로' })).toBeNull();
  expect(
    within(screen.getByRole('navigation', { name: '작업' })).getByRole('link', {
      name: /^입고/,
    })
  ).toHaveAttribute('aria-current', 'page');

  fireEvent.click(within(segment()).getByRole('link', { name: '입고내역' }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/inbound/history')
  );
  await waitFor(() =>
    expect(
      within(segment()).getByRole('link', { name: '입고내역' })
    ).toHaveAttribute('aria-current', 'page')
  );
  expect(screen.queryByRole('link', { name: '뒤로' })).toBeNull();

  fireEvent.click(within(segment()).getByRole('link', { name: '발주 입고' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/inbound'));
  expect(
    within(screen.getByRole('navigation', { name: '작업' })).getByRole('link', {
      name: /^입고/,
    })
  ).toHaveAttribute('aria-current', 'page');

  await waitFor(() =>
    expect(
      within(segment()).getByRole('link', { name: '발주 입고' })
    ).toHaveAttribute('aria-current', 'page')
  );
  fireEvent.click(within(segment()).getByRole('link', { name: '입고내역' }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/inbound/history')
  );
  fireEvent.click(within(segment()).getByRole('link', { name: '발주 입고' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/inbound'));
  fireEvent.click(within(segment()).getByRole('link', { name: '간편입고' }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/inbound/quick')
  );
});

it('스테이션 설정에서 명령 바코드 시트를 연다', async () => {
  const { session, setAuthed } = makeStub();
  setAuthed(true);
  const router = renderAppRouter(['/settings'], session);
  fireEvent.click(
    await screen.findByRole('link', { name: '명령 바코드 시트' })
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/station/command-sheet')
  );
  expect(
    await screen.findByRole('button', { name: '인쇄' })
  ).toBeInTheDocument();
});

it('스테이션의 F1 은 출고 검수, F2 는 배치 현황 화면이다', async () => {
  const { session, setAuthed } = makeStub();
  setAuthed(true);
  const prefs = createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'w-1', name: '부천 창고' }),
  });
  const stationClient: ApiClient = {
    request: (async (opts: { path: string }) =>
      opts.path.startsWith('/outbound-batches') ||
      opts.path.startsWith('/outbound-refills')
        ? []
        : { data: [], total: 0 }) as unknown as ApiClient['request'],
  };
  const router = renderAppRouter(['/outbound'], session, prefs, stationClient);
  expect(await screen.findByText('송장을 찍으세요')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'F2' });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/outbound/batches')
  );
  expect(
    await screen.findByText('진행 중인 배치가 없어요.')
  ).toBeInTheDocument();
});

it('스테이션의 F7 은 반품 메뉴 — 송장 대기에서 누르면 받을 반품 목록이다', async () => {
  const { session, setAuthed } = makeStub();
  setAuthed(true);
  const prefs = createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'w-1', name: '부천 창고' }),
  });
  const stationClient: ApiClient = {
    request: (async (opts: { path: string }) =>
      opts.path.startsWith('/admin/customer-return-receiving')
        ? { items: [], total: 0 }
        : opts.path.startsWith('/outbound-batches') ||
            opts.path.startsWith('/outbound-refills')
          ? []
          : { data: [], total: 0 }) as unknown as ApiClient['request'],
  };
  const router = renderAppRouter(['/outbound'], session, prefs, stationClient);
  expect(await screen.findByText('송장을 찍으세요')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'F7' });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/customer-returns')
  );
  expect(await screen.findByText('받을 반품이 없어요')).toBeInTheDocument();
  expect(
    within(screen.getByRole('navigation', { name: '작업' })).getByRole('link', {
      name: /^반품/,
    })
  ).toHaveAttribute('aria-current', 'page');
});

it('스테이션의 적치는 새 적치 화면, 이동 화면의 skuId 링크와 다른 적치 보기는 지금 적치 화면을 연다', async () => {
  const { session, setAuthed } = makeStub();
  setAuthed(true);
  const router = renderAppRouter(
    ['/putaway?skuId=11111111-2222-4333-8444-555555555555'],
    session
  );
  expect(
    await screen.findByRole('heading', { name: '적치·이동' })
  ).toBeInTheDocument();

  await router.navigate({ to: '/putaway', search: {} });
  await waitFor(() =>
    expect(screen.queryByRole('heading', { name: '적치·이동' })).toBeNull()
  );

  await router.navigate({ to: '/putaway', search: { all: 1 } });
  expect(
    await screen.findByRole('heading', { name: '적치·이동' })
  ).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /반품으로 돌아가기/ })).toBeNull();

  await router.navigate({
    to: '/putaway',
    search: { all: 1, from: 'returns' },
  });
  fireEvent.click(
    await screen.findByRole('link', { name: '← 반품으로 돌아가기' })
  );
  await waitFor(() => expect(router.state.location.pathname).toBe('/returns'));
});
