/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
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
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { inboundClient } from '@/lib/api/domains/inventory/inbound.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { warehousesClient } from '@/lib/api/domains/inventory/warehouses.client';
import { inventoryQueryKeys, useSimpleInbound } from '@/lib/services/inventory';
import type {
  InboundReceiptHistoryDto,
  PutawayPendingItemDto,
  StockEventRowDto,
  StockEventsResponseDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { lineStateOf } from '../../../inbound/lib/__fixtures__/line-state';
import { stockEventDetail } from '../../utils/__fixtures__/stock-event-detail';
import { kstToday } from '../../utils/event-row';
import { StockEvents } from './index';

jest.mock('next/navigation', () => {
  const react = jest.requireActual<typeof import('react')>('react');
  const listeners = new Set<() => void>();
  const replaceState = window.history.replaceState.bind(window.history);

  window.history.replaceState = (...args) => {
    replaceState(...args);
    listeners.forEach((listener) => listener());
  };

  return {
    useRouter: () => ({ push: jest.fn() }),
    usePathname: () => '/inventory/status/events',
    useSearchParams: () => {
      const search = react.useSyncExternalStore(
        (listener) => {
          listeners.add(listener);

          return () => listeners.delete(listener);
        },
        () => window.location.search
      );

      return react.useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: {
    receipts: jest.fn(),
    workLogs: jest.fn(),
    putawayPending: jest.fn(),
    simple: jest.fn(),
    cancel: jest.fn(),
    return: jest.fn(),
    lines: { memo: jest.fn(), state: jest.fn() },
  },
}));

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: {
    getStockEvents: jest.fn(),
    getStockEvent: jest.fn(),
    updateStockEvent: jest.fn(),
    cancelStockEvent: jest.fn(),
    getStockSummarySuppliers: jest.fn(),
  },
}));

jest.mock('@/lib/api/domains/inventory/suppliers.client', () => ({
  suppliersClient: {
    list: async () => ({ data: [], total: 0, page: 1, limit: 100 }),
  },
}));

jest.mock('@/lib/api/domains/inventory/purchase-orders.client', () => ({
  purchaseOrdersClient: { cancelReceiptLine: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/warehouses.client', () => ({
  warehousesClient: { getWarehouses: jest.fn() },
}));

jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => (id: string | null | undefined) =>
    id === 'u-1' ? '박직원' : '',
}));

jest.mock('@/lib/services/users/queries', () => ({
  STAFF_CANDIDATE_LIMIT: 1000,
  useAdminUsers: (_query: unknown, { enabled }: { enabled: boolean }) => ({
    data: enabled
      ? { data: [{ id: 'u-1', username: '박직원', loginId: 'park' }] }
      : undefined,
  }),
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;
let mockCanRead = true;
let mockCost = true;
let mockProfile = true;
let mockPermissionLoading = false;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: () => mockAllowed,
    blockedReason: () => (mockAllowed ? null : '권한이 없어요'),
    can: ([key]: string[]) => {
      if (key === 'inventory.cost.read') return mockCost;
      if (key === 'customer.profile.read') return mockProfile;

      return mockCanRead;
    },
    isPermissionLoading: mockPermissionLoading,
  }),
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const load = jest.mocked(stocksClient.getStockEvents);
const cancel = jest.mocked(stocksClient.cancelStockEvent);

const warehouse = (
  id: string,
  name: string,
  isSellable: boolean
): WarehouseDto => ({
  id,
  name,
  isSellable,
  acceptsReturns: false,
  type: 'domestic',
  location: '',
});

const row = (over: Partial<StockEventRowDto> = {}): StockEventRowDto => ({
  id: 'e-1',
  occurredAt: '2026-12-22T01:05:00.000Z',
  recordedAt: '2026-12-23T02:06:00.000Z',
  type: 'in',
  transitionType: 'RECEIVE',
  skuId: 'sku-1',
  skuName: '핑크',
  groupName: '필튜브',
  barcode: '10000000001',
  supplierId: 's-1',
  supplierName: '한국',
  warehouseId: W2,
  warehouseName: '부천 물류창고',
  locationCode: 'CC-03-02',
  locationName: 'CC-03-02',
  direction: 'in',
  quantity: 20,
  unitCost: 5000,
  amount: 100000,
  reason: '간편입고',
  actorId: 'u-1',
  receiptId: null,
  lineId: null,
  source: null,
  memo: null,
  noteStatus: 'none',
  hasNote: false,
  editable: false,
  lastEditId: null,
  ...over,
});

const rows = [
  row(),
  row({
    id: 'e-2',
    skuName: '블루',
    lastEditId: 'edit-2',
    type: 'adjust',
    transitionType: 'ADJUST_DOWN',
    direction: 'out',
    quantity: -2,
    amount: -10000,
    actorId: 'u-9',
    editable: true,
  }),
  row({
    id: 'e-3',
    skuName: '그린',
    type: 'out',
    transitionType: 'SHIP',
    direction: 'out',
    quantity: -1,
    unitCost: null,
    amount: null,
  }),
  row({
    id: 'e-4',
    skuName: '옐로',
    type: 'move',
    transitionType: 'MOVE',
    reason: 'putaway_internal_move',
    direction: 'move',
    quantity: 5,
    amount: null,
  }),
];

const totals = {
  inQty: 1200,
  outQty: 340,
  moveQty: 56,
  inAmount: 6000000,
  outAmount: 789000,
};

const pageOf = (data: StockEventRowDto[], total = data.length) => ({
  data,
  total,
  totals,
});

const refused = (statusCode: number, code: string, message: string) =>
  new CustomError({ message, statusCode, response: { code, message } });

const receipts = jest.mocked(inboundClient.receipts);
const pending = jest.mocked(inboundClient.putawayPending);
const saveMemo = jest.mocked(inboundClient.lines.memo);

const received = row({
  id: 'e-7',
  skuName: '회차',
  receiptId: 'r-1',
  lineId: 'l-1',
  source: 'direct',
  editable: true,
});

const receipt: InboundReceiptHistoryDto = {
  id: 'r-1',
  method: 'simple',
  warehouseId: W2,
  locationId: null,
  occurredAt: '2026-12-22T01:05:00.000Z',
  status: 'posted',
  totalQuantity: 3,
  journalId: null,
  actorId: 'u-1',
  createdAt: '2026-12-22T01:05:00.000Z',
  updatedAt: '2026-12-22T01:05:00.000Z',
  lines: [
    {
      id: 'l-1',
      receiptId: 'r-1',
      skuId: 'sku-1',
      quantity: 3,
      originLocationId: 'loc-1',
      originLocationCode: null,
      isStagingOrigin: true,
      pendingQty: 3,
      eventId: 'e-7',
      memo: null,
      returnedQty: 0,
      canceledQty: 0,
      putawayFromOriginQty: 0,
      source: 'direct',
      skuName: '회차',
      groupName: '필튜브',
      canCancel: true,
      cancelBlockReason: null,
      createdAt: '2026-12-22T01:05:00.000Z',
      updatedAt: '2026-12-22T01:05:00.000Z',
    },
  ],
};

const waiting = (
  over: Partial<PutawayPendingItemDto> = {}
): PutawayPendingItemDto => ({
  lineId: 'l-1',
  receiptId: 'r-1',
  skuId: 'sku-1',
  productName: '네일 파우더',
  skuName: 'Violet',
  skuCode: 'S-1',
  source: 'inbound_shipment',
  receivedQty: 50,
  pendingQty: 12,
  receivedAt: '2026-12-23T02:05:00.000Z',
  usualLocationCode: 'D-05-01',
  ...over,
});

const pendingPage = (
  items: PutawayPendingItemDto[],
  nextCursor: string | null = null
) => ({ items, nextCursor, total: items.length, truncated: !!nextCursor });

const many = (from: number, length: number) =>
  Array.from({ length }, (_, index) =>
    waiting({ lineId: `l-${from + index}`, skuName: `옵션 ${from + index}` })
  );

let client: QueryClient;

const ui = () => (
  <QueryClientProvider client={client}>
    <StockEvents />
  </QueryClientProvider>
);

function open(search = `?warehouseId=${W2}`) {
  window.history.replaceState(null, '', `/inventory/status/events${search}`);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
  });

  return render(ui());
}

function later<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

const cancelButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: '선택 취소' });
const confirmButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: '선택 취소' });
const reload = () =>
  act(() => client.invalidateQueries({ queryKey: inventoryQueryKeys.stocks }));

const lastQuery = () => load.mock.calls.at(-1)?.[0];
const press = (name: string | RegExp) =>
  userEvent.click(screen.getByRole('button', { name }));
const resultOf = async (done: string) => {
  await screen.findByText(done);

  return screen.getByRole('dialog');
};
const checks = () =>
  within(screen.getByRole('region', { name: '입출고 목록' }))
    .getAllByRole('checkbox')
    .slice(1);
const pickPeriod = (group: string, name: string) =>
  userEvent.click(
    within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', {
      name,
    })
  );
const more = () => press(/^확장필터/);

async function pickTwo() {
  await screen.findByText('핑크');

  const [first, second] = checks();

  await userEvent.click(first);
  await userEvent.click(second);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAllowed = true;
  mockCanRead = true;
  mockCost = true;
  mockProfile = true;
  mockPermissionLoading = false;
  window.localStorage.clear();
  load.mockResolvedValue(pageOf(rows));
  cancel.mockResolvedValue(undefined);
  receipts.mockResolvedValue({ total: 1, items: [receipt] });
  jest
    .mocked(inboundClient.workLogs)
    .mockResolvedValue({ total: 0, items: [] });
  load.mockReset();
  load.mockResolvedValue(pageOf(rows));
  jest.mocked(inboundClient.return).mockResolvedValue({ success: true });
  jest.mocked(inboundClient.cancel).mockResolvedValue({ success: true });
  saveMemo.mockResolvedValue({ success: true });
  jest.mocked(inboundClient.lines.state).mockResolvedValue(lineStateOf());
  jest
    .mocked(stocksClient.getStockEvent)
    .mockResolvedValue(stockEventDetail({ id: 'e-7' }));
  pending.mockReset();
  pending.mockResolvedValue(pendingPage([waiting()]));
  jest
    .mocked(stocksClient.getStockSummarySuppliers)
    .mockResolvedValue({ data: [{ id: 's-1', name: '한국' }] });
  jest
    .mocked(warehousesClient.getWarehouses)
    .mockResolvedValue([
      warehouse(W1, '중국 창고', false),
      warehouse(W2, '부천 물류창고', true),
    ]);
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  client.clear();
});

it.each([
  ['수정된 입출고목록', 'edit'],
  ['삭제된 입출고목록', 'delete'],
])('%s을 누르면 새 창으로 연다', async (name, kind) => {
  const popup = jest.spyOn(window, 'open').mockReturnValue(null);

  open();
  await press(name);

  expect(popup.mock.calls[0]?.[1]).toBe(`stockEventEditsWindow-${kind}`);
  popup.mockRestore();
});

describe('검색', () => {
  it('주소의 창고로 오늘 하루를 첫 쪽부터 부른다', async () => {
    open(`?warehouseId=${W1}`);

    await screen.findByText('핑크');
    expect(load).toHaveBeenCalledTimes(1);
    expect(lastQuery()).toEqual({
      warehouseId: W1,
      from: kstToday(),
      to: kstToday(),
      page: 1,
      limit: 20,
    });
  });

  it('주소에 창고가 없거나 모르는 창고면 모든 창고를 부른다', async () => {
    open('');

    await screen.findByText('핑크');
    expect(lastQuery()?.warehouseId).toBeUndefined();

    go('?warehouseId=99999999-9999-4999-8999-999999999999');
    await waitFor(() =>
      expect(warehousesClient.getWarehouses).toHaveBeenCalled()
    );
    await screen.findByText('핑크');
    expect(lastQuery()?.warehouseId).toBeUndefined();
  });

  it('기간이 둘 다 미지정이면 안내하고 부르지 않는다', async () => {
    open();

    await screen.findByText('핑크');
    await pickPeriod('입출고일', '미지정');
    await press('검색');

    expect(screen.getByRole('alert').textContent).toBe(
      '입출고일이나 입력일시 중 하나는 골라 주세요'
    );
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('입력일시만 골라도 부르고, 임의기간일 때만 날짜를 고친다', async () => {
    open();

    await screen.findByText('핑크');

    const from = screen.getByLabelText<HTMLInputElement>('입력일시 시작일');

    expect(from.disabled).toBe(true);
    await pickPeriod('입출고일', '미지정');
    await pickPeriod('입력일시', '오늘');
    expect(from.disabled).toBe(true);
    expect(from.value).toBe(kstToday());
    await press('검색');

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(lastQuery()).toEqual({
      warehouseId: W2,
      recordedFrom: kstToday(),
      recordedTo: kstToday(),
      page: 1,
      limit: 20,
    });

    await pickPeriod('입력일시', '임의기간 (최대3개월)');
    expect(
      screen.getByLabelText<HTMLInputElement>('입력일시 시작일').disabled
    ).toBe(false);
  });

  it('확장필터는 접혀 있고, 펼쳐 고른 값과 검색 기준을 함께 보낸다', async () => {
    open('');

    await screen.findByText('핑크');
    expect(screen.queryByLabelText('공급처')).toBeNull();
    await more();
    await screen.findByRole('option', { name: '한국' });
    await userEvent.selectOptions(screen.getByLabelText('공급처'), '한국');
    await userEvent.selectOptions(
      screen.getByLabelText('창고'),
      await screen.findByRole('option', { name: '중국 창고' })
    );
    await userEvent.selectOptions(screen.getByLabelText('입출고구분'), '출고');
    await userEvent.selectOptions(screen.getByLabelText('작업메모'), '처리중');
    await userEvent.selectOptions(screen.getByLabelText('작업자'), '박직원');
    await more();
    await userEvent.selectOptions(
      screen.getByLabelText('검색 기준'),
      '바코드번호'
    );
    await userEvent.type(screen.getByLabelText('검색어'), '1000{Enter}');

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(lastQuery()).toEqual({
      from: kstToday(),
      to: kstToday(),
      searchBy: 'barcode',
      search: '1000',
      supplierId: 's-1',
      warehouseId: W1,
      type: 'out',
      noteStatus: 'in_progress',
      actorId: 'u-1',
      page: 1,
      limit: 20,
    });
  });

  it('직원 목록을 볼 권한이 없으면 작업자를 고를 수 없다', async () => {
    mockProfile = false;
    open();

    await screen.findByText('핑크');
    await more();

    expect(screen.getByLabelText<HTMLSelectElement>('작업자').disabled).toBe(
      true
    );
  });

  it('구분과 검색어를 넣어 검색하면 첫 쪽부터 다시 부른다', async () => {
    load.mockResolvedValue(pageOf(rows, 45));
    open();

    await screen.findByText('핑크');
    await press('다음 쪽');
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    await screen.findByText('핑크');
    await more();
    fireEvent.change(screen.getByLabelText('입출고구분'), {
      target: { value: 'adjust' },
    });
    await userEvent.type(screen.getByLabelText('검색어'), '필튜브{Enter}');

    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(lastQuery()).toMatchObject({
      type: 'adjust',
      search: '필튜브',
      page: 1,
    });
  });

  it.each([
    ['2026-12-31', '2026-12-01', '시작일이 종료일보다 늦어요'],
    ['2026-09-30', '2026-12-31', '기간은 92일까지 볼 수 있어요'],
  ])('%s ~ %s 는 요청하지 않고 안내한다', async (from, to, text) => {
    open();

    await screen.findByText('핑크');
    await pickPeriod('입출고일', '임의기간 (최대3개월)');
    fireEvent.change(screen.getByLabelText('입출고일 시작일'), {
      target: { value: from },
    });
    fireEvent.change(screen.getByLabelText('입출고일 종료일'), {
      target: { value: to },
    });
    await press('검색');

    expect(screen.getByRole('alert').textContent).toContain(text);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('인터넷이 끊겼을 때', () => {
  const NOTICE = '인터넷 연결을 확인해 주세요. 연결되면 이어서 불러와요';

  it.each([
    ['다른 조건', '어제'],
    ['같은 조건', '오늘'],
  ])(
    '%s으로 검색하면 이전 줄과 합계를 거두고, 연결되면 이어서 보여 준다',
    async (_name, period) => {
      load.mockResolvedValue(pageOf([row(), received], 45));
      open();
      await screen.findByText('핑크');

      onlineManager.setOnline(false);
      await pickPeriod('입출고일', period);
      await press('검색');

      await screen.findByText(NOTICE);
      expect(screen.queryByText('핑크')).toBeNull();
      expect(screen.queryByRole('button', { name: /수정$/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /보기$/ })).toBeNull();
      expect(screen.queryByRole('button', { name: '다음 쪽' })).toBeNull();
      expect(screen.queryByText('조건에 맞는 기록이 없어요')).toBeNull();
      expect(screen.getByLabelText('합계').textContent).toBe(
        '총-건입고수량-출고수량-이동수량-총 입고금액-원총 출고금액-원'
      );
      expect(load).toHaveBeenCalledTimes(1);

      load.mockResolvedValue(pageOf([row({ skuName: '새 줄' })]));
      act(() => onlineManager.setOnline(true));
      await screen.findByText('새 줄');
      expect(screen.queryByText(NOTICE)).toBeNull();
    }
  );

  it('처음부터 끊겨 있으면 불러오는 모양 대신 까닭을 말한다', async () => {
    onlineManager.setOnline(false);
    open('');

    await screen.findByText(NOTICE);
  });
});

describe('다시 들어왔을 때', () => {
  it('다른 화면에서 입고하고 돌아오면 새 입고가 보인다', async () => {
    open();
    await screen.findByText('핑크');
    cleanup();

    const { result } = renderHook(() => useSimpleInbound(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    await act(() => result.current.mutateAsync({ warehouseId: W2, items: [] }));
    load.mockResolvedValue(pageOf([received]));
    render(ui());

    await screen.findByText('회차');
  });

  it('다른 곳에서 바뀐 목록도 다시 읽는다', async () => {
    open();
    await screen.findByText('핑크');
    cleanup();
    load.mockResolvedValue(pageOf([received]));
    render(ui());

    await screen.findByText('회차');
  });
});

describe('표', () => {
  const heads = () =>
    screen
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent)
      .filter(Boolean);
  const cells = (text: string) =>
    within(screen.getByText(text).closest('tr') ?? document.body)
      .getAllByRole('cell')
      .slice(1);

  it('칸을 시안 순서대로 보인다', async () => {
    open();

    await screen.findByText('핑크');

    expect(heads()).toEqual([
      '일자',
      '입력일시',
      '공급처',
      '상품명',
      '옵션명',
      '바코드번호',
      '구분',
      '입출고수량',
      '입출고금액',
      '창고',
      '위치',
      '작업구분',
      '작업자',
      '작업메모',
      '기능',
    ]);
    expect(screen.getAllByRole('columnheader')).toHaveLength(16);
  });

  it('줄마다 값을 보이고 모르는 값은 - 로 보인다', async () => {
    open();

    await screen.findByText('핑크');

    expect(cells('핑크').map((cell) => cell.textContent)).toEqual([
      '2026-12-22',
      '2026-12-2311:06',
      '한국',
      '필튜브',
      '핑크',
      '10000000001',
      '입고',
      '+20개',
      '+100,000원',
      '부천 물류창고',
      'CC-03-02',
      '입고',
      '박직원',
      '보기',
      '',
    ]);
    expect(
      cells('블루')
        .map((cell) => cell.textContent)
        .slice(6)
    ).toEqual([
      '조정',
      '-2개',
      '-10,000원',
      '부천 물류창고',
      'CC-03-02',
      '재고 조정',
      '-',
      '보기',
      '✎ 수정',
    ]);
    expect(cells('그린')[8].textContent).toBe('-');
  });

  it('들어온 수량은 빨강, 나간 수량은 파랑, 이동은 색이 없다', async () => {
    open();

    const color = async (text: string) =>
      (await screen.findByText(text)).className;

    expect(await color('+20개')).toContain('text-[#e3231b]');
    expect(await color('-1개')).toContain('text-[#0000e6]');
    expect(await color('5개')).not.toContain('text-');
  });

  it('메모가 있는 줄만 보기 단추를 파랗게 한다', async () => {
    load.mockResolvedValue(
      pageOf([row(), row({ id: 'e-9', skuName: '메모', hasNote: true })])
    );
    open();

    await screen.findByText('핑크');

    const note = (text: string) =>
      within(screen.getByText(text).closest('tr') ?? document.body).getByRole(
        'button',
        { name: /작업메모 보기$/ }
      ).className;

    expect(note('메모')).toContain('border-[#1a5fa8]');
    expect(note('핑크')).not.toContain('border-[#1a5fa8]');
  });

  it('고칠 권한이 없으면 수정 단추가 없다', async () => {
    mockAllowed = false;
    open();

    await screen.findByText('블루');
    expect(screen.queryByRole('button', { name: /수정$/ })).toBeNull();
  });

  it('합계는 보이는 줄이 아니라 응답의 수량과 금액이다', async () => {
    load.mockResolvedValue(pageOf(rows, 45));
    open();

    await screen.findByText('핑크');

    expect(screen.getByLabelText('합계').textContent).toBe(
      '총45건입고수량1,200출고수량340이동수량56총 입고금액6,000,000원총 출고금액789,000원'
    );
  });

  it('원가 권한이 없으면 금액 칸과 금액 합계가 없다', async () => {
    mockCost = false;

    const { inAmount: _in, outAmount: _out, ...quantities } = totals;

    load.mockResolvedValue({
      data: rows.map(({ unitCost: _cost, amount: _amount, ...rest }) => rest),
      total: 4,
      totals: quantities,
    });
    open();

    await screen.findByText('핑크');

    expect(heads()).not.toContain('입출고금액');
    expect(screen.getAllByRole('columnheader')).toHaveLength(15);
    expect(screen.getByLabelText('합계').textContent).toBe(
      '총4건입고수량1,200출고수량340이동수량56'
    );
  });

  it('이 화면에서 취소할 수 없는 줄은 고를 수 없다', async () => {
    open();

    await screen.findByText('핑크');

    expect(checks().map((box) => box.hasAttribute('disabled'))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});

describe('선택 취소', () => {
  it('두 건을 확인 뒤 하나씩 취소하고 목록과 재고 현황을 한 번만 다시 읽는다', async () => {
    open();
    client.setQueryData(inventoryQueryKeys.stockSummaryByGroup({}), {
      data: [],
    });

    await pickTwo();
    await press('선택 취소');

    screen.getByText('고른 기록 2건을 취소할까요?');

    await press('선택 취소');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '2건을 취소했어요. 삭제된 입출고목록에 남아요'
      )
    );
    expect(cancel.mock.calls.map(([data]) => data)).toEqual([
      { eventId: 'e-1', lastEditId: null },
      { eventId: 'e-2', lastEditId: 'edit-2' },
    ]);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(load).toHaveBeenCalledTimes(2);
    expect(
      client.getQueryState(inventoryQueryKeys.stockSummaryByGroup({}))
        ?.isInvalidated
    ).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('마지막 쪽의 마지막 기록을 취소하면 남은 마지막 쪽으로 옮긴다', async () => {
    load.mockImplementation(async ({ page }) =>
      page === 2 && cancel.mock.calls.length === 0
        ? pageOf([rows[0]], 21)
        : pageOf(page === 2 ? [] : rows, cancel.mock.calls.length ? 20 : 21)
    );
    open();

    await screen.findByText('핑크');
    await press('다음 쪽');
    await waitFor(() => expect(checks()).toHaveLength(1));
    await userEvent.click(checks()[0]);
    await press('선택 취소');
    await press('선택 취소');

    await screen.findByText('블루');
    expect(lastQuery()?.page).toBe(1);
    expect(pageNumber()).toBe('1');
  });

  it('취소하면 상품의 재고 요약도 다시 읽게 한다', async () => {
    open();

    const summary = inventoryQueryKeys.skuStockSummary('sku-1');

    client.setQueryData(summary, {});
    client.setQueryData(inventoryQueryKeys.sku('sku-1'), {});
    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');

    await waitFor(() =>
      expect(client.getQueryState(summary)?.isInvalidated).toBe(true)
    );
    expect(
      client.getQueryState(inventoryQueryKeys.sku('sku-1'))?.isInvalidated
    ).toBe(false);
  });

  it('서버가 거절한 기록은 결과 창에 이유를 보인다', async () => {
    cancel
      .mockRejectedValueOnce(
        refused(409, 'STOCK_EVENT_ALREADY_REVERSED', 'already reversed')
      )
      .mockRejectedValueOnce(
        refused(
          409,
          'SHIPMENT_DISPATCH_REVERSAL_REQUIRES_RECALL',
          'Shipment dispatch events can only be reversed'
        )
      );
    open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');

    const result = await resultOf('0건 완료');

    expect(result.textContent).toContain(
      '필튜브 · 핑크 · 이미 취소된 기록이에요'
    );
    expect(result.textContent).toContain(
      '필튜브 · 블루 · 송장 발송으로 나간 기록은 여기서 취소할 수 없어요'
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('응답을 모르면 취소됐는지 확인하지 못했다고 알린다', async () => {
    cancel.mockRejectedValueOnce(refused(503, 'UNAVAILABLE', 'down'));
    open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');

    const result = await resultOf('1건 완료');

    expect(result.textContent).toContain(
      '필튜브 · 핑크 · 응답을 받지 못해 취소됐는지 확인하지 못했어요'
    );
  });

  it('고른 뒤 목록이 바뀌어도 고른 때의 수정 번호를 보내고, 거절된 줄은 결과 창에 남긴다', async () => {
    const message = '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요';

    open();
    await screen.findByText('핑크');
    await userEvent.click(checks()[0]);
    load.mockResolvedValue(
      pageOf([row({ quantity: 50, lastEditId: 'edit-9' }), ...rows.slice(1)])
    );
    await reload();
    await screen.findByText('+50개');
    await userEvent.click(checks()[1]);
    cancel.mockRejectedValueOnce(refused(409, 'CONFLICT', message));
    await press('선택 취소');
    await press('선택 취소');

    const result = await resultOf('1건 완료');

    expect(cancel.mock.calls[0][0]).toEqual({
      eventId: 'e-1',
      lastEditId: null,
    });
    expect(result.textContent).toContain(`필튜브 · 핑크 · ${message}`);
  });

  it('응답을 잃었어도 기록이 없어졌으면 취소한 것으로 센다', async () => {
    cancel.mockRejectedValueOnce(refused(503, 'UNAVAILABLE', 'down'));
    jest
      .mocked(stocksClient.getStockEvent)
      .mockRejectedValueOnce(
        refused(404, 'NOT_FOUND', '기록을 찾을 수 없어요')
      );
    open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '2건을 취소했어요. 삭제된 입출고목록에 남아요'
      )
    );
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('403 을 받으면 남은 취소는 보내지 않는다', async () => {
    cancel.mockRejectedValueOnce(refused(403, 'FORBIDDEN', 'Forbidden'));
    open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');

    const result = await resultOf('0건 완료');

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result.textContent).toContain(
      '필튜브 · 핑크 · 취소할 권한이 없어요'
    );
    expect(result.textContent).toContain(
      '필튜브 · 블루 · 권한이 없어 취소하지 않았어요'
    );
  });

  it('수정 번호가 없는 옛 응답이면 보내지 않고, 고른 뒤 새로 생겨도 채우지 않는다', async () => {
    load.mockResolvedValue(
      pageOf([row({ lastEditId: undefined }), ...rows.slice(1)])
    );
    open();
    await screen.findByText('핑크');
    await userEvent.click(checks()[0]);
    load.mockResolvedValue(
      pageOf([row({ quantity: 50, lastEditId: 'edit-9' }), ...rows.slice(1)])
    );
    await reload();
    await screen.findByText('+50개');
    await userEvent.click(checks()[1]);
    await press('선택 취소');
    await press('선택 취소');

    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
    expect(cancel.mock.calls.map(([data]) => data)).toEqual([
      { eventId: 'e-1', lastEditId: undefined },
      { eventId: 'e-2', lastEditId: 'edit-2' },
    ]);
  });

  it('조정 권한이 없으면 선택 칸과 선택 건수와 선택 취소를 숨긴다', async () => {
    mockAllowed = false;
    load.mockResolvedValue(pageOf([row(), received]));
    open();
    await screen.findByText('핑크');

    expect(
      screen
        .getAllByRole('checkbox')
        .map((box) => box.closest('label')?.textContent)
    ).toEqual(['선반에 안 넣은 것만']);
    screen.getByText('2건');
    expect(screen.queryByText(/^선택 \d/)).toBeNull();
    expect(screen.queryByRole('button', { name: '선택 취소' })).toBeNull();

    await userEvent.click(screen.getByText('회차'));
    await screen.findByRole('dialog', { name: '입고 상세' });
  });

  it('결과 창은 건 단위로 센다', async () => {
    cancel.mockRejectedValueOnce(refused(503, 'UNAVAILABLE', 'down'));
    open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');

    const result = await resultOf('1건 완료');

    expect(result.textContent).toContain('1건은 끝내지 못했어요');
  });

  it('첫 취소가 끝나기 전에는 두 번째를 보내지 않는다', async () => {
    const first = later<void>();

    cancel.mockReturnValueOnce(first.promise);
    open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');

    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(cancel).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve());
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
  });

  it('확인 창을 연 뒤 고른 대상이 바뀌면 하나도 보내지 않고 다시 고르게 한다', async () => {
    open();

    await pickTwo();
    await press('선택 취소');
    load.mockResolvedValue(pageOf([rows[0], rows[2], rows[3]]));
    await reload();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    await press('선택 취소');

    expect(cancel).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      '고른 기록이 바뀌었어요. 다시 골라 주세요'
    );
  });

  it('확인 창을 연 뒤 대상이 모두 사라지면 취소하기를 끈다', async () => {
    open();

    await pickTwo();
    await press('선택 취소');
    load.mockResolvedValue(pageOf([rows[2], rows[3]]));
    await reload();
    await waitFor(() => expect(screen.queryByText('핑크')).toBeNull());

    expect(confirmButton().disabled).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('다시 읽는 동안에는 전체 선택과 선택 취소가 막힌다', async () => {
    const next = later<StockEventsResponseDto>();

    open();

    await screen.findByText('핑크');
    load.mockReturnValueOnce(next.promise);
    act(() => {
      void client.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
    });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));

    expect(cancelButton().disabled).toBe(true);

    await act(async () => next.resolve(pageOf(rows)));
    await screen.findByText('핑크');
    expect(cancelButton().disabled).toBe(true);
    expect(
      checks().every((box) => box.getAttribute('aria-checked') !== 'true')
    ).toBe(true);
  });

  it('다시 읽기가 실패하면 옛 줄을 보이지 않는다', async () => {
    open();

    await screen.findByText('핑크');
    load.mockRejectedValue(refused(403, 'FORBIDDEN', 'Forbidden'));
    await reload();

    await waitFor(() => expect(screen.queryByText('핑크')).toBeNull());
    expect(screen.getByText('목록을 불러오지 못했어요')).toBeTruthy();
  });

  it('재고 읽기 권한이 사라지면 목록과 확인 창을 거둔다', async () => {
    const view = open();

    await pickTwo();
    await press('선택 취소');
    mockCanRead = false;
    view.rerender(ui());

    expect(screen.queryByText('핑크')).toBeNull();
    expect(screen.queryByText('고른 기록 2건을 취소할까요?')).toBeNull();
    expect(screen.getByText('재고를 볼 권한이 없어요')).toBeTruthy();
  });

  it('옛 목록을 보이는 동안에는 쪽을 옮기지 않는다', async () => {
    const next = later<StockEventsResponseDto>();

    load.mockResolvedValue(pageOf(rows, 200));
    open();

    await screen.findByText('핑크');
    load.mockReturnValueOnce(next.promise);
    await userEvent.type(screen.getByLabelText('검색어'), '필튜브{Enter}');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await press('다음 쪽');

    expect(load.mock.calls.map(([query]) => query.page)).toEqual([1, 1]);

    await act(async () => next.resolve(pageOf(rows, 3)));
  });

  it('다시 읽는 동안 모두 선택을 눌러도 고른 것이 그대로다', async () => {
    const next = later<StockEventsResponseDto>();

    open();

    await screen.findByText('핑크');
    await userEvent.click(checks()[0]);
    load.mockReturnValueOnce(next.promise);
    act(() => {
      void client.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
    });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    const all = screen.getByRole<HTMLButtonElement>('checkbox', {
      name: '모두 선택',
    });

    expect(all.disabled).toBe(true);
    fireEvent.click(all);

    await act(async () => next.resolve(pageOf(rows)));
    await screen.findByText('핑크');
    expect(checks()[0].getAttribute('aria-checked')).toBe('true');
    expect(cancelButton().disabled).toBe(false);
  });

  it('읽기 권한이 사라지면 검색을 보내지 않는다', async () => {
    const view = open();

    await screen.findByText('핑크');
    mockCanRead = false;
    view.rerender(ui());
    fireEvent.submit(
      screen.getByLabelText('검색어').closest('form') ?? document.body
    );

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '검색' }).disabled
    ).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('읽기 권한이 사라지면 결과 창의 이름도 거둔다', async () => {
    cancel.mockRejectedValueOnce(refused(503, 'UNAVAILABLE', 'down'));

    const view = open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');
    await resultOf('1건 완료');
    mockCanRead = false;
    view.rerender(ui());

    expect(screen.queryByText(/필튜브 · 핑크/)).toBeNull();
  });

  it('권한을 확인하지 못한 동안에는 거절과 다른 문구를 보인다', () => {
    mockCanRead = false;
    mockPermissionLoading = true;
    open();

    expect(screen.getByText('권한을 아직 확인하지 못했어요')).toBeTruthy();
    expect(screen.queryByText('재고를 볼 권한이 없어요')).toBeNull();
  });

  it('옛 목록을 보이는 동안에는 쪽 번호를 직접 넣을 수 없다', async () => {
    const next = later<StockEventsResponseDto>();

    load.mockResolvedValue(pageOf(rows, 200));
    open();

    await screen.findByText('핑크');
    load.mockReturnValueOnce(next.promise);
    await userEvent.type(screen.getByLabelText('검색어'), '필튜브{Enter}');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    const pageInput = screen.getByLabelText<HTMLInputElement>('쪽 번호');

    expect(pageInput.disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '다음 쪽' })
        .disabled
    ).toBe(true);

    await act(async () => next.resolve(pageOf(rows, 3)));
    await waitFor(() => expect(pageInput.disabled).toBe(false));
    expect(pageInput.value).toBe('1');
  });

  it('적치·회송 기록은 고를 수 없고 섞어 골라도 보내지 않는다', async () => {
    load.mockResolvedValue(
      pageOf([
        row(),
        row({
          id: 'e-5',
          skuName: '적치',
          type: 'move',
          transitionType: 'MOVE',
          reason: 'putaway_internal_move',
        }),
        row({
          id: 'e-6',
          skuName: '회송',
          type: 'adjust',
          transitionType: 'ADJUST_DOWN',
          reason: 'RETURN',
        }),
      ])
    );
    open();

    await screen.findByText('핑크');
    expect(checks().map((box) => box.hasAttribute('disabled'))).toEqual([
      false,
      true,
      true,
    ]);
    screen.getByRole('checkbox', {
      name: '필튜브 적치 선택, 물류앱 적치에서 취소하는 기록이에요',
    });
    screen.getByRole('checkbox', {
      name: '필튜브 회송 선택, 회송 기록은 취소할 수 없어요',
    });

    await userEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    await press('선택 취소');
    screen.getByText('고른 기록 1건을 취소할까요?');
    await press('선택 취소');

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(cancel.mock.calls.map(([data]) => data.eventId)).toEqual(['e-1']);
  });

  it('취소 중 화면을 떠나면 토스트에 이름 없이 건수만 남긴다', async () => {
    const first = later<void>();

    cancel.mockReturnValueOnce(first.promise);

    const view = open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    view.unmount();

    await act(async () => first.resolve(undefined));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '선택 취소: 1건을 취소했어요. 1건은 끝내지 못했어요'
      )
    );
    expect(
      jest
        .mocked(toast.error)
        .mock.calls.some(([text]) => String(text).includes('필튜브'))
    ).toBe(false);
  });

  it('입고 회차 기록은 고를 수 없고 링크 없이 상세 단추를 보인다', async () => {
    load.mockResolvedValue(pageOf([row(), received]));
    open();

    await screen.findByText('핑크');

    expect(checks().map((box) => box.getAttribute('aria-label'))).toEqual([
      '필튜브 핑크 선택',
      '필튜브 회차 선택, 입고 상세에서 취소하는 기록이에요',
    ]);
    expect(checks()[1].hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('link')).toBeNull();
    expect(
      screen
        .getAllByRole('button', { name: /상세$/ })
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['필튜브 회차 상세']);

    await userEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    await press('선택 취소');
    screen.getByText('고른 기록 1건을 취소할까요?');
    screen.getByText('취소하면 목록에서 빠지고 삭제된 입출고목록에 남아요.');
    await press('선택 취소');

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(cancel.mock.calls.map(([data]) => data.eventId)).toEqual(['e-1']);
  });
});

const detail = () => screen.findByRole('dialog', { name: '입고 상세' });
const noDetail = () =>
  expect(screen.queryByRole('dialog', { name: '입고 상세' })).toBeNull();
const onlyPending = () =>
  screen.getByRole<HTMLInputElement>('checkbox', {
    name: '선반에 안 넣은 것만',
  });

const go = (search: string) =>
  act(() =>
    window.history.replaceState(null, '', `/inventory/status/events${search}`)
  );
const pageNumber = () =>
  screen.getByLabelText<HTMLInputElement>('쪽 번호').value;

const lineOf = (
  over: Partial<InboundReceiptHistoryDto['lines'][number]>
): InboundReceiptHistoryDto => ({
  ...receipt,
  lines: receipt.lines.map((line) => ({ ...line, ...over })),
});

const ACTIONS = [
  ['회송', '회송', '회송', 'direct'],
  ['취소', '입고 취소', '입고 취소', 'direct'],
  ['취소', '입고 취소', '입고 취소', 'purchase_order'],
  ['메모', '메모 수정', '저장', 'direct'],
] as const;

async function runAction(action: string, title: string, submit: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `필튜브 회차 ${action}` })
  );

  const dialog = await screen.findByRole('dialog', { name: title });

  const button = within(dialog).getByRole<HTMLButtonElement>('button', {
    name: submit,
  });

  await waitFor(() => expect(button.disabled).toBe(false));
  await userEvent.click(button);
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
}

describe('상세에서 바꾼 뒤', () => {
  it.each(ACTIONS)(
    '%s(%s·%s·%s) 하면 상세와 두 목록이 새 값으로 바뀐다',
    async (action, title, submit, source) => {
      receipts.mockResolvedValue({ total: 1, items: [lineOf({ source })] });
      pending.mockResolvedValue(pendingPage([waiting()]));
      load.mockResolvedValue(pageOf([received]));
      open();
      await screen.findByText('회차');
      await userEvent.click(onlyPending());
      await userEvent.click(await screen.findByText('Violet'));
      await screen.findByText('함께 입고한 상품 1개');

      load.mockResolvedValue(pageOf([{ ...received, barcode: '바뀐 줄' }]));
      pending.mockResolvedValue(pendingPage([]));
      receipts.mockResolvedValue({
        total: 1,
        items: [lineOf({ source, memo: '바뀐 상세' })],
      });
      await runAction(action, title, submit);

      await screen.findByText('메모: 바뀐 상세');
      await userEvent.keyboard('{Escape}');
      await waitFor(noDetail);
      await screen.findByText('선반에 안 넣은 물건이 없어요');

      await userEvent.click(onlyPending());
      await screen.findByText('바뀐 줄');
    }
  );

  it.each(ACTIONS)(
    '%s(%s·%s·%s) 전에 시작한 목록 조회가 늦게 끝나도 새 목록이 남는다',
    async (action, title, submit, source) => {
      const slow = later<StockEventsResponseDto>();

      receipts.mockResolvedValue({ total: 1, items: [lineOf({ source })] });
      load.mockReturnValueOnce(slow.promise);
      load.mockResolvedValue(pageOf([{ ...received, barcode: '새 목록' }]));
      open(`?warehouseId=${W2}&receiptId=r-1&lineId=l-1`);
      await runAction(action, title, submit);
      await act(async () =>
        slow.resolve(pageOf([{ ...received, barcode: '옛 목록' }]))
      );

      await screen.findByText('새 목록');
      expect(screen.queryByText('옛 목록')).toBeNull();
      expect(load).toHaveBeenCalledTimes(2);
    }
  );
});

describe('수정과 보기 창', () => {
  const edit = '필튜브 회차 수정';

  beforeEach(() => load.mockResolvedValue(pageOf([received, row()], 45)));

  it('수정과 작업메모 보기가 그 기록의 창을 연다', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: edit }));
    await screen.findByRole('dialog', { name: '입고내역수정' });
    expect(stocksClient.getStockEvent).toHaveBeenCalledWith('e-7');
    noDetail();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await press('필튜브 회차 작업메모 보기');
    await screen.findByRole('dialog', { name: '작업메모' });
  });

  it('내역은 창을 닫고 그 기록만 보이고, 전체 목록 보기는 보던 쪽으로 돌아온다', async () => {
    open();
    await screen.findByText('회차');
    await press('다음 쪽');
    await waitFor(() => expect(lastQuery()?.page).toBe(2));

    const before = lastQuery();

    await userEvent.click(await screen.findByRole('button', { name: edit }));
    load.mockResolvedValue(pageOf([received]));
    await userEvent.click(await screen.findByRole('button', { name: '내역' }));

    await waitFor(() =>
      expect(lastQuery()).toEqual({ eventId: 'e-7', page: 1, limit: 20 })
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.queryByText('핑크')).toBeNull());

    load.mockResolvedValue(pageOf([received, row()], 45));
    await press('전체 목록 보기');
    await screen.findByText('핑크');
    expect(lastQuery()).toEqual(before);
    expect(screen.queryByRole('button', { name: '전체 목록 보기' })).toBeNull();
  });

  it.each([
    [edit, '입고내역수정'],
    ['필튜브 회차 작업메모 보기', '작업메모'],
  ])('%s 창을 닫으면 그 단추로 초점이 돌아간다', async (name, title) => {
    open();
    await userEvent.click(await screen.findByRole('button', { name }));
    await screen.findByRole('dialog', { name: title });
    await userEvent.keyboard('{Escape}');

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name }))
    );
  });

  it('삭제해서 줄이 없어지면 목록으로 초점이 간다', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: edit }));

    const remove = await screen.findByRole('button', { name: '삭제' });

    load.mockResolvedValue(pageOf([row()]));
    await userEvent.click(remove);

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: edit })).toBeNull()
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('region', { name: '입출고 목록' })
      )
    );
  });

  it('한 기록만 보다가 검색하면 전체 목록에서 찾는다', async () => {
    open();
    await userEvent.click(await screen.findByRole('button', { name: edit }));
    await userEvent.click(await screen.findByRole('button', { name: '내역' }));
    await waitFor(() => expect(lastQuery()?.eventId).toBe('e-7'));
    await press('검색');

    await waitFor(() => expect(lastQuery()?.eventId).toBeUndefined());
  });
});

describe('주소와 초점', () => {
  it('주소가 바뀌면 눌러 연 상세를 비우고 주소의 입고를 연다', async () => {
    load.mockResolvedValue(pageOf([received]));
    open();
    await userEvent.click(await screen.findByText('회차'));
    await userEvent.click(
      await screen.findByRole('button', { name: '필튜브 회차 메모' })
    );
    await screen.findByRole('dialog', { name: '메모 수정' });

    receipts.mockResolvedValue({
      total: 1,
      items: [{ ...lineOf({ skuName: '다른 입고' }), id: 'r-2' }],
    });
    go(`?warehouseId=${W2}&receiptId=r-2&lineId=l-1`);

    await within(await detail()).findByText('다른 입고');
    expect(receipts.mock.calls.at(-1)?.[0]?.receiptId).toBe('r-2');
    expect(screen.queryByRole('dialog', { name: '메모 수정' })).toBeNull();

    go(`?warehouseId=${W2}`);
    await waitFor(noDetail);
  });

  it('창고가 바뀌면 눌러 연 상세를 닫고 그 창고의 목록을 보인다', async () => {
    load.mockResolvedValue(pageOf([received]));
    open();
    await userEvent.click(await screen.findByText('회차'));
    await detail();

    load.mockResolvedValue(pageOf([row({ skuName: '중국' })]));
    go(`?warehouseId=${W1}`);

    await waitFor(noDetail);
    await screen.findByText('중국');
    expect(lastQuery()?.warehouseId).toBe(W1);
  });

  it('닫을 때 주소의 해시를 지킨다', async () => {
    open(`?warehouseId=${W2}&receiptId=r-1#list`);
    await detail();
    await userEvent.keyboard('{Escape}');

    await waitFor(() =>
      expect(window.location.search + window.location.hash).toBe(
        `?warehouseId=${W2}#list`
      )
    );
  });

  it.each(['줄', '단추'])(
    '%s 로 연 상세를 닫으면 그 줄의 상세 단추로 돌아간다',
    async (from) => {
      load.mockResolvedValue(pageOf([row(), received]));
      open();

      const name = '필튜브 회차 상세';

      await userEvent.click(
        from === '줄'
          ? await screen.findByText('회차')
          : await screen.findByRole('button', { name })
      );
      await detail();
      await userEvent.keyboard('{Escape}');
      await waitFor(noDetail);

      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole('button', { name })
        )
      );
    }
  );

  it('안 넣은 목록에서도 연 줄의 상세 단추로 돌아간다', async () => {
    open();
    await screen.findByText('핑크');
    await userEvent.click(onlyPending());
    await userEvent.click(await screen.findByText('Violet'));
    await detail();
    await userEvent.keyboard('{Escape}');

    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe(
        '네일 파우더 Violet 상세'
      )
    );
  });

  it.each(['입출고', '안 넣은'])(
    '%s 목록에서 연 줄이 사라지면 목록에 초점을 두고, 줄이 다시 나와도 뺏지 않는다',
    async (list) => {
      const onPending = list === '안 넣은';
      const show = (there: boolean) => {
        load.mockResolvedValue(pageOf(there ? [received] : []));
        pending.mockResolvedValue(pendingPage(there ? [waiting()] : []));
      };
      const reloadAll = async () => {
        await reload();
        await act(() =>
          client.invalidateQueries({ queryKey: inventoryQueryKeys.inbounds })
        );
      };

      show(true);
      open();
      await screen.findByText('회차');

      if (onPending) await userEvent.click(onlyPending());

      await userEvent.click(
        await screen.findByText(onPending ? 'Violet' : '회차')
      );
      await detail();
      show(false);
      await reloadAll();
      await userEvent.keyboard('{Escape}');
      await waitFor(noDetail);

      const region = screen.getByRole('region', { name: '입출고 목록' });

      await waitFor(() => expect(document.activeElement).toBe(region));
      expect(region.className).toContain('focus-visible:ring-2');

      show(true);
      await reloadAll();
      await screen.findByText(onPending ? 'Violet' : '회차');
      expect(document.activeElement).toBe(region);
    }
  );

  it('닫을 때 목록을 다시 읽는 중이면 줄이 돌아온 뒤 초점을 주되 옮겨 간 초점은 뺏지 않는다', async () => {
    load.mockResolvedValue(pageOf([received]));
    open();

    for (const moved of [false, true]) {
      const slow = later<StockEventsResponseDto>();

      await userEvent.click(await screen.findByText('회차'));
      await detail();
      load.mockReturnValueOnce(slow.promise);
      act(() => {
        void client.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
      });
      await waitFor(() =>
        expect(screen.queryByText('회차', { selector: 'td' })).toBeNull()
      );
      await userEvent.keyboard('{Escape}');
      await waitFor(noDetail);

      const search = screen.getByLabelText('검색어');

      if (moved) act(() => search.focus());

      await act(async () => slow.resolve(pageOf([received])));

      const button = await screen.findByRole('button', {
        name: '필튜브 회차 상세',
      });

      await waitFor(() =>
        expect(document.activeElement).toBe(moved ? search : button)
      );
    }
  });
});

describe('입고 상세', () => {
  it('입고 줄을 누르면 그 자리에서 그 회차가 열린다', async () => {
    load.mockResolvedValue(pageOf([received]));
    open();

    await userEvent.click(await screen.findByText('회차'));

    await within(await detail()).findByText('함께 입고한 상품 1개');
    expect(receipts.mock.calls.at(-1)?.[0]).toEqual({
      warehouseId: W2,
      receiptId: 'r-1',
      status: 'all',
      limit: 1,
    });
    expect(
      screen
        .getByRole('listitem', { current: true })
        .textContent?.includes('회차')
    ).toBe(true);
  });

  it('상세 단추를 키보드로 눌러 열 수 있다', async () => {
    load.mockResolvedValue(pageOf([received]));
    open();

    (await screen.findByRole('button', { name: '필튜브 회차 상세' })).focus();
    await userEvent.keyboard('{Enter}');

    expect(await screen.findAllByRole('dialog')).toHaveLength(1);
  });

  it('모든 창고를 볼 때도 그 줄의 창고로 상세를 연다', async () => {
    load.mockResolvedValue(pageOf([{ ...received, warehouseId: W1 }]));
    open('');

    await userEvent.click(await screen.findByText('회차'));
    await detail();
    expect(receipts.mock.calls.at(-1)?.[0]?.warehouseId).toBe(W1);
  });

  it('입고가 아닌 줄과 체크박스 칸은 열지 않는다', async () => {
    load.mockResolvedValue(pageOf([row(), received]));
    open();

    await userEvent.click(await screen.findByText('핑크'));
    noDetail();

    await userEvent.click(checks()[0]);
    noDetail();

    const box = screen.getByRole('checkbox', {
      name: '필튜브 회차 선택, 입고 상세에서 취소하는 기록이에요',
    });

    fireEvent.click(box);
    fireEvent.click(box.closest('td') ?? document.body);
    noDetail();
    expect(receipts).not.toHaveBeenCalled();
  });

  it('입고 기본 자리는 입고존으로 보인다', async () => {
    load.mockResolvedValue(
      pageOf([
        {
          ...received,
          locationCode: 'zone-inbound-default',
          locationName: '입고존',
        },
      ])
    );
    open();

    await screen.findByText('회차');
    screen.getByText('입고존');
    expect(screen.queryByText('zone-inbound-default')).toBeNull();
  });

  it('상세에서 메모를 저장하면 뒤 목록도 다시 읽는다', async () => {
    saveMemo.mockResolvedValue({ success: true });
    load.mockResolvedValue(pageOf([received]));
    open();

    await userEvent.click(await screen.findByText('회차'));
    await userEvent.click(
      await screen.findByRole('button', { name: '필튜브 회차 메모' })
    );
    await userEvent.type(screen.getByRole('textbox', { name: /메모/ }), '확인');
    await press('저장');

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(receipts).toHaveBeenCalledTimes(2);
  });

  it('주소로 들어오면 열리고 닫으면 주소에서 그 둘만 지운다', async () => {
    open(`?warehouseId=${W2}&receiptId=r-1&lineId=l-1&keep=1`);

    await within(await detail()).findByText('함께 입고한 상품 1개');
    expect(screen.getByRole('listitem', { current: true })).toBeTruthy();

    await userEvent.keyboard('{Escape}');

    await waitFor(noDetail);
    expect(window.location.pathname + window.location.search).toBe(
      `/inventory/status/events?warehouseId=${W2}&keep=1`
    );
  });

  it('주소의 입고가 없으면 알리고 주소를 정리한다', async () => {
    receipts.mockResolvedValue({ total: 0, items: [] });
    open(`?warehouseId=${W2}&receiptId=r-9`);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('입고 기록을 찾지 못했어요')
    );
    await waitFor(() =>
      expect(window.location.search).toBe(`?warehouseId=${W2}`)
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    noDetail();
  });

  it('재고를 볼 권한이 없으면 주소로 들어와도 열지 않는다', async () => {
    mockCanRead = false;
    open(`?warehouseId=${W2}&receiptId=r-1`);

    await screen.findByText('재고를 볼 권한이 없어요');
    await waitFor(() =>
      expect(warehousesClient.getWarehouses).toHaveBeenCalled()
    );
    expect(receipts).not.toHaveBeenCalled();
  });
});

describe('선반에 안 넣은 것만', () => {
  afterEach(() => jest.useRealTimers());

  async function turnOn() {
    open();
    await screen.findByText('핑크');
    await userEvent.click(onlyPending());
  }

  it('켜면 기간과 구분이 잠기고 정한 칸과 문구를 보인다', async () => {
    jest.useFakeTimers({
      now: new Date('2026-12-28T03:00:00.000Z'),
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
        'nextTick',
        'setImmediate',
        'clearImmediate',
      ],
    });
    pending.mockResolvedValue(
      pendingPage([
        waiting(),
        waiting({
          lineId: 'l-2',
          skuName: 'Pink',
          source: 'direct',
          pendingQty: 3,
          receivedAt: '2026-12-28T01:15:00.000Z',
          usualLocationCode: null,
        }),
      ])
    );
    await turnOn();

    const first = (await screen.findByText('Violet')).closest('tr');
    const second = screen.getByText('Pink').closest('tr');
    const cells = (tr: HTMLElement | null) =>
      within(tr ?? document.body)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);

    expect(
      screen.getAllByRole('columnheader').map((cell) => cell.textContent)
    ).toEqual([
      '입고일',
      '지난 날',
      '상품명',
      '옵션명',
      '들어온 곳',
      '아직 안 넣은 수량',
      '정해진 선반',
      '입고 상세',
    ]);
    expect(cells(first)).toEqual([
      '2026-12-23 11:05',
      '5일',
      '네일 파우더',
      'Violet',
      '선적 상자 입고',
      '12 / 50',
      'D-05-01',
      '상세',
    ]);
    expect(cells(second)[1]).toBe('오늘');
    expect(cells(second)[6]).toBe('없음');
    expect(screen.getByText('12', { selector: 'b' })).toBeTruthy();

    screen.getByText('날짜와 상관없이 모두 보여 줘요');
    screen.getByText('오래된 것부터 · 선반에는 물류앱 적치에서 넣어요');
    expect(
      screen.getByLabelText<HTMLInputElement>('입출고일 시작일').disabled
    ).toBe(true);
    expect(
      screen.getByLabelText<HTMLInputElement>('입출고일 종료일').disabled
    ).toBe(true);

    await more();

    const type = screen.getByLabelText<HTMLSelectElement>('입출고구분');

    expect(type.disabled).toBe(true);
    expect(type.value).toBe('in');
    expect(screen.queryByRole('button', { name: '선택 취소' })).toBeNull();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });

  it('창고를 안 골랐으면 기본 창고를 읽고 어느 창고인지 알린다', async () => {
    open('');
    await screen.findByText('핑크');
    await userEvent.click(onlyPending());

    await screen.findByText('Violet');
    expect(pending.mock.calls[0][0].warehouseId).toBe(W2);
    screen.getByText('부천 물류창고의 물건을 날짜와 상관없이 모두 보여 줘요');
  });

  it('두 쪽을 끝까지 읽어 건수를 세고 20개씩 보인다', async () => {
    pending
      .mockResolvedValueOnce(pendingPage(many(1, 200), 'c-1'))
      .mockResolvedValueOnce(pendingPage(many(201, 3)));
    await turnOn();

    await screen.findByText('203건');
    expect(pending.mock.calls.map(([query]) => query)).toEqual([
      { warehouseId: W2, cursor: undefined },
      { warehouseId: W2, cursor: 'c-1' },
    ]);
    expect(screen.getAllByRole('button', { name: /상세$/ })).toHaveLength(20);

    const input = screen.getByLabelText('쪽 번호');

    await userEvent.clear(input);
    await userEvent.type(input, '11{Enter}');

    await screen.findByText('옵션 203');
    expect(screen.getAllByRole('button', { name: /상세$/ })).toHaveLength(3);
  });

  it('다음 쪽 표시가 제자리면 멈추고 실패로 알린다', async () => {
    pending.mockResolvedValue(pendingPage([waiting()], 'same'));
    await turnOn();

    await screen.findByText('선반에 안 넣은 물건을 불러오지 못했어요');
    expect(pending).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Violet')).toBeNull();
  });

  it('같은 표시가 돌아가며 나와도 멈추고 실패로 알린다', async () => {
    pending
      .mockResolvedValueOnce(pendingPage(many(1, 2), 'c-1'))
      .mockResolvedValueOnce(pendingPage(many(3, 2), 'c-2'))
      .mockResolvedValueOnce(pendingPage(many(5, 2), 'c-1'));
    await turnOn();

    await screen.findByText('선반에 안 넣은 물건을 불러오지 못했어요');
    expect(pending).toHaveBeenCalledTimes(3);
  });

  it('백 쪽이 넘어도 끝까지 읽는다', async () => {
    let turn = 0;

    pending.mockImplementation(async () => {
      turn += 1;

      return pendingPage(many(turn, 1), turn < 120 ? `c-${turn}` : null);
    });
    await turnOn();

    await screen.findByText('120건');
  });

  it('주소의 창고가 바뀌면 이전 창고는 그만 읽고 첫 쪽부터 보인다', async () => {
    const slow = later<ReturnType<typeof pendingPage>>();

    pending.mockResolvedValue(pendingPage(many(1, 45)));
    await turnOn();
    await screen.findByText('45건');
    await press('다음 쪽');
    await screen.findByText('옵션 21');

    pending.mockReturnValueOnce(slow.promise);
    await press('검색');
    pending.mockResolvedValue(pendingPage(many(101, 45)));
    go(`?warehouseId=${W1}`);

    await screen.findByText('옵션 101');
    expect(pageNumber()).toBe('1');

    const calls = pending.mock.calls.length;

    await act(async () => slow.resolve(pendingPage(many(1, 45), 'c-1')));
    expect(pending).toHaveBeenCalledTimes(calls);

    go(`?warehouseId=${W2}`);
    await waitFor(() => expect(pending).toHaveBeenCalledTimes(calls + 1));
    await screen.findByText('45건');
    expect(pageNumber()).toBe('1');
  });

  it('상품명 검색은 대소문자 없이 상품명과 옵션명을 거르고 첫 쪽으로 간다', async () => {
    pending.mockResolvedValue(
      pendingPage([
        ...many(1, 25),
        waiting({ lineId: 'l-90', skuName: 'Violet' }),
        waiting({ lineId: 'l-91', productName: 'VIOLET 젤', skuName: '10ml' }),
      ])
    );
    await turnOn();

    await screen.findByText('27건');
    await press('다음 쪽');
    await userEvent.type(screen.getByLabelText('검색어'), 'violet{Enter}');

    await screen.findByText('2건');
    screen.getByText('Violet');
    screen.getByText('VIOLET 젤');
    expect(screen.getByLabelText<HTMLInputElement>('쪽 번호').value).toBe('1');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('검색을 누르면 다시 읽는다', async () => {
    await turnOn();
    await screen.findByText('Violet');
    pending.mockResolvedValue(pendingPage([]));
    await press('검색');

    await screen.findByText('선반에 안 넣은 물건이 없어요');
    screen.getByText('0건');
  });

  it('남은 수량이 없는 줄은 세지 않는다', async () => {
    pending.mockResolvedValue(
      pendingPage([waiting(), waiting({ lineId: 'l-2', pendingQty: 0 })])
    );
    await turnOn();

    await screen.findByText('1건');
  });

  it('조회에 실패하면 없다고 하지 않고 다시 시도할 수 있다', async () => {
    pending.mockRejectedValueOnce(refused(500, 'ERROR', 'down'));
    await turnOn();

    await screen.findByText('선반에 안 넣은 물건을 불러오지 못했어요');
    expect(screen.queryByText('선반에 안 넣은 물건이 없어요')).toBeNull();

    await press('다시 시도');
    await screen.findByText('Violet');
  });

  it('줄과 단추로 상세를 연다', async () => {
    await turnOn();

    await userEvent.click(await screen.findByText('Violet'));
    await detail();
    await userEvent.keyboard('{Escape}');
    await waitFor(noDetail);
    await press('네일 파우더 Violet 상세');
    await detail();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('상세에서 저장하면 안 넣은 목록도 다시 읽는다', async () => {
    saveMemo.mockResolvedValue({ success: true });
    await turnOn();

    await userEvent.click(await screen.findByText('Violet'));
    await userEvent.click(
      await screen.findByRole('button', { name: '필튜브 회차 메모' })
    );
    await press('저장');

    await waitFor(() => expect(pending).toHaveBeenCalledTimes(2));
  });

  it('켰다 끄면 고른 줄이 비고 첫 쪽으로 돌아간다', async () => {
    load.mockResolvedValue(pageOf(rows, 60));
    open();

    await screen.findByText('핑크');
    await press('다음 쪽');
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    await screen.findByText('핑크');
    await userEvent.click(checks()[0]);
    expect(cancelButton().disabled).toBe(false);

    await userEvent.click(onlyPending());
    await screen.findByText('Violet');
    await userEvent.click(onlyPending());

    await screen.findByText('핑크');
    expect(cancelButton().disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('쪽 번호').value).toBe('1');
  });

  it('켜 둔 채 검색해도 끄면 전에 찾던 기간과 구분을 그대로 쓴다', async () => {
    open();

    await screen.findByText('핑크');
    await more();
    fireEvent.change(screen.getByLabelText('입출고구분'), {
      target: { value: 'adjust' },
    });
    await press('검색');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    await userEvent.click(onlyPending());
    await screen.findByText('Violet');
    await userEvent.type(screen.getByLabelText('검색어'), '파우더{Enter}');
    await userEvent.click(onlyPending());

    await waitFor(() =>
      expect(lastQuery()).toMatchObject({
        from: kstToday(),
        type: 'adjust',
        search: '파우더',
      })
    );
  });

  it('켜 둔 채 검색하고 끄면 검색 기준도 함께 쓰고, 검색을 누르면 다시 읽는다', async () => {
    open();

    await screen.findByText('핑크');
    await userEvent.selectOptions(
      screen.getByLabelText('검색 기준'),
      '공급처명'
    );
    await userEvent.click(onlyPending());
    await screen.findByText('Violet');
    await userEvent.type(screen.getByLabelText('검색어'), 'v{Enter}');
    await userEvent.click(onlyPending());

    await waitFor(() =>
      expect(lastQuery()).toMatchObject({ search: 'v', searchBy: 'supplier' })
    );
    await screen.findByText('핑크');

    const calls = load.mock.calls.length;

    await press('검색');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(calls + 1));
  });

  it('선택 취소를 저장하는 동안에는 바꿀 수 없다', async () => {
    const first = later<void>();

    cancel.mockReturnValueOnce(first.promise);
    open();

    await pickTwo();
    await press('선택 취소');
    await press('선택 취소');
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));

    expect(
      screen.getByLabelText<HTMLInputElement>('선반에 안 넣은 것만').disabled
    ).toBe(true);

    await act(async () => first.resolve());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });
});
