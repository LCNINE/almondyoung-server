import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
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
import { SessionProvider } from '../../app/session-context';
import { WarehouseProvider } from '../../app/warehouse-context';
import type { Session } from '../../core/auth/session';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import type { ApiClient } from '../../core/data/httpClient';
import { AttentionPanel } from './AttentionPanel';
import { BarPanel } from './BarPanel';
import { MorePanel } from './MorePanel';
import { SettingsPanel } from './SettingsPanel';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: vi.fn(async () => {}),
  subscribe: () => () => {},
} satisfies Session;

function renderPanel(node: ReactNode, api?: Partial<ApiClient>) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const here = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => <>{node}</>,
  });
  const any = createRoute({
    getParentRoute: () => root,
    path: '$',
    component: () => <p>다른 화면</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([here, any]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const client: ApiClient = {
    request: vi.fn().mockImplementation(async () => []),
    ...api,
  };
  const user = userEvent.setup();
  render(
    <SessionProvider session={session}>
      <WarehouseProvider>
        <QueryClientProvider client={new QueryClient()}>
          <ApiClientProvider client={client}>
            <RouterProvider router={router} />
          </ApiClientProvider>
        </QueryClientProvider>
      </WarehouseProvider>
    </SessionProvider>
  );

  return { user, router };
}

describe('AttentionPanel', () => {
  it('급한 순서로 줄과 버튼, 누르면 그 상자로 가고 창을 닫는다', async () => {
    const onGo = vi.fn();
    const { user, router } = renderPanel(
      <AttentionPanel
        items={[
          { kind: 'cancel', shipmentId: 's-1', trackingNo: '910026121591' },
          { kind: 'short', shipmentId: 's-2', trackingNo: '910026121594' },
          { kind: 'refill', count: 2 },
        ]}
        onGo={onGo}
      />
    );
    const rows = await screen.findAllByRole('listitem');

    expect(rows[0]).toHaveTextContent('취소된 상자에서 상품 빼기');
    expect(rows[0]).toHaveTextContent('송장 910026121591');
    expect(rows[1]).toHaveTextContent('결품 상자에서 상품 빼기');
    expect(rows[2]).toHaveTextContent('모자란 상품 채우기 2건');
    expect(
      within(rows[2]).getByRole('link', { name: '채우러 가기' })
    ).toHaveAttribute('href', '/outbound');

    await user.click(
      within(rows[2]).getByRole('link', { name: '채우러 가기' })
    );

    expect(router.state.location.pathname).toBe('/outbound');
    expect(onGo).toHaveBeenCalled();
  });

  it('빼러 가기는 송장을 다시 읽어 그 상자의 빼기 화면을 송장 정보와 함께 연다', async () => {
    const box = { shipmentId: 's-1', trackingNo: '910026121591', removals: [] };
    const request = vi.fn().mockImplementation(async () => box);
    const { user, router } = renderPanel(
      <AttentionPanel
        items={[
          { kind: 'cancel', shipmentId: 's-1', trackingNo: '910026121591' },
        ]}
        onGo={vi.fn()}
      />,
      { request }
    );

    await user.click(await screen.findByRole('button', { name: '빼러 가기' }));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/outbound/withdraw/s-1')
    );
    expect(request.mock.calls[0][0].path).toContain(
      '/shipments/by-waybill?trackingNo=910026121591'
    );
    expect(router.state.location.state.shipment).toEqual(box);
  });

  it('확인하지 못하면 그렇게 말한다', async () => {
    renderPanel(<AttentionPanel items={null} onGo={vi.fn()} />);

    expect(
      await screen.findByText('급한 일을 확인하지 못했어요')
    ).toBeInTheDocument();
  });

  it('없으면 없다고 말한다', async () => {
    renderPanel(<AttentionPanel items={[]} onGo={vi.fn()} />);

    expect(await screen.findByText('먼저 볼 일이 없어요')).toBeInTheDocument();
  });
});

describe('MorePanel', () => {
  it('가끔 하는 일로 간다', async () => {
    renderPanel(<MorePanel onGo={vi.fn()} />);
    const links = await screen.findAllByRole('link');

    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/stocktaking',
      '/returns/putaway',
      '/inventory/manufacture',
      '/putaway/location-labels',
      '/outbound/batches',
      '/inbound/history',
      '/locations',
      '/movement',
    ]);
  });
});

describe('SettingsPanel', () => {
  it('창고 바꾸기는 창고 고르기를 연다', async () => {
    const { user } = renderPanel(<SettingsPanel onGo={vi.fn()} />);

    await user.click(
      await screen.findByRole('button', { name: '창고 바꾸기' })
    );

    expect(
      screen.getByRole('dialog', { name: '작업 창고 선택' })
    ).toBeInTheDocument();
  });

  it('프린터가 없으면 그 상태를 한 줄로 보이고 기기 설정으로 갈 수 있다', async () => {
    renderPanel(<SettingsPanel onGo={vi.fn()} />);

    expect(await screen.findByText('프린터 미설정')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: '프린터와 기기 설정' })
    ).toHaveAttribute('href', '/settings');
  });

  it('로그아웃을 누르면 로그아웃한다', async () => {
    const { user } = renderPanel(<SettingsPanel onGo={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: '로그아웃' }));

    expect(session.logout).toHaveBeenCalled();
  });
});

describe('BarPanel', () => {
  it('Esc 와 닫기 버튼으로 닫는다', async () => {
    const onClose = vi.fn();
    const { user } = renderPanel(
      <BarPanel label="더 보기" bottom={76} onClose={onClose}>
        <p>내용</p>
      </BarPanel>
    );

    await screen.findByRole('dialog', { name: '더 보기' });
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '더 보기 닫기' }));

    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('확인창이 열려 있으면 Esc 로 닫지 않는다', async () => {
    const onClose = vi.fn();
    const { user } = renderPanel(
      <>
        <div aria-modal="true" role="alertdialog" aria-label="확인" />
        <BarPanel label="더 보기" bottom={76} onClose={onClose}>
          <p>내용</p>
        </BarPanel>
      </>
    );

    await screen.findByRole('dialog', { name: '더 보기' });
    await user.keyboard('{Escape}');

    expect(onClose).not.toHaveBeenCalled();
  });
});
