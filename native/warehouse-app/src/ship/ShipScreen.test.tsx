import 'fake-indexeddb/auto';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../app/session-context';
import { WarehouseProvider } from '../app/warehouse-context';
import type { Session } from '../core/auth/session';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import type { DevicePrefs } from '../core/data/devicePrefs';
import type { PrintRaw } from '../core/hardware/print/labelPrinter';
import type { PrintRequest } from '../domains/outbound/printRequests';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import { OperationContext } from '../core/operations/OperationContext';
import { WorkBoundary } from '../core/operations/WorkBoundary';
import { FeedbackProvider } from '../station/feedback/FeedbackProvider';
import type { OutboundBatchSummary } from '../domains/outbound/types';
import {
  batchSummary,
  createOutboundServer,
  WAREHOUSE_ID,
  createTestRuntime,
  type FakeBox,
} from '../station/outbound/__fixtures__/outboundServer';
import {
  BOX1,
  BOX2,
  press,
  scan,
  stationPrefs,
} from '../station/outbound/__fixtures__/renderStation';
import { ShipScreen } from './ShipScreen';
import { AUTO_FORCE_KEY, speak } from './voice';
import type { ToneSink } from '../station/feedback/soundPlayer';

vi.mock('./voice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./voice')>()),
  speak: vi.fn(() => true),
}));

beforeEach(() => vi.mocked(speak).mockClear());

const SLOW = { timeout: 4000 };

const spoken = () => vi.mocked(speak).mock.calls.map(([word]) => word);

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

async function setup(
  opts: {
    boxes?: FakeBox[];
    prefs?: DevicePrefs;
    sink?: ToneSink | null;
    printRequests?: PrintRequest[];
    printRequestsFail?: boolean;
    print?: PrintRaw;
    newBatches?: OutboundBatchSummary[];
  } = {}
) {
  const server = createOutboundServer({ boxes: opts.boxes ?? [BOX1, BOX2] });
  server.config.printRequests = opts.printRequests ?? [];
  server.config.printRequestsFail = opts.printRequestsFail ?? false;
  server.config.batches.created = opts.newBatches ?? [];
  const runtime = createTestRuntime(server);
  const prefs = opts.prefs ?? stationPrefs();
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/',
        component: () => <p>메뉴 화면</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/ship',
        component: () => <ShipScreen prefs={prefs} print={opts.print} />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/outbound/batches',
        component: () => <p>배치 현황 화면</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/ship'] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <SessionProvider session={session}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={runtime.runner}>
          <OperationContext.Provider value={runtime}>
            <WarehouseProvider prefs={prefs}>
              <ScanProvider>
                <WorkBoundary>
                  <FeedbackProvider sink={opts.sink ?? null}>
                    <RouterProvider router={router as never} />
                  </FeedbackProvider>
                </WorkBoundary>
              </ScanProvider>
            </WarehouseProvider>
          </OperationContext.Provider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  await screen.findByText('송장을 찍어 주세요');

  return { server, router, runtime };
}

async function waitForScanDrain(
  runtime: ReturnType<typeof createTestRuntime>,
  shipmentId: string
) {
  await waitFor(async () => {
    expect(
      await runtime.store.draft(`scope:scan:outbound:${shipmentId}`)
    ).toEqual([]);
  }, SLOW);

  await act(async () => {});
}

const progress = () => screen.getByRole('status', { name: '진행' });
const waiting = () => screen.getByRole('region', { name: '대기목록' });
const shipped = () => screen.getByRole('region', { name: '출고목록' });

async function openBox(trackingNo: string, heading: string) {
  scan(trackingNo);
  await screen.findByRole('heading', { name: heading });
  await waitFor(() =>
    expect(document.querySelector('[data-intake="open"]')).not.toBeNull()
  );
}

const PRINT_REQUEST: PrintRequest = {
  id: 'pr-1',
  shipmentId: BOX2.shipmentId,
  trackingNo: BOX2.trackingNo,
  requestedAt: '2026-10-02T05:00:00.000Z',
  attempts: 0,
  lastAttemptAt: null,
};

describe('CS 출력 요청', () => {
  it('요청이 없으면 단추가 없다', async () => {
    const { server } = await setup();
    await waitFor(() =>
      expect(
        server.requests.some((r) =>
          r.path.startsWith('/waybill-print-requests/open')
        )
      ).toBe(true)
    );
    expect(screen.queryByRole('button', { name: /CS 출력 요청/ })).toBeNull();
  });

  it('단추를 누르면 목록이 열리고, 뽑고 닫으면 사라진다', async () => {
    const print = vi.fn<PrintRaw>(async () => {});
    const { server } = await setup({ printRequests: [PRINT_REQUEST], print });
    const toggle = await screen.findByRole('button', {
      name: 'CS 출력 요청 1건',
    });
    expect(screen.queryByRole('region', { name: 'CS 출력 요청' })).toBeNull();

    fireEvent.click(toggle);
    const panel = screen.getByRole('region', { name: 'CS 출력 요청' });
    fireEvent.click(within(panel).getByRole('button', { name: '송장 출력' }));
    const printed = await within(panel).findByRole('button', {
      name: '종이 나왔어요',
    });
    expect(print).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(printed).toBeEnabled());
    fireEvent.click(printed);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /CS 출력 요청/ })).toBeNull()
    );
    expect(server.config.printRequests).toEqual([]);
  });

  it('보내는 중에 목록을 닫았다 열어도 다시 누를 수 없다', async () => {
    let done = () => {};
    const print = vi.fn<PrintRaw>(
      () => new Promise<void>((resolve) => (done = resolve))
    );
    await setup({ printRequests: [PRINT_REQUEST], print });
    const toggle = await screen.findByRole('button', {
      name: 'CS 출력 요청 1건',
    });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: '송장 출력' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));

    fireEvent.click(toggle);
    expect(screen.queryByRole('region', { name: 'CS 출력 요청' })).toBeNull();
    fireEvent.click(toggle);
    const panel = screen.getByRole('region', { name: 'CS 출력 요청' });
    for (const button of within(panel).getAllByRole('button'))
      expect(button).toBeDisabled();

    done();
    expect(
      await within(panel).findByRole('button', { name: '종이 나왔어요' })
    ).toBeInTheDocument();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('검수 중에도 단추가 보이고, 단추가 스캔을 가로채지 않는다', async () => {
    await setup({ printRequests: [PRINT_REQUEST] });
    const toggle = await screen.findByRole('button', {
      name: 'CS 출력 요청 1건',
    });
    expect(toggle).toHaveAttribute('tabindex', '-1');
    expect(fireEvent.mouseDown(toggle)).toBe(false);
    fireEvent.click(toggle);

    await openBox('421033881907', '4210-3388-1907');
    expect(toggle).toBeInTheDocument();
    expect(screen.getByText('검수 중')).toBeInTheDocument();
  });

  it('읽지 못하면 없는 것처럼 두지 않고 다시 확인할 수 있다', async () => {
    await setup({ printRequestsFail: true });
    fireEvent.click(
      await screen.findByRole('button', { name: 'CS 출력 요청 확인 못 함' })
    );
    expect(
      await within(
        screen.getByRole('region', { name: 'CS 출력 요청' })
      ).findByRole('button', { name: '다시 확인' })
    ).toBeInTheDocument();
  });
});

describe('1. 발송 — 송장을 찍고 상품을 찍어 내보낸다', () => {
  it('송장을 찍으면 대기목록에 상품이 위치 순서로 나오고 진행은 0 / 전체', async () => {
    await setup();
    await openBox('421033881907', '4210-3388-1907');
    expect(screen.getByText('검수 중')).toBeInTheDocument();
    expect(screen.getByText('김*영')).toBeInTheDocument();
    const rows = within(waiting()).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('A-03-2');
    expect(rows[1]).toHaveTextContent('B-11-1');
    expect(progress()).toHaveTextContent('0 / 4');
  });

  it('송장 칸에 받는 분의 가린 주소·연락처와 주문 금액이 보인다', async () => {
    await setup();
    await openBox('421033881907', '4210-3388-1907');
    const card = screen.getByRole('region', { name: '송장' });
    expect(within(card).getByText('28,960원')).toBeInTheDocument();
    expect(
      within(card).getByText('서울 마포구 월드컵북로 ***')
    ).toBeInTheDocument();
    expect(within(card).getByText('010-****-1234')).toBeInTheDocument();
    expect(
      within(card).getByText('배송메모 문 앞에 놓아주세요')
    ).toBeInTheDocument();
  });

  it('주소·연락처·배송메모가 없으면 그 줄이 없고, 금액을 모르면 금액도 없다', async () => {
    await setup({
      boxes: [
        {
          ...BOX1,
          deliveryNote: null,
          addressMasked: null,
          phoneMasked: null,
          orderAmount: null,
        },
      ],
    });
    await openBox('421033881907', '4210-3388-1907');
    const card = screen.getByRole('region', { name: '송장' });
    expect(within(card).queryByText(/원$/)).toBeNull();
    expect(card.querySelector('p')).toBeNull();
  });

  it('상품을 찍으면 출고목록으로 넘어오고, 다 찍으면 출고완료', async () => {
    const { server } = await setup();
    await openBox('421033881907', '4210-3388-1907');
    scan('8801001');
    await waitFor(() => expect(progress()).toHaveTextContent('1 / 4'));
    expect(within(shipped()).getByText('컬러크림 6N')).toBeInTheDocument();
    for (const code of ['8801002', '8801002', '8801002']) scan(code);
    expect(await screen.findByText('출고완료')).toBeInTheDocument();
    expect(server.box('421033881907')?.shipped).toBe(true);
  });

  it('입력칸에 직접 넣고 Enter 를 눌러도 같은 스캔이다', async () => {
    await setup();
    const input = screen.getByRole('textbox', { name: '바코드' });
    fireEvent.change(input, { target: { value: '421033881907' } });
    fireEvent.submit(input.closest('form')!);
    expect(
      await screen.findByRole('heading', { name: '4210-3388-1907' })
    ).toBeInTheDocument();
    expect(input).toHaveValue('');
  });

  it('이 송장에 없는 상품은 빨간 한 줄로 알리고 진행은 그대로', async () => {
    await setup();
    await openBox('421033881907', '4210-3388-1907');
    scan('8809999');
    expect(await screen.findByRole('alert')).toHaveTextContent('8809999');
    expect(progress()).toHaveTextContent('0 / 4');
  });

  it('송장은 준비 음성만, 상품은 찍을 때마다 효과음(같은 상품이 남으면 하나 더), 마지막 상품은 완료음과 완료', async () => {
    const beeps: number[] = [];
    const sink: ToneSink = {
      now: () => 0,
      beep: (b) => beeps.push(b.frequency),
    };
    await setup({ sink });
    await openBox('421033881907', '4210-3388-1907');
    expect(beeps).toEqual([]);
    scan('8801002');
    await waitFor(() => expect(progress()).toHaveTextContent('1 / 4'));
    expect(beeps).toEqual([1760]);
    for (const code of ['8801002', '8801002']) scan(code);
    await waitFor(() => expect(progress()).toHaveTextContent('3 / 4'));
    beeps.length = 0;
    scan('8801001');
    expect(await screen.findByText('출고완료')).toBeInTheDocument();
    expect(beeps).toEqual([1047, 1319, 1568, 2093]);
    expect(spoken()).toEqual(['준비', '하나 더', '하나 더', '완료']);
  });

  it('바코드를 드래그해 선택해 두면 입력칸이 선택을 빼앗지 않는다', async () => {
    await setup();
    await openBox('421033881907', '4210-3388-1907');
    const cell = screen.getAllByText('8801002')[0];
    const input = screen.getByRole('textbox', { name: '바코드' });
    input.blur();
    const range = document.createRange();
    range.selectNodeContents(cell);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(document.activeElement).not.toBe(input);
    expect(window.getSelection()?.toString()).toBe('8801002');
    window.getSelection()?.removeAllRanges();
  });

  it('시작하지 않은 배치의 송장을 찍으면 배치 현황에서 시작하라고 알리고, 그 단추로 간다', async () => {
    const { router } = await setup({
      boxes: [{ ...BOX1, labelState: 'not_started' }],
    });
    scan('421033881907');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('아직 시작하지 않은 배치예요');
    expect(alert).toHaveTextContent('«배치 현황»에서 «배치 시작»');
    expect(alert).not.toHaveTextContent('관리자');

    fireEvent.click(screen.getByRole('button', { name: '배치 현황' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/outbound/batches')
    );
  });

  it('시작하지 않은 배치 수를 배치 현황 단추에 붙인다', async () => {
    await setup({
      newBatches: [
        batchSummary({
          id: 'b-9',
          batchNumber: 'B-1009',
          status: 'created',
          startedAt: null,
          totalItems: 1,
          totalBoxes: 1,
        }),
      ],
    });

    expect(
      await screen.findByRole('button', { name: '배치 현황 새 배치 1개' })
    ).toBeInTheDocument();
  });

  it('강제출고(F10)는 남은 수량을 채워 바로 출고한다', async () => {
    const { server } = await setup();
    await openBox('421033881907', '4210-3388-1907');
    press('F10');
    expect(await screen.findByText('출고완료')).toBeInTheDocument();
    expect(server.forces).toEqual([
      { shipmentId: 's-1', reason: 'station_force_command' },
    ]);
  });

  it('찍은 뒤 스캔목록 삭제를 누르면 진행이 0 으로 돌아간다', async () => {
    const { server, runtime } = await setup();
    await openBox('421033881907', '4210-3388-1907');
    scan('8801001');
    await waitFor(() => expect(progress()).toHaveTextContent('1 / 4'), SLOW);
    await waitForScanDrain(runtime, 's-1');
    const reset = screen.getByRole('button', { name: '스캔목록 삭제' });
    await waitFor(() => expect(reset).toBeEnabled(), SLOW);

    fireEvent.click(reset);
    await waitFor(() => expect(server.resets).toEqual(['s-1']), SLOW);

    await waitFor(() => expect(progress()).toHaveTextContent('0 / 4'), SLOW);
    await waitFor(
      () =>
        expect(document.querySelector('[data-intake="open"]')).not.toBeNull(),
      SLOW
    );
    expect(reset).toBeEnabled();
    expect(screen.getByRole('textbox', { name: '바코드' })).toHaveFocus();
    scan('8801001');
    await waitFor(() => expect(progress()).toHaveTextContent('1 / 4'), SLOW);
  });

  it('상품을 찍기 전에 스캔목록 삭제를 누르면 찍은 송장을 취소한다', async () => {
    const { server } = await setup();
    const reset = screen.getByRole('button', { name: '스캔목록 삭제' });
    expect(reset).toBeDisabled();
    await openBox('421033881907', '4210-3388-1907');
    expect(reset).toBeEnabled();

    fireEvent.click(reset);

    expect(await screen.findByText('송장을 찍어 주세요')).toBeInTheDocument();
    expect(server.resets).toEqual([]);
    expect(reset).toBeDisabled();
  });

  it('검수 중에 없는 송장을 찍으면 상품으로 넘기지 않고 잘못된 송장이라고 알린다', async () => {
    await setup();
    await openBox('421033881907', '4210-3388-1907');
    scan('421033889999');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '등록되지 않은 송장이에요'
    );
    expect(progress()).toHaveTextContent('0 / 4');
  });

  it('자동강제출고가 켜져 있으면 송장만 찍어도 출고된다', async () => {
    const { server } = await setup({
      prefs: stationPrefs({ [AUTO_FORCE_KEY]: '1' }),
    });
    await openBox('421033881907', '4210-3388-1907');
    expect(await screen.findByText('출고완료')).toBeInTheDocument();
    expect(server.forces).toHaveLength(1);
  });

  it('출고된 뒤 다음 송장을 찍으면 다음 상자로 넘어간다', async () => {
    await setup();
    await openBox('421033881915', '4210-3388-1915');
    scan('8801003');
    expect(await screen.findByText('출고완료')).toBeInTheDocument();
    await openBox('421033881907', '4210-3388-1907');
    expect(progress()).toHaveTextContent('0 / 4');
  });

  it('이미 출고된 송장과 없는 송장은 오류로 알린다', async () => {
    await setup({ boxes: [{ ...BOX1, shipped: true }] });
    scan('421033881907');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '이미 출고된 송장이에요'
    );
    scan('999999999999');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '등록되지 않은 송장이에요'
      )
    );
  });

  it('검수 중에 다른 송장을 찍으면 그 상자로 넘어가고, 다음 상품은 새 상자에 들어간다', async () => {
    const { server } = await setup();
    await openBox('421033881907', '4210-3388-1907');
    await openBox('421033881915', '4210-3388-1915');
    scan('8801003');
    expect(await screen.findByText('출고완료')).toBeInTheDocument();
    expect(server.box('421033881915')?.shipped).toBe(true);
    expect(server.box('421033881907')?.shipped).toBe(false);
  });

  it('음성을 고르면 바코드 입력칸으로 돌아온다', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: '음성' }));
    fireEvent.click(screen.getByRole('option', { name: /끄기/ }));
    expect(screen.getByRole('textbox', { name: '바코드' })).toHaveFocus();
  });

  it('음성 목록이 열려 있는 동안은 바코드 입력칸이 포커스를 가져가지 않는다', async () => {
    await setup();
    const voice = screen.getByRole('button', { name: '음성' });
    voice.focus();
    fireEvent.keyDown(voice, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));

    expect(voice).toHaveFocus();
    fireEvent.keyDown(voice, { key: 'ArrowDown' });
    fireEvent.keyDown(voice, { key: 'Enter' });
    expect(voice).toHaveTextContent('끄기');
  });

  it('창고는 고를 수 있고, 검수 중에는 바꿀 수 없다', async () => {
    await setup();
    const warehouse = screen.getByRole('button', { name: '창고' });
    expect(warehouse).toBeEnabled();
    await openBox('421033881907', '4210-3388-1907');
    expect(warehouse).toBeDisabled();
  });

  it('Esc 는 메뉴로 돌아간다', async () => {
    const { router } = await setup();
    await screen.findByText('송장을 찍어 주세요');
    press('Escape');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});

describe('2. 발송하기·발송취소·송장삭제 탭', () => {
  const tab = (name: string) => screen.getByRole('button', { name });
  const result = () => screen.getByRole('status', { name: '결과' });

  it('발송하기 탭은 언제든 눌리고 지금 화면을 유지한다', async () => {
    await setup();
    expect(tab('발송하기')).toBeEnabled();
    fireEvent.click(tab('발송하기'));
    expect(screen.getByText('송장을 찍어 주세요')).toBeInTheDocument();
    fireEvent.click(tab('송장삭제'));
    expect(screen.getByText('대기중')).toBeInTheDocument();
    fireEvent.click(tab('발송하기'));
    expect(await screen.findByText('송장을 찍어 주세요')).toBeInTheDocument();
    expect(tab('발송하기')).toHaveAttribute('aria-pressed', 'true');
  });

  it('송장삭제 탭에서 송장을 찍으면 바로 지우고 송장삭제 처리됨과 수령자·송장번호를 보인다', async () => {
    const { server } = await setup();
    fireEvent.click(tab('송장삭제'));
    scan('421033881907');
    expect(await screen.findByText('송장삭제 처리됨')).toBeInTheDocument();
    expect(result()).toHaveTextContent(
      '수령자: 김*영 / 송장번호: 421033881907'
    );
    expect(server.voids).toEqual([
      { trackingNo: '421033881907', warehouseId: WAREHOUSE_ID },
    ]);
  });

  it('입력칸에 넣고 확인을 누르면 처리하고 입력칸이 비워진다', async () => {
    const { server } = await setup();
    fireEvent.click(tab('송장삭제'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '421033881907' } });
    expect(input).toHaveValue('421033881907');
    fireEvent.click(screen.getByRole('button', { name: '확인' }));
    expect(await screen.findByText('송장삭제 처리됨')).toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(server.voids).toHaveLength(1);
  });

  it('발송취소 탭에서 출고된 송장을 찍으면 바로 되돌리고 발송취소 처리됨을 보인다', async () => {
    const { server } = await setup({ boxes: [{ ...BOX1, shipped: true }] });
    fireEvent.click(tab('발송취소'));
    scan('421033881907');
    expect(await screen.findByText('발송취소 처리됨')).toBeInTheDocument();
    expect(server.recalls).toHaveLength(1);
    expect(server.box('421033881907')?.shipped).toBe(false);
  });

  it('같은 송장을 다시 찍으면 서버 거절 사유를 보이고 잘못된 송장이라고 말한다', async () => {
    await setup({ boxes: [{ ...BOX1, shipped: true }] });
    fireEvent.click(tab('발송취소'));
    scan('421033881907');
    await screen.findByText('발송취소 처리됨');
    vi.mocked(speak).mockClear();
    scan('421033881907');
    await waitFor(() => expect(spoken()).toEqual(['잘못된 송장']));
    expect(result()).toHaveTextContent(
      '이 운송장을 찾을 수 없어요. 번호를 확인해 주세요.'
    );
    expect(screen.queryByText('발송취소 처리됨')).toBeNull();
  });

  it('404 가 아닌 거절은 사유를 보이고 오류라고 말한다', async () => {
    const { server } = await setup();
    fireEvent.click(tab('발송취소'));
    scan('421033881907');
    await waitFor(() => expect(spoken()).toEqual(['오류']));
    expect(result()).toHaveTextContent('발송되지 않은 송장이에요');
    expect(server.recalls).toEqual([]);
  });

  it('출고된 송장을 송장삭제로 찍으면 발송취소를 쓰라고 알리고 오류라고 말한다', async () => {
    const { server } = await setup({ boxes: [{ ...BOX1, shipped: true }] });
    fireEvent.click(tab('송장삭제'));
    scan('421033881907');
    await waitFor(() => expect(spoken()).toEqual(['오류']));
    expect(result()).toHaveTextContent(
      '이미 발송된 송장이에요. 발송취소를 쓰세요'
    );
    expect(server.voids).toEqual([]);
  });

  it('처리 중에 다시 찍어도 요청은 한 번만 가고, 탭도 바꿀 수 없다', async () => {
    const { server } = await setup();
    fireEvent.click(tab('송장삭제'));
    const release = server.holdWrites();
    scan('421033881907');
    scan('421033881915');
    fireEvent.click(tab('발송하기'));
    expect(tab('송장삭제')).toHaveAttribute('aria-pressed', 'true');
    release();
    expect(await screen.findByText('송장삭제 처리됨')).toBeInTheDocument();
    expect(server.voids).toHaveLength(1);
    fireEvent.click(tab('발송하기'));
    expect(await screen.findByText('송장을 찍어 주세요')).toBeInTheDocument();
  });

  it('발송취소 탭에서 찍은 상품 바코드는 발송 화면 스캔으로 가지 않는다', async () => {
    const { server } = await setup();
    await openBox('421033881907', '4210-3388-1907');
    fireEvent.click(tab('발송취소'));
    scan('8801001');
    await waitFor(() => expect(spoken()).toContain('잘못된 송장'));
    expect(server.scans).toEqual([]);
    expect(screen.queryByText('송장삭제 처리됨')).toBeNull();
  });

  it('상자를 열어 둔 채 송장삭제 탭으로 가면 상자가 닫힌다', async () => {
    await setup();
    await openBox('421033881907', '4210-3388-1907');
    fireEvent.click(tab('송장삭제'));
    expect(screen.getByText('대기중')).toBeInTheDocument();
    fireEvent.click(tab('발송하기'));
    expect(await screen.findByText('송장을 찍어 주세요')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: '4210-3388-1907' })
    ).toBeNull();
  });

  it('이미 찍은 상품이 있는 상자는 탭을 바꿔도 그대로 남아 돌아오면 다시 보인다', async () => {
    const { runtime } = await setup();
    await openBox('421033881907', '4210-3388-1907');
    scan('8801001');
    await waitFor(() => expect(progress()).toHaveTextContent('1 / 4'), SLOW);
    await waitForScanDrain(runtime, 's-1');
    fireEvent.click(tab('송장삭제'));
    await waitFor(
      () => expect(tab('송장삭제')).toHaveAttribute('aria-pressed', 'true'),
      SLOW
    );
    fireEvent.click(tab('발송하기'));
    expect(
      await screen.findByRole('heading', { name: '4210-3388-1907' })
    ).toBeInTheDocument();
    expect(progress()).toHaveTextContent('1 / 4');
  });

  it('다른 탭에서는 F10 이 열어 둔 상자를 강제출고하지 않는다', async () => {
    const { server, runtime } = await setup();
    await openBox('421033881907', '4210-3388-1907');
    scan('8801001');
    await waitFor(() => expect(progress()).toHaveTextContent('1 / 4'), SLOW);
    await waitForScanDrain(runtime, 's-1');
    fireEvent.click(tab('송장삭제'));
    await waitFor(() =>
      expect(tab('송장삭제')).toHaveAttribute('aria-pressed', 'true')
    );
    press('F10');
    expect(server.forces).toEqual([]);
    fireEvent.click(tab('발송하기'));
    expect(
      await screen.findByRole('heading', { name: '4210-3388-1907' })
    ).toBeInTheDocument();
    expect(progress()).toHaveTextContent('1 / 4');
    expect(server.forces).toEqual([]);
  });
});
