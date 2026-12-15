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
import { useHumanKeys } from '../core/hardware/scan/useScanner';
import { useStationActions } from './ActionRegistry';
import type { StationAction } from './actions';
import type { Beep, ToneSink } from './feedback/soundPlayer';
import { useBatchProgress } from './status/batchProgress';
import { StationShell } from './StationShell';

vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'windows' }));

const qtyRun = vi.fn();
const escRun = vi.fn();
const humanKey = vi.fn();
const PROBE_ACTIONS: StationAction[] = [
  {
    id: 'probe-qty',
    key: 'F7',
    label: '수량',
    enabled: true,
    run: () => qtyRun(),
  },
  {
    id: 'probe-esc',
    key: 'Escape',
    label: '내려놓기',
    enabled: true,
    run: () => escRun(),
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
  useHumanKeys((key) => humanKey(key));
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
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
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
  beforeEach(() => {
    qtyRun.mockReset();
    escRun.mockReset();
    humanKey.mockReset();
  });

  it('머리 메뉴·하위 탭·상태바 없이 아래 띠 하나', async () => {
    renderShell('/outbound/batches');
    const nav = await screen.findByRole('navigation', { name: '작업' });

    expect(within(nav).getByRole('link', { name: /^출고/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(screen.queryByRole('navigation', { name: '메뉴' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: '하위 탭' })).toBeNull();
    expect(screen.queryByRole('contentinfo', { name: '상태' })).toBeNull();
  });

  it('띠 버튼으로 창을 열고, 다른 버튼은 그 창으로 바꾸고, 다시 누르면 닫는다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: /^먼저 볼 것/ }));
    expect(
      await screen.findByRole('dialog', { name: '먼저 볼 것' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    expect(
      await screen.findByRole('dialog', { name: '더 보기' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '먼저 볼 것' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull()
    );
  });

  it('창이 열린 채 스캔하면 창을 닫는다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
    await screen.findByRole('dialog', { name: '더 보기' });
    scan('8801234567890');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull()
    );
  });

  it('일을 옮기면 열린 창을 닫는다', async () => {
    const { router } = renderShell();
    fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
    await screen.findByRole('dialog', { name: '더 보기' });
    fireEvent.click(screen.getByRole('link', { name: /^적치/ }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/putaway')
    );
    expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull();
  });

  it('창이 열려 있으면 Esc 는 창만 닫고 화면의 Esc 동작은 돌지 않는다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
    await screen.findByRole('dialog', { name: '더 보기' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull()
    );
    expect(escRun).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(escRun).toHaveBeenCalledTimes(1);
  });

  it('창이 열린 채 Esc 명령 바코드를 찍으면 창만 닫고 화면의 Esc 동작은 돌지 않는다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
    await screen.findByRole('dialog', { name: '더 보기' });
    scan('%90%00');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull()
    );
    expect(escRun).not.toHaveBeenCalled();
  });

  it('창이 열린 채 다른 명령 바코드를 찍으면 창을 닫고 명령은 돈다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
    await screen.findByRole('dialog', { name: '더 보기' });
    scan('%90%07');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull()
    );
    expect(qtyRun).toHaveBeenCalledTimes(1);
  });

  it('오늘 배치의 상자 목록 응답이 배열이 아니어도 셸은 그대로 그린다', async () => {
    renderShell('/outbound', {
      request: async <T,>(opts: { path: string }) =>
        (opts.path.includes('/work-items')
          ? {}
          : opts.path.startsWith('/outbound-batches')
            ? [
                {
                  id: 'b-1',
                  batchNumber: 'B-1',
                  status: 'created',
                  createdAt: new Date().toISOString(),
                },
              ]
            : []) as T,
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(
      screen.getByRole('navigation', { name: '작업' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '출고' })).toBeInTheDocument();
  });

  it('창을 닫는 Esc 는 뒤 화면의 키 구독자에게도 가지 않는다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
    await screen.findByRole('dialog', { name: '더 보기' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull()
    );
    expect(humanKey).not.toHaveBeenCalledWith('Escape');
  });

  it('조회에 성공한 뒤 실패하면 먼저 볼 것 건수를 지운다', async () => {
    let fail = false;
    const { queryClient } = renderShell('/outbound', {
      request: async <T,>() => {
        if (fail) throw new Error('down');

        return [] as T;
      },
    });
    expect(
      await screen.findByRole('button', { name: '먼저 볼 것 0' })
    ).toBeInTheDocument();
    fail = true;
    await act(async () => {
      await queryClient.refetchQueries();
    });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '먼저 볼 것' })
      ).toBeInTheDocument()
    );
  });

  it('띠 창은 띠 높이만큼 위에 뜬다', async () => {
    const height = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'offsetHeight'
    );
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('data-bottom-bar') ? 120 : 0;
      },
    });
    try {
      renderShell();
      fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
      const panel = await screen.findByRole('dialog', { name: '더 보기' });
      expect(panel.style.bottom).toBe('132px');
      expect(panel.style.maxHeight).toBe('calc(100dvh - 168px)');
    } finally {
      if (height)
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    }
  });

  it('창을 열면 첫 항목으로 포커스가 가고, Esc 로 닫으면 연 버튼으로 돌아온다', async () => {
    renderShell();
    const toggle = await screen.findByRole('button', { name: '더 보기' });
    toggle.focus();
    fireEvent.click(toggle);
    const panel = await screen.findByRole('dialog', { name: '더 보기' });
    await waitFor(() =>
      expect(within(panel).getAllByRole('link')[0]).toHaveFocus()
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '더 보기' })).toHaveFocus()
    );
  });

  it('창을 연 채 다른 띠 버튼으로 바꿔 열면, 닫을 때 그 버튼으로 돌아온다', async () => {
    renderShell();
    const more = await screen.findByRole('button', { name: '더 보기' });
    more.focus();
    fireEvent.click(more);
    await screen.findByRole('dialog', { name: '더 보기' });
    const settings = screen.getByRole('button', { name: /^설정 · / });
    settings.focus();
    fireEvent.click(settings);
    await screen.findByRole('dialog', { name: '설정' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^설정 · / })).toHaveFocus()
    );
  });

  it('적치 대기 응답이 목록이 아니면 띠에 0 이 아니라 숫자를 비운다', async () => {
    renderShell('/outbound', {
      request: async <T,>(opts: { path: string }) =>
        (opts.path.startsWith('/inbound/putaway/pending') ? {} : []) as T,
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole('link', { name: '적치' })).toBeInTheDocument();
  });

  it('창이 길어지면 화면 안에서 스크롤한다', async () => {
    renderShell();
    fireEvent.click(await screen.findByRole('button', { name: '더 보기' }));
    const panel = await screen.findByRole('dialog', { name: '더 보기' });
    expect(panel.style.maxHeight).toMatch(/^calc\(100dvh - \d+px\)$/);
    expect(panel.querySelector('[data-bar-panel-body]')?.className).toMatch(
      /overflow-y-auto/
    );
  });

  it('출고 화면의 배치 진행은 띠에 보이고, 다른 일로 가면 사라진다', async () => {
    const { router } = renderShell();
    expect(await screen.findByText('B-1002 13/40')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'F3' });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbound/quick')
    );
    expect(screen.queryByText('B-1002 13/40')).toBeNull();
  });

  it('프린터를 고르지 않았으면 설정 버튼에 확인할 것 있음', async () => {
    renderShell();
    expect(
      await screen.findByRole('button', { name: /확인할 것 있음$/ })
    ).toBeInTheDocument();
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
      screen.getByRole('navigation', { name: '작업' })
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

  it('재고 이동 화면에서는 찾기가 켜지고, 기능키는 예전 곳으로 간다', async () => {
    const { router } = renderShell('/movement');
    const nav = await screen.findByRole('navigation', { name: '작업' });

    expect(within(nav).getByRole('link', { name: '찾기' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    fireEvent.keyDown(window, { key: 'F4' });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/putaway')
    );
    expect(within(nav).getByRole('link', { name: /^적치/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('설정 창에서 기기 설정으로 가고, 새로고침은 화면 데이터를 모두 다시 읽게 한다', async () => {
    const { queryClient } = renderShell('/inventory');
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.click(
      await screen.findByRole('button', { name: /^설정 · 부천 창고/ })
    );
    const panel = await screen.findByRole('dialog', { name: '설정' });

    expect(
      within(panel).getByRole('link', { name: '프린터와 기기 설정' })
    ).toHaveAttribute('href', '/settings');
    fireEvent.click(within(panel).getByRole('button', { name: '새로고침' }));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
