/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  OrderWork,
  WorkBox,
} from '@/lib/api/domains/orders/order-work-view.client';
import type { SalesOrdersQuery } from '@/lib/types/dto/orders';
import type { OrderLineRow } from '@/features/order/history/hooks/use-order-rows';
import { HistorySection } from './history-section';

const mockUseSalesOrderRows = jest.fn<
  unknown,
  [SalesOrdersQuery & { orderIds?: string[] }]
>();
const mockOrderInputDialog = jest.fn<null, [Record<string, unknown>]>(
  () => null
);
const mockBoxSplitDialog = jest.fn<null, [Record<string, unknown>]>(() => null);
const mockInvalidate = jest.fn<Promise<void>, [unknown]>();
let mockRows: OrderLineRow[] = [];
let mockOtherRows: OrderLineRow[] = [];
let mockOtherSettled = true;
let mockWorks: ReadonlyMap<string, OrderWork> = new Map();

jest.mock('@/features/order/history/hooks/use-order-rows', () => ({
  useSalesOrderRows: (query: SalesOrdersQuery & { orderIds?: string[] }) => {
    mockUseSalesOrderRows(query);

    const picked = query.orderIds;
    const items = picked
      ? mockOtherRows.filter((r) => picked.includes(r.orderId))
      : mockRows;

    return {
      data: { items, total: items.length },
      pageCount: 1,
      isInitialLoading: false,
      listFailed: false,
      listSettled: picked ? mockOtherSettled : true,
      refetchList: jest.fn(),
    };
  },
}));

jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));

jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: () => ({ works: mockWorks, ready: true, failed: false }),
}));

jest.mock('@/lib/services/orders', () => ({
  useSplitShipment: () => ({}),
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    can: () => true,
    canRun: () => true,
    isPermissionLoading: false,
  }),
}));

jest.mock(
  '@/features/order/history/components/list/order-input-dialog',
  () => ({
    OrderInputDialog: (props: Record<string, unknown>) =>
      mockOrderInputDialog(props),
  })
);

jest.mock('@/features/order/history/components/list/split-dialog', () => ({
  BoxSplitDialog: (props: Record<string, unknown>) => mockBoxSplitDialog(props),
}));

const lineRow = (
  orderId: string,
  receiverName: string,
  productName: string
): OrderLineRow => ({
  rowId: `${orderId}-l`,
  rowSeq: 0,
  orderId,
  lineId: `${orderId}-l`,
  lineIndex: 1,
  orderLineCount: 1,
  isFirstOfOrder: true,
  orderNo: `no-${orderId}`,
  channelOrderId: orderId,
  orderDate: '2026-12-03T01:00:00.000Z',
  channel: 'medusa',
  cancelRequest: null,
  customerName: `${receiverName} 회원`,
  receiverName,
  address: '서울 어딘가 1',
  postalCode: '01234',
  orderStatus: 'confirmed',
  memoLoaded: true,
  variantId: 'v',
  productName,
  optionName: '빨강',
  quantity: 2,
  warehouseCancelPendingQty: 0,
  isMatched: true,
  isDirect: false,
  shipmentPhase: 'preparing',
  digitalPhase: null,
  lines: [],
});

const boxOf = (
  shipmentId: string,
  lineIds: string[],
  totalQty: number,
  orderIds: string[] = []
): WorkBox => ({
  shipmentId,
  status: 'draft',
  supplierBox: false,
  supplierName: null,
  shipHoldUntil: null,
  manifestVersion: 1,
  otherOrders: totalQty > lineIds.length * 2,
  orderIds,
  totalQty,
  inBatch: false,
  waybill: null,
  dispatchAttemptId: null,
  lines: lineIds.map((id) => ({
    shipmentLineId: `sl-${id}`,
    lineVersion: 1,
    salesOrderLineId: id,
    skuId: 'sku',
    qty: 2,
    reservedQty: 2,
    allocationTier: null,
  })),
});

const workOf = (orderId: string, box: WorkBox): OrderWork => ({
  salesOrderId: orderId,
  fulfillmentOrderId: null,
  warehouseId: null,
  warehouseName: null,
  lines: [],
  boxes: [box],
  csRecords: [],
});

const setWorks = (boxATotal: number) => {
  mockWorks = new Map([
    ['o1', workOf('o1', boxOf('box-a', ['o1-l'], boxATotal))],
    ['o2', workOf('o2', boxOf('box-a', ['o2-l'], boxATotal))],
    ['o3', workOf('o3', boxOf('box-b', ['o3-l'], 2))],
  ]);
};

beforeEach(() => {
  mockUseSalesOrderRows.mockClear();
  mockOrderInputDialog.mockClear();
  mockBoxSplitDialog.mockClear();
  mockInvalidate.mockClear();
  mockInvalidate.mockResolvedValue(undefined);
  mockRows = [
    lineRow('o1', '김하늘', '상품하나'),
    lineRow('o2', '김하늘', '상품둘'),
    lineRow('o3', '이바다', '상품셋'),
  ];
  mockOtherRows = [];
  mockOtherSettled = true;
  setWorks(4);
});

it('상자 단위로 묶어 수령자 칸을 합치고 번갈아 칠한다', () => {
  render(<HistorySection initialDate="2026-12-03" />);
  const rows = screen.getAllByRole('row').slice(1);

  expect(rows.map((r) => r.getAttribute('data-shaded'))).toEqual([
    'false',
    'false',
    'true',
  ]);
  expect(
    within(rows[0]).getByText('김하늘').closest('td')?.getAttribute('rowspan')
  ).toBe('2');
  expect(screen.getAllByRole('button', { name: /나누기/ })).toHaveLength(1);
});

it('입력확인은 그 주문의 줄로 창을 연다', async () => {
  render(<HistorySection initialDate="2026-12-03" />);
  await userEvent.click(screen.getAllByRole('button', { name: '입력확인' })[1]);

  expect(mockOrderInputDialog).toHaveBeenLastCalledWith(
    expect.objectContaining({
      row: expect.objectContaining({ orderId: 'o2' }),
      rows: [expect.objectContaining({ orderId: 'o2' })],
    })
  );
});

it('나누기는 상자의 줄 전부로 창을 연다', async () => {
  render(<HistorySection initialDate="2026-12-03" />);
  await userEvent.click(screen.getByRole('button', { name: /나누기/ }));

  expect(mockBoxSplitDialog).toHaveBeenLastCalledWith(
    expect.objectContaining({
      row: expect.objectContaining({ orderId: 'o1' }),
      rows: [
        expect.objectContaining({ orderId: 'o1' }),
        expect.objectContaining({ orderId: 'o2' }),
      ],
    })
  );
});

it('나누기 창의 상자에는 두 주문의 줄이 모두 들어 있다', async () => {
  render(<HistorySection initialDate="2026-12-03" />);
  await userEvent.click(screen.getByRole('button', { name: /나누기/ }));

  const [props] = mockBoxSplitDialog.mock.calls[0];

  expect(props.row).toEqual(
    expect.objectContaining({
      box: expect.objectContaining({
        shipmentId: 'box-a',
        otherOrders: false,
        lines: [
          expect.objectContaining({ shipmentLineId: 'sl-o1-l' }),
          expect.objectContaining({ shipmentLineId: 'sl-o2-l' }),
        ],
      }),
    })
  );
});

it.each(['input', 'split'])(
  '%s 창을 닫으면 묶음정리 보드를 다시 받게 한다',
  async (kind) => {
    render(<HistorySection initialDate="2026-12-03" />);
    await userEvent.click(
      kind === 'input'
        ? screen.getAllByRole('button', { name: '입력확인' })[0]
        : screen.getByRole('button', { name: /나누기/ })
    );

    const dialog = kind === 'input' ? mockOrderInputDialog : mockBoxSplitDialog;
    const [props] = dialog.mock.calls[dialog.mock.calls.length - 1];
    const onClose = props.onClose;

    expect(typeof onClose).toBe('function');

    if (typeof onClose === 'function') {
      act(() => onClose());
    }

    expect(mockInvalidate).toHaveBeenCalledWith({
      queryKey: ['shipments', 'consolidation-board'],
    });
  }
);

it('다른 날짜 주문과 묶인 상자도 나누기 창에 상자의 주문을 전부 넣는다', async () => {
  const boxA = ['o1', 'o2', 'o9'];

  mockOtherRows = [lineRow('o9', '김하늘', '1일에 산 상품')];
  mockWorks = new Map([
    ['o1', workOf('o1', boxOf('box-a', ['o1-l'], 6, boxA))],
    ['o2', workOf('o2', boxOf('box-a', ['o2-l'], 6, boxA))],
    ['o3', workOf('o3', boxOf('box-b', ['o3-l'], 2, ['o3']))],
    ['o9', workOf('o9', boxOf('box-a', ['o9-l'], 6, boxA))],
  ]);
  render(<HistorySection initialDate="2026-12-03" />);
  await userEvent.click(screen.getByRole('button', { name: /나누기/ }));

  expect(mockUseSalesOrderRows).toHaveBeenCalledWith(
    expect.objectContaining({ orderIds: ['o9'] })
  );

  const [props] =
    mockBoxSplitDialog.mock.calls[mockBoxSplitDialog.mock.calls.length - 1];

  expect(props.rows).toEqual([
    expect.objectContaining({ orderId: 'o1' }),
    expect.objectContaining({ orderId: 'o2' }),
    expect.objectContaining({ orderId: 'o9' }),
  ]);
  expect(props.row).toEqual(
    expect.objectContaining({
      box: expect.objectContaining({ otherOrders: false }),
    })
  );
});

it('창을 연 뒤 다른 주문을 다시 받는 동안에도 창을 닫지 않는다', async () => {
  const boxA = ['o1', 'o2', 'o9'];

  mockOtherRows = [lineRow('o9', '김하늘', '1일에 산 상품')];
  mockWorks = new Map([
    ['o1', workOf('o1', boxOf('box-a', ['o1-l'], 6, boxA))],
    ['o2', workOf('o2', boxOf('box-a', ['o2-l'], 6, boxA))],
    ['o3', workOf('o3', boxOf('box-b', ['o3-l'], 2, ['o3']))],
    ['o9', workOf('o9', boxOf('box-a', ['o9-l'], 6, boxA))],
  ]);
  const view = render(<HistorySection initialDate="2026-12-03" />);
  await userEvent.click(screen.getByRole('button', { name: /나누기/ }));
  const opened = mockBoxSplitDialog.mock.calls.length;

  mockOtherSettled = false;
  view.rerender(<HistorySection initialDate="2026-12-03" />);

  expect(mockBoxSplitDialog.mock.calls.length).toBeGreaterThan(opened);
  const [props] =
    mockBoxSplitDialog.mock.calls[mockBoxSplitDialog.mock.calls.length - 1];

  expect(props.rows).toHaveLength(3);
});

it('표에 한 주문만 보여도 상자에 다른 주문이 있으면 나누기를 단다', () => {
  mockWorks = new Map([
    ['o1', workOf('o1', boxOf('box-a', ['o1-l'], 2, ['o1']))],
    ['o2', workOf('o2', boxOf('box-c', ['o2-l'], 2, ['o2']))],
    ['o3', workOf('o3', boxOf('box-b', ['o3-l'], 4, ['o3', 'o8']))],
  ]);
  render(<HistorySection initialDate="2026-12-03" />);

  expect(screen.getAllByRole('button', { name: /나누기/ })).toHaveLength(1);
});

it('한 주문이라도 상자에 줄이 둘 이상이면 나누기를 단다', () => {
  mockRows = [
    lineRow('o1', '김하늘', '상품하나'),
    { ...lineRow('o1', '김하늘', '상품둘'), rowId: 'o1-m', lineId: 'o1-m' },
  ];
  mockWorks = new Map([
    ['o1', workOf('o1', boxOf('box-a', ['o1-l', 'o1-m'], 4, ['o1']))],
  ]);
  render(<HistorySection initialDate="2026-12-03" />);

  expect(screen.getAllByRole('button', { name: /나누기/ })).toHaveLength(1);
});

it('주문일자는 셀메이트처럼 날짜만 보인다', () => {
  render(<HistorySection initialDate="2026-12-03" />);

  expect(screen.getAllByText('2026-12-03')).toHaveLength(3);
});

it('검색을 눌러야 날짜가 조회에 들어간다', async () => {
  render(<HistorySection initialDate="2026-12-03" />);
  fireEvent.change(screen.getByLabelText('내역 주문일자'), {
    target: { value: '2026-12-02' },
  });

  expect(mockUseSalesOrderRows).toHaveBeenLastCalledWith(
    expect.objectContaining({ startDate: '2026-12-03' })
  );

  await userEvent.click(screen.getByRole('button', { name: '검색' }));

  expect(mockUseSalesOrderRows).toHaveBeenLastCalledWith(
    expect.objectContaining({
      startDate: '2026-12-02',
      endDate: '2026-12-02',
      offset: 0,
    })
  );
});

it('날짜를 비우면 검색을 누를 수 없다', () => {
  render(<HistorySection initialDate="2026-12-03" />);
  fireEvent.change(screen.getByLabelText('내역 주문일자'), {
    target: { value: '' },
  });

  expect(
    screen.getByRole('button', { name: '검색' }).hasAttribute('disabled')
  ).toBe(true);
});

it('판매처를 바꾸면 바로 그 판매처로 조회한다', () => {
  render(<HistorySection initialDate="2026-12-03" />);
  fireEvent.change(screen.getByLabelText('판매처'), {
    target: { value: 'naver' },
  });

  expect(mockUseSalesOrderRows).toHaveBeenLastCalledWith(
    expect.objectContaining({ channels: ['naver'], offset: 0 })
  );
});

it('주문이 없으면 비었다고 알린다', () => {
  mockRows = [];
  render(<HistorySection initialDate="2026-12-03" />);

  expect(screen.queryByText('이 날짜 주문이 없습니다.')).not.toBeNull();
});
