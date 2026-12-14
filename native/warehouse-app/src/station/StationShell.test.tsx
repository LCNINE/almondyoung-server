import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../app/session-context';
import { WarehouseProvider } from '../app/warehouse-context';
import type { Session } from '../core/auth/session';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import { createMemoryPrefs } from '../core/data/devicePrefs';
import type { ApiClient } from '../core/data/httpClient';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import { useStationActions } from './ActionRegistry';
import type { StationAction } from './actions';
import type { Beep, ToneSink } from './feedback/soundPlayer';
import { useBatchProgress } from './status/batchProgress';
import { StationShell } from './StationShell';

vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'windows' }));

const qtyRun = vi.fn();
const PROBE_ACTIONS: StationAction[] = [
  {
    id: 'probe-qty',
    key: 'F7',
    label: '수량',
    enabled: true,
    run: () => qtyRun(),
  },
  {
    id: 'probe-all',
    key: 'F8',
    label: '이 상품 전량',
    enabled: false,
    run: () => {},
  },
];

function Probe() {
  useStationActions(PROBE_ACTIONS);
  useBatchProgress({ code: 'B-1002', done: 13, total: 40 });
  return <input aria-label="운송장번호" />;
}

function scan(code: string) {
  act(() => {
    for (const key of [...code, 'Enter'])
      window.dispatchEvent(new KeyboardEvent('keydown', { key }));
  });
}

// 셸이 상단 알림용으로 시작 전 배치 목록을 읽는다 — 없음
const emptyApi: ApiClient = { request: async <T,>() => [] as T };

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  identity: async () => ({ id: 'u-1', name: '김작업', loginId: 'worker01' }),
  subscribe: () => () => {},
};

function renderShell(initial = '/outbound', api: ApiClient = emptyApi) {
  const beeps: Beep[] = [];
  const sink: ToneSink = { now: () => 0, beep: (b) => void beeps.push(b) };
  const root = createRootRoute({
    component: () => <StationShell sink={sink} />,
  });
  const page = (path: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => <p>{`page ${path}`}</p>,
    });
  const tree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: '/outbound',
      component: Probe,
    }),
    page('/outbound/batches'),
    page('/inbound/quick'),
    page('/putaway'),
    page('/returns/putaway'),
    page('/movement'),
    page('/stocktaking'),
    page('/inventory'),
    page('/settings'),
  ]);
  const router = createRouter({
    routeTree: tree,
    history: createMemoryHistory({ initialEntries: [initial] }),
  });
  const queryClient = new QueryClient();
  render(
    <SessionProvider session={session}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={api}>
          <ScanProvider>
            <WarehouseProvider
              prefs={createMemoryPrefs({
                'almondwms.warehouse': JSON.stringify({
                  id: 'w-1',
                  name: '부천 창고',
                }),
              })}
            >
              {/* 테스트 전용 라우터라 앱의 Register 타입과 다르다 */}
              <RouterProvider router={router as never} />
            </WarehouseProvider>
          </ScanProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  return { router, beeps, queryClient };
}

const flash = () =>
  document.querySelector('[data-flash]')?.getAttribute('data-flash') ?? null;

describe('StationShell', () => {
  beforeEach(() => qtyRun.mockReset());

  it('메뉴 여섯 개를 그리고 지금 메뉴를 표시한다', async () => {
    renderShell();
    const menu = await screen.findByRole('navigation', { name: '메뉴' });
    expect(
      within(menu)
        .getAllByRole('link')
        .map((l) => l.textContent)
    ).toEqual(['홈', '출고', '입고', '반품', '재고', '로케이션']);
    expect(within(menu).getByRole('link', { name: '출고' })).toHaveAttribute(
      'data-active',
      'true'
    );
    expect(within(menu).getByRole('link', { name: '재고' })).toHaveAttribute(
      'data-active',
      'false'
    );
  });

  it('시작 전 배치 조회가 배열이 아닌 응답을 받아도 셸은 그대로 그린다', async () => {
    const { queryClient } = renderShell('/outbound', {
      request: async <T,>() => ({}) as T,
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(['outbound-batches', 'w-1', 'created'])
          ?.status
      ).toBe('success')
    );
    // 응답을 받아 다시 그린 뒤에도 탭이 남아 있다
    await act(async () => {});
    expect(
      screen.getByRole('navigation', { name: '메뉴' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /시작 전 배치/ })).toBeNull();
  });

  it('입력칸에 포커스가 있어도 F3 이 입고 탭의 간편입고로 간다', async () => {
    const { router } = renderShell();
    const input = await screen.findByLabelText('운송장번호');
    input.focus();
    expect(fireEvent.keyDown(input, { key: 'F3' })).toBe(false);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbound/quick')
    );
  });

  it('화면 액션: 켜진 것만 기능키 바에(탭 키는 다시 그리지 않는다), F7 은 실행, 꺼진 F8 은 오류', async () => {
    const { beeps } = renderShell();
    const bar = await screen.findByRole('toolbar', { name: '기능키' });
    expect(
      await within(bar).findByRole('button', { name: /수량/ })
    ).toBeInTheDocument();
    expect(
      within(bar).queryByRole('button', { name: /이 상품 전량/ })
    ).toBeNull();
    expect(within(bar).queryByRole('button', { name: /출고 검수/ })).toBeNull();
    fireEvent.keyDown(window, { key: 'F7' });
    expect(qtyRun).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'F8' });
    expect(flash()).toBe('error');
    expect(beeps.some((b) => b.wave === 'square')).toBe(true);
  });

  it('오류 테두리는 탭을 옮기면 사라진다', async () => {
    const { router } = renderShell();
    await screen.findByRole('button', { name: /수량/ });
    fireEvent.keyDown(window, { key: 'F8' });
    expect(flash()).toBe('error');
    fireEvent.keyDown(window, { key: 'F3' });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbound/quick')
    );
    await waitFor(() => expect(flash()).toBeNull());
  });

  it('기능키 바 버튼을 마우스로 눌러도 같은 액션이 돈다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: /수량/ }));
    expect(qtyRun).toHaveBeenCalledTimes(1);
  });

  it('명령 바코드: %90%07 은 F7 과 같고(명령음), 모르는 명령은 오류, 다음 스캔에서 테두리가 사라진다', async () => {
    const { beeps } = renderShell();
    await screen.findByRole('button', { name: /수량/ });
    scan('%90%07');
    expect(qtyRun).toHaveBeenCalledTimes(1);
    expect(beeps.at(-1)?.frequency).toBe(2637);
    scan('%99%99');
    expect(flash()).toBe('error');
    scan('8801234567890');
    expect(flash()).toBeNull();
  });

  it('확인창이 열려 있으면 명령 바코드도 키처럼 막힌다 — 화면 액션은 안 돌고 오류음', async () => {
    renderShell();
    await screen.findByRole('button', { name: /수량/ });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    try {
      scan('%90%07');
      expect(qtyRun).not.toHaveBeenCalled();
      expect(flash()).toBe('error');
    } finally {
      dialog.remove();
    }
  });

  it('명령 바코드 %90%03 은 입고 탭으로 — 출고 화면의 송장 조회로 새지 않는다', async () => {
    const { router } = renderShell();
    await screen.findByLabelText('운송장번호');
    scan('%90%03');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbound/quick')
    );
  });

  it('재고 메뉴는 하위 탭으로 재고 조회·재고 이동·실사를 오가고, 기능키는 예전 곳으로 간다', async () => {
    const { router } = renderShell('/movement');
    const sub = await screen.findByRole('navigation', { name: '하위 탭' });
    expect(
      within(sub).getByRole('link', { name: '재고 이동' })
    ).toHaveAttribute('data-active', 'true');
    fireEvent.click(within(sub).getByRole('link', { name: '실사' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/stocktaking')
    );
    const menu = () => screen.getByRole('navigation', { name: '메뉴' });
    expect(within(menu()).getByRole('link', { name: '재고' })).toHaveAttribute(
      'data-active',
      'true'
    );
    fireEvent.keyDown(window, { key: 'F4' });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/putaway')
    );
    expect(within(menu()).getByRole('link', { name: '입고' })).toHaveAttribute(
      'data-active',
      'true'
    );
  });

  it('상태바의 배치 진행은 F1 화면이 올리고, 다른 탭으로 가면 사라진다', async () => {
    const { router } = renderShell();
    expect(await screen.findByText('B-1002 13/40')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'F3' });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbound/quick')
    );
    expect(screen.queryByText('B-1002 13/40')).toBeNull();
  });

  it('스캔 버튼은 출고 검수로, 내 정보는 설정으로 간다', async () => {
    renderShell('/inventory');
    expect(await screen.findByRole('link', { name: '스캔' })).toHaveAttribute(
      'href',
      '/outbound'
    );
    expect(screen.getByRole('link', { name: '내 정보' })).toHaveAttribute(
      'href',
      '/settings'
    );
  });

  it('새로고침은 화면 데이터를 모두 다시 읽게 한다', async () => {
    const { queryClient } = renderShell('/inventory');
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.click(await screen.findByRole('button', { name: '새로고침' }));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
