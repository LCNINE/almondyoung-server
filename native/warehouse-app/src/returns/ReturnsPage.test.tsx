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
import { WarehouseProvider, useWarehouse } from '../app/warehouse-context';
import type { Session } from '../core/auth/session';
import { ApiClientProvider } from '../core/data/ApiClientProvider';
import { createMemoryPrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { ScanProvider } from '../core/hardware/scan/ScanProvider';
import {
  forgetReturns,
  sentReturns,
} from '../domains/customer-returns/sentReturns';
import { validatePutawaySearch } from '../domains/inbound/putawaySearch';
import { RETURN_GOODS_KEY } from '../domains/inbound/returnGoods';
import { FeedbackProvider } from '../station/feedback/FeedbackProvider';
import {
  WAREHOUSE_ID,
  createReturnsServer,
  type FakeReturn,
  type ReturnsServer,
} from '../station/returns/__fixtures__/returnsServer';
import { stationPrefs } from '../stock/__fixtures__/renderStock';
import { ReturnsPage } from './ReturnsPage';

const ERROR_HZ = 220;
const SUCCESS_HZ = 1760;
const COMPLETE_HZ = 2093;
const WAYBILL = '538000127221';

const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

const line = (
  id: string,
  skuName: string,
  barcode: string,
  expectedQty: number,
  arrivedQty = 0
) => ({
  id: `l-${id}`,
  productName: skuName,
  items: [{ id, skuName, expectedQty, arrivedQty, barcodes: [barcode] }],
});

const KIM: FakeReturn = {
  id: 'r-kim',
  orderNo: '20261224-0412',
  customerName: '김민정',
  pickupWaybill: WAYBILL,
  status: 'expected',
  requestedAt: '2026-12-26T01:00:00.000Z',
  lines: [
    line('swab', '면봉', '8801001', 2),
    line('glue', '글루', '8801002', 1),
  ],
};

const SHARED: FakeReturn = { ...KIM, deliveredBy: [WAREHOUSE_ID, 'w-2'] };

const LEE: FakeReturn = {
  id: 'r-lee',
  orderNo: '20261223-0188',
  customerName: '이가은',
  kind: 'exchange',
  reason: 'defective',
  note: '뚜껑이 깨져서 왔어요',
  status: 'expected',
  requestedAt: '2026-12-26T02:00:00.000Z',
  lines: [line('remover', '리무버', '8801003', 1)],
};

const PARK: FakeReturn = {
  id: 'r-park',
  orderNo: '20261222-0931',
  customerName: '박지아',
  status: 'expected',
  requestedAt: '2026-12-24T01:00:00.000Z',
  lines: [line('glue2', '글루', '8801002', 2)],
};

const CHOI: FakeReturn = {
  id: 'r-choi',
  orderNo: '20261218-0077',
  customerName: '최수진',
  status: 'arrived',
  requestedAt: '2026-12-21T01:00:00.000Z',
  lines: [line('sheet', '시트', '8801004', 4, 2)],
};

function WarehouseSwitch() {
  const { setWarehouse } = useWarehouse();

  return (
    <button
      type="button"
      onClick={() => setWarehouse({ id: 'w-2', name: '중국 창고' })}
    >
      창고 바꾸기
    </button>
  );
}

function setup(
  returns: FakeReturn[] = [KIM, LEE, PARK, CHOI],
  prefs: DevicePrefs = stationPrefs(),
  goods: number[] = []
) {
  const server = createReturnsServer({ returns });
  server.config.returnGoods = goods;
  const beeps: number[] = [];
  const sink = {
    now: () => 0,
    beep: ({ frequency }: { frequency: number }) => void beeps.push(frequency),
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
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
        path: '/returns',
        component: ReturnsPage,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/putaway',
        validateSearch: validatePutawaySearch,
        component: () => <p>적치 화면</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/returns'] }),
  });
  const view = render(
    <SessionProvider session={session}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={{ request: server.request }}>
          <WarehouseProvider prefs={prefs}>
            <ScanProvider>
              <FeedbackProvider sink={sink}>
                <RouterProvider router={router} />
                <WarehouseSwitch />
              </FeedbackProvider>
            </ScanProvider>
          </WarehouseProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  return { server, beeps, router, queryClient, ...view };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) =>
  expect(screen.queryByRole('button', { name })).toBeNull();
const heading = (name: string | RegExp) =>
  screen.findByRole('heading', { level: 1, name });
const item = (name: string) => screen.getByRole('group', { name });
const count = (name: string) =>
  item(name).querySelector('.ret-count')?.textContent;
const listRows = () =>
  within(screen.getByRole('region', { name: '받을 반품' })).queryAllByRole(
    'button'
  );
const field = () => screen.queryByRole('textbox', { name: '바코드' });

function scan(code: string, target: EventTarget = window) {
  act(() => {
    for (const key of [...code, 'Enter']) {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });
      const isAllowed = target.dispatchEvent(event);

      if (key === 'Enter' && isAllowed && target instanceof HTMLButtonElement) {
        target.click();
      }
    }
  });
}

function type(text: string) {
  const input = screen.getByRole('textbox', { name: '바코드' });
  fireEvent.change(input, { target: { value: text } });
  const form = input.closest('form');
  if (!form) throw new Error('form');
  fireEvent.submit(form);
}

async function press(key: string) {
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? window, { key });
  });
}

async function click(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(button(name));
  });
}

async function open(name: RegExp, who: string) {
  fireEvent.click(await screen.findByRole('button', { name }));
  await heading(new RegExp(who));
}

const openKim = () => open(/면봉 외 1건/, '김민\\* 님 반품');

async function openFull() {
  await openKim();
  await click('안 찍고 전부 채우기');
}

async function hold(name: string) {
  await click('상태가 안 좋은 상품이 있어요');
  await click(name);
  await click('잘 모르겠어요 더하기');
  await click('확인');
}

const backToList = async () => {
  await press('Escape');
  await heading(/^반품 \d+건$/);
};

beforeEach(forgetReturns);

describe('반품 목록', () => {
  it('받을 반품 수와 줄마다 상품·고객·종류·남은 수량을 보인다', async () => {
    setup();

    expect(await heading('반품 4건')).toBeInTheDocument();
    expect(listRows().map((row) => row.textContent)).toEqual([
      '시트최수* · 반품 · 나머지 기다리는 중2개',
      '글루박지* · 반품2개',
      '면봉 외 1건김민* · 반품3개',
      '리무버이가* · 교환1개',
    ]);
    expect(field()).toHaveFocus();
  });

  it('똑같아 보이는 줄에만 주문번호와 신청일을 붙이고, 다 온 것은 검수만 남았다고 한다', async () => {
    const ready = { ...CHOI, lines: [line('sheet', '시트', '8801004', 2, 2)] };
    setup([
      KIM,
      { ...KIM, id: 'r-kim2', orderNo: '20261225-0001' },
      PARK,
      ready,
    ]);
    await heading('반품 4건');

    expect(listRows().map((row) => row.textContent)).toEqual([
      '시트최수* · 반품 · 검수만 남았어요',
      '글루박지* · 반품2개',
      '면봉 외 1건김민* · 반품주문 20261224-0412 · 12월 26일 신청3개',
      '면봉 외 1건김민* · 반품주문 20261225-0001 · 12월 26일 신청3개',
    ]);
  });

  it('검수만 남은 줄은 보이지 않는 수량이 달라도 똑같아 보이는 줄로 친다', async () => {
    const closed = { ...CHOI, missingClosed: true };
    setup([
      closed,
      {
        ...closed,
        id: 'r-choi2',
        lines: [line('sheet2', '시트', '8801004', 2, 2)],
      },
    ]);
    await heading('반품 2건');

    for (const row of listRows()) {
      expect(row).toHaveTextContent('주문 20261218-0077 · 12월 21일 신청');
    }
  });

  it('한 번에 다 못 읽으면 전체 수를 그대로 말하고 나머지를 알린다', async () => {
    const { server, queryClient } = setup();
    server.config.limit = 3;
    await heading('반품 4건');
    await act(() => queryClient.invalidateQueries());

    expect(
      await screen.findByText('나머지 1건은 찍거나 주문번호로 찾아 주세요')
    ).toBeInTheDocument();
    expect(await heading('반품 4건')).toBeInTheDocument();
  });

  it('반품이 없으면 그렇게 알린다', async () => {
    setup([]);

    expect(await screen.findByText('받을 반품이 없어요')).toBeInTheDocument();
  });

  it('회수 송장을 찍으면 그 반품이 열리고 상품은 세지 않는다', async () => {
    const { server } = setup();
    await heading('반품 4건');
    scan(WAYBILL);

    await heading('김민* 님 반품');
    expect(count('면봉')).toBe('0 / 2');
    expect(count('글루')).toBe('0 / 1');
    expect(
      server.listQueries().map((q) => [q.get('barcode'), q.get('q')])
    ).toEqual([
      [null, null],
      [WAYBILL, null],
    ]);
  });

  it('선반에 넣을 반품 양품이 있으면 수를 알리고 적치로 보낸다', async () => {
    const { router } = setup([KIM], stationPrefs(), [2, 3]);
    fireEvent.click(
      await screen.findByRole('link', { name: '선반에 넣을 반품 양품 5개' })
    );

    await screen.findByText('적치 화면');
    expect(router.state.location.href).toBe('/putaway?all=1&from=returns');
  });

  it('선반에 넣을 반품 양품이 없으면 링크가 없다', async () => {
    setup();
    await heading('반품 4건');

    expect(screen.queryByRole('link')).toBeNull();
  });

  it('계정 창이 열린 동안 찍은 것으로 반품을 열지 않는다', async () => {
    const { server, beeps } = setup();
    await heading('반품 4건');
    await click(/내 계정/);
    expect(screen.getByRole('dialog', { name: '계정과 창고' })).toBeVisible();
    const before = server.listQueries().length;
    scan('8801001');

    expect(beeps).toContain(ERROR_HZ);
    expect(server.listQueries()).toHaveLength(before);
  });

  it('주문번호를 쳐도 찾는다', async () => {
    const { server } = setup();
    await heading('반품 4건');
    type(KIM.orderNo);

    await heading('김민* 님 반품');
    expect(count('면봉')).toBe('0 / 2');
    expect(
      server
        .listQueries()
        .slice(-2)
        .map((q) => [q.get('barcode'), q.get('q')])
    ).toEqual([
      [KIM.orderNo, null],
      [null, KIM.orderNo],
    ]);
  });

  it('한 건에만 있는 상품을 찍으면 열리면서 하나로 센다', async () => {
    const { beeps } = setup();
    await heading('반품 4건');
    scan('8801001');

    await heading('김민* 님 반품');
    expect(count('면봉')).toBe('1 / 2');
    expect(count('글루')).toBe('0 / 1');
    expect(beeps).toContain(SUCCESS_HZ);
  });

  it('두 건에 있는 상품이면 누구 것인지 묻고, 고르면 하나로 센다', async () => {
    setup();
    await heading('반품 4건');
    scan('8801002');

    await heading('누구의 반품인가요?');
    await waitFor(() => expect(listRows()).toHaveLength(2));
    expect(listRows()[0]).toHaveTextContent(
      '주문 20261222-0931 · 12월 24일 신청'
    );

    await click('전체 보기');
    await heading('반품 4건');

    scan('8801002');
    await heading('누구의 반품인가요?');
    await waitFor(() => expect(listRows()).toHaveLength(2));
    await open(/박지/, '박지\\* 님 반품');

    expect(count('글루')).toBe('1 / 2');
  });

  it('없는 바코드는 오류로 알린다', async () => {
    const { beeps } = setup();
    await heading('반품 4건');
    scan('8809999');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '받을 반품에 없는 바코드예요'
    );
    expect(beeps).toContain(ERROR_HZ);
  });

  it('Esc 는 메뉴로 간다', async () => {
    const { router } = setup();
    await heading('반품 4건');
    await press('Escape');

    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('창고를 정하지 않았으면 고르게 한다', async () => {
    setup([KIM], createMemoryPrefs());

    expect(
      await screen.findByRole('button', { name: /부천 창고/ })
    ).toBeInTheDocument();
  });
});

describe('찍기', () => {
  it('다 찍기 전에는 큰 버튼이 없고, 다 찍으면 입력칸 대신 버튼 하나가 나온다', async () => {
    setup();
    await openKim();

    expect(button('안 찍고 전부 채우기')).toBeInTheDocument();
    noButton('이것만 왔어요');
    noButton(/입고하고/);

    scan('8801001');
    expect(button('이것만 왔어요')).toBeInTheDocument();
    scan('8801001');
    scan('8801002');

    expect(field()).toBeNull();
    expect(button(/^입고하고 환불하기/)).toBeInTheDocument();
    noButton('안 찍고 전부 채우기');
    noButton('이것만 왔어요');
  });

  it('없는 상품과 다 찍은 상품은 세지 않고 알린다', async () => {
    const { beeps } = setup();
    await openKim();
    scan('8809999');
    expect(screen.getByRole('alert')).toHaveTextContent(
      '이 반품에 없는 상품이에요'
    );

    scan('8801002');
    expect(screen.queryByRole('alert')).toBeNull();
    scan('8801002');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '이 상품은 이미 다 찍었어요'
    );
    expect(count('글루')).toBe('1 / 1');
    expect(beeps.filter((hz) => hz === ERROR_HZ)).toHaveLength(4);
  });

  it('사유와 메모, 주문번호를 보인다', async () => {
    setup();
    await open(/리무버/, '이가\\* 님 교환');

    expect(
      screen.getByText('상품 하자 · 뚜껑이 깨져서 왔어요')
    ).toBeInTheDocument();
    expect(screen.getByText('주문 20261223-0188')).toBeInTheDocument();
  });

  it.each([
    ['반품', KIM, /면봉/, '입고하고 환불하기'],
    ['교환', LEE, /리무버/, '입고하고 교환품 보내기'],
    [
      '교환품이 이미 나간 교환',
      { ...LEE, exchangeReleasedAt: '2026-12-26T03:00:00.000Z' },
      /리무버/,
      '입고하기',
    ],
  ])('%s 의 버튼 글자', async (_, init, row, text) => {
    setup([init]);
    fireEvent.click(await screen.findByRole('button', { name: row }));
    await screen.findByRole('button', { name: '안 찍고 전부 채우기' });
    await click('안 찍고 전부 채우기');

    expect(button(new RegExp(`^${text}F10$`))).toBeInTheDocument();
  });

  it.each(['F10', '클릭'])(
    '%s 로 도착과 검수를 한 번에 보내고 목록으로 간다',
    async (by) => {
      const { server, beeps, queryClient } = setup();
      const reread = vi.spyOn(queryClient, 'invalidateQueries');
      await openFull();

      if (by === 'F10') {
        await press('F10');
      } else {
        await click(/^입고하고 환불하기/);
      }

      expect(await heading('반품 3건')).toBeInTheDocument();
      expect(server.arrivalCalls[0].body.items).toEqual([
        { customerReturnItemId: 'swab', quantity: 2, knownArrivedQty: 0 },
        { customerReturnItemId: 'glue', quantity: 1, knownArrivedQty: 0 },
      ]);
      expect(server.inspectionCalls).toHaveLength(0);
      expect(server.inspections[0].body.items).toEqual([
        { customerReturnItemId: 'swab', accepted: 2, rejected: 0, held: 0 },
        { customerReturnItemId: 'glue', accepted: 1, rejected: 0, held: 0 },
      ]);
      const toast = screen.getByRole('status');
      expect(toast).toHaveTextContent('김민* 님 반품을 입고처리했어요');
      expect(toast).toHaveTextContent('양품 3개를 선반에 넣어 주세요');
      expect(reread).toHaveBeenCalledWith({ queryKey: [RETURN_GOODS_KEY] });
      expect(beeps).toContain(COMPLETE_HZ);
      expect(sentReturns.size).toBe(0);
    }
  );

  it('입고처리 뒤 넣으러 가기는 적치의 반품 양품으로 간다', async () => {
    const { router } = setup();
    await openFull();
    await press('F10');
    await heading('반품 3건');
    await click('넣으러 가기');

    await screen.findByText('적치 화면');
    expect(router.state.location.href).toBe('/putaway?all=1&from=returns');
  });

  it.each(['shiftKey', 'ctrlKey', 'altKey', 'metaKey'])(
    '%s 와 함께 누른 F10 은 보내지 않는다',
    async (modifier) => {
      const { server } = setup();
      await openFull();
      await act(async () => {
        fireEvent.keyDown(window, { key: 'F10', [modifier]: true });
      });

      expect(server.arrivalCalls).toHaveLength(0);
      expect(button(/^입고하고 환불하기/)).toBeEnabled();
    }
  );

  it('초점이 단추에 있어도 스캐너 Enter 는 단추를 누르지 않는다', async () => {
    const { server, beeps } = setup();
    await openKim();
    const fill = button('안 찍고 전부 채우기');
    fill.focus();
    scan('8801001', fill);

    expect(count('면봉')).toBe('1 / 2');
    expect(count('글루')).toBe('0 / 1');

    await click('안 찍고 전부 채우기');
    const go = button(/^입고하고 환불하기/);
    go.focus();
    beeps.length = 0;
    scan('8801001', go);

    expect(beeps).toContain(ERROR_HZ);
    expect(server.arrivalCalls).toHaveLength(0);
  });

  it('끊겨 읽힌 스캔의 Enter 도 단추를 누르지 않고, 스페이스로는 누를 수 있다', async () => {
    const { server } = setup();
    await openFull();
    const go = button(/^입고하고 환불하기/);
    go.focus();
    scan('', go);

    expect(server.arrivalCalls).toHaveLength(0);
    expect(fireEvent.keyDown(go, { key: ' ' })).toBe(true);
  });

  it('계정 창이 열린 동안 찍은 것은 세지 않고 F10 도 보내지 않는다', async () => {
    const { server, beeps } = setup();
    await openKim();
    await click(/내 계정/);
    expect(screen.getByRole('dialog', { name: '계정과 창고' })).toBeVisible();
    scan('8801001');

    expect(beeps).toContain(ERROR_HZ);
    expect(count('면봉')).toBe('0 / 2');

    await click('안 찍고 전부 채우기');
    await click(/내 계정/);
    beeps.length = 0;
    await press('F10');

    expect(beeps).toContain(ERROR_HZ);
    expect(server.arrivalCalls).toHaveLength(0);
  });

  it('상품이 둘 이상이면 고르고, 불량과 보류는 온 수량을 넘지 못한다', async () => {
    const { server } = setup();
    await openFull();
    button('상태가 안 좋은 상품이 있어요').focus();
    await click('상태가 안 좋은 상품이 있어요');

    expect(screen.getByRole('dialog', { name: '상품 고르기' })).toHaveFocus();
    await click('면봉');
    await click('불량 더하기');
    expect(button('불량 빼기')).toBeEnabled();
    await click('잘 모르겠어요 더하기');

    expect(button('불량 더하기')).toBeDisabled();
    expect(button('잘 모르겠어요 더하기')).toBeDisabled();

    await click('확인');
    expect(button('상태가 안 좋은 상품이 있어요')).toHaveFocus();
    expect(item('면봉')).toHaveTextContent('불량 1 · 보류 1');
    await click(/^입고하고 CS에 넘기기/);

    await heading('반품 3건');
    expect(server.inspections[0].body.items[0]).toEqual({
      customerReturnItemId: 'swab',
      accepted: 0,
      rejected: 1,
      held: 1,
    });
    expect(screen.getByRole('status')).toHaveTextContent('환불은 CS가 정해요');
  });

  it('상품이 하나면 바로 수량을 묻는다', async () => {
    setup();
    await open(/리무버/, '이가');
    scan('8801003');
    await click('상태가 안 좋은 상품이 있어요');

    expect(
      screen.getByRole('dialog', { name: '불량과 보류 수량' })
    ).toBeInTheDocument();
  });

  it('이것만 왔어요는 새로 찍은 것만 도착으로 보낸다', async () => {
    const { server } = setup();
    await openKim();
    scan('8801001');
    await click('이것만 왔어요');

    expect(
      screen.getByRole('dialog', { name: '덜 온 반품' })
    ).toHaveTextContent('2개가 안 왔어요');
    await click('기록하기');

    await heading('반품 4건');
    expect(server.arrivals.map((a) => [a.itemId, a.quantity])).toEqual([
      ['swab', 1],
    ]);
    expect(server.inspectionCalls).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent(
      '받은 것만 기록했어요'
    );
  });

  it('미도착으로 닫은 반품은 온 수량만으로 바로 보낼 수 있다', async () => {
    const { server } = setup([{ ...CHOI, missingClosed: true }]);
    await open(/시트/, '최수');

    expect(count('시트')).toBe('2 / 2');
    expect(field()).toBeNull();
    await click(/^입고하고 환불하기/);

    await heading('반품 0건');
    expect(server.arrivalCalls).toHaveLength(0);
    expect(server.inspections[0].body.items[0].accepted).toBe(2);
  });

  it('작은 창이 열린 동안 찍은 것은 세지 않고, Esc 는 창만 닫는다', async () => {
    const { beeps } = setup();
    await openKim();
    scan('8801001');
    await click('이것만 왔어요');
    beeps.length = 0;
    scan('8801001');

    expect(beeps).toContain(ERROR_HZ);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await press('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(count('면봉')).toBe('1 / 2');

    await backToList();
  });

  it('보내는 중에는 나가지도 세지도 못한다', async () => {
    const { server, beeps } = setup();
    await openFull();
    const release = server.holdWrites();
    await press('F10');
    beeps.length = 0;
    scan('8801001');
    expect(beeps).toContain(ERROR_HZ);
    expect(beeps).not.toContain(SUCCESS_HZ);
    expect(count('면봉')).toBe('2 / 2');
    await press('Escape');
    await press('F10');

    expect(await heading('김민* 님 반품')).toBeInTheDocument();
    expect(beeps).toContain(ERROR_HZ);

    await act(async () => release());
    await heading('반품 3건');
    expect(server.arrivalCalls).toHaveLength(1);
    expect(server.arrivalCalls[0].body.items[0].quantity).toBe(2);
  });

  it('덜 온 수량을 보내는 중에 더 찍어도 세지 않는다', async () => {
    const { server, beeps } = setup();
    await openKim();
    scan('8801001');
    await click('이것만 왔어요');
    const release = server.holdWrites();
    await click('기록하기');
    beeps.length = 0;
    scan('8801001');

    expect(beeps).toContain(ERROR_HZ);
    expect(beeps).not.toContain(SUCCESS_HZ);
    expect(count('면봉')).toBe('1 / 2');

    await act(async () => release());
    await heading('반품 4건');
    expect(server.arrivals.map((a) => [a.itemId, a.quantity])).toEqual([
      ['swab', 1],
    ]);
  });
});

describe('결과를 모르거나 거절됐을 때', () => {
  it.each([true, false])(
    '다시 보내기만 남고 같은 본문과 키로 보낸다 (반영됨: %s)',
    async (applied) => {
      const { server } = setup();
      await openFull();
      await hold('면봉');
      server.failNext({ write: 'arrivals', applied });
      await press('F10');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        '결과를 확인하지 못했어요'
      );
      noButton(/입고하고/);
      noButton('상태가 안 좋은 상품이 있어요');
      scan('8801001');
      expect(count('면봉')).toBe('2 / 2');

      const reads = server.requests.length;
      await click(/^다시 보내기/);
      await heading('반품 3건');

      const posts = server.requests.filter((r) => r.path.endsWith('/arrivals'));
      expect(posts[1].body).toEqual(posts[0].body);
      expect(server.requests[reads]).toBe(posts[1]);
      expect(server.view(KIM.id).lines[0].items[0].arrivedQty).toBe(2);
      expect(server.inspections[0].body.items[0].held).toBe(1);
    }
  );

  it('나갔다 다시 열어도 도착 수량이 그대로면 같은 것을 다시 보낸다', async () => {
    const { server } = setup();
    await openKim();
    scan('8801001');
    await click('이것만 왔어요');
    server.failNext({ write: 'arrivals' });
    await click('기록하기');
    await screen.findByRole('button', { name: /^다시 보내기/ });
    await backToList();
    scan('8801001');
    await heading('김민* 님 반품');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '결과를 확인하지 못했어요'
    );
    expect(count('면봉')).toBe('1 / 2');
    await click(/^다시 보내기/);
    await heading('반품 4건');

    const posts = server.requests.filter((r) => r.path.endsWith('/arrivals'));
    expect(posts[1].body).toEqual(posts[0].body);
    expect(server.view(KIM.id).lines[0].items[0].arrivedQty).toBe(1);
  });

  it('도착 뒤 검수 결과를 모른 채 나갔다 오면 같은 검수를 다시 보낸다', async () => {
    const { server } = setup();
    server.config.isOldCore = true;
    await openFull();
    await hold('글루');
    server.failNext({ write: 'inspection' });
    await press('F10');
    await screen.findByRole('button', { name: /^다시 보내기/ });
    await backToList();
    await open(/면봉/, '김민');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '결과를 확인하지 못했어요'
    );
    expect(item('글루')).toHaveTextContent('보류 1');
    await press('F10');
    await heading('반품 3건');

    expect(server.arrivalCalls).toHaveLength(1);
    expect(server.inspections[0].body.items[1].held).toBe(1);
  });

  it('다시 열었을 때 도착 수량이 바뀌었으면 센 것을 버리고, 표시는 다 온 뒤 되돌린다', async () => {
    const { server } = setup();
    await openFull();
    await hold('면봉');
    server.failNext({ write: 'arrivals' });
    await press('F10');
    await screen.findByRole('button', { name: /^다시 보내기/ });
    await backToList();
    server.arrive(KIM.id, 'swab', 1);
    await open(/면봉/, '김민');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '그사이 도착 수량이 바뀌었어요. 다시 찍어 주세요'
    );
    noButton(/^다시 보내기/);
    expect(count('면봉')).toBe('1 / 2');
    expect(count('글루')).toBe('0 / 1');

    scan('8801002');
    await click('이것만 왔어요');
    await click('기록하기');
    await heading('반품 4건');
    expect(server.inspectionCalls).toHaveLength(0);
    expect(server.arrivalCalls[0].body.items).toEqual([
      { customerReturnItemId: 'glue', quantity: 1, knownArrivedQty: 0 },
    ]);
    const posts = server.requests.filter((r) => r.path.endsWith('/arrivals'));
    expect(posts[1].body).not.toMatchObject({
      idempotencyKey: sentKey(posts[0].body),
    });

    await open(/면봉/, '김민');
    expect(screen.queryByRole('alert')).toBeNull();
    scan('8801001');
    expect(item('면봉')).toHaveTextContent('보류 1');
    await click(/^입고하고 CS에 넘기기/);
    await heading('반품 3건');

    expect(server.inspections[0].body.items[0]).toMatchObject({
      accepted: 1,
      held: 1,
    });
  });

  it('첫 도착이 반영돼 있었으면 다시 세지 않고 표시를 되돌린다', async () => {
    const { server } = setup();
    server.config.isOldCore = true;
    await openFull();
    await hold('면봉');
    server.failNext({ write: 'arrivals', applied: true });
    await press('F10');
    await screen.findByRole('button', { name: /^다시 보내기/ });
    await backToList();
    await open(/면봉/, '김민');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '그사이 도착 수량이 바뀌었어요. 확인해 주세요'
    );
    expect(item('면봉')).toHaveTextContent('보류 1');
    await click(/^입고하고 CS에 넘기기/);
    await heading('반품 3건');

    expect(server.arrivalCalls).toHaveLength(1);
    expect(server.inspections[0].body.items[0].held).toBe(1);
  });

  it('반영됐지만 응답을 잃은 도착은 상품을 찍어 다시 열어도 또 세지 않는다', async () => {
    const { server } = setup();
    await openKim();
    scan('8801001');
    await click('이것만 왔어요');
    server.failNext({ write: 'arrivals', applied: true });
    await click('기록하기');
    await screen.findByRole('button', { name: /^다시 보내기/ });
    await backToList();
    scan('8801001');
    await heading('김민* 님 반품');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '그사이 도착 수량이 바뀌었어요. 다시 찍어 주세요'
    );
    expect(count('면봉')).toBe('1 / 2');
    noButton('이것만 왔어요');

    scan('8801001');
    expect(count('면봉')).toBe('2 / 2');
  });

  it('덜 온 도착 뒤 적은 보류는 나갔다 와도 다 오면 돌아온다', async () => {
    const { server } = setup();
    await openKim();
    scan('8801001');
    await click('이것만 왔어요');
    await click('기록하기');
    await heading('반품 4건');

    await openFull();
    await hold('면봉');
    await backToList();
    await openKim();
    expect(count('면봉')).toBe('1 / 2');
    expect(count('글루')).toBe('0 / 1');

    scan('8801001');
    scan('8801002');
    expect(item('면봉')).toHaveTextContent('보류 1');
    await click(/^입고하고 CS에 넘기기/);
    await heading('반품 3건');

    expect(server.inspections[0].body.items[0]).toMatchObject({
      accepted: 1,
      held: 1,
    });
  });

  it('잘못 채워 거절된 수량은 나갔다 오면 온 수량으로 돌아간다', async () => {
    const { server } = setup();
    await openFull();
    server.failNext({ write: 'arrivals', status: 400 });
    await press('F10');
    await screen.findByRole('alert');
    expect(count('면봉')).toBe('2 / 2');

    await backToList();
    await openKim();
    expect(count('면봉')).toBe('0 / 2');
    expect(count('글루')).toBe('0 / 1');
    noButton(/^입고하고/);
    expect(server.arrivals).toHaveLength(0);
  });

  it('다른 창고에서 보낸 결과를 모르면 열지도 보내지도 않고 그대로 둔다', async () => {
    const { server, beeps } = setup([SHARED]);
    await openFull();
    server.failNext({ write: 'arrivals' });
    await press('F10');
    await screen.findByRole('button', { name: /^다시 보내기/ });
    await backToList();
    const before = sentReturns.get(KIM.id);
    await click('창고 바꾸기');
    await heading('반품 1건');
    beeps.length = 0;
    scan('8801001');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '다른 창고에서 보낸 반품이에요. 그 창고로 바꿔 결과를 확인해 주세요'
    );
    expect(beeps).toContain(ERROR_HZ);
    expect(sentReturns.get(KIM.id)).toBe(before);
    expect(
      server.requests.filter((r) => r.path.endsWith('/arrivals'))
    ).toHaveLength(1);
  });

  it('다른 창고에서 보낸 뒤 이 창고에서 받았으면 보낸 것을 버리고 새로 받는다', async () => {
    const { server } = setup([SHARED]);
    await openFull();
    await hold('면봉');
    server.failNext({ write: 'arrivals' });
    await press('F10');
    await screen.findByRole('button', { name: /^다시 보내기/ });
    await backToList();
    server.arrive(KIM.id, 'swab', 1, 'w-2');
    await click('창고 바꾸기');
    await heading('반품 1건');
    scan('8801001');
    await heading('김민* 님 반품');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '그사이 도착 수량이 바뀌었어요. 다시 찍어 주세요'
    );
    noButton(/^다시 보내기/);
    expect(count('면봉')).toBe('1 / 2');
    expect(item('면봉')).not.toHaveTextContent('보류');

    scan('8801001');
    scan('8801002');
    expect(item('면봉')).toHaveTextContent('보류 1');
    await press('F10');
    await heading('반품 0건');

    const posts = server.requests.filter((r) => r.path.endsWith('/arrivals'));
    expect(posts).toHaveLength(2);
    expect(posts[1].body).toMatchObject({
      warehouseId: 'w-2',
      items: [
        { customerReturnItemId: 'swab', quantity: 1, knownArrivedQty: 1 },
        { customerReturnItemId: 'glue', quantity: 1, knownArrivedQty: 0 },
      ],
    });
    expect(sentKey(posts[1].body)).not.toBe(sentKey(posts[0].body));
    expect(server.inspections[0].body.items[0].held).toBe(1);
  });

  it.each([
    [
      '덜 받은',
      (server: ReturnsServer) => server.arrive(KIM.id, 'swab', 1, 'w-2'),
    ],
    [
      '다 받은',
      (server: ReturnsServer) => {
        server.arrive(KIM.id, 'swab', 2, 'w-2');
        server.arrive(KIM.id, 'glue', 1, 'w-2');
      },
    ],
  ])(
    '다른 창고에서 %s 반품은 옛 목록에서 눌러도 열리지 않고 목록을 다시 읽는다',
    async (_, receive) => {
      const { server, beeps } = setup([SHARED]);
      const row = await screen.findByRole('button', { name: /면봉 외 1건/ });
      receive(server);
      fireEvent.click(row);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        '다른 창고에서 받은 반품이에요'
      );
      expect(await heading('반품 0건')).toBeInTheDocument();
      await press('F10');
      expect(beeps).toContain(ERROR_HZ);
      expect(sentReturns.size).toBe(0);
      expect(server.requests.every((r) => r.method !== 'POST')).toBe(true);
    }
  );

  it('보내기 전에 다른 창고가 받아 거절되면 목록으로 간다', async () => {
    const { server } = setup([SHARED]);
    await openFull();
    server.arrive(KIM.id, 'swab', 1, 'w-2');
    await press('F10');

    expect(await heading('반품 0건')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      '다른 창고에서 받은 반품이에요'
    );
    expect(server.arrivals).toHaveLength(0);
  });

  it('작업자가 바뀌어 화면이 닫힌 뒤 온 거절은 반품을 다시 기억하지 않는다', async () => {
    const { server, unmount } = setup();
    await openFull();
    const release = server.holdWrites();
    await press('F10');
    server.setStatus(KIM.id, 'cancelled');
    forgetReturns();
    unmount();
    server.setStatus(KIM.id, 'expected');
    server.arrive(KIM.id, 'swab', 1);
    await act(async () => release());
    await waitFor(() =>
      expect(server.requests.at(-1)?.path).toMatch(/receiving\/r-kim$/)
    );
    await act(async () => {});

    expect(sentReturns.size).toBe(0);
  });

  it('결과를 아는 반품은 다른 창고에서 열면 센 것 없이 그 창고로 보낸다', async () => {
    const { server } = setup([SHARED]);
    await openFull();
    await backToList();
    await click('창고 바꾸기');
    await openKim();
    expect(count('면봉')).toBe('0 / 2');

    await click('안 찍고 전부 채우기');
    await press('F10');
    await heading('반품 0건');
    expect(server.arrivalCalls[0].body.warehouseId).toBe('w-2');
  });

  it('검수가 거절되면 사유를 보이고 표시를 그대로 둔다', async () => {
    const { server } = setup();
    server.config.isOldCore = true;
    await openFull();
    await hold('면봉');
    server.failNext({ write: 'inspection', status: 400 });
    await press('F10');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '요청이 올바르지 않아요'
    );
    noButton(/^다시 보내기/);
    expect(count('면봉')).toBe('2 / 2');
    expect(item('면봉')).toHaveTextContent('보류 1');

    await backToList();
    await open(/면봉/, '김민');
    expect(item('면봉')).toHaveTextContent('보류 1');
    await click(/^입고하고 CS에 넘기기/);
    await heading('반품 3건');

    expect(server.arrivalCalls).toHaveLength(1);
    expect(server.inspections[0].body.items[0].held).toBe(1);
  });

  it('그사이 다른 곳에서 받아 거절되면 바뀌었다고 한 번만 알리고 안 찍은 것은 보내지 않는다', async () => {
    const { server } = setup();
    await openFull();
    server.arrive(KIM.id, 'swab', 1);
    await press('F10');

    expect((await screen.findByRole('alert')).textContent).toBe(
      '그사이 도착 수량이 바뀌었어요. 다시 찍어 주세요'
    );
    expect(server.arrivals).toHaveLength(0);
    expect(count('글루')).toBe('0 / 1');
    noButton('이것만 왔어요');
  });

  it('거절 뒤 읽은 반품이 끝났으면 목록으로 간다', async () => {
    const { server } = setup();
    await openFull();
    server.setStatus(KIM.id, 'settled');
    await press('F10');

    await heading('반품 3건');
    expect(screen.getByRole('alert')).toHaveTextContent('끝난 반품이에요');
    expect(sentReturns.size).toBe(0);
  });

  it('거절 뒤 다시 읽지 못하면 목록에서 알리고, 다시 열면 표시가 남아 있다', async () => {
    const { server } = setup();
    await openFull();
    await hold('면봉');
    server.setStatus(KIM.id, 'cancelled');
    server.failNext({ method: 'GET' });
    await press('F10');

    expect(await screen.findByText(/다시 열어 확인해 주세요/)).toHaveAttribute(
      'role',
      'alert'
    );
    server.setStatus(KIM.id, 'expected');
    await waitFor(async () => {
      type(KIM.orderNo);
      await heading('김민* 님 반품');
    });
    expect(count('면봉')).toBe('0 / 2');
    await click('안 찍고 전부 채우기');
    expect(item('면봉')).toHaveTextContent('보류 1');
  });
});

function sentKey(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'idempotencyKey' in body
    ? body.idempotencyKey
    : undefined;
}
