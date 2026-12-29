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
import { toast } from 'sonner';
import { customerReturnQueryKeys } from '@/lib/services/customer-returns/query-keys';
import type {
  CustomerReturnView,
  CustomerReturnViewItem,
  RecordCustomerReturnArrivalBody,
  RecordCustomerReturnInspectionBody,
} from '@/lib/types/dto/customer-returns';
import { ReceiveDialog } from '.';
import { sentReceives } from './sent-receives';

const mockGet = jest.fn<Promise<CustomerReturnView>, [string]>();
const mockWarehouses = jest.fn<Promise<unknown>, [string]>();
const mockArrival = jest.fn<
  Promise<CustomerReturnView>,
  [string, RecordCustomerReturnArrivalBody]
>();
const mockInspection = jest.fn<
  Promise<CustomerReturnView>,
  [string, RecordCustomerReturnInspectionBody]
>();

jest.mock('@/lib/api/domains/customer-returns', () => ({
  customerReturnApi: {
    get: (id: string) => mockGet(id),
    receivingWarehouses: (id: string) => mockWarehouses(id),
    recordArrival: (id: string, body: RecordCustomerReturnArrivalBody) =>
      mockArrival(id, body),
    recordInspection: (id: string, body: RecordCustomerReturnInspectionBody) =>
      mockInspection(id, body),
  },
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn() } }));

const UNKNOWN = '결과를 확인하지 못했어요. 다시 눌러 주세요';
const BUCHEON = { id: 'w-1', name: '부천 물류창고' };
const INCHEON = { id: 'w-2', name: '인천 창고' };

const item = (
  id: string,
  skuName: string,
  expectedQty: number,
  arrivedQty = 0
): CustomerReturnViewItem => ({
  id,
  skuId: `sku-${id}`,
  skuName,
  skuCode: id,
  qtyPerUnit: 1,
  expectedQty,
  arrivedQty,
  acceptedQty: null,
  rejectedQty: null,
  heldQty: null,
});

const view = (
  id: string,
  items: CustomerReturnViewItem[],
  change: Partial<CustomerReturnView> = {}
): CustomerReturnView => ({
  id,
  salesOrderId: `so-${id}`,
  order: {
    orderNo: `주문-${id}`,
    channelOrderId: `channel-${id}`,
    salesChannel: 'medusa',
  },
  channelReturnId: `ret-${id}`,
  kind: 'return',
  status: items.some(({ arrivedQty }) => arrivedQty > 0)
    ? 'arrived'
    : 'expected',
  exchangeReleasedAt: null,
  reason: 'change_of_mind',
  note: null,
  feeBearer: 'customer',
  requestedBy: 'customer',
  warehouseId: null,
  destinationWarehouseId: null,
  destinationAssignable: false,
  windowOverrideReason: null,
  requestedAt: '2026-12-28T00:00:00.000Z',
  cancelledAt: null,
  arrivedAt: null,
  refundDueAt: null,
  inspectedAt: null,
  settledAt: null,
  settlement: null,
  settlementOutcome: null,
  prepayment: null,
  csResolution: null,
  pickup: {
    status: 'reserved',
    waybillNo: '538000127221',
    originalWaybillNo: null,
    lastError: null,
    attempts: 1,
    reservedAt: null,
    pickedUpAt: null,
    cancelledAt: null,
    createdAt: '2026-12-28T00:00:00.000Z',
  },
  lines: [
    {
      id: `line-${id}`,
      salesOrderLineId: `sol-${id}`,
      channelOrderItemId: `item-${id}`,
      productName: '상품',
      quantity: 1,
      missingQty: 0,
      items,
    },
  ],
  ...change,
});

const CHANGED = '그사이 도착 수량이 바뀌었어요. 확인하고 다시 적어 주세요';
const STALE = {
  statusCode: 409,
  message: '그사이 도착 수량이 바뀌었습니다. 다시 확인해 주세요.',
};

let views: Record<string, CustomerReturnView>;

const finishedStatus = (items: RecordCustomerReturnInspectionBody['items']) =>
  items.some(({ held }) => held > 0) ? 'held' : 'inspected';

async function arrive(
  id: string,
  { items, inspection }: RecordCustomerReturnArrivalBody
): Promise<CustomerReturnView> {
  const current = views[id];
  const sentOf = (itemId: string) =>
    items.find((sent) => sent.customerReturnItemId === itemId);
  const entries = current.lines.flatMap((line) => line.items);

  if (
    entries.some((entry) => {
      const sent = sentOf(entry.id);

      return sent && sent.knownArrivedQty !== entry.arrivedQty;
    })
  ) {
    throw STALE;
  }

  views[id] = {
    ...current,
    status: inspection ? finishedStatus(inspection) : 'arrived',
    lines: current.lines.map((line) => ({
      ...line,
      items: line.items.map((entry) => ({
        ...entry,
        arrivedQty: entry.arrivedQty + (sentOf(entry.id)?.quantity ?? 0),
      })),
    })),
  };

  return views[id];
}

async function inspect(
  id: string,
  { items }: RecordCustomerReturnInspectionBody
): Promise<CustomerReturnView> {
  views[id] = { ...views[id], status: finishedStatus(items) };

  return views[id];
}

beforeAll(() => {
  let next = 0;

  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => `key-${++next}`,
  });
});

beforeEach(() => {
  views = { r1: view('r1', [item('a', '면봉', 3), item('b', '글루', 1)]) };
  mockGet.mockImplementation((id) => Promise.resolve(views[id]));
  mockWarehouses.mockResolvedValue([BUCHEON]);
  mockArrival.mockImplementation(arrive);
  mockInspection.mockImplementation(inspect);
});

afterEach(() => {
  cleanup();
  sentReceives.clear();
  jest.resetAllMocks();
});

async function open(ids = ['r1']) {
  const onClose = jest.fn();
  const onReceived = jest.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const targets = ids.map((id) => ({
    id,
    orderNo: `주문-${id}`,
    customerName: '김*정',
    kind: views[id].kind,
  }));

  render(
    <QueryClientProvider client={client}>
      <ReceiveDialog
        targets={targets}
        onReceived={onReceived}
        onClose={onClose}
      />
    </QueryClientProvider>
  );
  await waitFor(() =>
    expect(screen.queryByText('불러오는 중이에요')).toBeNull()
  );

  return { onClose, onReceived, invalidate, user: userEvent.setup() };
}

const box = (id: string) =>
  within(screen.getByRole('region', { name: new RegExp(`주문-${id}$`) }));

const button = (name: string) => screen.getByRole('button', { name });

const disabled = (element: HTMLElement) => element.hasAttribute('disabled');

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  value: string
) {
  const input = screen.getByRole('textbox', { name: label });
  await user.clear(input);
  await user.type(input, value);
}

const rejection = { statusCode: 409, message: '이미 다른 곳에서 바뀌었어요' };
const unknown = { statusCode: 500, message: '응답 없음' };

it('도착과 검수를 한 번에 보내고, 끝나면 창을 닫고 알린다', async () => {
  const { user, onClose } = await open();

  expect(screen.getByText('부천 물류창고')).toBeTruthy();
  expect(screen.getByText('누르면 환불까지 진행돼요')).toBeTruthy();
  await fill(user, '면봉 불량', '1');
  await user.click(button('입고처리하고 환불하기'));

  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(mockArrival).toHaveBeenCalledWith('r1', {
    warehouseId: 'w-1',
    items: [
      { customerReturnItemId: 'a', quantity: 3, knownArrivedQty: 0 },
      { customerReturnItemId: 'b', quantity: 1, knownArrivedQty: 0 },
    ],
    idempotencyKey: expect.stringMatching(/^key-/),
    inspection: [
      { customerReturnItemId: 'a', accepted: 2, rejected: 1, held: 0 },
      { customerReturnItemId: 'b', accepted: 1, rejected: 0, held: 0 },
    ],
  });
  expect(mockInspection).not.toHaveBeenCalled();
  expect(toast.success).toHaveBeenCalledWith(
    '김*정 님 반품을 입고처리했어요. 환불을 요청했어요'
  );
});

it('덜 왔으면 도착만 보내고 불량과 보류를 막는다', async () => {
  const { user, onClose } = await open();

  await fill(user, '면봉 받은 수량', '1');

  expect(
    screen.getByText(
      '2개가 덜 왔어요. 받은 것만 기록하고 나머지를 기다려요. 불량과 보류는 다 온 뒤에 적어요'
    )
  ).toBeTruthy();
  expect(disabled(screen.getByRole('textbox', { name: '글루 불량' }))).toBe(
    true
  );
  await user.click(button('받은 만큼만 기록'));

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival).toHaveBeenCalledTimes(1);
  expect(mockArrival.mock.calls[0][1].inspection).toBeUndefined();
  expect(mockInspection).not.toHaveBeenCalled();
});

it('받은 것이 없으면 버튼을 막는다', async () => {
  const { user } = await open();

  await fill(user, '면봉 받은 수량', '0');
  await fill(user, '글루 받은 수량', '0');

  expect(screen.getByText('받은 수량을 적어 주세요')).toBeTruthy();
  expect(disabled(button('입고처리'))).toBe(true);
});

it('이미 다 도착한 반품은 창고가 없어도 검수만 보낸다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 2, 2)]);
  mockWarehouses.mockResolvedValue([]);
  const { user, onClose } = await open();

  expect(screen.getByText('먼저 2개를 받았어요')).toBeTruthy();
  await user.click(button('입고처리하고 환불하기'));

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival).not.toHaveBeenCalled();
  expect(mockInspection).toHaveBeenCalledTimes(1);
});

it('보류, 교환, 이미 나간 교환은 버튼 글자가 다르다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 1)], { kind: 'exchange' });
  const { user } = await open();

  expect(button('입고처리하고 교환품 보내기')).toBeTruthy();
  await fill(user, '면봉 보류', '1');
  expect(button('입고처리하고 CS로 넘기기')).toBeTruthy();
  expect(
    screen.getByText('보류가 있어 교환품 출고를 멈추고 CS가 정해요')
  ).toBeTruthy();
  await user.click(button('입고처리하고 CS로 넘기기'));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      '김*정 님 교환을 입고처리했어요. 교환은 CS가 정해요. 확인 필요에서 볼 수 있어요'
    )
  );
  cleanup();

  views.r1 = view('r1', [item('a', '면봉', 1)], {
    kind: 'exchange',
    exchangeReleasedAt: '2026-12-28T00:00:00.000Z',
  });
  const released = await open();
  expect(button('입고처리')).toBeTruthy();
  await fill(released.user, '면봉 보류', '1');
  expect(
    screen.getByText('교환품은 이미 나갔어요. 보류한 상품은 CS가 정해요')
  ).toBeTruthy();
});

it('도착 결과를 모르면 칸을 잠그고 같은 본문과 같은 키로 다시 보낸다', async () => {
  mockArrival.mockRejectedValueOnce(unknown);
  const { user, onClose } = await open();

  await user.click(button('입고처리하고 환불하기'));
  expect((await screen.findByRole('alert')).textContent).toBe(UNKNOWN);
  expect(
    disabled(screen.getByRole('textbox', { name: '면봉 받은 수량' }))
  ).toBe(true);
  expect(mockInspection).not.toHaveBeenCalled();

  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls[1]).toEqual(mockArrival.mock.calls[0]);
});

it('검수를 함께 저장하지 못하는 옛 서버면 검수를 따로 보내고 나서 끝낸다', async () => {
  mockArrival.mockImplementation((id, { inspection: _dropped, ...body }) =>
    arrive(id, body)
  );
  const { user, onClose } = await open();

  await fill(user, '면봉 불량', '1');
  await user.click(button('입고처리하고 환불하기'));

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival).toHaveBeenCalledTimes(1);
  expect(mockInspection).toHaveBeenCalledWith('r1', {
    items: [
      { customerReturnItemId: 'a', accepted: 2, rejected: 1, held: 0 },
      { customerReturnItemId: 'b', accepted: 1, rejected: 0, held: 0 },
    ],
  });
});

it('옛 서버에서 검수 결과를 모르면 도착은 다시 보내지 않고 같은 검수만 다시 보낸다', async () => {
  mockArrival.mockImplementation((id, { inspection: _dropped, ...body }) =>
    arrive(id, body)
  );
  mockInspection.mockRejectedValueOnce(unknown);
  const { user, onClose } = await open();

  await fill(user, '면봉 불량', '1');
  await user.click(button('입고처리하고 환불하기'));
  expect((await screen.findByRole('alert')).textContent).toBe(UNKNOWN);
  expect(
    screen.getByRole('textbox', { name: '면봉 불량' }).getAttribute('value')
  ).toBe('1');
  expect(sentReceives.get('r1')).toMatchObject({
    view: { status: 'arrived' },
    command: { arrival: null },
  });

  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());

  expect(mockArrival).toHaveBeenCalledTimes(1);
  expect(mockInspection).toHaveBeenCalledTimes(2);
  expect(mockInspection.mock.calls[1]).toEqual(mockInspection.mock.calls[0]);
});

it('거절되면 서버 문구를 보이고 상세를 다시 읽어 고칠 수 있게 한다', async () => {
  mockArrival.mockRejectedValueOnce(rejection);
  const { user, onClose } = await open();

  await fill(user, '면봉 불량', '1');
  await user.click(button('입고처리하고 환불하기'));

  expect((await screen.findByRole('alert')).textContent).toBe(
    rejection.message
  );
  expect(mockGet).toHaveBeenCalledTimes(2);
  const rejected = screen.getByRole('textbox', { name: '면봉 불량' });
  expect(rejected.getAttribute('value')).toBe('1');
  expect(disabled(rejected)).toBe(false);

  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls[1]).toEqual(mockArrival.mock.calls[0]);
});

it('검수만 남은 반품은 거절되거나 결과를 몰라도 같은 검수만 다시 보낸다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 3, 3), item('b', '글루', 1, 1)]);
  mockInspection
    .mockRejectedValueOnce(rejection)
    .mockRejectedValueOnce(unknown);
  const { user, onClose } = await open();

  await fill(user, '면봉 불량', '1');
  await user.click(button('입고처리하고 환불하기'));
  expect(await screen.findByText(rejection.message)).toBeTruthy();
  await user.click(button('입고처리하고 환불하기'));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  await user.click(button('입고처리하고 환불하기'));

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival).not.toHaveBeenCalled();
  expect(mockInspection).toHaveBeenCalledTimes(3);
  expect(mockInspection.mock.calls[1]).toEqual(mockInspection.mock.calls[0]);
  expect(mockInspection.mock.calls[2]).toEqual(mockInspection.mock.calls[0]);
});

it.each([
  ['그대로면', () => undefined, '입고처리하지 못했어요. 다시 확인해 주세요'],
  [
    '도착 수량이 바뀌었으면',
    () => {
      views.r1 = view('r1', [item('a', '면봉', 3, 1), item('b', '글루', 1)]);
    },
    CHANGED,
  ],
  [
    '이미 끝났으면',
    () => {
      views.r1 = { ...views.r1, status: 'settled' };
    },
    null,
  ],
])(
  '영어 거절 문구는 보이지 않고, 다시 읽어 %s 우리말로 알린다',
  async (_case, change, expected) => {
    const english = 'Customer return 7f3a cannot receive arrivals';
    mockArrival.mockImplementationOnce(() => {
      change();

      return Promise.reject({ statusCode: 409, message: english });
    });
    const { user } = await open();

    await user.click(button('입고처리하고 환불하기'));

    if (expected) {
      expect(await screen.findByText(expected)).toBeTruthy();
    } else {
      expect(
        await screen.findByText(/지금은 입고처리할 수 없는 반품이에요/)
      ).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    }

    expect(screen.queryByText(english)).toBeNull();
  }
);

it('그사이 일부가 기록됐으면 더 받은 수량을 적어야 하고, 적은 만큼만 새 키로 보낸다', async () => {
  mockArrival.mockRejectedValueOnce(unknown).mockRejectedValueOnce(rejection);
  const { user } = await open();

  await fill(user, '면봉 받은 수량', '1');
  await user.click(button('받은 만큼만 기록'));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  views.r1 = view('r1', [item('a', '면봉', 3, 1), item('b', '글루', 1, 1)]);
  await user.click(button('받은 만큼만 기록'));
  expect(await screen.findByText(CHANGED)).toBeTruthy();
  expect(screen.getAllByText('먼저 1개를 받았어요')).toHaveLength(2);
  expect(disabled(button('입고처리'))).toBe(true);
  await fill(user, '면봉 받은 수량', '1');
  await user.click(button('받은 만큼만 기록'));

  await waitFor(() => expect(mockArrival).toHaveBeenCalledTimes(3));
  const [first, , third] = mockArrival.mock.calls.map(([, body]) => body);
  expect(third.items).toEqual([
    { customerReturnItemId: 'a', quantity: 1, knownArrivedQty: 1 },
  ]);
  expect(mockInspection).not.toHaveBeenCalled();
  expect(third.idempotencyKey).not.toBe(first.idempotencyKey);
});

it('여러 건은 성공한 반품만 창에서 빠지고 남은 것만 다시 보낸다', async () => {
  views.r2 = view('r2', [item('c', '리무버', 1)]);
  mockArrival.mockImplementation((id, body) =>
    id === 'r1' && mockArrival.mock.calls.length === 1
      ? Promise.reject(unknown)
      : arrive(id, body)
  );
  const { user, onClose, onReceived, invalidate } = await open(['r1', 'r2']);

  expect(screen.getByRole('heading', { name: '입고처리 2건' })).toBeTruthy();
  expect(screen.getAllByText('부천 물류창고')).toHaveLength(1);
  await user.click(button('2건 입고처리'));

  expect(await box('r1').findByText(UNKNOWN)).toBeTruthy();
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: /주문-r2$/ })).toBeNull()
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(onReceived.mock.calls).toEqual([['r2']]);
  expect(
    invalidate.mock.calls.filter(
      ([filters]) => filters?.queryKey === customerReturnQueryKeys.lists
    )
  ).toHaveLength(1);
  expect(mockWarehouses.mock.calls.filter(([id]) => id === 'r1')).toHaveLength(
    1
  );

  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls.map(([id]) => id)).toEqual(['r1', 'r2', 'r1']);
  expect(toast.success).toHaveBeenCalledWith('2건을 처리했어요');
});

it('받을 창고가 여럿이면 골라야 보낼 수 있다', async () => {
  mockWarehouses.mockResolvedValue([BUCHEON, INCHEON]);
  const { user } = await open();

  expect(disabled(button('입고처리하고 환불하기'))).toBe(true);
  await user.selectOptions(
    screen.getByRole('combobox', { name: '받는 창고' }),
    'w-2'
  );
  await user.click(button('입고처리하고 환불하기'));

  await waitFor(() =>
    expect(mockArrival).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ warehouseId: 'w-2' })
    )
  );
});

it('반품마다 받을 창고가 다르면 반품 칸마다 보이고 제 창고로 보낸다', async () => {
  views.r2 = view('r2', [item('c', '리무버', 1)]);
  mockWarehouses.mockImplementation((id) =>
    Promise.resolve([id === 'r1' ? BUCHEON : INCHEON])
  );
  const { user, onClose } = await open(['r1', 'r2']);

  expect(box('r1').getByText('부천 물류창고')).toBeTruthy();
  expect(box('r2').getByText('인천 창고')).toBeTruthy();
  await user.click(button('2건 입고처리'));

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls).toEqual([
    ['r1', expect.objectContaining({ warehouseId: 'w-1' })],
    ['r2', expect.objectContaining({ warehouseId: 'w-2' })],
  ]);
});

it('받을 창고가 없으면 안내하고 버튼을 막는다', async () => {
  mockWarehouses.mockResolvedValue([]);
  await open();

  expect(
    screen.getByText('배송을 확인하거나 반품 목적지를 먼저 정해 주세요')
  ).toBeTruthy();
  expect(disabled(button('입고처리하고 환불하기'))).toBe(true);
});

it('보내는 중에는 닫히지 않고 두 번 보내지 않는다', async () => {
  let finish: (value: CustomerReturnView) => void = () => undefined;
  mockArrival.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const { user, onClose } = await open();

  await user.dblClick(button('입고처리하고 환불하기'));
  await user.keyboard('{Escape}');
  expect(disabled(button('닫기'))).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  expect(mockArrival).toHaveBeenCalledTimes(1);

  finish({ ...views.r1, status: 'inspected' });
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

it('결과를 모르는 반품을 남기고 닫으면 목록과 상세를 다시 읽는다', async () => {
  mockArrival.mockRejectedValueOnce(unknown);
  const { user, onClose, invalidate } = await open();

  await user.click(button('입고처리하고 환불하기'));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  expect(invalidate).not.toHaveBeenCalledWith({
    queryKey: customerReturnQueryKeys.all,
  });
  await user.keyboard('{Escape}');

  expect(invalidate).toHaveBeenCalledWith({
    queryKey: customerReturnQueryKeys.all,
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('상세를 못 읽으면 다시 불러오고, 이미 처리된 반품은 보내지 않는다', async () => {
  mockGet.mockRejectedValueOnce(unknown);
  const { user } = await open();

  expect(disabled(button('입고처리'))).toBe(true);
  views.r1 = view('r1', [item('a', '면봉', 1, 1)], { status: 'inspected' });
  await user.click(button('다시 불러오기'));

  expect(
    await screen.findByText(/지금은 입고처리할 수 없는 반품이에요/)
  ).toBeTruthy();
  expect(disabled(button('입고처리'))).toBe(true);
});

it('결과를 모른 채 닫았다 다시 열면 잠긴 칸이 돌아오고 같은 요청을 보낸다', async () => {
  mockArrival.mockRejectedValueOnce(unknown);
  const first = await open();

  await fill(first.user, '면봉 받은 수량', '1');
  await first.user.click(button('받은 만큼만 기록'));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  await first.user.click(button('닫기'));
  cleanup();

  const second = await open();
  expect(screen.getByText(UNKNOWN)).toBeTruthy();
  const received = screen.getByRole('textbox', { name: '면봉 받은 수량' });
  expect(received.getAttribute('value')).toBe('1');
  expect(disabled(received)).toBe(true);
  await second.user.click(button('받은 만큼만 기록'));

  await waitFor(() => expect(second.onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls[1]).toEqual(mockArrival.mock.calls[0]);
  expect(sentReceives.size).toBe(0);
});

it('결과를 모르는 반품부터 다시 보내고, 막힌 반품이 그것을 막지 않는다', async () => {
  views.r2 = view('r2', [item('c', '리무버', 1)]);
  mockArrival.mockRejectedValueOnce(unknown).mockImplementationOnce(() => {
    mockWarehouses.mockResolvedValue([]);

    return Promise.reject(rejection);
  });
  const { user, onClose, onReceived } = await open(['r1', 'r2']);

  await user.click(button('2건 입고처리'));
  expect(
    await screen.findByText('배송을 확인하거나 반품 목적지를 먼저 정해 주세요')
  ).toBeTruthy();
  expect(box('r1').getByText(UNKNOWN)).toBeTruthy();
  expect(box('r2').getByText(rejection.message)).toBeTruthy();

  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(onReceived).toHaveBeenCalledWith('r1'));
  expect(mockArrival.mock.calls.map(([id]) => id)).toEqual(['r1', 'r2', 'r1']);
  expect(mockArrival.mock.calls[2]).toEqual(mockArrival.mock.calls[0]);
  await waitFor(() =>
    expect(screen.queryByRole('region', { name: /주문-r1$/ })).toBeNull()
  );
  expect(disabled(button('입고처리하고 환불하기'))).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});

async function leaveUnknown(prepare?: Array<[string, string]>) {
  mockArrival.mockRejectedValueOnce(unknown);
  const { user } = await open();

  for (const [label, value] of prepare ?? []) {
    await fill(user, label, value);
  }

  await user.click(
    button(prepare ? '입고처리하고 CS로 넘기기' : '입고처리하고 환불하기')
  );
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  await user.click(button('닫기'));
  cleanup();
}

it('다시 열었을 때 다른 곳에서 받았으면 앞 요청을 다시 보내지 않는다', async () => {
  await leaveUnknown();
  views.r1 = view('r1', [item('a', '면봉', 3, 1), item('b', '글루', 1, 1)]);
  const { user } = await open();

  expect(screen.getByText(CHANGED)).toBeTruthy();
  expect(screen.queryByText(UNKNOWN)).toBeNull();
  expect(sentReceives.get('r1')?.command).toBeNull();
  expect(disabled(button('입고처리'))).toBe(true);

  await fill(user, '면봉 받은 수량', '2');
  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(mockArrival).toHaveBeenCalledTimes(2));
  const [before, after] = mockArrival.mock.calls.map(([, body]) => body);
  expect(after.items).toEqual([
    { customerReturnItemId: 'a', quantity: 2, knownArrivedQty: 1 },
  ]);
  expect(after.idempotencyKey).not.toBe(before.idempotencyKey);
});

it('다시 열었을 때 도착이 이미 기록됐으면 적어 둔 보류로 검수만 보낸다', async () => {
  await leaveUnknown([['면봉 보류', '1']]);
  views.r1 = view('r1', [item('a', '면봉', 3, 3), item('b', '글루', 1, 1)]);
  const { user } = await open();

  await user.click(button('입고처리하고 CS로 넘기기'));
  await waitFor(() => expect(mockInspection).toHaveBeenCalledTimes(1));
  expect(mockArrival).toHaveBeenCalledTimes(1);
  expect(mockInspection).toHaveBeenCalledWith('r1', {
    items: [
      { customerReturnItemId: 'a', accepted: 2, rejected: 0, held: 1 },
      { customerReturnItemId: 'b', accepted: 1, rejected: 0, held: 0 },
    ],
  });
});

it('다시 열었을 때 이미 처리됐으면 앞 요청을 버린다', async () => {
  await leaveUnknown();
  views.r1 = { ...views.r1, status: 'inspected' };
  await open();

  expect(screen.getByText(/지금은 입고처리할 수 없는 반품이에요/)).toBeTruthy();
  expect(screen.queryByText(UNKNOWN)).toBeNull();
  expect(sentReceives.size).toBe(0);
  expect(disabled(button('입고처리'))).toBe(true);
});

it('다시 열었을 때 못 읽으면 앞 요청을 간직하고, 읽은 뒤에 같은 요청을 보낸다', async () => {
  await leaveUnknown();
  mockGet.mockRejectedValueOnce(unknown);
  const { user, onClose } = await open();

  expect(screen.getByText(/내용을 불러오지 못했어요/)).toBeTruthy();
  expect(sentReceives.has('r1')).toBe(true);
  expect(disabled(button('입고처리'))).toBe(true);

  await user.click(button('다시 불러오기'));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls[1]).toEqual(mockArrival.mock.calls[0]);
});

it('다른 곳에서 일부를 받아 거절되면 남은 수량을 채울 때 적어 둔 보류가 돌아온다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 4)]);
  mockArrival.mockRejectedValueOnce(rejection);
  const { user, onClose } = await open();

  await fill(user, '면봉 보류', '1');
  views.r1 = view('r1', [item('a', '면봉', 4, 1)]);
  await user.click(button('입고처리하고 CS로 넘기기'));
  expect(await screen.findByText(CHANGED)).toBeTruthy();
  const held = () =>
    screen.getByRole('textbox', { name: '면봉 보류' }).getAttribute('value');
  expect(held()).toBe('0');

  await fill(user, '면봉 받은 수량', '3');
  expect(held()).toBe('1');
  await user.click(button('입고처리하고 CS로 넘기기'));

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls[1][1].inspection).toEqual([
    { customerReturnItemId: 'a', accepted: 3, rejected: 0, held: 1 },
  ]);
});

it('돌아온 보류를 고치면 고친 값이 남는다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 4)]);
  mockArrival.mockRejectedValueOnce(rejection);
  const { user } = await open();

  await fill(user, '면봉 보류', '1');
  views.r1 = view('r1', [item('a', '면봉', 4, 1)]);
  await user.click(button('입고처리하고 CS로 넘기기'));
  expect(await screen.findByText(CHANGED)).toBeTruthy();
  await fill(user, '면봉 받은 수량', '3');
  await fill(user, '면봉 보류', '0');

  expect(button('입고처리하고 환불하기')).toBeTruthy();
});

it('잠긴 반품은 후보가 바뀌어도 보냈던 창고를 보인다', async () => {
  await leaveUnknown();
  views.r2 = view('r2', [item('c', '리무버', 1)]);
  mockWarehouses.mockResolvedValue([INCHEON]);
  const { user } = await open(['r1', 'r2']);

  expect(box('r1').getByText('부천 물류창고')).toBeTruthy();
  expect(box('r2').getByText('인천 창고')).toBeTruthy();
  await user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(mockArrival).toHaveBeenCalledTimes(2));
  expect(mockArrival.mock.calls[1]).toEqual(mockArrival.mock.calls[0]);
});

it('검수 결과를 모른 채 다시 열면 잠긴 채 같은 검수만 보낸다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 4, 4)]);
  mockInspection.mockRejectedValueOnce(unknown);
  const first = await open();

  await fill(first.user, '면봉 보류', '1');
  await first.user.click(button('입고처리하고 CS로 넘기기'));
  expect(await screen.findByText(UNKNOWN)).toBeTruthy();
  await first.user.click(button('닫기'));
  cleanup();

  const second = await open();
  const held = screen.getByRole('textbox', { name: '면봉 보류' });
  expect(screen.getByText(UNKNOWN)).toBeTruthy();
  expect(held.getAttribute('value')).toBe('1');
  expect(disabled(held)).toBe(true);
  await second.user.click(button('입고처리하고 CS로 넘기기'));

  await waitFor(() => expect(second.onClose).toHaveBeenCalled());
  expect(mockArrival).not.toHaveBeenCalled();
  expect(mockInspection.mock.calls[1]).toEqual(mockInspection.mock.calls[0]);
  expect(sentReceives.size).toBe(0);
});

const valueOf = (label: string) =>
  screen.getByRole('textbox', { name: label }).getAttribute('value');

it('받은 수량을 고쳐 쓰는 동안 잠깐 덜 온 상태가 되어도 불량과 보류가 돌아온다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 3), item('b', '글루', 12)]);
  const { user } = await open();

  await fill(user, '면봉 보류', '1');
  await fill(user, '면봉 불량', '1');
  await fill(user, '글루 받은 수량', '1');
  expect(valueOf('면봉 보류')).toBe('0');
  await user.type(
    screen.getByRole('textbox', { name: '글루 받은 수량' }),
    '2',
    { initialSelectionStart: 1, initialSelectionEnd: 1 }
  );

  expect(valueOf('글루 받은 수량')).toBe('12');
  expect(valueOf('면봉 보류')).toBe('1');
  expect(valueOf('면봉 불량')).toBe('1');
  expect(button('입고처리하고 CS로 넘기기')).toBeTruthy();

  await fill(user, '면봉 보류', '0');
  expect(valueOf('면봉 보류')).toBe('0');
  expect(button('입고처리하고 환불하기')).toBeTruthy();
});

it('덜 온 채 기록해도 적어 둔 불량과 보류를 남겨, 나머지를 받을 때 되살린다', async () => {
  views.r1 = view('r1', [item('a', '면봉', 3), item('b', '글루', 2)]);
  const first = await open();

  await fill(first.user, '면봉 보류', '1');
  await fill(first.user, '글루 받은 수량', '1');
  await first.user.click(button('받은 만큼만 기록'));
  await waitFor(() => expect(first.onClose).toHaveBeenCalled());
  cleanup();

  const second = await open();
  expect(valueOf('글루 받은 수량')).toBe('1');
  expect(valueOf('면봉 보류')).toBe('1');
  await second.user.click(button('입고처리하고 CS로 넘기기'));

  await waitFor(() => expect(second.onClose).toHaveBeenCalled());
  expect(mockArrival.mock.calls[1][1]).toMatchObject({
    items: [{ customerReturnItemId: 'b', quantity: 1, knownArrivedQty: 1 }],
    inspection: [
      { customerReturnItemId: 'a', accepted: 2, rejected: 0, held: 1 },
      { customerReturnItemId: 'b', accepted: 2, rejected: 0, held: 0 },
    ],
  });
  expect(sentReceives.size).toBe(0);
});

it.each(['읽기 전에', '읽은 뒤에'])(
  '거절된 뒤 다시 %s 창이 닫혀도 적어 둔 보류가 돌아온다',
  async (moment) => {
    views.r1 = view('r1', [item('a', '면봉', 4)]);
    mockArrival.mockRejectedValueOnce(rejection);
    const first = await open();
    let answer: (value: CustomerReturnView) => void = () => undefined;

    await fill(first.user, '면봉 보류', '1');
    views.r1 = view('r1', [item('a', '면봉', 4, 1)]);

    if (moment === '읽기 전에') {
      mockGet.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        })
      );
    }

    await first.user.click(button('입고처리하고 CS로 넘기기'));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));

    if (moment === '읽은 뒤에') {
      await waitFor(() => expect(disabled(button('닫기'))).toBe(false));
      await first.user.click(button('닫기'));
    }

    cleanup();
    answer(views.r1);
    await waitFor(() =>
      expect(sentReceives.get('r1')?.remembered).not.toBeNull()
    );

    const second = await open();
    expect(disabled(button('입고처리'))).toBe(true);
    await fill(second.user, '면봉 받은 수량', '3');

    expect(
      screen.getByRole('textbox', { name: '면봉 보류' }).getAttribute('value')
    ).toBe('1');
    expect(disabled(button('입고처리하고 CS로 넘기기'))).toBe(false);
  }
);

it('거절된 뒤 고친 값도 다시 열면 남아 있다', async () => {
  mockArrival.mockRejectedValueOnce(rejection);
  const first = await open();

  await first.user.click(button('입고처리하고 환불하기'));
  await waitFor(() => expect(disabled(button('닫기'))).toBe(false));
  await fill(first.user, '글루 보류', '1');
  await first.user.click(button('닫기'));
  cleanup();
  await open();

  expect(
    screen.getByRole('textbox', { name: '글루 보류' }).getAttribute('value')
  ).toBe('1');
  expect(button('입고처리하고 CS로 넘기기')).toBeTruthy();
});

it('못 읽은 반품이 남아 있어도 읽힌 반품은 보낸다', async () => {
  await leaveUnknown();
  views.r2 = view('r2', [item('c', '리무버', 1)]);
  mockGet.mockImplementation((id) =>
    id === 'r1' ? Promise.reject(unknown) : Promise.resolve(views[id])
  );
  const { user, onClose, onReceived } = await open(['r1', 'r2']);

  await user.click(button('입고처리하고 환불하기'));

  await waitFor(() => expect(onReceived).toHaveBeenCalledWith('r2'));
  expect(mockArrival.mock.calls.map(([id]) => id)).toEqual(['r1', 'r2']);
  expect(box('r1').getByRole('button', { name: '다시 불러오기' })).toBeTruthy();
  expect(sentReceives.get('r1')?.command).not.toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});
