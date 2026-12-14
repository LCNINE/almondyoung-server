import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from '@tanstack/react-query';
import {
  createRouter,
  createRootRoute,
  createRoute,
  createMemoryHistory,
  RouterProvider,
  Outlet,
  Link,
} from '@tanstack/react-router';
import { SessionProvider } from '../../app/session-context';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import {
  ApiError,
  NetworkError,
  type ApiClient,
} from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import {
  ScanProvider,
  useScanBus,
} from '../../core/hardware/scan/ScanProvider';
import { InventoryLookupScreen } from './InventoryLookupScreen';

// 스캔 진입 테스트들은 "이동이 몇 번 일어났는가"를 정확히 세야 한다(단순히
// "일어났다"가 아니라). useNavigate 는 기본적으로 실제 구현에 위임하되, 콜마다
// navigateSpy 에 기록한다 — AdjustStockScreen.test.tsx 와 같은 패턴.
const { navigateOverride, navigateSpy } = vi.hoisted(() => ({
  navigateOverride: { current: null as null | ((...args: never[]) => unknown) },
  navigateSpy: vi.fn(),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: (opts?: Parameters<typeof actual.useNavigate>[0]) => {
      const real = actual.useNavigate(opts);
      return (navOpts: never) => {
        navigateSpy(navOpts);
        return (navigateOverride.current ?? real)(navOpts);
      };
    },
  };
});

afterEach(() => {
  onlineManager.setOnline(true);
  navigateOverride.current = null;
  navigateSpy.mockClear();
});

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

function renderWith(
  client: ApiClient,
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  const rootRoute = createRootRoute({ component: Outlet });
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => <InventoryLookupScreen />,
  });
  const detail = createRoute({
    getParentRoute: () => rootRoute,
    path: '/inventory/$sku',
    component: () => <div>상세화면</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, detail]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const wrap = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <ApiClientProvider client={client}>
          <ScanProvider>{children}</ScanProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  return render(<RouterProvider router={router as never} />, { wrapper: wrap });
}

describe('InventoryLookupScreen', () => {
  it('searches and shows results with stock in a table', async () => {
    const client: ApiClient = {
      // vi.fn 반환 타입은 ApiClient.request의 제네릭 <T>를 만족 못 하므로 캐스트(httpClient.test.ts의 `doFetch as never`와 같은 패턴).
      request: vi.fn(async (opts: { path: string }) =>
        opts.path.startsWith('/inventory/skus?barcode=')
          ? []
          : {
              items: [
                {
                  id: '1',
                  code: 'SKU-8891',
                  name: '코튼 티',
                  optionKey: '흰색 / M',
                  currentStock: 5,
                  safetyStock: 10,
                },
              ],
              total: 1,
            }
      ) as ApiClient['request'],
    };
    const user = userEvent.setup();
    renderWith(client);
    // TanStack Router 의 초기 매치는 비동기다 — render() 직후 동기 getBy 는
    // 아직 라우트가 마운트되기 전이라 실패할 수 있어 findBy 로 기다린다.
    await user.type(await screen.findByPlaceholderText(/검색/), '코튼');
    await user.click(screen.getByRole('button', { name: '검색' }));

    expect(await screen.findByText('코튼 티')).toBeInTheDocument();
    expect(screen.getByText('SKU-8891')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('부족')).toBeInTheDocument(); // 5 <= safetyStock 10
  });

  it('shows the empty message when there are no results', async () => {
    const client: ApiClient = {
      request: vi.fn(async (opts: { path: string }) =>
        opts.path.startsWith('/inventory/skus?barcode=')
          ? []
          : { items: [], total: 0 }
      ) as ApiClient['request'],
    };
    const user = userEvent.setup();
    renderWith(client);
    await user.type(await screen.findByPlaceholderText(/검색/), '없는상품');
    await user.click(screen.getByRole('button', { name: '검색' }));

    expect(
      await screen.findByText('일치하는 상품이 없어요.')
    ).toBeInTheDocument();
  });

  it('검색칸에 친 바코드가 한 건이면 상세로 이동한다', async () => {
    const request = vi.fn(async (opts: { path: string }) =>
      opts.path === '/inventory/skus?barcode=8801234567890'
        ? [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
          ]
        : { items: [], total: 0 }
    );
    const user = userEvent.setup();
    renderWith({ request: request as ApiClient['request'] });
    await user.type(
      await screen.findByPlaceholderText(/검색/),
      '8801234567890{Enter}'
    );

    expect(await screen.findByText('상세화면')).toBeInTheDocument();
    expect(
      request.mock.calls.some(([o]) =>
        o.path.startsWith('/inventory/skus/search/advanced')
      )
    ).toBe(false);
  });

  it('검색칸에 친 바코드가 여러 건이면 고르게 한다', async () => {
    const client: ApiClient = {
      request: vi.fn(async (opts: { path: string }) =>
        opts.path.startsWith('/inventory/skus?barcode=')
          ? [
              {
                id: 'a',
                code: 'A-1',
                name: '상품A',
                currentStock: 1,
                safetyStock: 0,
              },
              {
                id: 'b',
                code: 'B-1',
                name: '상품B',
                currentStock: 1,
                safetyStock: 0,
              },
            ]
          : { items: [], total: 0 }
      ) as ApiClient['request'],
    };
    const user = userEvent.setup();
    renderWith(client);
    await user.type(
      await screen.findByPlaceholderText(/검색/),
      '8801234567890{Enter}'
    );

    expect(await screen.findByText('스캔한 바코드의 상품')).toBeInTheDocument();
    expect(screen.getByText('상품B')).toBeInTheDocument();
  });

  it('앞 바코드 조회가 늦게 와도 마지막 검색만 반영한다', async () => {
    const pending = new Map<string, (hits: unknown) => void>();
    const request = vi.fn((opts: { path: string }) => {
      const m = /barcode=(.+)$/.exec(opts.path);
      if (m) return new Promise((resolve) => pending.set(m[1], resolve));
      return Promise.resolve({
        items: [
          {
            id: 'n',
            code: 'N-1',
            name: '이름검색결과',
            currentStock: 1,
            safetyStock: 0,
          },
        ],
        total: 1,
      });
    });
    const user = userEvent.setup();
    renderWith({ request: request as unknown as ApiClient['request'] });
    const input = await screen.findByPlaceholderText(/검색/);
    await user.type(input, '1111{Enter}');
    await user.clear(input);
    await user.type(input, '2222{Enter}');
    await waitFor(() => expect(pending.has('2222')).toBe(true));

    pending.get('2222')!([]);
    expect(await screen.findByText('이름검색결과')).toBeInTheDocument();
    pending.get('1111')!([
      { id: 'sku-a', code: 'A', name: 'A', currentStock: 1, safetyStock: 0 },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('상세화면')).toBeNull();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('조회 중에 검색칸을 비우고 검색하면 늦게 온 조회 결과를 버린다', async () => {
    let resolveLookup: (hits: unknown) => void = () => {};
    const request = vi.fn((opts: { path: string }) =>
      opts.path.startsWith('/inventory/skus?barcode=')
        ? new Promise((resolve) => (resolveLookup = resolve))
        : Promise.resolve({ items: [], total: 0 })
    );
    const user = userEvent.setup();
    renderWith({ request: request as unknown as ApiClient['request'] });
    const input = await screen.findByPlaceholderText(/검색/);
    await user.type(input, '1111{Enter}');
    await user.clear(input);
    await user.click(screen.getByRole('button', { name: '검색' }));

    resolveLookup([
      { id: 'sku-a', code: 'A', name: 'A', currentStock: 1, safetyStock: 0 },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('shows a friendly message on error', async () => {
    const client: ApiClient = {
      request: vi.fn(async () => {
        throw new Error('GET /inventory/skus/search/advanced → 500');
      }) as ApiClient['request'],
    };
    const user = userEvent.setup();
    renderWith(client);
    await user.type(await screen.findByPlaceholderText(/검색/), '코튼');
    await user.click(screen.getByRole('button', { name: '검색' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/서버/);
    expect(screen.queryByText('일치하는 상품이 없어요.')).toBeNull();
  });

  it('검색칸 바코드 조회가 실패하면 이름 검색으로 넘기지 않고 알린다 — 다시 확인하면 이어 간다', async () => {
    let down = true;
    const request = vi.fn(async (opts: { path: string }) => {
      if (opts.path.startsWith('/inventory/skus?barcode=')) {
        if (down) throw new ApiError(`GET ${opts.path} → 503`, 503);
        return [
          {
            id: 'sku-1',
            code: 'CT-001',
            name: '코튼셔츠',
            currentStock: 1,
            safetyStock: 0,
          },
        ];
      }
      return { items: [], total: 0 };
    });
    const user = userEvent.setup();
    renderWith({ request: request as ApiClient['request'] });
    await user.type(
      await screen.findByPlaceholderText(/검색/),
      '8801234567890'
    );
    await user.click(screen.getByRole('button', { name: '검색' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('검색하지 못했어요: 8801234567890');
    expect(alert).toHaveTextContent(/서버/);
    expect(
      request.mock.calls.some(([o]) =>
        o.path.startsWith('/inventory/skus/search/advanced')
      )
    ).toBe(false);
    expect(screen.queryByText('일치하는 상품이 없어요.')).toBeNull();

    down = false;
    await user.click(within(alert).getByRole('button', { name: '다시 확인' }));
    expect(await screen.findByText('상세화면')).toBeInTheDocument();
  });

  it('이미 읽은 검색 결과는 갱신이 실패해도 남기고 실패를 알린다', async () => {
    let down = false;
    const request = vi.fn(async (opts: { path: string }) => {
      if (opts.path.startsWith('/inventory/skus?barcode=')) return [];
      if (down) throw new ApiError(`GET ${opts.path} → 503`, 503);
      return {
        items: [
          {
            id: '1',
            code: 'SKU-8891',
            name: '코튼 티',
            optionKey: null,
            currentStock: 5,
            safetyStock: 1,
          },
        ],
        total: 1,
      };
    });
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    renderWith({ request: request as ApiClient['request'] }, qc);
    await user.type(await screen.findByPlaceholderText(/검색/), '코튼');
    await user.click(screen.getByRole('button', { name: '검색' }));
    await screen.findByText('코튼 티');

    down = true;
    await qc.refetchQueries({ queryKey: ['sku-search'] });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '마지막으로 불러온'
    );
    expect(screen.getByText('코튼 티')).toBeInTheDocument();
  });

  it('다음 페이지를 못 불러오면 다시 확인하는 동안에도 앞 페이지 행을 그 페이지처럼 보이지 않는다', async () => {
    let hold: Promise<void> | null = null;
    const request = vi.fn(async (opts: { path: string }) => {
      if (opts.path.startsWith('/inventory/skus?barcode=')) return [];
      if (opts.path.includes('offset=20')) {
        if (hold) await hold;
        throw new ApiError(`GET ${opts.path} → 503`, 503);
      }
      return {
        items: [
          {
            id: '1',
            code: 'SKU-8891',
            name: '코튼 티',
            optionKey: null,
            currentStock: 5,
            safetyStock: 1,
          },
        ],
        total: 40,
      };
    });
    const user = userEvent.setup();
    renderWith({ request: request as ApiClient['request'] });
    await user.type(await screen.findByPlaceholderText(/검색/), '코튼');
    await user.click(screen.getByRole('button', { name: '검색' }));
    await screen.findByText('코튼 티');

    await user.click(screen.getByRole('button', { name: '다음' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('검색 결과를 불러오지 못했어요.');
    expect(screen.queryByText('코튼 티')).toBeNull();

    let release!: () => void;
    hold = new Promise<void>((resolve) => (release = resolve));
    await user.click(within(alert).getByRole('button', { name: '다시 확인' }));
    expect(
      await screen.findByRole('button', { name: '확인하는 중…' })
    ).toBeDisabled();
    expect(screen.queryByText('코튼 티')).toBeNull();
    expect(screen.getByRole('alert')).not.toHaveTextContent(
      '마지막으로 불러온'
    );
    release();
  });
});

describe('InventoryLookupScreen — 스캔 진입', () => {
  const HIT_BARCODE = '8801234567890';
  const OTHER_BARCODE = '9990000000000';

  function Emitter({
    code = HIT_BARCODE,
    label = '스캔발사',
  }: {
    code?: string;
    label?: string;
  }) {
    const bus = useScanBus();
    return (
      <button onClick={() => bus.emit({ code, source: 'hid', at: Date.now() })}>
        {label}
      </button>
    );
  }

  function renderWithScan(client: ApiClient, qc?: QueryClient) {
    const queryClient =
      qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rootRoute = createRootRoute({ component: Outlet });
    const index = createRoute({
      getParentRoute: () => rootRoute,
      path: '/',
      component: () => (
        <>
          <InventoryLookupScreen />
          <Emitter />
          <Emitter code={OTHER_BARCODE} label="스캔발사(다른코드)" />
        </>
      ),
    });
    const detail = createRoute({
      getParentRoute: () => rootRoute,
      path: '/inventory/$sku',
      component: () => (
        <div>
          상세화면
          <Link to="/">목록으로</Link>
        </div>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([index, detail]),
      history: createMemoryHistory({ initialEntries: ['/'] }),
    });
    const wrap = ({ children }: { children: ReactNode }) => (
      <SessionProvider session={session}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={client}>
            <ScanProvider>{children}</ScanProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    return render(<RouterProvider router={router as never} />, {
      wrapper: wrap,
    });
  }

  it('스캔 결과가 1건이면 상세로 이동한다', async () => {
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) {
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );

    expect(await screen.findByText('상세화면')).toBeInTheDocument();
  });

  it('스캔 결과가 0건이면 미등록 바코드로 안내한다', async () => {
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) return [];
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );

    expect(await screen.findByRole('status')).toHaveTextContent(
      '등록되지 않은 바코드예요'
    );
  });

  it('조회가 서버 오류로 실패하면 미등록 바코드로 안내하지 않는다 — 다시 확인하면 이어 간다', async () => {
    let down = true;
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) {
          if (down) throw new ApiError(`GET ${opts.path} → 503`, 503);
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      `바코드를 확인하지 못했어요: ${HIT_BARCODE}`
    );
    expect(screen.queryByText(/등록되지 않은 바코드/)).toBeNull();

    down = false;
    await userEvent.click(
      within(alert).getByRole('button', { name: '다시 확인' })
    );
    expect(await screen.findByText('상세화면')).toBeInTheDocument();
  });

  it('연결이 끊긴 채 스캔하면 기다리지 않고 바로 알린다 — 연결된 뒤 다시 확인하면 이어 간다', async () => {
    onlineManager.setOnline(false);
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (!onlineManager.isOnline())
          throw new NetworkError(new TypeError('Failed to fetch'));
        if (opts.path.startsWith('/inventory/skus?barcode='))
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
          ];
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      `바코드를 확인하지 못했어요: ${HIT_BARCODE}. 서버에 연결하지 못했어요. 네트워크를 확인해 주세요.`
    );

    onlineManager.setOnline(true);
    await userEvent.click(
      within(alert).getByRole('button', { name: '다시 확인' })
    );
    expect(await screen.findByText('상세화면')).toBeInTheDocument();
  });

  it('스캔 결과가 여러 건이면 목록으로 보여준다', async () => {
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) {
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
            {
              id: 'sku-2',
              code: 'CT-002',
              name: '코튼셔츠 L',
              currentStock: 2,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );

    expect(await screen.findByText('코튼셔츠 L')).toBeInTheDocument();
  });

  // --- 리뷰 후 보강된 5개 결정적 테스트 ---

  it('[1] 등록되지 않은 바코드를 두 번 연속 스캔하면 두 번 다 안내를 보여준다', async () => {
    // 프로덕션 queryClient.ts 와 동일한 staleTime(10_000)으로 재현한다. 캐시
    // 기반(useQuery + dataUpdatedAt 가드) 설계였을 때는 첫 스캔 이후 10초 안에는
    // 재조회 자체가 일어나지 않아 두 번째 스캔의 안내가 영영 뜨지 않았다
    // (Critical). 지금 구현은 스캔마다 독립적으로 요청하므로 staleTime 과 무관하다.
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
    });
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) return [];
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client, qc);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '등록되지 않은 바코드예요'
    );

    await userEvent.click(screen.getByRole('button', { name: '스캔발사' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      '등록되지 않은 바코드예요'
    );
  });

  it('[2] 한 건 일치하는 바코드를 스캔하면 정확히 한 번만 이동한다', async () => {
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) {
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );

    expect(await screen.findByText('상세화면')).toBeInTheDocument();
    expect(navigateSpy).toHaveBeenCalledTimes(1);
  });

  it('[3] 상세로 이동했다가 목록으로 돌아와 같은 바코드를 다시 스캔해도 정상 동작한다', async () => {
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) {
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );
    expect(await screen.findByText('상세화면')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: '목록으로' }));
    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );

    expect(await screen.findByText('상세화면')).toBeInTheDocument();
    expect(navigateSpy).toHaveBeenCalledTimes(2);
  });

  it('[4] 0건 스캔 후 다른 바코드를 스캔하면 래치 없이 정상 이동한다', async () => {
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === `/inventory/skus?barcode=${HIT_BARCODE}`) return [];
        if (opts.path === `/inventory/skus?barcode=${OTHER_BARCODE}`) {
          return [
            {
              id: 'sku-9',
              code: 'CT-009',
              name: '기타상품',
              currentStock: 3,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '등록되지 않은 바코드예요'
    );

    await userEvent.click(
      screen.getByRole('button', { name: '스캔발사(다른코드)' })
    );
    expect(await screen.findByText('상세화면')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('[5] 다건 목록에서 항목을 클릭하면 그 상품 상세로 이동한다', async () => {
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) {
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
            {
              id: 'sku-2',
              code: 'CT-002',
              name: '코튼셔츠 L',
              currentStock: 2,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );
    expect(await screen.findByText('코튼셔츠 L')).toBeInTheDocument();

    await userEvent.click(screen.getByText('코튼셔츠 L'));

    expect(await screen.findByText('상세화면')).toBeInTheDocument();
    expect(navigateSpy).toHaveBeenCalledTimes(1);
  });

  // --- 추가 회귀 테스트: "Important" 발견에 대한 직접 증거 ---
  // 실제 라우트 전환은 navigateOverride 로 no-op 처리해 화면을 마운트된 채로
  // 유지한다(전환 타이밍에 기대지 않기 위함) — 같은 마운트에서 동일한 한 건
  // 일치 바코드를 두 번 스캔하면, 두 스캔 모두 독립적으로 처리되어 두 번
  // 이동해야 한다. dataUpdatedAt 가드 버전은 staleTime:10_000 에서 두 번째
  // 스캔의 응답을 "이미 처리했다"고 잘못 판단해 조용히 무시했다(1회만 이동).
  it('[회귀] 같은 마운트에서 동일 바코드를 다시 스캔해도 응답이 유실되지 않는다', async () => {
    navigateOverride.current = ((opts: never) =>
      Promise.resolve(opts)) as never;
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
    });
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path.startsWith('/inventory/skus?barcode=')) {
          return [
            {
              id: 'sku-1',
              code: 'CT-001',
              name: '코튼셔츠',
              currentStock: 1,
              safetyStock: 0,
            },
          ];
        }
        return { items: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    renderWithScan(client, qc);

    await userEvent.click(
      await screen.findByRole('button', { name: '스캔발사' })
    );
    await userEvent.click(screen.getByRole('button', { name: '스캔발사' }));

    expect(navigateSpy).toHaveBeenCalledTimes(2);
  });
});
