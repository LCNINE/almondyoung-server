/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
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
import { inboundClient } from '@/lib/api/domains/inventory/inbound.client';
import { purchaseOrdersClient } from '@/lib/api/domains/inventory/purchase-orders.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { suppliersClient } from '@/lib/api/domains/inventory/suppliers.client';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import { warehousesClient } from '@/lib/api/domains/inventory/warehouses.client';
import type {
  StockEventDetailDto,
  SupplierDto,
} from '@/lib/types/dto/inventory';
import {
  adjustEventDetail,
  stockEventDetail,
} from '../../utils/__fixtures__/stock-event-detail';
import { lineStateOf } from '../../../inbound/lib/__fixtures__/line-state';
import {
  RESEND_NOTICE,
  UNSURE_CLOSED,
} from '../../../inbound/lib/receipt-line-cancel';
import { EditDialog } from './edit-dialog';

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: {
    getStockEvent: jest.fn(),
    updateStockEvent: jest.fn(),
    cancelStockEvent: jest.fn(),
  },
}));

jest.mock('@/lib/api/domains/inventory/suppliers.client', () => ({
  suppliersClient: { list: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: {
    cancel: jest.fn(),
    return: jest.fn(),
    lines: { state: jest.fn() },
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
    id === 'u-1' ? '김담당' : '',
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

const ALL = [
  'inventory.stock.read',
  'inventory.stock.operate',
  'inventory.stock.adjust',
  'inventory.cost.read',
  'inventory.master.read',
];
let mockHeld = ALL;

jest.mock('@/hooks/use-permission', () => {
  const can = (keys: readonly string[]) =>
    keys.some((key) => mockHeld.includes(key));
  type Action = { permission: readonly string[] };

  return {
    usePermissionCheck: () => ({
      can,
      canRun: ({ permission }: Action) => can(permission),
      blockedReason: ({ permission }: Action) =>
        can(permission) ? null : '권한이 없어요',
    }),
  };
});

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const read = jest.mocked(stocksClient.getStockEvent);
const update = jest.mocked(stocksClient.updateStockEvent);
const cancelEvent = jest.mocked(stocksClient.cancelStockEvent);
const suppliers = jest.mocked(suppliersClient.list);
const onClose = jest.fn();
const onOnly = jest.fn();
let client: QueryClient;

const refused = (statusCode: number, message: string) =>
  new CustomError({ message, statusCode, response: { message } });

const gone = () =>
  new CustomError({
    message: '기록을 찾을 수 없어요. 목록을 새로 불러와 주세요',
    statusCode: 404,
    response: {
      code: 'NOT_FOUND',
      message: '기록을 찾을 수 없어요. 목록을 새로 불러와 주세요',
    },
  });

const supplier = (id: string, name: string): SupplierDto => ({
  id,
  name,
  contact: null,
  address: null,
  businessInfo: null,
  purchaseSettings: null,
  paymentInfo: null,
  description: null,
  memo: null,
  purchaseManagerId: null,
  defaultWarehouseId: null,
  categories: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

const supplierPage = (data: SupplierDto[], total = data.length) => ({
  data,
  total,
  page: 1,
  limit: 100,
});

async function open(event: StockEventDetailDto = stockEventDetail()) {
  read.mockResolvedValue(event);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EditDialog eventId={event.id} onClose={onClose} onOnly={onOnly} />
    </QueryClientProvider>
  );

  await screen.findByLabelText('상품명');
  await screen.findByRole('option', { name: '중국 창고' });
}

const field = (label: string) =>
  screen.getByLabelText<HTMLInputElement | HTMLSelectElement>(label);
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) => userEvent.click(button(name));
const fill = async (label: string, value: string) => {
  await userEvent.clear(field(label));

  if (value) await userEvent.type(field(label), value);
};
const heads = () =>
  screen.getAllByRole('rowheader').map((cell) => cell.textContent);
const body = () => screen.getByRole('dialog').textContent;

beforeEach(() => {
  jest.resetAllMocks();
  mockHeld = ALL;
  update.mockResolvedValue(stockEventDetail());
  cancelEvent.mockResolvedValue(undefined);
  jest.mocked(inboundClient.cancel).mockResolvedValue({ success: true });
  jest
    .mocked(inboundClient.lines.state)
    .mockResolvedValue(
      lineStateOf({ quantity: 20, cancelableQty: 18, returnableQty: 18 })
    );
  jest.mocked(inboundClient.return).mockResolvedValue({ success: true });
  suppliers.mockResolvedValue(
    supplierPage([supplier('s-1', '한국'), supplier('s-2', '중국')])
  );
  jest.mocked(warehousesClient.getWarehouses).mockResolvedValue(
    ['부천 창고', '중국 창고'].map((name, index) => ({
      id: `w-${index + 1}`,
      name,
      isSellable: index === 0,
      acceptsReturns: false,
      type: 'domestic',
      location: '',
    }))
  );
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe('보이는 값', () => {
  it('입고는 시안의 칸 순서로 보인다', async () => {
    await open(stockEventDetail({ lastEditedAt: '2026-12-28T03:00:00.000Z' }));

    screen.getByRole('dialog', { name: '입고내역수정' });
    expect(heads()).toEqual([
      '일자',
      '최종수정일자',
      '상품명',
      '옵션내용',
      '창고',
      '재고작업구분',
      '공급처',
      '입고수량',
      '원가',
      '입고금액',
      '작업자',
      '처리여부',
      '작업메모',
    ]);
    expect(field('일자').value).toBe('2026-12-28');
    expect(field('최종수정일자').value).toBe('2026-12-28 12:00');
    expect(field('상품명').value).toBe('속눈썹 글루');
    expect(field('옵션내용').value).toBe('5ml 블랙');
    expect(field('재고작업구분').value).toBe('직접 입고');
    expect(field('입고수량').value).toBe('20');
    expect(field('원가').value).toBe('5,000');
    expect(field('입고금액').value).toBe('100,000');
    expect(field('작업자').value).toBe('김담당');
    screen.getByText('삭제한 기록은 되살릴 수 없어요.');
    expect(body()).not.toContain('simple_inbound');
  });

  it('재고 조정은 이름을 바꾸고 창고를 잠그고 사유를 보이며 회송이 없다', async () => {
    await open(adjustEventDetail());

    screen.getByRole('dialog', { name: '재고조정내역수정' });
    expect(heads()).toContain('조정수량');
    expect(heads()).toContain('조정금액');
    expect(field('재고작업구분').value).toBe('재고 조정');
    screen.getByText('재고조정 · 실사 조정');
    expect(field('창고').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: '회송' })).toBeNull();
  });

  it('원가 권한이 없으면 원가와 금액 줄이 없다', async () => {
    mockHeld = ['inventory.stock.operate', 'inventory.stock.adjust'];

    const { unitCost: _cost, amount: _amount, ...rest } = stockEventDetail();

    await open(rest);
    expect(heads()).not.toContain('원가');
    expect(heads()).not.toContain('입고금액');
  });

  it('상품과 연결이 끊긴 공급처도 저장된 값으로 보인다', async () => {
    await open(
      stockEventDetail({ supplierId: 's-9', supplierName: '옛 거래처' })
    );

    expect(field('공급처').value).toBe('s-9');
    screen.getByRole('option', { name: '옛 거래처' });
    expect(screen.queryByRole('option', { name: '-' })).toBeNull();
  });

  it('선반에 넣은 수량이 있으면 창고와 삭제를 잠그고 까닭을 말한다', async () => {
    await open(
      stockEventDetail({
        putawayQty: 2,
        minQuantity: 2,
        cancelableQty: 18,
        returnableQty: 18,
        warehouseLock: '2개를 이미 선반에 넣어서 창고를 바꿀 수 없어요.',
        deleteLock:
          '2개를 이미 선반에 넣어서 삭제할 수 없어요. 삭제하려면 물류앱에서 적치를 먼저 취소해 주세요.',
      })
    );

    expect(field('창고').disabled).toBe(true);
    screen.getByText('2개를 이미 선반에 넣어서 창고를 바꿀 수 없어요.');
    screen.getByText(/^2개를 이미 선반에 넣어서 삭제할 수 없어요/);
    expect(button('삭제').disabled).toBe(true);
    expect(button('회송').disabled).toBe(false);
  });

  it('상자로 받은 입고는 수량과 삭제가 잠긴다', async () => {
    await open(
      stockEventDetail({
        source: 'inbound_shipment',
        minQuantity: 20,
        maxQuantity: 20,
        quantityLock: '상자로 받은 입고라 수량을 바꿀 수 없어요.',
        warehouseLock: '상자로 받은 입고라 창고를 바꿀 수 없어요.',
        deleteLock: '상자로 받은 입고라 물류앱에서 상자째 취소해야 해요.',
      })
    );

    expect(field('재고작업구분').value).toBe('선적 상자 입고');
    expect(field('입고수량').disabled).toBe(true);
    screen.getByText('상자로 받은 입고라 수량을 바꿀 수 없어요.');
    expect(field('원가').disabled).toBe(false);
    expect(button('삭제').disabled).toBe(true);
  });

  it('operate 만 있으면 창고, 공급처, 원가가 잠기고 수량과 메모는 고칠 수 있다', async () => {
    mockHeld = ['inventory.stock.operate', 'inventory.cost.read'];
    await open();

    for (const label of ['창고', '공급처', '원가', '입고금액']) {
      expect(field(label).disabled).toBe(true);
    }
    for (const label of ['입고수량', '처리여부', '작업메모']) {
      expect(field(label).disabled).toBe(false);
    }

    expect(button('삭제').disabled).toBe(false);
  });

  it('adjust 만 있으면 메모와 삭제, 회송이 잠긴다', async () => {
    mockHeld = ['inventory.stock.adjust', 'inventory.cost.read'];
    await open();

    for (const label of ['처리여부', '작업메모']) {
      expect(field(label).disabled).toBe(true);
    }

    expect(button('삭제').disabled).toBe(true);
    expect(button('회송').disabled).toBe(true);
  });

  it('창고와 공급처 목록을 못 읽으면 잠그고 이름만 보인다', async () => {
    suppliers.mockRejectedValue(refused(403, '권한이 없어요'));
    jest
      .mocked(warehousesClient.getWarehouses)
      .mockRejectedValue(refused(403, '권한이 없어요'));
    read.mockResolvedValue(stockEventDetail());
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <EditDialog eventId="e-1" onClose={onClose} onOnly={onOnly} />
      </QueryClientProvider>
    );

    await screen.findByRole('option', { name: '한국' });
    screen.getByRole('option', { name: '부천 창고' });
    expect(field('창고').disabled).toBe(true);
    expect(field('공급처').disabled).toBe(true);
  });
});

describe('수량과 금액', () => {
  it('줄이거나 늘리면 무슨 일이 일어나는지 말한다', async () => {
    await open();
    await fill('입고수량', '13');
    screen.getByText('7개를 취소해요.');
    expect(field('입고금액').value).toBe('65,000');

    await fill('입고수량', '25');
    screen.getByText('5개를 더 입고해요. 늘어난 수량은 입고존에 들어가요.');
    expect(button('수정완료').disabled).toBe(false);
  });

  it('발주에 남은 수량을 넘으면 알리고 수정완료를 끈다', async () => {
    await open(
      stockEventDetail({
        source: 'purchase_order',
        quantity: 7,
        maxQuantity: 10,
        cancelableQty: 7,
      })
    );
    await fill('입고수량', '11');

    screen.getByText(
      '발주에 남은 수량은 3개예요. 넘는 수량은 직접 입고로 받아 주세요'
    );
    expect(button('수정완료').disabled).toBe(true);
  });

  it('금액을 고치면 원가만 반올림해 보내고 금액은 보내지 않는다', async () => {
    await open();
    await fill('입고금액', '90010');
    expect(field('입고금액').value).toBe('90010');
    expect(field('원가').value).toBe('4,501');

    await userEvent.tab();
    expect(field('입고금액').value).toBe('90,020');

    await press('수정완료');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).toEqual({
      eventId: 'e-1',
      idempotencyKey: expect.any(String),
      lastEditId: 'edit-1',
      seenMemo: null,
      seenNoteStatus: 'none',
      unitCost: 4501,
    });
  });

  it('모르는 원가는 빈 칸이고 비운 채 저장하면 보내지 않는다', async () => {
    await open(stockEventDetail({ unitCost: null, amount: null }));
    expect(field('원가').value).toBe('');
    expect(field('입고금액').value).toBe('');

    await fill('입고수량', '13');
    await press('수정완료');
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).not.toHaveProperty('unitCost');
  });

  it('적어 둔 원가를 비우면 저장할 수 없다', async () => {
    await open();
    await fill('원가', '');

    screen.getByText('원가를 숫자로 적어 주세요');
    expect(button('수정완료').disabled).toBe(true);
  });
});

describe('공급처 권한', () => {
  it('공급처 목록 권한이 없으면 이름만 보이고 선택지를 부르지 않는다', async () => {
    mockHeld = [
      'inventory.stock.read',
      'inventory.stock.adjust',
      'inventory.cost.read',
    ];
    await open();

    expect(field('공급처').disabled).toBe(true);
    expect(field('창고').disabled).toBe(false);
    screen.getByRole('option', { name: '한국' });
    expect(suppliers).not.toHaveBeenCalled();
  });
});

describe('공급처 고르기', () => {
  it('상품과 연결되지 않은 새 공급처도 고르고, 한 번에 다 오면 찾기 칸이 없다', async () => {
    suppliers.mockResolvedValue(
      supplierPage([supplier('s-1', '한국'), supplier('s-7', '새 거래처')])
    );
    await open();
    await screen.findByRole('option', { name: '새 거래처' });
    expect(suppliers).toHaveBeenCalledWith({ limit: 100 });
    expect(screen.queryByLabelText('공급처 찾기')).toBeNull();
    await userEvent.selectOptions(field('공급처'), '새 거래처');
    await press('수정완료');

    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0].supplierId).toBe('s-7');
  });

  it('다 오지 않으면 이름으로 찾아 고르고, 다시 찾아도 고른 공급처가 남는다', async () => {
    suppliers.mockImplementation(async (filters) =>
      filters?.search
        ? supplierPage(
            filters.search === '새' ? [supplier('s-7', '새 거래처')] : []
          )
        : supplierPage([supplier('s-1', '한국')], 120)
    );
    await open();

    const find = await screen.findByLabelText('공급처 찾기');

    screen.getByText('공급처가 많아 일부만 보여요. 이름으로 찾아 주세요');
    await userEvent.type(find, '새{Enter}');
    expect(update).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await screen.findByRole('option', { name: '새 거래처' });
    await userEvent.selectOptions(field('공급처'), '새 거래처');

    await userEvent.type(find, '없음');
    await waitFor(() =>
      expect(suppliers).toHaveBeenLastCalledWith({
        search: '새없음',
        limit: 100,
      })
    );
    expect(field('공급처').value).toBe('s-7');
    expect(screen.getByLabelText('공급처 찾기')).toBe(find);
    await press('수정완료');

    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0].supplierId).toBe('s-7');
  });
});

it('뺀 조정은 수량과 금액 앞에 빼기를 붙이고 보내는 값은 양수다', async () => {
  await open(
    adjustEventDetail({
      transitionType: 'ADJUST_DOWN',
      quantity: -3,
      amount: -2700,
      maxQuantity: 9,
    })
  );
  expect(field('조정수량').value).toBe('3');
  expect(field('조정수량').parentElement?.textContent).toMatch(/^-/);
  expect(field('조정금액').parentElement?.textContent).toMatch(/^-/);

  for (const sign of screen.getAllByText('-', { selector: 'span' })) {
    expect(sign.className).toBe('text-[#0000e6]');
  }

  await fill('조정수량', '5');
  await press('수정완료');

  await waitFor(() => expect(update).toHaveBeenCalled());
  expect(update.mock.calls[0][0].quantity).toBe(5);
});

describe('새로 불러온 뒤', () => {
  const message = '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요';

  const reloadAs = async (event: StockEventDetailDto) => {
    update.mockRejectedValueOnce(refused(409, message));
    read.mockResolvedValue(event);
    await press('수정완료');
    await screen.findByText(message);
    await press('새로 불러오기');
    await screen.findByText(/^새로 불러왔어요/);
  };

  it('되돌려 둔 칸은 남의 수정 위에 보내지 않고, 둘 다 고친 칸은 새 값을 보여 준다', async () => {
    await open();
    await fill('원가', '6000');
    await fill('원가', '5000');
    await fill('입고수량', '13');
    await reloadAs(
      stockEventDetail({ quantity: 15, unitCost: 4000, lastEditId: 'edit-2' })
    );

    screen.getByText('지금 저장된 값은 15개예요');
    expect(field('원가').value).toBe('4,000');
    await press('수정완료');

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update.mock.calls[1][0]).toEqual({
      eventId: 'e-1',
      idempotencyKey: expect.any(String),
      lastEditId: 'edit-2',
      seenMemo: null,
      seenNoteStatus: 'none',
      quantity: 13,
    });
  });

  it('새로 잠긴 칸은 버리고 알린 뒤 다른 칸을 저장한다', async () => {
    await open();
    await fill('입고수량', '13');
    await userEvent.selectOptions(field('창고'), '중국 창고');
    await fill('작업메모', '상자 눌림');
    await reloadAs(
      stockEventDetail({
        minQuantity: 20,
        maxQuantity: 20,
        quantityLock: '자리를 알 수 없는 기록이라 수량을 바꿀 수 없어요.',
        warehouseLock: '2개를 이미 선반에 넣어서 창고를 바꿀 수 없어요.',
        lastEditId: 'edit-2',
      })
    );

    screen.getByText(
      '새로 불러왔어요. 이제 고칠 수 없는 수량, 창고 칸은 저장된 값으로 되돌렸어요. 나머지 값은 확인한 뒤 저장해 주세요'
    );
    expect(field('입고수량').value).toBe('20');
    expect(field('창고').value).toBe('w-1');
    await press('수정완료');

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update.mock.calls[1][0]).toEqual({
      eventId: 'e-1',
      idempotencyKey: expect.any(String),
      lastEditId: 'edit-2',
      seenMemo: null,
      seenNoteStatus: 'none',
      memo: '상자 눌림',
    });
  });

  it('연 뒤 수량이 바뀌어 삭제가 거절되면 지우지 않고 새로 불러오게 한다', async () => {
    jest
      .mocked(inboundClient.cancel)
      .mockRejectedValueOnce(refused(409, message));
    await open();
    await press('삭제');
    await screen.findByText(message);

    expect(onClose).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    button('새로 불러오기');
  });
});

describe('저장', () => {
  it('바꾼 것이 없으면 보내지 않고 닫는다', async () => {
    await open();
    await press('수정완료');

    expect(update).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('바꾼 항목만 연 때의 수정 번호와 함께 보낸다', async () => {
    await open();
    await userEvent.selectOptions(field('창고'), '중국 창고');
    await userEvent.selectOptions(field('공급처'), '중국');
    await userEvent.selectOptions(field('처리여부'), '처리중');
    await fill('작업메모', '상자 눌림');
    await press('수정완료');

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).toEqual({
      eventId: 'e-1',
      idempotencyKey: expect.any(String),
      lastEditId: 'edit-1',
      seenMemo: null,
      seenNoteStatus: 'none',
      warehouseId: 'w-2',
      supplierId: 's-2',
      noteStatus: 'in_progress',
      memo: '상자 눌림',
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it('처리완료인데 메모가 비면 저장할 수 없다', async () => {
    await open();
    await userEvent.selectOptions(field('처리여부'), '처리완료');

    screen.getByText('작업메모를 적어 주세요');
    expect(button('수정완료').disabled).toBe(true);

    await fill('작업메모', '확인함');
    expect(button('수정완료').disabled).toBe(false);
  });

  it('저장 중에 두 번 눌러도 한 번만 보내고 닫히지 않는다', async () => {
    let finish: () => void = () => undefined;

    update.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(stockEventDetail());
        })
    );
    await open();
    await fill('입고수량', '13');

    const submit = button('수정완료');

    act(() => {
      submit.click();
      submit.click();
    });
    await waitFor(() => expect(submit.matches(':disabled')).toBe(true));
    await userEvent.keyboard('{Escape}');

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');

    if (overlay) await userEvent.click(overlay);

    expect(onClose).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('응답을 못 받고 다시 누르면 같은 멱등 키와 같은 수정 번호로 보낸다', async () => {
    update.mockRejectedValueOnce(
      new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 })
    );
    await open();
    await fill('입고수량', '13');
    read.mockResolvedValue(
      stockEventDetail({ quantity: 13, lastEditId: 'edit-2' })
    );
    await press('수정완료');
    await screen.findByText(
      '저장 결과를 확인하지 못했어요. 그대로 다시 누르면 두 번 반영되지 않아요'
    );
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(field('입고수량').value).toBe('13');

    await press('수정완료');
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    const [[first], [second]] = update.mock.calls;

    expect(second).toEqual(first);
  });

  it('다른 사람이 먼저 고쳤으면 입력을 남기고, 새로 불러와도 적은 값은 그대로다', async () => {
    const message = '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요';

    update.mockRejectedValueOnce(refused(409, message));
    await open();
    await fill('입고수량', '13');
    await fill('작업메모', '상자 눌림');
    read.mockResolvedValue(
      stockEventDetail({
        quantity: 15,
        cancelableQty: 15,
        unitCost: 4000,
        lastEditId: 'edit-2',
      })
    );
    await press('수정완료');
    await screen.findByText(message);
    expect(onClose).not.toHaveBeenCalled();
    expect(field('원가').value).toBe('5,000');

    await press('새로 불러오기');
    await screen.findByText(
      '새로 불러왔어요. 적어 둔 값은 그대로 두었으니 확인한 뒤 저장해 주세요'
    );
    expect(screen.queryByText(message)).toBeNull();
    expect(field('입고수량').value).toBe('13');
    expect(field('작업메모').value).toBe('상자 눌림');
    expect(field('원가').value).toBe('4,000');
    screen.getByText('2개를 취소해요.');

    await press('수정완료');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update.mock.calls[1][0]).toMatchObject({
      lastEditId: 'edit-2',
      quantity: 13,
      memo: '상자 눌림',
    });
    expect(update.mock.calls[1][0]).not.toHaveProperty('unitCost');
  });

  it('새로 불러오지 못하면 알리고 입력을 남긴다', async () => {
    update.mockRejectedValueOnce(refused(409, '이 기록은 수정할 수 없어요'));
    await open();
    await fill('입고수량', '13');
    await press('수정완료');
    await screen.findByText('이 기록은 수정할 수 없어요');

    read.mockRejectedValue(refused(500, 'Internal'));
    await press('새로 불러오기');
    await screen.findByText(
      '새로 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요'
    );
    expect(field('입고수량').value).toBe('13');
    button('새로 불러오기');
  });

  it('Enter 로도 저장한다', async () => {
    await open();
    await fill('입고수량', '13');
    fireEvent.submit(field('입고수량'));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  });
});

describe('삭제와 회송', () => {
  it('직접 입고는 취소 경로로 남은 수량을 모두 취소하고, 다시 눌러도 같은 키다', async () => {
    jest
      .mocked(inboundClient.cancel)
      .mockRejectedValueOnce(
        new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 })
      );
    await open();
    await press('삭제');
    await screen.findByRole('alert');
    await press('삭제');
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    const [[first], [second]] = jest.mocked(inboundClient.cancel).mock.calls;

    expect(first).toEqual({
      lineId: 'l-1',
      quantity: 20,
      lastEditId: 'edit-1',
      expectedWarehouseId: 'w-1',
      idempotencyKey: expect.any(String),
    });
    expect(second).toEqual(first);
    expect(update).not.toHaveBeenCalled();
  });

  it('발주 입고는 발주 입고 취소로 보낸다', async () => {
    await open(
      stockEventDetail({
        source: 'purchase_order',
        quantity: 7,
        cancelableQty: 7,
      })
    );
    await press('삭제');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(
      jest.mocked(purchaseOrdersClient.cancelReceiptLine).mock.calls[0][0]
    ).toMatchObject({
      receiptLineId: 'l-1',
      quantity: 7,
      lastEditId: 'edit-1',
      expectedWarehouseId: 'w-1',
    });
  });

  it('재고 조정은 기록 취소로 보내고 adjust 권한이 있어야 한다', async () => {
    await open(adjustEventDetail());
    await press('삭제');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(cancelEvent.mock.calls[0][0]).toEqual({
      eventId: 'e-1',
      lastEditId: 'edit-1',
    });

    cleanup();
    mockHeld = ['inventory.stock.operate'];
    await open(adjustEventDetail());
    expect(button('삭제').disabled).toBe(true);
  });

  it('고친 적 없는 재고 조정은 null 을 보내고, 연 뒤 바뀌었으면 새로 불러오게 한다', async () => {
    const message = '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요';

    cancelEvent.mockRejectedValueOnce(refused(409, message));
    await open(adjustEventDetail({ lastEditId: null }));
    await press('삭제');
    await screen.findByText(message);

    expect(cancelEvent.mock.calls[0][0].lastEditId).toBeNull();
    button('새로 불러오기');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('재고 조정 삭제의 응답을 잃었는데 기록이 없어졌으면 삭제했다고 알리고 닫는다', async () => {
    await open(adjustEventDetail());
    cancelEvent.mockRejectedValueOnce(refused(503, 'down'));
    read.mockRejectedValue(gone());
    await press('삭제');

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith('재고 조정 기록을 삭제했어요');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('408 뒤 삭제도 같은 키로 다시 보내라고 안내한다', async () => {
    const cancel = jest.mocked(inboundClient.cancel);

    cancel.mockRejectedValueOnce(refused(408, 'timeout'));
    await open();
    await press('삭제');
    await screen.findByText(
      '저장 결과를 확인하지 못했어요. 그대로 다시 누르면 두 번 반영되지 않아요'
    );
    await press('삭제');
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    expect(cancel.mock.calls[1]).toEqual(cancel.mock.calls[0]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('삭제 결과를 모르는 채 닫으면 알린다', async () => {
    jest
      .mocked(inboundClient.cancel)
      .mockRejectedValueOnce(refused(503, 'down'));
    await open();
    await press('삭제');
    await screen.findByRole('alert');
    await userEvent.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(UNSURE_CLOSED);
  });

  it('회송 사이 다른 창고로 옮겨졌으면 알리고, 회송 창을 닫아 새 창고를 보여 준다', async () => {
    const message =
      '이 입고는 다른 창고로 옮겨졌어요. 새로 불러온 뒤 다시 해 주세요';
    const send = jest.mocked(inboundClient.return);

    send.mockRejectedValueOnce(refused(409, message));
    await open();
    await press('회송');

    const dialog = await screen.findByRole('dialog', { name: '회송' });

    await within(dialog).findByLabelText('회송할 수량');
    read.mockResolvedValue(
      stockEventDetail({
        warehouseId: 'w-2',
        warehouseName: '중국 창고',
        lastEditId: 'edit-2',
      })
    );
    await userEvent.click(within(dialog).getByRole('button', { name: '회송' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    expect(send.mock.calls[0][0].expectedWarehouseId).toBe('w-1');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '회송' })).toBeNull()
    );
    expect(field('창고').value).toBe('w-2');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('회송 결과를 모르는 채 닫고 다시 열면 새 키로 보낸다', async () => {
    const send = jest.mocked(inboundClient.return);
    const openReturn = async () => {
      await press('회송');

      const dialog = await screen.findByRole('dialog', { name: '회송' });
      const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
        name: '회송',
      });

      await waitFor(() => expect(submit.disabled).toBe(false));
      await userEvent.click(submit);

      return dialog;
    };

    send.mockRejectedValueOnce(refused(408, 'timeout'));
    await open();

    const dialog = await openReturn();

    await within(dialog).findByText(RESEND_NOTICE);
    await userEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
    expect(toast.error).toHaveBeenLastCalledWith(UNSURE_CLOSED);
    await openReturn();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));

    expect(send.mock.calls[1][0].idempotencyKey).not.toBe(
      send.mock.calls[0][0].idempotencyKey
    );
  });

  it('남은 수량 전부를 지울 수 없으면 삭제가 꺼진다', async () => {
    await open(stockEventDetail({ cancelableQty: 15 }));

    expect(button('삭제').disabled).toBe(true);
  });

  it('회송은 회송할 수 있는 수량으로 열리고, 끝나면 적던 값을 두고 새로 읽는다', async () => {
    await open(stockEventDetail({ returnableQty: 18, cancelableQty: 18 }));
    await fill('작업메모', '적던 메모');
    await press('회송');

    const dialog = await screen.findByRole('dialog', { name: '회송' });
    const quantity =
      await within(dialog).findByLabelText<HTMLInputElement>('회송할 수량');

    expect(quantity.value).toBe('18');
    within(dialog).getByText('아직 선반에 안 넣은 18개까지 회송할 수 있어요.');

    read.mockResolvedValue(
      stockEventDetail({
        returnedQty: 18,
        returnableQty: 0,
        cancelableQty: 0,
        deleteLock: '18개를 이미 회송해서 삭제할 수 없어요.',
      })
    );
    await userEvent.click(within(dialog).getByRole('button', { name: '회송' }));

    await screen.findByText('18개를 이미 회송해서 삭제할 수 없어요.');
    expect(jest.mocked(inboundClient.return).mock.calls[0][0]).toMatchObject({
      lineId: 'l-1',
      quantity: 18,
    });
    expect(field('작업메모').value).toBe('적던 메모');
    expect(button('회송').disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });
});

it('회송 창은 열 때와 거절된 뒤 한도를 다시 읽고, 적던 값과 수정 번호는 그대로다', async () => {
  const state = jest.mocked(inboundClient.lines.state);

  state.mockResolvedValueOnce(lineStateOf({ returnableQty: 9 }));
  state.mockResolvedValue(lineStateOf({ returnableQty: 4 }));
  jest
    .mocked(inboundClient.return)
    .mockRejectedValueOnce(refused(409, '회송할 수 있는 수량을 넘었어요'));
  await open();
  expect(state).not.toHaveBeenCalled();
  await fill('작업메모', '적던 메모');
  await press('회송');

  const dialog = await screen.findByRole('dialog', { name: '회송' });

  await within(dialog).findByText(
    '아직 선반에 안 넣은 9개까지 회송할 수 있어요.'
  );
  expect(state).toHaveBeenCalledWith('l-1', 'w-1');
  await userEvent.click(within(dialog).getByRole('button', { name: '회송' }));
  await within(dialog).findByText(
    '아직 선반에 안 넣은 4개까지 회송할 수 있어요.'
  );
  await userEvent.click(within(dialog).getByRole('button', { name: '닫기' }));

  expect(field('작업메모').value).toBe('적던 메모');
  await press('수정완료');
  await waitFor(() => expect(update).toHaveBeenCalled());
  expect(update.mock.calls[0][0]).toMatchObject({
    lastEditId: 'edit-1',
    memo: '적던 메모',
  });
});

it('내역을 누르면 그 기록만 보게 한다', async () => {
  await open();
  await press('내역');

  expect(onOnly).toHaveBeenCalledWith('e-1');
});

it('기록을 못 읽으면 알리고 다시 시도하게 한다', async () => {
  read.mockRejectedValueOnce(
    refused(404, '기록을 찾을 수 없어요. 목록을 새로 불러와 주세요')
  );
  read.mockResolvedValue(stockEventDetail());
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EditDialog eventId="e-1" onClose={onClose} onOnly={onOnly} />
    </QueryClientProvider>
  );

  await screen.findByText('기록을 찾을 수 없어요. 목록을 새로 불러와 주세요');
  await press('다시 시도');
  await screen.findByLabelText('상품명');
});
