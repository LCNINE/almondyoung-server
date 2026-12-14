import { describe, it, expect, vi } from 'vitest';
import { HOME_RESPONSES } from '../station/home/__fixtures__/homeResponses';
import {
  render,
  screen,
  act,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { SessionProvider } from './session-context';
import { WarehouseProvider } from './warehouse-context';
import { createMemoryPrefs } from '../core/data/devicePrefs';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import { createAppRouter } from './router';
import type { Session } from '../core/auth/session';

vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'android' }));

function stub(): Session {
  return {
    bootstrap: async () => {},
    isAuthenticated: () => true,
    getAccessToken: async () => 'tok',
    login: async () => {},
    logout: async () => {},
    subscribe: () => () => {},
  } satisfies Session;
}

describe('handheld hub navigation', () => {
  it('shows handheld tiles and drills into a placeholder workflow', async () => {
    const session = stub();
    const user = userEvent.setup();
    // 실사 화면(SessionListScreen)이 useApiClient()/useQuery()를 부르므로
    // (창고 미설정이면 WarehousePicker 가 useWarehouses()도 부른다) 두 프로바이더가 필요하다.
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        return { data: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider prefs={createMemoryPrefs()}>
              <ScanProvider>
                <RouterProvider router={createAppRouter(session)} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );

    expect(
      await screen.findByRole('link', { name: /실사/ })
    ).toBeInTheDocument();
    await act(async () => {
      await user.click(screen.getByRole('link', { name: /실사/ }));
    });
    expect(
      await screen.findByRole('heading', { name: '실사' })
    ).toBeInTheDocument();
    // SessionListScreen 은 ScreenHeader 를 쓴다 — "← 홈" 텍스트 링크가 아니라
    // aria-label="뒤로" 아이콘 링크로 허브(/)에 돌아간다.
    await act(async () => {
      await user.click(screen.getByRole('link', { name: '뒤로' }));
    });
    expect(
      await screen.findByRole('link', { name: /재고조회/ })
    ).toBeInTheDocument();
  });

  it('허브의 적치 타일이 적치 대기 큐 화면으로 간다', async () => {
    const session = stub();
    const user = userEvent.setup();
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        return { data: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider prefs={createMemoryPrefs()}>
              <ScanProvider>
                <RouterProvider router={createAppRouter(session)} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );

    const tile = await screen.findByRole('link', { name: '적치' });
    await act(async () => {
      await user.click(tile);
    });
    // 이 테스트는 창고 미설정 상태로 렌더한다 — 큐 화면은 실제 화면이지만
    // 창고 선택을 먼저 요구하는 카드를 보여준다(플레이스홀더가 아니다).
    expect(
      await screen.findByRole('heading', { name: '적치·이동' })
    ).toBeInTheDocument();
    expect(screen.getByText('창고를 먼저 선택해 주세요.')).toBeInTheDocument();
  });

  it('허브의 선반 복귀 타일이 선반 복귀 화면으로 간다', async () => {
    const session = stub();
    const user = userEvent.setup();
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        return { data: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider prefs={createMemoryPrefs()}>
              <ScanProvider>
                <RouterProvider router={createAppRouter(session)} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );

    const tile = await screen.findByRole('link', { name: '선반 복귀' });
    await act(async () => {
      await user.click(tile);
    });
    // 이 테스트는 창고 미설정 상태로 렌더한다 — 큐 화면은 실제 화면이지만
    // 창고 선택을 먼저 요구하는 카드를 보여준다(플레이스홀더가 아니다).
    expect(
      await screen.findByRole('heading', { name: '선반 복귀' })
    ).toBeInTheDocument();
    expect(screen.getByText('등록된 창고가 없어요.')).toBeInTheDocument();
  });

  it('입고 타일이 예정 목록으로 간다 (플레이스홀더가 아니다)', async () => {
    const session = stub();
    const user = userEvent.setup();
    const missing: string[] = [];
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        if (opts.path.startsWith('/inventory/expected-arrivals')) {
          return {
            warehouseId: 'w-1',
            totalDocuments: 0,
            totalOutstandingQuantity: 0,
            arrivals: [],
          };
        }
        const hit = HOME_RESPONSES.find(([re]) => re.test(opts.path));
        if (hit) return hit[1];
        missing.push(opts.path);
        throw new Error(`stub 없음: ${opts.path}`);
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider
              prefs={createMemoryPrefs({
                'almondwms.warehouse': JSON.stringify({
                  id: 'w-1',
                  name: '한국창고',
                }),
              })}
            >
              <ScanProvider>
                <RouterProvider router={createAppRouter(session)} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );

    expect(
      await screen.findByRole('region', { name: '출고 현황' })
    ).toBeInTheDocument();
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(missing).toEqual([]);
    const tile = await screen.findByRole('link', { name: /입고\/검수/ });
    await act(async () => {
      await user.click(tile);
    });
    // 플레이스홀더의 "Phase 2에서 구현됩니다" 대신 실제 화면이 떠야 한다
    expect(
      await screen.findByRole('link', { name: '간편입고' })
    ).toBeInTheDocument();
  });

  it('핸드헬드에서 /inbound/boxes 는 스테이션 안내만 한다', async () => {
    const session = stub();
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        return { data: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createAppRouter(session);
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider prefs={createMemoryPrefs()}>
              <ScanProvider>
                <RouterProvider router={router} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    await screen.findByRole('link', { name: /실사/ });
    await act(async () => {
      await router.navigate({ to: '/inbound/boxes' });
    });
    expect(
      await screen.findByText('스테이션에서 하는 작업이에요')
    ).toBeInTheDocument();
  });

  it('핸드헬드는 셸이 없고 기능키를 가로채지 않는다 — 홈 타일·제목 줄 그대로', async () => {
    const session = stub();
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        return { data: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider prefs={createMemoryPrefs()}>
              <ScanProvider>
                <RouterProvider router={createAppRouter(session)} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    expect(
      await screen.findByRole('link', { name: /재고조회/ })
    ).toBeInTheDocument();
    expect(screen.getByText('Almond WMS')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '탭' })).toBeNull();
    expect(fireEvent.keyDown(window, { key: 'F5' })).toBe(true);
  });

  it('출고작업 타일은 지금 출고작업 화면 그대로다 — 스테이션 출고 검수가 아니다', async () => {
    const session = stub();
    const user = userEvent.setup();
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        return { data: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider prefs={createMemoryPrefs()}>
              <ScanProvider>
                <RouterProvider router={createAppRouter(session)} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    await act(async () => {
      await user.click(await screen.findByRole('link', { name: /출고작업/ }));
    });
    expect(
      await screen.findByRole('heading', { name: '출고작업' })
    ).toBeInTheDocument();
    expect(screen.queryByText('송장을 찍어 주세요')).toBeNull();
  });
  it('핸드헬드에 반품 경로로 들어오면 스테이션 작업이라고만 알린다', async () => {
    const session = stub();
    const client: ApiClient = {
      request: (async (opts: { path: string }) => {
        if (opts.path === '/inventory/warehouses') return [];
        return { data: [], total: 0 };
      }) as unknown as ApiClient['request'],
    };
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createAppRouter(session);
    render(
      <SessionProvider session={session}>
        <QueryClientProvider client={qc}>
          <ApiClientProvider client={client}>
            <WarehouseProvider prefs={createMemoryPrefs()}>
              <ScanProvider>
                <RouterProvider router={router} />
              </ScanProvider>
            </WarehouseProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </SessionProvider>
    );
    await screen.findByRole('link', { name: /재고조회/ });
    await act(async () => {
      await router.navigate({ to: '/customer-returns' });
    });
    expect(
      await screen.findByRole('heading', { name: '반품' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('스테이션에서 하는 작업이에요')
    ).toBeInTheDocument();
  });
});
