/**
 * @jest-environment jsdom
 */
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import { movementClient } from '@/lib/api/domains/inventory/movement.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type { StockDetailDto } from '@/lib/types/dto/inventory';
import { locationRow } from '../../utils/__fixtures__/stock';
import { MoveDialog } from './move-dialog';

jest.mock('@/lib/api/domains/inventory/locations.client', () => ({
  locationsClient: { list: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/movement.client', () => ({
  movementClient: { moveImmediately: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { getSkuWarehouseStock: jest.fn() },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
}));

const move = jest.mocked(movementClient.moveImmediately);
const list = jest.mocked(locationsClient.list);
const stock = jest.mocked(stocksClient.getSkuWarehouseStock);
const onClose = jest.fn();
const onResult = jest.fn();

const at = (
  locationId: string,
  locationCode: string,
  quantity: number
): StockDetailDto => ({
  locationId,
  locationCode,
  locationName: null,
  stockState: 'ON_HAND',
  quantity,
});

let server: Record<string, StockDetailDto[]>;
let client: QueryClient;

const target = (skuId: string, skuName: string) => ({
  group: { groupName: '브러쉬' },
  sku: { skuId, skuName },
});
const white = target('a', '화이트');
const black = target('b', '블랙');
const red = target('c', '레드');

const ui = (targets = [white]) => (
  <QueryClientProvider client={client}>
    <MoveDialog
      title="옵션위치수정"
      targets={targets}
      warehouse={{ id: 'w-1', name: '부천' }}
      onClose={onClose}
      onResult={onResult}
    />
  </QueryClientProvider>
);

const moved = {
  id: 'job',
  warehouseId: 'w-1',
  occurredAt: '',
  totalQuantity: 1,
  journalId: null,
  actorId: null,
  memo: null,
  createdAt: '',
  updatedAt: '',
  lines: [],
};
const line = (skuId: string, fromLocationId: string, quantity: number) => ({
  skuId,
  fromLocationId,
  toLocationId: 'l-new',
  quantity,
  rememberAsUsual: true,
});
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const setCode = (value: string) =>
  fireEvent.change(field('새 위치'), { target: { value } });
const save = () => userEvent.click(button('변경하기'));
const ready = () =>
  waitFor(() => expect(button('변경하기').disabled).toBe(false));
const keys = () => move.mock.calls.map(([body]) => body.idempotencyKey);
const lost = () => new Error('끊김');
const refused = (statusCode: number, message: string, code?: string) =>
  new CustomError({ message, statusCode, response: { code } });

const start = async (targets = [white]) => {
  const view = render(ui(targets));
  await ready();
  setCode('D-01');

  return view;
};

beforeEach(() => {
  jest.resetAllMocks();
  mockAllowed = true;
  client = new QueryClient();
  server = {
    a: [at('l-1', 'C-01', 3)],
    b: [at('l-2', 'C-02', 2), at('l-3', 'C-03', 5)],
    c: [at('l-4', 'C-04', 1)],
  };
  stock.mockImplementation(async (id) => ({
    summary: null,
    details: server[id] ?? [],
  }));
  list.mockImplementation(async () => ({
    items: [locationRow('l-10', 'D-010'), locationRow('l-new', 'D-01')],
    total: 2,
    page: 1,
    limit: 100,
    totalPages: 1,
    hasNext: false,
    hasPrev: false,
  }));
  move.mockResolvedValue(moved);
});

afterEach(cleanup);

it('Enter 로 위치를 확인하고 옵션 셋을 한 번의 요청으로 옮긴다', async () => {
  await start([white, black, red]);
  fireEvent.keyDown(field('새 위치'), { key: 'Enter' });
  await screen.findByText('D-01 확인했어요');
  expect(list).toHaveBeenCalledWith('w-1', {
    search: 'D-01',
    isActive: true,
    isSystem: false,
    page: 1,
    limit: 100,
  });
  expect(move).not.toHaveBeenCalled();

  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({ done: 3, failed: [], skipped: [] })
  );
  expect(move.mock.calls).toEqual([
    [
      {
        warehouseId: 'w-1',
        idempotencyKey: expect.any(String),
        lines: [
          line('a', 'l-1', 3),
          line('b', 'l-2', 2),
          line('b', 'l-3', 5),
          line('c', 'l-4', 1),
        ],
      },
    ],
  ]);
});

it.each([
  ['Z-99', '없는 위치예요'],
  ['D-0', '없는 위치예요'],
  ['  ', '새 위치를 넣어 주세요'],
])('새 위치가 %s 면 보내지 않는다', async (code, text) => {
  await start();
  setCode(code);
  await save();

  await screen.findByText(text);
  expect(move).not.toHaveBeenCalled();
});

it('코드가 같은 선반이 다음 쪽에 있어도 찾는다', async () => {
  await start();
  const page = await locationsClient.list('w-1');
  list.mockClear();
  list
    .mockResolvedValueOnce({
      ...page,
      items: [locationRow('l-10', 'D-010')],
      hasNext: true,
    })
    .mockResolvedValueOnce({ ...page, page: 2 });
  await save();

  await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
  expect(list.mock.calls.map(([, query]) => query?.page)).toEqual([1, 2]);
});

it('선반 둘에 있으면 줄이 둘이고 고른 수량만 보낸다', async () => {
  await start([black]);
  expect(screen.getByText('C-02 현재 2개')).toBeTruthy();
  expect(screen.getByText('C-03 현재 5개')).toBeTruthy();
  fireEvent.change(field('블랙 C-02 옮길 수량'), { target: { value: '0' } });
  fireEvent.change(field('블랙 C-03 옮길 수량'), { target: { value: '4' } });
  await save();

  await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
  expect(move.mock.calls[0][0].lines).toEqual([line('b', 'l-3', 4)]);
});

it.each([
  ['6', '현재 수량보다 많이 옮길 수 없어요'],
  ['88012345', '수량칸에 바코드가 찍혔어요. 수량을 다시 넣어 주세요'],
  ['3a', '수량칸에 숫자가 아닌 글자가 있어요. 지우고 수량을 다시 넣어 주세요'],
])('수량이 %s 면 보내지 않는다', async (value, text) => {
  await start([black]);
  fireEvent.change(field('블랙 C-03 옮길 수량'), { target: { value } });
  await save();

  await screen.findByText(text);
  expect(list).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
});

it('이미 있는 옵션, 재고 없는 옵션, 못 읽은 옵션은 빼고 옮긴다', async () => {
  server.b = [at('l-new', 'D-01', 2)];
  server.c = [];
  stock.mockImplementation(async (id) => {
    if (id === 'd') throw refused(404, '없는 옵션');

    return { summary: null, details: server[id] };
  });
  await start([white, black, red, target('d', '핑크')]);
  expect(screen.getByText('재고 없음')).toBeTruthy();
  expect(screen.getByText('재고를 못 읽었어요')).toBeTruthy();
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({
      done: 1,
      failed: [{ name: '브러쉬 · 핑크', reason: '없는 옵션' }],
      skipped: [
        { name: '브러쉬 · 블랙', reason: '이미 그 위치에 있어요' },
        { name: '브러쉬 · 레드', reason: '옮길 재고가 없어요' },
      ],
    })
  );
  expect(move.mock.calls[0][0].lines).toEqual([line('a', 'l-1', 3)]);
});

it('옮길 것이 없으면 요청 없이 이유만 알린다', async () => {
  server.a = [];
  await start();
  await save();

  await waitFor(() => expect(onResult).toHaveBeenCalled());
  expect(move).not.toHaveBeenCalled();
});

it('재고를 읽기 전에는 옮길 수 없다', async () => {
  let finish = () => {};
  stock.mockReturnValueOnce(
    new Promise(
      (resolve) =>
        (finish = () => resolve({ summary: null, details: server.a }))
    )
  );
  render(ui());
  setCode('D-01');
  expect(button('변경하기').disabled).toBe(true);

  await act(async () => finish());
  await ready();
});

it('확정 거절이면 옮긴 것으로 세지 않고 다음에는 새 키를 쓴다', async () => {
  move.mockRejectedValueOnce(
    refused(400, 'insufficient quantity at from location')
  );
  await start();
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({
      done: 0,
      failed: [
        {
          name: '브러쉬 · 화이트',
          reason: '그 사이 재고가 바뀌었어요. 목록을 확인하고 다시 옮겨 주세요',
        },
      ],
      skipped: [],
    })
  );
  await save();
  await waitFor(() => expect(move).toHaveBeenCalledTimes(2));
  expect(keys()[1]).not.toBe(keys()[0]);
});

it('쓰지 않는 선반이라 거절되면 건너뛴 옵션과 함께 알리고 새 키를 쓴다', async () => {
  move.mockRejectedValueOnce(
    refused(409, '도착 위치가 비활성이에요', 'MOVEMENT_DESTINATION_INACTIVE')
  );
  server.c = [];
  await start([white, red]);
  await save();

  await waitFor(() =>
    expect(onResult).toHaveBeenCalledWith({
      done: 0,
      failed: [{ name: '브러쉬 · 화이트', reason: '도착 위치가 비활성이에요' }],
      skipped: [{ name: '브러쉬 · 레드', reason: '옮길 재고가 없어요' }],
    })
  );
  await save();
  await waitFor(() => expect(move).toHaveBeenCalledTimes(2));
  expect(keys()[1]).not.toBe(keys()[0]);
});

it('잠금 다툼이면 창에 이유를 보이고 다시 누르면 같은 키로 보낸다', async () => {
  move.mockRejectedValueOnce(refused(409, '잠시 뒤 다시 해 주세요'));
  await start();
  await save();
  expect((await screen.findByRole('alert')).textContent).toContain(
    '잠시 뒤 다시 해 주세요'
  );
  expect(onResult).not.toHaveBeenCalled();

  await save();
  await waitFor(() => expect(onResult).toHaveBeenCalled());
  expect(keys()[1]).toBe(keys()[0]);
});

describe('결과를 모르면', () => {
  const unsure = async () => {
    move.mockRejectedValueOnce(lost());
    const view = await start([white, black]);
    await save();
    await screen.findByText(
      '부천 위치 변경(브러쉬 · 화이트 외 옵션 1개 → D-01)의 결과를 확인하지 못했어요'
    );

    return view;
  };
  const recheck = () => userEvent.click(button('다시 확인'));
  const settle = async () => {
    move.mockResolvedValueOnce(moved);
    await recheck();
    await waitFor(() => expect(onResult).toHaveBeenCalled());
  };

  it('다른 내용으로 못 바꾸고 같은 요청으로만 다시 보낸다', async () => {
    await unsure();
    expect(button('변경하기').disabled).toBe(true);
    expect(field('새 위치').disabled).toBe(true);
    expect(field('블랙 C-03 옮길 수량').disabled).toBe(true);

    await settle();
    expect(move.mock.calls[1]).toEqual(move.mock.calls[0]);
    expect(onResult.mock.calls).toEqual([
      [{ done: 2, failed: [], skipped: [] }],
    ]);
  });

  it('창을 닫고 다른 옵션으로 다시 열어도 같은 요청을 먼저 확인한다', async () => {
    (await unsure()).unmount();
    render(ui([red]));
    await screen.findByText(/결과를 확인하지 못했어요/);
    expect(button('변경하기').disabled).toBe(true);

    await settle();
    expect(move.mock.calls[1]).toEqual(move.mock.calls[0]);
  });

  it.each([
    [400, 'insufficient quantity at from location', ''],
    [403, '권한 없음', ''],
    [409, '처리 중', ''],
    [409, '도착 위치가 비활성이에요', 'MOVEMENT_DESTINATION_INACTIVE'],
    [500, '서버 오류', ''],
  ])(
    '다시 확인이 %s 로 거절돼도 새 키를 만들지 않는다',
    async (status, text, code) => {
      await unsure();
      move.mockRejectedValueOnce(refused(status, text, code));
      await recheck();
      await waitFor(() => expect(move).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(button('다시 확인').disabled).toBe(false));

      expect(button('변경하기').disabled).toBe(true);
      expect(onResult).not.toHaveBeenCalled();
      await settle();
      expect(new Set(keys()).size).toBe(1);
    }
  );

  it('권한이 없어지면 다시 확인도 꺼진다', async () => {
    const { rerender } = await unsure();
    mockAllowed = false;
    rerender(ui([white, black]));
    expect(button('다시 확인').disabled).toBe(true);

    mockAllowed = true;
    rerender(ui([white, black]));
    await settle();
  });
});

it('위치를 찾는 사이 권한이 없어지면 보내지 않는다', async () => {
  const { rerender } = await start();
  const page = await locationsClient.list('w-1');
  let finish = () => {};
  list.mockReturnValueOnce(
    new Promise((resolve) => (finish = () => resolve(page)))
  );
  await save();
  mockAllowed = false;
  rerender(ui());
  await act(async () => finish());

  await screen.findByText('권한이 바뀌어 저장하지 않았어요');
  expect(button('변경하기').disabled).toBe(true);
  expect(move).not.toHaveBeenCalled();
});

it('옮기는 동안 닫을 수 없고 창이 사라지면 결과를 알린다', async () => {
  let finish = () => {};
  move.mockReturnValueOnce(
    new Promise((resolve) => (finish = () => resolve(moved)))
  );
  const { unmount } = await start();
  await userEvent.dblClick(button('변경하기'));
  await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
  expect(button('닫기').disabled).toBe(true);
  await userEvent.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();

  unmount();
  await act(async () => finish());

  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith('부천 옵션위치수정: 1개 완료')
  );
  expect(move).toHaveBeenCalledTimes(1);
  expect(onResult).not.toHaveBeenCalled();
});
