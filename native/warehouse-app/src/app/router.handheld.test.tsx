import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { SessionProvider } from './session-context';
import { WarehouseProvider } from './warehouse-context';
import { createMemoryPrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import type { ApiClient } from '../core/data/httpClient';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import { createAppRouter } from './router';
import type { Session } from '../core/auth/session';

vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'android' }));

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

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

const PICKED = () =>
  createMemoryPrefs({
    'almondwms.warehouse': JSON.stringify({ id: 'w1', name: '부천 물류창고' }),
  });

function renderHandheld(prefs: DevicePrefs = PICKED()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <ApiClientProvider client={client}>
          <WarehouseProvider prefs={prefs}>
            <ScanProvider>
              <RouterProvider router={createAppRouter(session)} />
            </ScanProvider>
          </WarehouseProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
}

describe('핸디(모바일) 작업 화면', () => {
  it('창고를 안 골랐으면 창고 고르기부터', async () => {
    renderHandheld(createMemoryPrefs());

    expect(
      await screen.findByRole('heading', { name: /어느 창고에서\s*일하나요/ })
    ).toBeInTheDocument();
  });

  it('첫 화면은 출고 검수이고, 아래 다섯 탭과 위 한 줄이 있고 기능키 바는 없다', async () => {
    renderHandheld();

    const nav = await screen.findByRole('navigation', { name: '작업' });
    expect(within(nav).getByRole('link', { name: /출고/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(screen.getByText('부천 물류창고')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '더 보기' })).toBeInTheDocument();
    expect(screen.queryByRole('toolbar', { name: '기능키' })).toBeNull();
  });

  it('탭을 누르면 작업대와 같은 화면이 열린다', async () => {
    const user = userEvent.setup();
    renderHandheld();

    const nav = await screen.findByRole('navigation', { name: '작업' });
    await user.click(within(nav).getByRole('link', { name: /반품/ }));

    expect(within(nav).getByRole('link', { name: /반품/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await user.click(within(nav).getByRole('link', { name: /찾기/ }));
    expect(within(nav).getByRole('link', { name: /찾기/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });
});
