/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { CustomError } from '@/lib/api/customError';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type {
  StockHistoryDto,
  UnshippedOrderDto,
} from '@/lib/types/dto/inventory';
import { group, sku, skuDetail } from '../../utils/__fixtures__/stock';
import { OptionHistoryDialog } from './option-history-dialog';

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { getSku: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: {
    getSkuWarehouseStock: jest.fn(),
    getStockHistory: jest.fn(),
    getUnshippedOrders: jest.fn(),
  },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
}));

const stock = jest.mocked(stocksClient.getSkuWarehouseStock);
const history = jest.mocked(stocksClient.getStockHistory);
const unshipped = jest.mocked(stocksClient.getUnshippedOrders);
const onEdit = jest.fn();
const onClose = jest.fn();
const scroll = jest.fn();

const event = (over: Partial<StockHistoryDto> = {}): StockHistoryDto => ({
  id: 'e',
  skuId: 'sku-1',
  transitionType: 'RECEIVE',
  toWarehouseId: 'w-1',
  toState: 'ON_HAND',
  quantity: 5,
  occurredAt: '2026-12-17T01:00:00.000Z',
  recordedAt: '2026-12-17T01:00:00.000Z',
  eventStatus: 'POSTED',
  reason: null,
  ...over,
});
const order = (over: Partial<UnshippedOrderDto> = {}): UnshippedOrderDto => ({
  fulfillmentOrderItemId: 'f-1',
  salesOrderId: 's-1',
  orderNo: 'ORD-1',
  channelName: '자사몰',
  orderedAt: '2026-12-16T16:00:00.000Z',
  delayDays: 1,
  customerName: '김*영',
  remainingQuantity: 2,
  reservedQuantity: 0,
  canShip: false,
  progress: 'not_boxed',
  ...over,
});
const onHand = (quantity: number) => ({
  summary: null,
  details: [
    {
      locationId: 'a',
      locationCode: 'A',
      locationName: 'A',
      stockState: 'ON_HAND' as const,
      quantity,
    },
  ],
});

const white = sku({
  skuId: 'sku-1',
  skuName: '화이트',
  onHandQuantity: 9,
  unshippedQuantity: 4,
  unitCost: 320,
});

const open = (over: Partial<ComponentProps<typeof OptionHistoryDialog>> = {}) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <OptionHistoryDialog
        group={group()}
        sku={white}
        warehouse={{ id: 'w-1', name: '부천 물류창고' }}
        showCost
        onEdit={onEdit}
        onClose={onClose}
        {...over}
      />
    </QueryClientProvider>
  );

const table = (name: string) => screen.getByRole('table', { name });
const heads = (name: string) =>
  within(table(name))
    .getAllByRole('columnheader')
    .map((cell) => cell.textContent);
const cells = (name: string) =>
  within(table(name))
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    );

beforeEach(() => {
  jest.resetAllMocks();
  mockAllowed = true;
  Element.prototype.scrollIntoView = scroll;
  jest.mocked(skusClient.getSku).mockResolvedValue(
    skuDetail({
      barcodes: [
        { id: 'b-2', barcode: '8805678', isPrimary: false },
        { id: 'b-1', barcode: '8801234', isPrimary: true },
      ],
      suppliers: [
        { id: 's-1', name: '첫 공급처' },
        { id: 's-2', name: '둘째 공급처' },
      ],
    })
  );
  stock.mockResolvedValue(onHand(10));
  history.mockResolvedValue([]);
  unshipped.mockResolvedValue({ items: [] });
});

afterEach(cleanup);

it('미발송 표는 진행을 보이고 송장번호 칸이 없다', async () => {
  unshipped.mockResolvedValue({
    items: [
      order(),
      order({
        fulfillmentOrderItemId: 'f-2',
        customerName: null,
        canShip: true,
        progress: 'waiting',
      }),
    ],
  });
  open();
  await screen.findByText('상자 생성 전');

  expect(heads('미발송 내역')).toEqual([
    '번호',
    '주문일자',
    '판매처',
    '주문번호',
    '주문자/수령인',
    '진행',
    '출고가능여부',
    '미발송수량',
  ]);
  expect(cells('미발송 내역')).toEqual([
    [
      '1',
      '2026-12-17',
      '자사몰',
      'ORD-1',
      '김*영',
      '상자 생성 전',
      '불가',
      '2 개',
    ],
    ['2', '2026-12-17', '자사몰', 'ORD-1', '-', '검수 대기', '가능', '2 개'],
  ]);
  expect(unshipped.mock.calls).toEqual([['sku-1', 'w-1']]);
});

it('최신 기록이 위이고 당시재고를 지금 재고에서 거꾸로 센다', async () => {
  const time = (day: number) => ({
    occurredAt: `2026-12-${day}T01:00:00.000Z`,
    recordedAt: `2026-12-${day}T01:00:00.000Z`,
  });
  history.mockResolvedValue([
    event({ id: 'e1', quantity: 9, ...time(15) }),
    event({
      id: 'e2',
      transitionType: 'ADJUST_DOWN',
      toWarehouseId: null,
      toState: null,
      fromWarehouseId: 'w-1',
      fromState: 'ON_HAND',
      quantity: 2,
      reason: '재고조정 · 파손',
      ...time(16),
    }),
    event({
      id: 'e3',
      quantity: 3,
      reversalOfEventId: 'gone',
      reason: 'REVERSAL of 0a1b-2c: 잘못 넣음',
      ...time(17),
    }),
  ]);
  open();
  await screen.findByText('재고조정 · 파손');

  expect(cells('입출고 내역')).toEqual([
    [
      '2026-12-17 10:00',
      '입고',
      '부천 물류창고',
      '입고',
      '취소 기록 · 잘못 넣음',
      '3 개',
      '-',
      '10 개',
    ],
    [
      '2026-12-16 10:00',
      '출고',
      '부천 물류창고',
      '조정(감소)',
      '재고조정 · 파손',
      '-',
      '2 개',
      '7 개',
    ],
    [
      '2026-12-15 10:00',
      '입고',
      '부천 물류창고',
      '입고',
      '-',
      '9 개',
      '-',
      '9 개',
    ],
  ]);
  const asked = [{ skuId: 'sku-1', warehouseId: 'w-1' }];
  expect(history.mock.calls).toEqual([asked, asked]);
  expect(stock.mock.calls).toEqual([['sku-1', 'w-1']]);
});

it.each([
  ['읽지 못하면', () => stock.mockRejectedValue(new Error('끊김'))],
  [
    '읽는 사이 3개가 들어왔다 나가면',
    () =>
      history
        .mockResolvedValueOnce([event()])
        .mockResolvedValue([
          event({ id: 'in', quantity: 3 }),
          event({ id: 'out', quantity: 3, toWarehouseId: 'w-2' }),
          event(),
        ]),
  ],
  [
    '기록을 다시 못 읽으면',
    () =>
      history
        .mockResolvedValueOnce([event()])
        .mockRejectedValue(new Error('끊김')),
  ],
])('지금 재고를 %s 당시재고를 비우고 알린다', async (_name, arrange) => {
  history.mockResolvedValue([event()]);
  arrange();
  open();
  await screen.findByText(/당시재고를 계산하지 못했어요/);

  expect(cells('입출고 내역')[0].at(-1)).toBe('-');
});

it('지정창고재고와 가용재고는 목록의 값을 쓴다', async () => {
  open();
  await screen.findByText('8801234');

  expect(cells('재고')[0][0]).toBe('9 개');
  expect(screen.getByText(/가용재고 수량 5 개/)).toBeTruthy();
});

it('기록은 20줄씩 보인다', async () => {
  stock.mockResolvedValue(onHand(105));
  history.mockResolvedValue(
    Array.from({ length: 21 }, (_, index) => {
      const time = new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString();

      return event({ id: `e-${index}`, occurredAt: time, recordedAt: time });
    })
  );
  open();
  await userEvent.click(await screen.findByRole('button', { name: '더 보기' }));

  expect(cells('입출고 내역')).toHaveLength(21);
  expect(cells('입출고 내역').at(-1)?.at(-1)).toBe('5 개');
  expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
});

it('옵션사항에 대표 바코드와 공급처, 원가를 적는다', async () => {
  open();
  await screen.findByText('8801234');

  expect(screen.queryByText(/8805678/)).toBeNull();
  expect(screen.getByText('첫 공급처, 둘째 공급처')).toBeTruthy();
  expect(screen.getByText('320원')).toBeTruthy();
  await screen.findByText('해당옵션이 매칭된 미발송 주문이 없습니다.');
  await screen.findByText('해당옵션은 입출고된 내역이 없습니다.');
});

it('원가를 볼 수 없으면 원가 줄이 없다', async () => {
  open({ showCost: false });
  await screen.findByText('8801234');

  expect(screen.queryByText('원가')).toBeNull();
  expect(screen.queryByText('320원')).toBeNull();
});

it.each([
  ['unshipped', 1],
  [undefined, 0],
] as const)('at 이 %s 면 미발송 내역으로 %i번 옮긴다', async (at, times) => {
  open({ at });
  await screen.findByText('8801234');

  expect(scroll).toHaveBeenCalledTimes(times);
  if (times > 0) {
    expect(scroll.mock.contexts[0]).toHaveProperty(
      'textContent',
      expect.stringContaining('미발송 내역')
    );
  }
});

it('미발송을 못 읽으면 없다고 하지 않고 다시 시도한다', async () => {
  unshipped.mockRejectedValueOnce(
    new CustomError({ message: '서버가 답하지 않아요', statusCode: 503 })
  );
  open();

  expect((await screen.findByRole('alert')).textContent).toContain(
    '서버가 답하지 않아요'
  );
  expect(
    screen.queryByText('해당옵션이 매칭된 미발송 주문이 없습니다.')
  ).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByText('해당옵션이 매칭된 미발송 주문이 없습니다.');
  expect(unshipped).toHaveBeenCalledTimes(2);
});

it('옵션 수정은 수정 창을 열고 권한이 없으면 꺼진다', async () => {
  open();
  await userEvent.click(screen.getByRole('button', { name: '옵션 수정' }));
  expect(onEdit).toHaveBeenCalledTimes(1);
  cleanup();

  mockAllowed = false;
  open();
  expect(screen.getByRole('button', { name: '옵션 수정' })).toHaveProperty(
    'disabled',
    true
  );
  await waitFor(() => expect(unshipped).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: /취소/ })).toBeNull();
});
