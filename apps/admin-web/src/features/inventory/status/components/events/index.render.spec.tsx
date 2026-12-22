/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
import { CustomError } from '@/lib/api/customError';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { warehousesClient } from '@/lib/api/domains/inventory/warehouses.client';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import type { StockEventRowDto, WarehouseDto } from '@/lib/types/dto/inventory';
import { kstToday } from '../../utils/event-row';
import { StockEvents } from './index';

let mockSearch = '';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { getStockEvents: jest.fn(), cancelStockEvent: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/warehouses.client', () => ({
  warehousesClient: { getWarehouses: jest.fn() },
}));

jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => (id: string | null | undefined) =>
    id === 'u-1' ? '박직원' : '',
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;
let mockCanRead = true;
let mockPermissionLoading = false;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: () => mockAllowed,
    can: () => mockCanRead,
    isPermissionLoading: mockPermissionLoading,
  }),
}));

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
  type: 'in',
  transitionType: 'RECEIVE',
  skuId: 'sku-1',
  skuName: '핑크',
  groupName: '필튜브',
  locationCode: 'CC-03-02',
  quantity: 3,
  reason: '간편입고',
  actorId: 'u-1',
  cancelled: false,
  isReversal: false,
  receiptId: null,
  lineId: null,
  ...over,
});

const rows = [
  row(),
  row({
    id: 'e-2',
    skuName: '블루',
    type: 'adjust',
    transitionType: 'ADJUST_DOWN',
    quantity: -2,
    actorId: 'u-9',
  }),
  row({ id: 'e-3', skuName: '그린', cancelled: true }),
  row({ id: 'e-4', skuName: '옐로', isReversal: true }),
];

const refused = (statusCode: number, code: string, message: string) =>
  new CustomError({ message, statusCode, response: { code, message } });

let client: QueryClient;

const ui = () => (
  <QueryClientProvider client={client}>
    <StockEvents />
  </QueryClientProvider>
);

function open(search = `?warehouseId=${W2}`) {
  mockSearch = search;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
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
  screen.getByRole<HTMLButtonElement>('button', { name: '취소하기' });
const reload = () =>
  act(() => client.invalidateQueries({ queryKey: inventoryQueryKeys.stocks }));

const lastQuery = () => load.mock.calls.at(-1)?.[0];
const press = (name: string | RegExp) =>
  userEvent.click(screen.getByRole('button', { name }));
const resultOf = async (done: string) => {
  await screen.findByText(done);

  return screen.getByRole('dialog');
};
const checks = () => screen.getAllByRole('checkbox', { name: '행 선택' });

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
  mockPermissionLoading = false;
  window.localStorage.clear();
  load.mockResolvedValue({ data: rows, total: 4 });
  cancel.mockResolvedValue(undefined);
  jest
    .mocked(warehousesClient.getWarehouses)
    .mockResolvedValue([
      warehouse(W1, '중국 창고', false),
      warehouse(W2, '부천 물류창고', true),
    ]);
});

afterEach(() => {
  cleanup();
  client.clear();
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

  it('주소에 창고가 없으면 재고 현황과 같은 기본 창고로 부른다', async () => {
    open('');

    await screen.findByText('핑크');
    expect(lastQuery()?.warehouseId).toBe(W2);
  });

  it('구분과 상품명을 넣어 검색하면 첫 쪽부터 다시 부른다', async () => {
    open();

    await screen.findByText('핑크');
    fireEvent.change(screen.getByLabelText('구분'), {
      target: { value: 'adjust' },
    });
    await userEvent.type(screen.getByLabelText('상품명'), '필튜브{Enter}');

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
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
    fireEvent.change(screen.getByLabelText('기간 시작'), {
      target: { value: from },
    });
    fireEvent.change(screen.getByLabelText('기간 끝'), {
      target: { value: to },
    });
    await press('검색');

    expect(screen.getByRole('alert').textContent).toContain(text);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('검색 상자', () => {
  it('기간 줄 제목은 한 번만 보인다', async () => {
    open();

    await screen.findByText('핑크');
    expect(screen.getByLabelText('기간 시작').parentElement?.textContent).toBe(
      '~'
    );
  });
});

describe('표', () => {
  it('칸을 순서대로 보이고 입력구분은 없다', async () => {
    open();

    await screen.findByText('핑크');

    const heads = screen
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent)
      .filter(Boolean);

    expect(heads).toEqual([
      '일자',
      '구분',
      '상품명',
      '옵션명',
      '창고명',
      '위치',
      '작업구분',
      '수량',
      '작업자',
      '메모',
    ]);
  });

  it('줄마다 값을 보이고 이름을 모르는 작업자는 - 로 보인다', async () => {
    open();

    const first = (await screen.findByText('핑크')).closest('tr');
    const second = screen.getByText('블루').closest('tr');

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    const cells = (tr: HTMLElement | null) =>
      within(tr ?? document.body)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);

    expect(cells(first).slice(1)).toEqual([
      '2026-12-22 10:05',
      '입고',
      '필튜브',
      '핑크',
      '부천 물류창고',
      'CC-03-02',
      '입고',
      '3',
      '박직원',
      '간편입고',
    ]);
    expect(cells(second).slice(1)).toEqual([
      '2026-12-22 10:05',
      '조정',
      '필튜브',
      '블루',
      '부천 물류창고',
      'CC-03-02',
      '조정(감소)',
      '-2',
      '-',
      '간편입고',
    ]);
  });

  it('취소된 줄과 반대 기록 줄은 고를 수 없다', async () => {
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

    screen.getByText('2건을 취소할까요? 반대 기록이 남아요');

    await press('취소하기');

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('2건을 취소했어요')
    );
    expect(cancel.mock.calls.map(([id]) => id)).toEqual(['e-1', 'e-2']);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(load).toHaveBeenCalledTimes(2);
    expect(
      client.getQueryState(inventoryQueryKeys.stockSummaryByGroup({}))
        ?.isInvalidated
    ).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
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
    await press('취소하기');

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
    await press('취소하기');

    const result = await resultOf('1건 완료');

    expect(result.textContent).toContain(
      '필튜브 · 핑크 · 응답을 받지 못해 취소됐는지 확인하지 못했어요'
    );
  });

  it('403 을 받으면 남은 취소는 보내지 않는다', async () => {
    cancel.mockRejectedValueOnce(refused(403, 'FORBIDDEN', 'Forbidden'));
    open();

    await pickTwo();
    await press('선택 취소');
    await press('취소하기');

    const result = await resultOf('0건 완료');

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result.textContent).toContain(
      '필튜브 · 핑크 · 취소할 권한이 없어요'
    );
    expect(result.textContent).toContain(
      '필튜브 · 블루 · 권한이 없어 취소하지 않았어요'
    );
  });

  it('조정 권한이 없으면 선택 취소를 끈다', async () => {
    mockAllowed = false;
    open();

    await pickTwo();

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '선택 취소' })
        .disabled
    ).toBe(true);
  });

  it('결과 창은 건 단위로 센다', async () => {
    cancel.mockRejectedValueOnce(refused(503, 'UNAVAILABLE', 'down'));
    open();

    await pickTwo();
    await press('선택 취소');
    await press('취소하기');

    const result = await resultOf('1건 완료');

    expect(result.textContent).toContain('1건은 끝내지 못했어요');
  });

  it('첫 취소가 끝나기 전에는 두 번째를 보내지 않는다', async () => {
    const first = later<void>();

    cancel.mockReturnValueOnce(first.promise);
    open();

    await pickTwo();
    await press('선택 취소');
    await press('취소하기');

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
    load.mockResolvedValue({
      data: [rows[0], { ...rows[1], cancelled: true }, rows[2], rows[3]],
      total: 4,
    });
    await reload();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    await press('취소하기');

    expect(cancel).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      '고른 기록이 바뀌었어요. 다시 골라 주세요'
    );
  });

  it('확인 창을 연 뒤 대상이 모두 사라지면 취소하기를 끈다', async () => {
    open();

    await pickTwo();
    await press('선택 취소');
    load.mockResolvedValue({ data: [rows[2], rows[3]], total: 2 });
    await reload();
    await waitFor(() => expect(screen.queryByText('핑크')).toBeNull());

    expect(confirmButton().disabled).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('다시 읽는 동안에는 전체 선택과 선택 취소가 막힌다', async () => {
    const next = later<{ data: StockEventRowDto[]; total: number }>();

    open();

    await screen.findByText('핑크');
    load.mockReturnValueOnce(next.promise);
    act(() => {
      void client.invalidateQueries({ queryKey: inventoryQueryKeys.stocks });
    });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));

    expect(cancelButton().disabled).toBe(true);

    await act(async () => next.resolve({ data: rows, total: 4 }));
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
    expect(
      screen.queryByText('2건을 취소할까요? 반대 기록이 남아요')
    ).toBeNull();
    expect(screen.getByText('재고를 볼 권한이 없어요')).toBeTruthy();
  });

  it('옛 목록을 보이는 동안에는 쪽을 옮기지 않는다', async () => {
    const next = later<{ data: StockEventRowDto[]; total: number }>();

    load.mockResolvedValue({ data: rows, total: 200 });
    open();

    await screen.findByText('핑크');
    load.mockReturnValueOnce(next.promise);
    await userEvent.type(screen.getByLabelText('상품명'), '필튜브{Enter}');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await press('다음 쪽');

    expect(load.mock.calls.map(([query]) => query.page)).toEqual([1, 1]);

    await act(async () => next.resolve({ data: rows, total: 3 }));
  });

  it('다시 읽는 동안 모두 선택을 눌러도 고른 것이 그대로다', async () => {
    const next = later<{ data: StockEventRowDto[]; total: number }>();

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

    await act(async () => next.resolve({ data: rows, total: 4 }));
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
      screen.getByLabelText('상품명').closest('form') ?? document.body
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
    await press('취소하기');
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
    const next = later<{ data: StockEventRowDto[]; total: number }>();

    load.mockResolvedValue({ data: rows, total: 200 });
    open();

    await screen.findByText('핑크');
    load.mockReturnValueOnce(next.promise);
    await userEvent.type(screen.getByLabelText('상품명'), '필튜브{Enter}');
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    const pageInput = screen.getByLabelText<HTMLInputElement>('쪽 번호');

    expect(pageInput.disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '다음 쪽' })
        .disabled
    ).toBe(true);

    await act(async () => next.resolve({ data: rows, total: 3 }));
    await waitFor(() => expect(pageInput.disabled).toBe(false));
    expect(pageInput.value).toBe('1');
  });

  it('적치·회송 기록은 고를 수 없고 섞어 골라도 보내지 않는다', async () => {
    load.mockResolvedValue({
      data: [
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
      ],
      total: 3,
    });
    open();

    await screen.findByText('핑크');
    expect(checks().map((box) => box.hasAttribute('disabled'))).toEqual([
      false,
      true,
      true,
    ]);
    expect(
      screen.getAllByText('입고 화면에서 취소하는 기록이에요')
    ).toHaveLength(2);

    await userEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    await press('선택 취소');
    screen.getByText('1건을 취소할까요? 반대 기록이 남아요');
    await press('취소하기');

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(cancel.mock.calls.map(([id]) => id)).toEqual(['e-1']);
  });

  it('반대 기록 줄의 작업자는 - 로 보인다', async () => {
    load.mockResolvedValue({
      data: [row({ id: 'e-7', skuName: '되돌림', isReversal: true })],
      total: 1,
    });
    open();

    const tr = (await screen.findByText('되돌림')).closest('tr');
    const cells = within(tr ?? document.body)
      .getAllByRole('cell')
      .map((cell) => cell.textContent);

    expect(cells[9]).toBe('-');
  });

  it('취소 중 화면을 떠나면 토스트에 이름 없이 건수만 남긴다', async () => {
    const first = later<void>();

    cancel.mockReturnValueOnce(first.promise);

    const view = open();

    await pickTwo();
    await press('선택 취소');
    await press('취소하기');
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

  it('입고 회차 기록은 고를 수 없고 입고 관리로 가는 링크를 보인다', async () => {
    load.mockResolvedValue({
      data: [
        row(),
        row({ id: 'e-7', skuName: '회차', receiptId: 'r-1', lineId: 'l-1' }),
        row({
          id: 'e-8',
          skuName: '취소된 회차',
          receiptId: 'r-2',
          lineId: 'l-2',
          cancelled: true,
        }),
      ],
      total: 3,
    });
    open();

    await screen.findByText('핑크');

    const boxes = screen.getAllByRole('checkbox', {
      name: /행 선택|선택할 수 없음/,
    });

    expect(boxes.map((box) => box.getAttribute('aria-label'))).toEqual([
      '행 선택',
      '선택할 수 없음',
      '선택할 수 없음',
    ]);
    expect(boxes.map((box) => box.hasAttribute('disabled'))).toEqual([
      false,
      true,
      true,
    ]);

    const line = screen.getByText('회차').closest('tr');

    expect(line?.className).toContain('bg-[#f9fafb]');
    expect(screen.getByText('핑크').closest('tr')?.className).not.toContain(
      'bg-[#f9fafb]'
    );
    expect(screen.getAllByText('입고 화면에서 취소해요')).toHaveLength(1);

    const links = screen.getAllByRole('link', { name: '입고 관리에서 열기 ›' });

    expect(links).toHaveLength(1);
    expect(line?.contains(links[0])).toBe(true);
    expect(links[0].getAttribute('href')).toBe(
      `/inventory/inbound?tab=history&warehouseId=${W2}&receiptId=r-1&lineId=l-1`
    );
    screen.getByText('취소됨 · 간편입고');

    await userEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    await press('선택 취소');
    screen.getByText('1건을 취소할까요? 반대 기록이 남아요');
    await press('취소하기');

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(cancel.mock.calls.map(([id]) => id)).toEqual(['e-1']);
  });
});
