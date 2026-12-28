/**
 * @jest-environment jsdom
 */
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type {
  StockEventEditRowDto,
  StockEventEditSideDto,
  StockEventEditsQuery,
} from '@/lib/types/dto/inventory';
import { StockEventEdits } from './index';
import { openStockEventEdits, REFRESH_EDITS } from './open-window';

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { getStockEventEdits: jest.fn() },
}));

jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => (id: string | null | undefined) =>
    id === 'u-1' ? '박직원' : '',
}));

jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));

let mockCost = true;
let mockCanRead = true;
let mockPermissionLoading = false;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    can: ([key]: string[]) =>
      key === 'inventory.cost.read' ? mockCost : mockCanRead,
    isPermissionLoading: mockPermissionLoading,
  }),
}));

const load = jest.mocked(stocksClient.getStockEventEdits);

const side = (
  over: Partial<StockEventEditSideDto> = {}
): StockEventEditSideDto => ({
  warehouseId: 'w-1',
  warehouseName: '부천 창고',
  supplierId: 's-1',
  supplierName: '중국',
  quantity: 10,
  stockQty: 40,
  unitCost: 1200,
  ...over,
});

const row = (
  over: Partial<StockEventEditRowDto> = {}
): StockEventEditRowDto => ({
  id: 'edit-1',
  eventId: 'e-1',
  work: '입고 취소',
  actorId: 'u-1',
  createdAt: '2026-12-27T16:42:00.000Z',
  occurredAt: '2026-12-27T15:02:00.000Z',
  type: 'in',
  groupName: '일회용 브러시',
  skuName: '50개입 핑크',
  before: side(),
  after: side({ quantity: 7, stockQty: 37 }),
  ...over,
});

const removed = (over: Partial<StockEventEditRowDto> = {}) =>
  row({ after: side({ quantity: 0, stockQty: 30 }), ...over });

const withoutCost = ({
  unitCost: _unitCost,
  ...rest
}: StockEventEditSideDto): StockEventEditSideDto => rest;

let client: QueryClient;

const ui = (kind: StockEventEditsQuery['kind'] = 'edit') => (
  <QueryClientProvider client={client}>
    <StockEventEdits kind={kind} />
  </QueryClientProvider>
);

function open(kind?: StockEventEditsQuery['kind']) {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
  });

  return render(ui(kind));
}

const show = async (
  data: StockEventEditRowDto[],
  kind: StockEventEditsQuery['kind'] = 'edit'
) => {
  load.mockResolvedValue({ data, total: data.length });
  open(kind);
  await screen.findByText(`총 ${data.length}건`);
};

const heads = () =>
  screen.getAllByRole('columnheader').map((cell) => cell.textContent);
const cells = (index = 0) =>
  within(screen.getAllByRole('row')[index + 1])
    .getAllByRole('cell')
    .map((cell) => cell.textContent);
const pick = (name: string) =>
  userEvent.click(screen.getByRole('radio', { name }));
const search = () =>
  userEvent.click(screen.getByRole('button', { name: '검색' }));
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

beforeEach(() => {
  jest.useFakeTimers({
    now: new Date('2026-12-27T15:30:00.000Z'),
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'queueMicrotask',
      'nextTick',
      'performance',
    ],
  });
  mockCost = true;
  mockCanRead = true;
  mockPermissionLoading = false;
  load.mockReset();
  load.mockResolvedValue({ data: [], total: 0 });
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.mocked(toast.error).mockClear();
});

describe('수정된 입출고목록', () => {
  it('바뀐 값만 전 >> 후로 빨갛게 보여 준다', async () => {
    await show([row()]);

    screen.getByRole('heading', { name: '수정된 입출고목록' });
    screen.getByText(
      '수량, 원가, 창고, 공급처를 고친 기록이에요. 재고는 고치기 전 창고의 수량이에요.'
    );
    expect(heads()).toEqual([
      '창고',
      '공급처',
      '상품명',
      '옵션명',
      '구분',
      '입출고수량',
      '금액',
      '원가',
      '재고',
      '수정한 사람',
      '수정 시간',
    ]);
    expect(cells()).toEqual([
      '부천 창고',
      '중국',
      '일회용 브러시',
      '50개입 핑크',
      '입고',
      '10 >> 7개',
      '12,000 >> 8,400원',
      '1,200원',
      '40 >> 37개',
      '박직원',
      '2026-12-2801:42',
    ]);
    expect(screen.getByText('10 >> 7').className).toContain('text-[#e3231b]');
  });

  it('창고, 공급처, 원가가 바뀌면 그 칸도 전후를 보여 준다', async () => {
    await show([
      row({
        after: side({
          warehouseId: 'w-2',
          warehouseName: '중국 창고',
          supplierId: 's-2',
          supplierName: '한국',
          unitCost: 1500,
        }),
      }),
    ]);

    expect(cells()).toEqual([
      '부천 창고 >> 중국 창고',
      '중국 >> 한국',
      '일회용 브러시',
      '50개입 핑크',
      '입고',
      '10개',
      '12,000 >> 15,000원',
      '1,200 >> 1,500원',
      '40개',
      '박직원',
      '2026-12-2801:42',
    ]);
  });

  it('모르는 값은 - 로 보여 주고, 전후를 다 모르면 >> 를 쓰지 않는다', async () => {
    const unknown = { supplierId: null, supplierName: null, stockQty: null };

    await show([
      row({
        actorId: 'u-9',
        type: null,
        groupName: null,
        before: side({ ...unknown, unitCost: null }),
        after: side({ ...unknown, unitCost: null }),
      }),
      row({
        id: 'edit-2',
        actorId: null,
        before: side({ supplierId: null, supplierName: null, unitCost: null }),
        after: side({ stockQty: null }),
      }),
    ]);

    expect(cells(0)).toEqual([
      '부천 창고',
      '-',
      '50개입 핑크',
      '50개입 핑크',
      '-',
      '10개',
      '-',
      '-',
      '-',
      '-',
      '2026-12-2801:42',
    ]);
    expect(cells(1)).toEqual([
      '부천 창고',
      '- >> 중국',
      '일회용 브러시',
      '50개입 핑크',
      '입고',
      '10개',
      '- >> 12,000원',
      '- >> 1,200원',
      '40 >> -',
      '-',
      '2026-12-2801:42',
    ]);
  });

  it('이름이 같은 다른 창고와 공급처로 바꿔도 전후를 보여 준다', async () => {
    await show([
      row({ after: side({ warehouseId: 'w-2', supplierId: 's-2' }) }),
    ]);

    expect(cells().slice(0, 2)).toEqual([
      '부천 창고 >> 부천 창고',
      '중국 >> 중국',
    ]);
  });

  it('이동은 금액을 - 로 보여 준다', async () => {
    await show([row({ type: 'move' })]);

    expect(cells().slice(4, 8)).toEqual(['이동', '10 >> 7개', '-', '1,200원']);
  });

  it('원가 권한이 없으면 금액과 원가 열이 없고, 원가만 고친 줄도 그대로 센다', async () => {
    mockCost = false;
    await show([
      row({ before: withoutCost(side()), after: withoutCost(side()) }),
    ]);

    expect(heads()).not.toContain('금액');
    expect(heads()).not.toContain('원가');
    expect(cells()).toEqual([
      '부천 창고',
      '중국',
      '일회용 브러시',
      '50개입 핑크',
      '입고',
      '10개',
      '40개',
      '박직원',
      '2026-12-2801:42',
    ]);
  });
});

describe('삭제된 입출고목록', () => {
  it('취소하기 전 수량을 보여 주고, 아래 줄에 누가 언제 무엇을 했는지 적는다', async () => {
    await show([removed()], 'delete');

    screen.getByRole('heading', { name: '삭제된 입출고목록' });
    screen.getByText(
      '전부 취소한 입출고 기록이에요. 취소한 기록은 되살릴 수 없어요.'
    );
    screen.getByRole('radiogroup', { name: '삭제일' });
    expect(load.mock.calls).toEqual([
      [
        {
          kind: 'delete',
          from: '2026-12-28',
          to: '2026-12-28',
          page: 1,
          limit: 20,
        },
      ],
    ]);
    expect(heads().slice(-2)).toEqual(['재고', '일자']);
    expect(cells(0)).toEqual([
      '부천 창고',
      '중국',
      '일회용 브러시',
      '50개입 핑크',
      '입고',
      '10개',
      '12,000원',
      '1,200원',
      '40 >> 30개',
      '2026-12-2800:02',
    ]);
    expect(cells(1)).toEqual([
      '취소한 사람 : 박직원 / 취소 시간 : 2026-12-28 01:42 / 작업 : 입고 취소',
    ]);
    expect(
      screen
        .getByText(/취소한 사람/)
        .closest('td')
        ?.getAttribute('colspan')
    ).toBe('10');
  });

  it('배포 전에 취소한 기록은 재고와 취소한 사람을 - 로 보여 준다', async () => {
    mockCost = false;
    await show(
      [
        removed({
          work: '이전 취소',
          actorId: null,
          before: withoutCost(side({ stockQty: null })),
          after: withoutCost(side({ quantity: 0, stockQty: null })),
        }),
      ],
      'delete'
    );

    expect(cells(0).slice(5)).toEqual(['10개', '-', '2026-12-2800:02']);
    expect(cells(1)).toEqual([
      '취소한 사람 : - / 취소 시간 : 2026-12-28 01:42 / 작업 : 이전 취소',
    ]);
    expect(
      screen
        .getByText(/취소한 사람/)
        .closest('td')
        ?.getAttribute('colspan')
    ).toBe('8');
  });
});

describe('기간과 검색', () => {
  const lastQuery = () => load.mock.lastCall?.[0];
  const today = { from: '2026-12-28', to: '2026-12-28' };

  it('한국 날짜로 오늘 고친 기록부터 보여 준다', async () => {
    await show([]);

    expect(
      screen
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent)
    ).toEqual(['전체', '오늘', '일주일', '한달', '임의기간']);
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: '오늘' }).checked
    ).toBe(true);
    expect(load.mock.calls).toEqual([
      [{ kind: 'edit', ...today, page: 1, limit: 20 }],
    ]);
    screen.getByText('기록이 없어요');
  });

  it('검색을 눌러야 조건이 바뀌고, 전체는 기간 없이 부른다', async () => {
    await show([]);
    await pick('전체');
    type('상품명, 옵션명, 공급처', '  글루 ');
    expect(load).toHaveBeenCalledTimes(1);

    await search();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(lastQuery()).toEqual({
      kind: 'edit',
      search: '글루',
      page: 1,
      limit: 20,
    });
  });

  it.each([
    ['일주일', '2026-12-22'],
    ['한달', '2026-11-29'],
  ])('%s은 목록과 같은 날부터 센다', async (name, from) => {
    await show([]);
    await pick(name);
    await search();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(lastQuery()).toMatchObject({ from, to: '2026-12-28' });
  });

  it('임의기간이 92일을 넘으면 부르지 않고 알린다', async () => {
    await show([]);
    await pick('임의기간');
    type('수정일 시작일', '2026-01-01');
    type('수정일 종료일', '2026-04-03');
    await search();

    expect(screen.getByRole('alert').textContent).toBe(
      '기간은 92일까지 볼 수 있어요'
    );
    expect(load).toHaveBeenCalledTimes(1);

    type('수정일 종료일', '2026-04-02');
    await search();
    await waitFor(() =>
      expect(lastQuery()).toMatchObject({
        from: '2026-01-01',
        to: '2026-04-02',
      })
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('같은 조건으로 다시 검색해도 새로 읽는다', async () => {
    await show([]);
    load.mockResolvedValue({ data: [row()], total: 1 });
    await search();

    await screen.findByText('총 1건');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('쪽을 넘기고, 다시 검색하면 첫 쪽부터 보여 준다', async () => {
    load.mockResolvedValue({ data: [row()], total: 45 });
    open();
    await screen.findByText('총 45건');
    await userEvent.click(screen.getByRole('button', { name: '다음 쪽' }));
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    await screen.findByText('10 >> 7');

    await search();
    await waitFor(() => expect(lastQuery()?.page).toBe(1));
  });

  it('보던 쪽이 없어지면 마지막 쪽을 보여 준다', async () => {
    load.mockImplementation(({ page }) =>
      Promise.resolve(
        page === 1 && load.mock.calls.length === 1
          ? { data: [row()], total: 21 }
          : { data: page === 1 ? [row()] : [], total: 20 }
      )
    );
    open();
    await screen.findByText('총 21건');
    await userEvent.click(screen.getByRole('button', { name: '다음 쪽' }));

    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(lastQuery()?.page).toBe(1);
    await screen.findByText('총 20건');
  });

  it('못 불러오면 건수와 빈 목록 대신 오류와 다시 시도를 보여 준다', async () => {
    load.mockRejectedValue(new Error('down'));
    open();
    await screen.findByText('목록을 불러오지 못했어요');
    expect(screen.queryByText(/^총/)).toBeNull();
    expect(screen.queryByText('기록이 없어요')).toBeNull();

    load.mockResolvedValue({ data: [row()], total: 1 });
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByText('총 1건');
  });
});

describe('열린 창을 단추로 다시 부르면', () => {
  const send = (init: MessageEventInit) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent('message', init));
    });
  const origin = window.location.origin;

  it('적다 만 조건은 두고 보던 조건 그대로 다시 읽는다', async () => {
    await show([row()]);
    await pick('전체');
    load.mockResolvedValue({ data: [], total: 0 });
    await send({ origin, data: REFRESH_EDITS });

    await screen.findByText('총 0건');
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls[1]).toEqual(load.mock.calls[0]);
  });

  it('다른 출처나 다른 내용은 듣지 않는다', async () => {
    await show([row()]);
    await send({ origin: 'https://other.example', data: REFRESH_EDITS });
    await send({ origin, data: 'other' });
    await send({ origin, data: { type: REFRESH_EDITS } });

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('권한이 없어졌으면 읽지 않는다', async () => {
    load.mockResolvedValue({ data: [row()], total: 1 });
    const view = open();

    await screen.findByText('총 1건');
    mockCanRead = false;
    view.rerender(ui());
    await send({ origin, data: REFRESH_EDITS });

    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('읽기 권한', () => {
  it('창을 연 뒤 권한이 사라지면 내역을 거두고 다시 찾지 않는다', async () => {
    load.mockResolvedValue({ data: [row()], total: 45 });
    const view = open();

    await screen.findByText('총 45건');
    mockCanRead = false;
    view.rerender(ui());

    screen.getByText('재고를 볼 권한이 없어요');
    expect(screen.queryByText('일회용 브러시')).toBeNull();
    expect(screen.queryByText(/^총/)).toBeNull();
    expect(screen.queryByRole('button', { name: '다음 쪽' })).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '검색' }).disabled
    ).toBe(true);

    fireEvent.submit(
      screen.getByRole('button', { name: '검색' }).closest('form') ??
        document.body
    );
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('권한을 확인하지 못한 동안에는 부르지 않고 거절과 다른 문구를 보인다', () => {
    mockCanRead = false;
    mockPermissionLoading = true;
    open();

    screen.getByText('권한을 아직 확인하지 못했어요');
    expect(load).not.toHaveBeenCalled();
  });
});

describe('인터넷이 끊겼을 때', () => {
  const NOTICE = '인터넷 연결을 확인해 주세요. 연결되면 이어서 불러와요';

  it.each([
    ['다른 조건', '전체'],
    ['같은 조건', '오늘'],
  ])(
    '%s으로 검색하면 이전 결과를 거두고, 연결되면 이어서 보여 준다',
    async (_name, period) => {
      load.mockResolvedValue({ data: [row()], total: 45 });
      open();
      await screen.findByText('총 45건');

      onlineManager.setOnline(false);
      await pick(period);
      await search();

      await screen.findByText(NOTICE);
      expect(screen.queryByText('일회용 브러시')).toBeNull();
      expect(screen.queryByText('총 45건')).toBeNull();
      expect(screen.queryByText('기록이 없어요')).toBeNull();
      expect(screen.queryByRole('button', { name: '다음 쪽' })).toBeNull();
      expect(load).toHaveBeenCalledTimes(1);

      load.mockResolvedValue({ data: [row()], total: 1 });
      act(() => onlineManager.setOnline(true));
      await screen.findByText('총 1건');
      expect(screen.queryByText(NOTICE)).toBeNull();
    }
  );
});

describe('새 창 열기', () => {
  const FEATURES = expect.stringContaining('width=');

  afterEach(() => window.history.replaceState(null, '', '/'));

  it.each(['edit', 'delete'] as const)(
    '%s 창을 이름 고정으로 열고, 이미 열려 있으면 앞으로 가져와 다시 읽게 한다',
    (kind) => {
      const name = `stockEventEditsWindow-${kind}`;
      const path = `/stock-event-edits-window?kind=${kind}`;
      const popup = jest.spyOn(window, 'open').mockReturnValue(window);
      const post = jest
        .spyOn(window, 'postMessage')
        .mockImplementation(() => {});
      const focus = jest.spyOn(window, 'focus').mockImplementation(() => {});

      openStockEventEdits(kind);
      expect(popup.mock.calls).toEqual([
        ['', name, FEATURES],
        [path, name, FEATURES],
      ]);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(post).not.toHaveBeenCalled();

      popup.mockClear();
      window.history.replaceState(null, '', path);
      openStockEventEdits(kind);
      expect(popup.mock.calls).toEqual([['', name, FEATURES]]);
      expect(focus).toHaveBeenCalledTimes(2);
      expect(post.mock.calls).toEqual([
        [REFRESH_EDITS, window.location.origin],
      ]);
    }
  );

  it.each(['?kind=delete', '?kind=unknown', ''])(
    '열린 창의 주소가 %p 로 바뀌어 있으면 수정된 목록으로 옮긴다',
    (query) => {
      const popup = jest.spyOn(window, 'open').mockReturnValue(window);

      jest.spyOn(window, 'focus').mockImplementation(() => {});
      window.history.replaceState(
        null,
        '',
        `/stock-event-edits-window${query}`
      );
      openStockEventEdits('edit');

      expect(popup.mock.calls.map(([url]) => url)).toEqual([
        '',
        '/stock-event-edits-window?kind=edit',
      ]);
    }
  );

  it('팝업이 막히면 알린다', () => {
    jest.spyOn(window, 'open').mockReturnValue(null);
    openStockEventEdits('delete');

    expect(toast.error).toHaveBeenCalledWith(
      '팝업이 막혀 삭제된 입출고목록을 열지 못했어요. 브라우저에서 팝업을 허용해 주세요'
    );
  });
});
