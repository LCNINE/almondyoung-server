/**
 * @jest-environment jsdom
 */
import { webcrypto } from 'node:crypto';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { inboundClient } from '@/lib/api/domains/inventory/inbound.client';
import { labelQueueClient } from '@/lib/api/domains/inventory/label-queue.client';
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import type { PermissionedAction } from '@/lib/auth/mutation-permission';
import type {
  StockDetailDto,
  StockHistoryDto,
  UsualShelfDto,
} from '@/lib/types/dto/inventory';
import { group, locationRow, sku } from '../../utils/__fixtures__/stock';
import { pendingIoOf, pendingIoText } from '../../utils/pending-io';
import { SCANNED_INTO_QTY } from '../../utils/stock-write';
import { IoDialog } from './io-dialog';

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: {
    adjustStock: jest.fn(),
    getSkuWarehouseStock: jest.fn(),
    getStockHistory: jest.fn(),
  },
}));
jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: { simple: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/label-queue.client', () => ({
  labelQueueClient: { add: jest.fn(), list: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/locations.client', () => ({
  locationsClient: { list: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { getSkus: jest.fn() },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

let mockHeld: string[] = [];

let mockMe: { id: string } | undefined;
const mockGetMe = jest.fn();

jest.mock('@/lib/api/domains/users', () => ({
  userApi: { getMe: () => mockGetMe() },
}));
jest.mock('@/lib/services/users', () => ({
  useMe: () => ({ data: mockMe }),
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: ({ permission }: PermissionedAction) =>
      jest
        .requireActual<
          typeof import('@/lib/auth/mutation-permission')
        >('@/lib/auth/mutation-permission')
        .requirementMet(new Set(mockHeld), permission),
  }),
}));

const inbound = jest.mocked(inboundClient.simple);
const adjust = jest.mocked(stocksClient.adjustStock);
const history = jest.mocked(stocksClient.getStockHistory);
const addToQueue = jest.mocked(labelQueueClient.add);
const getSkus = jest.mocked(skusClient.getSkus);

const on = (locationId: string, quantity: number): StockDetailDto => ({
  locationId,
  locationCode: locationId,
  locationName: locationId,
  stockState: 'ON_HAND',
  quantity,
});

const received: Awaited<ReturnType<typeof inboundClient.simple>> = {
  id: 'r-1',
  method: 'simple',
  warehouseId: 'w-1',
  locationId: null,
  occurredAt: '',
  status: 'posted',
  totalQuantity: 1,
  journalId: null,
  createdAt: '',
  updatedAt: '',
  lines: [],
};

const two = group({
  skus: [
    sku({
      skuId: 'sku-1',
      skuName: '화이트',
      skuCode: 'C-1',
      barcodes: ['880001'],
      onHandQuantity: 5,
      unitCost: 2100,
    }),
    sku({
      skuId: 'sku-2',
      skuName: '블랙',
      skuCode: 'C-2',
      onHandQuantity: 9,
    }),
  ],
});

let stock: Record<string, StockDetailDto[]>;
let usual: Record<string, UsualShelfDto>;
const NO_USUAL = {
  usualShelfId: null,
  usualShelfCode: null,
  canRememberUsual: true,
};
const Z0209 = {
  usualShelfId: 'id-Z-02-09',
  usualShelfCode: 'Z-02-09',
  canRememberUsual: false,
};
const LEFT = ' · 선반은 물류앱 적치에서 넣어요';
const shelves = (search = '') => {
  const items = ['A-01-02', 'Z-02-09', 'Z-02-10']
    .filter((code) => code.includes(search))
    .map((code) => locationRow(`id-${code}`, code));

  return {
    items,
    total: items.length,
    page: 1,
    limit: 100,
    totalPages: 1,
    hasNext: false,
    hasPrev: false,
  };
};
const onClose = jest.fn();
const onDone = jest.fn();

const three = group({
  skus: [...two.skus, sku({ skuId: 'sku-3', skuName: '핑크' })],
});

const other = group({ skus: [sku({ skuId: 'sku-7', skuName: '리무버' })] });

const open = (
  mode: 'in' | 'out',
  showCost = true,
  shown = two,
  warehouse = { id: 'w-1', name: '부천 물류창고' }
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IoDialog
        group={shown}
        mode={mode}
        warehouse={warehouse}
        showCost={showCost}
        onClose={onClose}
        onDone={onDone}
      />
    </QueryClientProvider>
  );

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

const type = async (name: string, value: string) => {
  await userEvent.clear(field(name));
  await userEvent.type(field(name), value);
};

const press = (name: string) =>
  userEvent.click(screen.getByRole('button', { name }));
const tab = (name: string) =>
  userEvent.click(screen.getByRole('tab', { name }));
const alertText = async () => (await screen.findByRole('alert')).textContent;
const lost = () =>
  new CustomError({ message: UNKNOWN_RESULT_MESSAGE, statusCode: 500 });
const UNSURE = '부천 물류창고 입고(화이트 3개)의 결과를 확인하지 못했어요';
const NOT_NUMBER =
  '수량칸에 숫자가 아닌 글자가 있어요. 지우고 수량을 다시 넣어 주세요';
const confirmed = (what: string, left = what.endsWith('입고') ? LEFT : '') =>
  waitFor(() =>
    expect(onDone).toHaveBeenCalledWith(
      `부천 물류창고 ${what}가 반영됐어요${left}`
    )
  );
const told = (text: string) =>
  waitFor(() => expect(toast.success).toHaveBeenCalledWith(text));
const refused = (text: string) =>
  waitFor(() => expect(toast.error).toHaveBeenCalledWith(text));
const isOff = (role: 'tab' | 'button', name: string) =>
  screen.getByRole(role, { name }).hasAttribute('disabled');
const leaving = () => {
  const event = new Event('beforeunload', { cancelable: true });

  window.dispatchEvent(event);

  return event.defaultPrevented;
};
const sent = () => inbound.mock.calls.map(([body]) => body);
const adjusted = () => adjust.mock.calls.map(([body]) => body);

const found = (packingUnit: number | null = null) =>
  getSkus.mockResolvedValue({
    items: [
      {
        id: 'sku-9',
        name: '펜슬',
        code: 'C-9',
        stockType: 'physical',
        barcodes: [{ id: 'b', barcode: '8801', isPrimary: true, packingUnit }],
        suppliers: [],
        categoryNames: [],
        expiryDateManagement: false,
        manufacturingDateManagement: false,
        isGeneralInventory: true,
        isDeleted: false,
        deletedAt: null,
        createdAt: '',
        updatedAt: '',
      },
    ],
    total: 1,
    limit: 1,
    offset: 0,
  });

beforeEach(() => {
  jest.resetAllMocks();
  mockMe = { id: 'me' };
  mockGetMe.mockImplementation(async () => mockMe);
  window.localStorage.clear();
  mockHeld = ['inventory.stock.operate', 'inventory.stock.adjust'];
  stock = {
    'sku-1': [on('loc-a', 5)],
    'sku-2': [on('loc-b', 9)],
    'sku-9': [on('loc-c', 40)],
  };
  usual = {};
  jest
    .mocked(locationsClient.list)
    .mockImplementation(async (_warehouseId, filters) =>
      shelves(filters?.isSystem ? 'none' : filters?.search)
    );
  jest
    .mocked(stocksClient.getSkuWarehouseStock)
    .mockImplementation(async (skuId) => ({
      summary: null,
      details: stock[skuId],
      ...(usual[skuId] ?? NO_USUAL),
    }));
  history.mockResolvedValue([]);
  inbound.mockResolvedValue(received);
  adjust.mockResolvedValue(undefined);
});

afterEach(async () => {
  const left = pendingIoOf('me').get();

  if (left) await pendingIoOf('me').send(left.request, async () => {});

  onlineManager.setOnline(true);
  cleanup();
});

describe('바코드 인쇄대기 추가', () => {
  const box = () =>
    screen.queryByRole<HTMLInputElement>('checkbox', {
      name: '바코드 인쇄대기 추가',
    });

  beforeEach(() => {
    mockHeld = ['inventory.stock.operate', 'inventory.stock.read'];
  });

  it('처음부터 켜져 있고, 입고한 수량만큼 입고됨으로 넣는다', async () => {
    open('in');
    expect(box()?.checked).toBe(true);
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        `화이트 3개 입고${LEFT}. 인쇄대기에 3장 넣었어요`
      )
    );
    expect(addToQueue).toHaveBeenCalledWith([
      { skuId: 'sku-1', copies: 3, received: true },
    ]);
  });

  it('200장이 넘으면 자르지 않고 나눠 넣는다', async () => {
    open('in');
    await type('화이트 입고수량', '450');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        `화이트 450개 입고${LEFT}. 인쇄대기에 450장 넣었어요`
      )
    );
    expect(addToQueue).toHaveBeenCalledTimes(1);
    expect(addToQueue.mock.calls[0][0].map((item) => item.copies)).toEqual([
      200, 200, 50,
    ]);
  });

  it('나눈 것이 500개를 넘으면 요청을 나눠 모두 넣는다', async () => {
    open('in');
    await type('화이트 입고수량', '100100');
    await press('입고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(addToQueue.mock.calls.map(([items]) => items.length)).toEqual([
      500, 1,
    ]);
  });

  it('끄면 넣지 않고, 다음에 열어도 꺼져 있다', async () => {
    open('in');
    await userEvent.click(box()!);
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(`화이트 3개 입고${LEFT}`)
    );
    expect(addToQueue).not.toHaveBeenCalled();

    cleanup();
    open('in');
    expect(box()?.checked).toBe(false);
  });

  it('입고가 거절되면 넣지 않는다', async () => {
    inbound.mockRejectedValue(
      new CustomError({ message: '수량이 잘못됐어요', statusCode: 400 })
    );
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await alertText();
    expect(addToQueue).not.toHaveBeenCalled();
  });

  it('인쇄대기에 못 넣어도 입고는 끝난 것으로 알리고 할 일을 말한다', async () => {
    addToQueue.mockRejectedValue(lost());
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(`화이트 3개 입고${LEFT}`)
    );
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining('입고 없이 인쇄')
    );
  });

  it('결과를 몰랐던 입고를 다시 확인하면 그때 한 번 넣는다', async () => {
    inbound.mockRejectedValueOnce(lost());
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await screen.findByRole('button', { name: '다시 확인' });
    expect(addToQueue).not.toHaveBeenCalled();
    await press('다시 확인');

    await waitFor(() => expect(addToQueue).toHaveBeenCalledTimes(1));
  });

  it('출고와 바코드입고에는 나오지 않는다', async () => {
    open('out');
    expect(box()).toBeNull();
    cleanup();

    open('in');
    await tab('바코드입고');
    expect(box()).toBeNull();
  });
});

describe('개별입고', () => {
  it('수량을 넣은 옵션만 보낸다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(`화이트 3개 입고${LEFT}`)
    );
    expect(sent()).toEqual([
      {
        warehouseId: 'w-1',
        items: [{ skuId: 'sku-1', quantity: 3 }],
        idempotencyKey: expect.any(String),
      },
    ]);
  });

  it('옵션이 여럿이어도 요청 하나에 메모와 함께 담는다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    await type('블랙 입고수량', '2');
    await type('작업메모', '추가분');
    await press('입고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalledWith(
      '화이트 외 1건 입고 · 2건은 물류앱 적치에서 넣어요'
    );
    expect(sent().map((body) => body.items)).toEqual([
      [
        { skuId: 'sku-1', quantity: 3, memo: '추가분' },
        { skuId: 'sku-2', quantity: 2, memo: '추가분' },
      ],
    ]);
  });

  it('연결이 끊겨 있어도 나중에 보내려고 미루지 않는다', async () => {
    onlineManager.setOnline(false);
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
  });

  it('서버가 거절한 것은 고쳐서 새 키로 보낸다', async () => {
    inbound.mockRejectedValueOnce(
      new CustomError({ message: '없는 상품', statusCode: 404 })
    );
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await screen.findByRole('alert');
    await type('화이트 입고수량', '4');
    await press('입고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sent()[1].items).toEqual([{ skuId: 'sku-1', quantity: 4 }]);
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
  });

  it('수량이 없거나 바코드가 찍히면 보내지 않는다', async () => {
    open('in');
    await press('입고하기');
    await refused('입고수량을 넣어 주세요');
    expect(field('화이트 입고수량').getAttribute('aria-invalid')).toBe('true');
    expect(field('블랙 입고수량').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field('화이트 입고수량'));

    await type('화이트 입고수량', '12345678');
    await press('입고하기');
    await refused(SCANNED_INTO_QTY);
    expect(inbound).not.toHaveBeenCalled();
  });

  it('화면이 바뀌기 전에 두 번 눌러도 한 번만 보낸다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    const button = screen.getByRole('button', { name: '입고하기' });

    act(() => {
      button.click();
      button.click();
    });

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(inbound).toHaveBeenCalledTimes(1);
  });

  it('저장하는 동안 닫거나 다시 저장할 수 없다', async () => {
    let finish = () => {};
    inbound.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(received);
        })
    );
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));

    await userEvent.type(field('화이트 입고수량'), '{Enter}');
    await userEvent.keyboard('{Escape}');

    expect(
      screen.getByRole('button', { name: '입고하기' }).hasAttribute('disabled')
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: '닫기' }).hasAttribute('disabled')
    ).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(inbound).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });
});

describe('개별출고', () => {
  it('그 위치에서 빼고 사유를 출고로 남긴다', async () => {
    open('out');
    await type('화이트 출고수량', '3');
    await press('출고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('화이트 3개 출고했어요')
    );
    expect(adjusted()).toEqual([
      {
        skuId: 'sku-1',
        warehouseId: 'w-1',
        locationId: 'loc-a',
        delta: -3,
        expectedQuantity: 5,
        reason: '출고',
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(inbound).not.toHaveBeenCalled();
  });

  it('메모는 사유 뒤에 붙는다', async () => {
    open('out');
    await type('화이트 출고수량', '3');
    await type('작업메모', '샘플');
    await press('출고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(adjusted()[0].reason).toBe('출고 · 샘플');
  });

  it('하나라도 재고보다 많으면 아무것도 빼지 않는다', async () => {
    open('out');
    await type('블랙 출고수량', '2');
    await type('화이트 출고수량', '6');
    await press('출고하기');

    expect(await alertText()).toBe('화이트 재고가 5개뿐이에요');
    expect(adjust).not.toHaveBeenCalled();
  });

  it('위치가 여러 곳이면 빼지 않는다', async () => {
    stock['sku-1'] = [on('loc-a', 2), on('loc-b', 3)];
    open('out');
    await type('화이트 출고수량', '1');
    await press('출고하기');

    expect(await alertText()).toBe(
      '화이트: 위치가 여러 곳이라 여기서 바꿀 수 없어요'
    );
    expect(adjust).not.toHaveBeenCalled();
  });
});

describe('숫자가 아닌 수량', () => {
  it.each([
    ['in', '화이트 입고수량', 'P12345{Enter}'],
    ['in', '화이트 입고수량', 'P1234567{Enter}'],
    ['out', '화이트 출고수량', 'P12345{Enter}'],
    ['out', '화이트 출고수량', 'P1234567{Enter}'],
  ] as const)(
    '%s 창의 %s 칸에 %s 가 찍히면 보내지 않는다',
    async (mode, name, value) => {
      stock['sku-1'] = [on('loc-a', 99_999_999)];
      open(mode);
      await type('블랙 ' + name.slice(4), '1');
      await type(name, value);

      if (mode === 'in') {
        await refused(NOT_NUMBER);
      } else {
        expect(await alertText()).toBe(NOT_NUMBER);
      }
      expect(field(name).getAttribute('aria-invalid')).toBe('true');
      expect(inbound).not.toHaveBeenCalled();
      expect(adjust).not.toHaveBeenCalled();
    }
  );

  it.each(['P12345{Enter}', 'P1234567{Enter}'])(
    '바코드 탭 수량 칸에 %s 가 찍히면 그 뒤 찍은 것도 보내지 않는다',
    async (value) => {
      found();
      open('in');
      await tab('바코드입고');
      await type('수량', value);
      expect(await alertText()).toBe(NOT_NUMBER);

      await type('바코드 번호', '8801{Enter}');
      expect(await alertText()).toBe(NOT_NUMBER);
      expect(field('바코드 번호').value).toBe('');
      expect(inbound).not.toHaveBeenCalled();
    }
  );
});

describe('결과를 모르는 요청', () => {
  const failOnce = async (mode: 'in' | 'out') => {
    const io = mode === 'in' ? '입고' : '출고';

    (mode === 'in' ? inbound : adjust).mockRejectedValueOnce(lost());
    const view = open(mode);
    await type(`화이트 ${io}수량`, '3');
    await type('작업메모', '추가분');
    await press(`${io}하기`);
    await screen.findByText(
      `부천 물류창고 ${io}(화이트 3개)의 결과를 확인하지 못했어요`
    );

    return view;
  };

  const holdInbound = () => {
    const held = { finish: () => {}, fail: (_err: unknown) => {} };

    inbound.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          held.finish = () => resolve(received);
          held.fail = reject;
        })
    );

    return held;
  };

  it.each([
    ['in', '입고', 'out', '출고'],
    ['out', '출고', 'in', '입고'],
  ] as const)(
    '%s: 닫고 다른 상품·창고·반대 작업으로 열어도 잠겨 있고 다시 확인만 같은 요청을 보낸다',
    async (mode, io, otherMode, otherIo) => {
      const view = await failOnce(mode);
      view.unmount();
      stock['sku-1'] = [on('loc-z', 2)];
      open(otherMode, true, other, { id: 'w-2', name: '둘째 창고' });

      expect(field(`리무버 ${otherIo}수량`).disabled).toBe(true);
      expect(field('작업메모').disabled).toBe(true);
      expect(isOff('button', `${otherIo}하기`)).toBe(true);
      expect(isOff('button', '닫기')).toBe(false);
      expect(
        screen.getByText(
          `부천 물류창고 ${io}(화이트 3개)의 결과를 확인하지 못했어요`
        )
      ).toBeTruthy();
      expect(screen.queryByText(/새로고침/)).toBeNull();

      await press('다시 확인');
      await confirmed(`화이트 3개 ${io}`);

      const requests = mode === 'in' ? sent() : adjusted();
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
    }
  );

  it('개별 탭에서 모르면 바코드 탭도 잠긴다', async () => {
    found();
    await failOnce('in');
    await tab('바코드입고');

    expect(field('바코드 번호').disabled).toBe(true);
    expect(field('수량').disabled).toBe(true);
    expect(isOff('button', '입고하기')).toBe(true);

    await press('다시 확인');
    await confirmed('화이트 3개 입고');
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('바코드 탭에서 모르면 개별 탭도 잠긴다', async () => {
    found();
    inbound.mockRejectedValueOnce(lost());
    open('in');
    await tab('바코드입고');
    await type('바코드 번호', '8801{Enter}');
    await screen.findByText(
      '부천 물류창고 입고(펜슬 1개)의 결과를 확인하지 못했어요'
    );
    expect(field('바코드 번호').disabled).toBe(true);
    await tab('개별입고');

    expect(field('화이트 입고수량').disabled).toBe(true);
    expect(isOff('button', '입고하기')).toBe(true);
    await press('다시 확인');
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        '펜슬 1개 입고 · 정해진 선반이 없어 적치에 남겼어요'
      )
    );
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual(sent()[0]);
    expect(getSkus).toHaveBeenCalledTimes(1);
  });

  it('입고는 다시 확인해도 같은 키와 같은 줄을 모두 보낸다', async () => {
    inbound.mockRejectedValueOnce(lost());
    open('in');
    await type('화이트 입고수량', '3');
    await type('블랙 입고수량', '2');
    await press('입고하기');
    await screen.findByText(
      '부천 물류창고 입고(화이트 3개, 블랙 2개)의 결과를 확인하지 못했어요'
    );

    await press('다시 확인');
    await confirmed(
      '화이트 3개, 블랙 2개 입고',
      ' · 2건은 물류앱 적치에서 넣어요'
    );
    expect(sent()).toHaveLength(2);
    expect(sent()[0].items).toHaveLength(2);
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('출고는 둘째에서 끊기면 셋째를 보내지 않는다', async () => {
    stock['sku-3'] = [on('loc-c', 9)];
    adjust.mockResolvedValueOnce(undefined);
    adjust.mockRejectedValueOnce(lost());
    const ids = () => adjusted().map((body) => body.skuId);

    open('out', true, three);
    await type('화이트 출고수량', '1');
    await type('블랙 출고수량', '2');
    await type('핑크 출고수량', '3');
    await press('출고하기');
    await screen.findByRole('button', { name: '다시 확인' });

    expect(ids()).toEqual(['sku-1', 'sku-2']);
    expect(field('화이트 출고수량').value).toBe('');

    await press('다시 확인');
    await confirmed('블랙 2개 출고');
    expect(ids()).toEqual(['sku-1', 'sku-2', 'sku-2']);
  });

  it('보내는 중에 새로 연 창은 잠겨 있고 옛 창의 늦은 성공으로 풀린다', async () => {
    const held = holdInbound();
    const view = open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
    view.unmount();
    open('in', true, other);

    expect(
      screen.getByText('부천 물류창고 입고(화이트 3개)를 보내고 있어요')
    ).toBeTruthy();
    expect(field('리무버 입고수량').disabled).toBe(true);
    expect(isOff('button', '다시 확인')).toBe(true);

    await act(async () => held.finish());
    await waitFor(() => expect(field('리무버 입고수량').disabled).toBe(false));
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
    expect(inbound).toHaveBeenCalledTimes(1);
  });

  it('옛 창의 늦은 실패는 새 창에서 다시 확인할 수 있게 한다', async () => {
    const held = holdInbound();
    const view = open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
    view.unmount();
    open('in', true, other);
    await act(async () => held.fail(lost()));

    await screen.findByText(UNSURE);
    expect(isOff('button', '다시 확인')).toBe(false);
  });

  it('다시 확인을 두 번 눌러도, 확인하는 중에 새로 연 창에서 눌러도 한 번만 보낸다', async () => {
    const view = await failOnce('in');
    const held = holdInbound();
    const button = screen.getByRole('button', { name: '다시 확인' });

    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(2));
    expect(isOff('button', '다시 확인')).toBe(true);
    view.unmount();

    open('in', true, other);
    expect(isOff('button', '다시 확인')).toBe(true);
    await press('다시 확인');
    expect(inbound).toHaveBeenCalledTimes(2);

    await act(async () => held.finish());
    await waitFor(() => expect(field('리무버 입고수량').disabled).toBe(false));
  });

  it.each([401, 403, 408, 409, 429, 503])(
    '다시 확인한 답이 %s 면 기록을 두고 같은 키로 또 확인한다',
    async (statusCode) => {
      await failOnce('in');
      inbound.mockRejectedValueOnce(
        new CustomError({ message: '아직', statusCode })
      );
      await press('다시 확인');
      await waitFor(() => expect(inbound).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(isOff('button', '다시 확인')).toBe(false));
      expect(screen.getByText(UNSURE)).toBeTruthy();
      expect(
        screen.getByText(
          '아직 확인하지 못했어요. 잠시 뒤 다시 확인을 눌러 주세요'
        )
      ).toBeTruthy();
      expect(field('화이트 입고수량').disabled).toBe(true);

      expect(onClose).not.toHaveBeenCalled();
      await press('다시 확인');
      await confirmed('화이트 3개 입고');
      expect(new Set(sent().map((body) => body.idempotencyKey)).size).toBe(1);
    }
  );

  it.each([401, 429])(
    '처음 답이 %s 여도 모르는 것으로 둔다',
    async (statusCode) => {
      inbound.mockRejectedValueOnce(
        new CustomError({ message: '아직', statusCode })
      );
      open('in');
      await type('화이트 입고수량', '3');
      await press('입고하기');

      expect(await screen.findByText(UNSURE)).toBeTruthy();
    }
  );

  it.each([
    ['STOCK_QUANTITY_CHANGED', '그 사이 재고가 바뀌었어요'],
    ['BATCH_CONTROLLED_STOCK', '출고 작업에 잡혀 있는 수량은 줄일 수 없어요'],
    [
      'INBOUND_ORIGIN_STOCK_PROTECTED',
      '아직 적치하지 않은 입고 수량은 줄일 수 없어요. 먼저 적치해 주세요',
    ],
    [
      'INBOUND_ORIGIN_STOCK_INCONSISTENT',
      '입고 대기·출고 작업 수량이 현재재고와 맞지 않아요. 관리자에게 문의해 주세요',
    ],
  ])(
    '다시 확인한 것이 %s 로 거절되면 반영되지 않았다고 알리고 닫는다',
    async (code, why) => {
      await failOnce('out');
      adjust.mockRejectedValueOnce(
        new CustomError({
          message: '거절',
          statusCode: 409,
          response: { code },
        })
      );
      await press('다시 확인');

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(toast.error).toHaveBeenCalledWith(
        `부천 물류창고 화이트 3개 출고가 반영되지 않았어요. ${why}`
      );
      expect(pendingIoOf('me').get()).toBeNull();
      expect(onDone).not.toHaveBeenCalled();
    }
  );

  it('확인하는 사이 창이 사라졌으면 결과만 알리고 새로 연 창은 닫지 않는다', async () => {
    const view = await failOnce('in');
    const held = holdInbound();
    await press('다시 확인');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(2));
    view.unmount();
    await act(async () =>
      held.fail(new CustomError({ message: '없는 상품', statusCode: 404 }))
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '부천 물류창고 화이트 3개 입고가 반영되지 않았어요. 없는 상품'
      )
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('거절이 확정되면 잠그지 않고 같은 내용도 새 키로 보낸다', async () => {
    inbound.mockRejectedValueOnce(
      new CustomError({ message: '없는 상품', statusCode: 404 })
    );
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await screen.findByText('없는 상품');
    expect(field('화이트 입고수량').disabled).toBe(false);
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();

    await press('입고하기');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [first, second] = sent();
    expect(second).toEqual({ ...first, idempotencyKey: expect.any(String) });
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('다시 확인한 것이 이미 거절된 요청이면 미확정을 풀고 새로 하라고 알린다', async () => {
    await failOnce('in');
    inbound.mockRejectedValueOnce(
      new CustomError({
        message: '이미 거절된 요청이에요. 필요하면 새로 해 주세요.',
        statusCode: 409,
        response: { code: 'OPERATION_ABANDONED' },
      })
    );
    await press('다시 확인');

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith(
      '부천 물류창고 화이트 3개 입고가 반영되지 않았어요. 이미 거절된 요청이에요. 필요하면 새로 해 주세요'
    );
    expect(pendingIoOf('me').get()).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('기록이 있는 동안에만 페이지를 떠날 때 묻는다', async () => {
    expect(leaving()).toBe(false);

    const view = await failOnce('in');
    expect(leaving()).toBe(true);
    view.unmount();
    expect(leaving()).toBe(true);

    open('in', true, other);
    await press('다시 확인');
    await confirmed('화이트 3개 입고');
    expect(leaving()).toBe(false);
  });
});

describe('새로고침해도 남는 요청', () => {
  const PREFIX = 'inventory-status:pendingIo:';
  const DAY = 24 * 60 * 60_000;
  const stored = () =>
    Object.entries({ ...window.localStorage }).filter(([key]) =>
      key.startsWith(PREFIX)
    );
  const request = (key: string, name = '화이트', skuId = 'sku-1') => ({
    mode: 'in' as const,
    key,
    warehouse: { id: 'w-1', name: '부천 물류창고' },
    lines: [{ skuId, name, quantity: 3 }],
    body: { warehouseId: 'w-1', items: [{ skuId, quantity: 3 }] },
    toQueue: true,
  });
  const leave = (
    left: ReturnType<typeof request>,
    { user = 'me', age = 1_000 } = {}
  ) =>
    window.localStorage.setItem(
      `${PREFIX}${user}:${left.key}`,
      JSON.stringify({ sentAt: Date.now() - age, request: left })
    );
  const settledInOtherTab = (key: string) =>
    act(() => {
      window.localStorage.removeItem(key);
      window.dispatchEvent(
        new StorageEvent('storage', { key, newValue: null })
      );
    });
  const lose = async () => {
    inbound.mockRejectedValueOnce(lost());
    const view = open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await screen.findByText(UNSURE);

    return view;
  };
  /** 저장된 것만 남기고 이 탭의 메모리를 비운다. */
  const reload = async () => {
    const left = stored();
    const pending = pendingIoOf('me').get();

    cleanup();

    if (pending) await pendingIoOf('me').send(pending.request, async () => {});

    left.forEach(([key, raw]) => window.localStorage.setItem(key, raw));
  };
  const typeAndSend = async () => {
    await type('화이트 입고수량', '3');
    await press('입고하기');
  };

  it('보내기 전에 적어 두고, 끝나면 지운다', async () => {
    let during: [string, string][] = [];
    inbound.mockImplementationOnce(async () => {
      during = stored();

      return received;
    });
    open('in');
    await typeAndSend();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [{ idempotencyKey, ...body }] = sent();
    expect(during).toHaveLength(1);
    expect(during[0][0]).toBe(`${PREFIX}me:${idempotencyKey}`);
    expect(JSON.parse(during[0][1])).toMatchObject({
      request: { key: idempotencyKey, body },
    });
    expect(stored()).toEqual([]);
  });

  it('거절이 확정되면 지운다', async () => {
    inbound.mockRejectedValueOnce(
      new CustomError({ message: '없는 상품', statusCode: 404 })
    );
    open('in');
    await typeAndSend();

    await screen.findByText('없는 상품');
    expect(stored()).toEqual([]);
  });

  it('새로고침 뒤에도 잠겨 있고, 다시 확인은 같은 키와 본문을 보낸다', async () => {
    await lose();
    await reload();
    open('in', true, other);

    expect(screen.getByText(UNSURE)).toBeTruthy();
    expect(field('리무버 입고수량').disabled).toBe(true);
    expect(leaving()).toBe(false);

    await press('다시 확인');
    await confirmed('화이트 3개 입고');
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual(sent()[0]);
    expect(stored()).toEqual([]);
  });

  it('되살린 입고도 확인되면 인쇄대기에 한 번 넣는다', async () => {
    leave(request('k-1'));
    open('in', true, other);
    await press('다시 확인');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        `부천 물류창고 화이트 3개 입고가 반영됐어요${LEFT}. 인쇄대기에 3장 넣었어요`
      )
    );
    expect(addToQueue.mock.calls).toEqual([
      [[{ skuId: 'sku-1', copies: 3, received: true }]],
    ]);
  });

  it('다른 사람의 것은 보이지도 막지도 않고 그대로 남는다', async () => {
    leave(request('k-1'), { user: 'other' });
    open('in');
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
    await typeAndSend();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(stored().map(([key]) => key)).toEqual([`${PREFIX}other:k-1`]);
  });

  it.each([
    ['계정이 바뀌었으면', async () => ({ id: 'other' }), /계정이 바뀌어/],
    [
      '계정을 읽지 못하면',
      async () => {
        throw lost();
      },
      /내 계정을 확인하지 못해 보내지 않았어요/,
    ],
  ])('다시 확인할 때 %s 보내지 않는다', async (_name, getMe, text) => {
    leave(request('k-1'));
    open('in');
    mockGetMe.mockImplementation(getMe);
    await press('다시 확인');

    expect(await screen.findByText(text)).toBeTruthy();
    expect(inbound).not.toHaveBeenCalled();
    expect(stored()).toHaveLength(1);
  });

  it('새로 보낼 때 내 계정을 모르면 읽어 보고, 못 읽으면 보내지 않는다', async () => {
    mockMe = undefined;
    mockGetMe.mockRejectedValueOnce(lost());
    open('in');
    await typeAndSend();

    expect(await alertText()).toMatch(/내 계정을 확인하지 못해 보내지/);
    expect(inbound).not.toHaveBeenCalled();

    mockGetMe.mockResolvedValue({ id: 'me' });
    await press('입고하기');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
  });

  it('다른 탭에서 확인되면 이 탭도 풀리고, 다시 보내지 않는다', async () => {
    await lose();
    settledInOtherTab(stored()[0][0]);

    expect(screen.queryByText(UNSURE)).toBeNull();
    expect(field('화이트 입고수량').disabled).toBe(false);
    expect(leaving()).toBe(false);
    expect(inbound).toHaveBeenCalledTimes(1);
  });

  it('계정을 읽는 사이 다른 탭에서 확인되면 다시 보내지 않는다', async () => {
    leave(request('k-1'));
    open('in');
    mockGetMe.mockImplementation(async () => {
      settledInOtherTab(`${PREFIX}me:k-1`);

      return { id: 'me' };
    });
    await press('다시 확인');

    await waitFor(() => expect(field('화이트 입고수량').disabled).toBe(false));
    expect(inbound).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('다른 탭의 남은 요청은 하나씩 남아 있고, 하나를 끝내도 지우지 않는다', async () => {
    leave(request('k-1'), { age: 2_000 });
    leave(request('k-2', '블랙', 'sku-2'));
    open('in');
    await press('다시 확인');
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));

    expect(sent().map((body) => body.idempotencyKey)).toEqual(['k-1']);
    expect(stored().map(([key]) => key)).toEqual([`${PREFIX}me:k-2`]);
    expect(
      screen.getByText(
        '부천 물류창고 입고(블랙 3개)의 결과를 확인하지 못했어요'
      )
    ).toBeTruthy();
  });

  it('다른 탭이 방금 남긴 것이 있으면 새로 보내지 않는다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    leave(request('k-2', '블랙', 'sku-2'));
    await press('입고하기');

    await waitFor(() => expect(isOff('button', '닫기')).toBe(false));
    expect(inbound).not.toHaveBeenCalled();
    expect(stored().map(([key]) => key)).toEqual([`${PREFIX}me:k-2`]);
  });

  it('29일이 지난 것은 다시 보내지 않고, 내역을 확인하고 지울 수 있다', async () => {
    leave(request('k-1'), { age: 29 * DAY });
    open('in');

    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
    expect(screen.getByText(/입출고 내역에서 반영됐는지 확인/)).toBeTruthy();
    expect(field('화이트 입고수량').disabled).toBe(true);

    await press('내역을 확인했어요, 지우기');
    expect(field('화이트 입고수량').disabled).toBe(false);
    expect(stored()).toEqual([]);
    expect(inbound).not.toHaveBeenCalled();
  });

  it('다시 확인해도 처음 보낸 때는 그대로다', async () => {
    leave(request('k-1'), { age: 5 * DAY });
    const before = stored();
    inbound.mockRejectedValueOnce(lost());
    open('in');
    await press('다시 확인');

    await screen.findByText(/아직 확인하지 못했어요/);
    expect(JSON.parse(stored()[0][1]).sentAt).toBe(
      JSON.parse(before[0][1]).sentAt
    );
  });

  it.each([
    ['깨진 글자', '{'],
    ['다른 모양', '{"sentAt":1}'],
    [
      '빈 줄',
      JSON.stringify({
        sentAt: Date.now(),
        request: { ...request('k-1'), lines: [] },
      }),
    ],
    [
      '키가 다른 것',
      JSON.stringify({ sentAt: Date.now(), request: request('k-9') }),
    ],
    [
      '창고가 어긋난 것',
      JSON.stringify({
        sentAt: Date.now(),
        request: { ...request('k-1'), warehouse: { id: 'w-2', name: '둘째' } },
      }),
    ],
  ])('%s은 무시한다', async (_name, raw) => {
    window.localStorage.setItem(`${PREFIX}me:k-1`, raw);
    open('in');

    expect(field('화이트 입고수량').disabled).toBe(false);
    await typeAndSend();
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
  });

  it('저장할 수 없으면 이 탭의 메모리로만 막고 다시 확인한다', async () => {
    const blocked = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('막힘');
      });

    try {
      const view = await lose();
      view.unmount();
      open('in', true, other);
      expect(stored()).toEqual([]);
      expect(field('리무버 입고수량').disabled).toBe(true);
      await press('다시 확인');
      await confirmed('화이트 3개 입고');
      expect(sent()[1]).toEqual(sent()[0]);
    } finally {
      blocked.mockRestore();
    }
  });
});

it('미확정 안내는 옵션이 많으면 첫 옵션과 나머지 수만 적는다', () => {
  const text = (count: number) =>
    pendingIoText({
      sending: false,
      unsure: true,
      request: {
        mode: 'in',
        key: 'k',
        warehouse: { id: 'w-1', name: '부천' },
        lines: Array.from({ length: count }, (_, i) => ({
          skuId: `${i}`,
          name: `옵션${i + 1}`,
          quantity: 2,
        })),
        body: { warehouseId: 'w-1', items: [] },
      },
    });

  expect(text(3)).toBe(
    '부천 입고(옵션1 2개, 옵션2 2개, 옵션3 2개)의 결과를 확인하지 못했어요'
  );
  expect(text(4)).toBe(
    '부천 입고(옵션1 2개 외 옵션 3개)의 결과를 확인하지 못했어요'
  );
});

describe('방금 한 입출고를 또 넣을 때', () => {
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const past = (over: Partial<StockHistoryDto> = {}): StockHistoryDto => ({
    id: 'e-1',
    skuId: 'sku-1',
    toWarehouseId: 'w-1',
    fromWarehouseId: null,
    transitionType: 'RECEIVE',
    quantity: 3,
    occurredAt: minutesAgo(3.5),
    recordedAt: minutesAgo(3.5),
    eventStatus: 'POSTED',
    reversalOfEventId: null,
    voidedByEventId: null,
    reason: 'simple_inbound',
    idempotencyKey: 'inbound.simple:someone:0',
    ...over,
  });
  const shipped = (over: Partial<StockHistoryDto> = {}) =>
    past({
      toWarehouseId: null,
      fromWarehouseId: 'w-1',
      transitionType: 'ADJUST_DOWN',
      reason: '출고 · 샘플',
      idempotencyKey: 'someone',
      ...over,
    });
  const IN_ASK = '3분 전에 화이트 3개가 입고됐어요. 또 입고할까요?';
  const tryIn = async () => {
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
  };

  it('입고는 먼저 묻고 또 입고를 눌러야 보낸다', async () => {
    history.mockResolvedValue([past()]);
    await tryIn();

    expect(await screen.findByText(IN_ASK)).toBeTruthy();
    expect(inbound).not.toHaveBeenCalled();
    expect(history).toHaveBeenCalledTimes(1);
    const [query] = history.mock.calls[0];
    expect(query).toMatchObject({ skuId: 'sku-1', warehouseId: 'w-1' });
    expect(Date.now() - Date.parse(query.startDate ?? '')).toBeLessThan(
      10.5 * 60_000
    );

    await press('또 입고');
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(`화이트 3개 입고${LEFT}`)
    );
    expect(sent()).toEqual([
      {
        warehouseId: 'w-1',
        items: [{ skuId: 'sku-1', quantity: 3 }],
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('출고는 또 출고를 누른 뒤 재고를 새로 읽어 보낸다', async () => {
    history.mockResolvedValue([shipped()]);
    open('out');
    await type('화이트 출고수량', '3');
    await press('출고하기');
    await screen.findByText('3분 전에 화이트 3개가 출고됐어요. 또 출고할까요?');
    expect(adjust).not.toHaveBeenCalled();

    stock['sku-1'] = [on('loc-z', 4)];
    await press('또 출고');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(adjusted()).toEqual([
      expect.objectContaining({
        locationId: 'loc-z',
        delta: -3,
        expectedQuantity: 4,
      }),
    ]);
  });

  it('여럿이면 옵션마다 한 줄이고 가장 최근 것을 적는다', async () => {
    history.mockImplementation(async ({ skuId }) =>
      skuId === 'sku-1'
        ? [past({ id: 'old', occurredAt: minutesAgo(8.5) }), past()]
        : [past({ skuId, quantity: 2, occurredAt: minutesAgo(0.2) })]
    );
    open('in');
    await type('화이트 입고수량', '3');
    await type('블랙 입고수량', '2');
    await press('입고하기');

    expect(
      await screen.findByText('3분 전에 화이트 3개가 입고됐어요.')
    ).toBeTruthy();
    expect(
      screen.getByText('방금 블랙 2개가 입고됐어요. 또 입고할까요?')
    ).toBeTruthy();
    await press('또 입고');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sent()).toHaveLength(1);
    expect(sent()[0].items).toHaveLength(2);
  });

  it('취소하면 보내지 않고 입력은 남는다', async () => {
    history.mockResolvedValue([past()]);
    await tryIn();
    await screen.findByText(IN_ASK);
    await press('취소');

    expect(screen.queryByText(IN_ASK)).toBeNull();
    expect(field('화이트 입고수량').value).toBe('3');
    expect(inbound).not.toHaveBeenCalled();
  });

  it.each([
    ['화이트 입고수량', '3'],
    ['블랙 입고수량', '1'],
    ['작업메모', '추가분'],
  ])(
    '물은 뒤 %s 을 바꾸면 물음이 사라지고 다시 확인한다',
    async (name, value) => {
      history.mockImplementation(async ({ skuId }) =>
        skuId === 'sku-1' ? [past()] : []
      );
      await tryIn();
      await screen.findByText(IN_ASK);
      const before = history.mock.calls.length;

      await type(name, value);
      expect(screen.queryByText(IN_ASK)).toBeNull();
      await press('입고하기');
      await screen.findByText(IN_ASK);
      expect(history.mock.calls.length).toBeGreaterThan(before);
      expect(inbound).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['11분 전', [past({ occurredAt: minutesAgo(11) })]],
    ['다른 창고', [past({ toWarehouseId: 'w-2' })]],
    ['다른 수량', [past({ quantity: 4 })]],
    ['반대 방향', [shipped()]],
    ['재고조정', [past({ transitionType: 'ADJUST_UP', reason: '재고조정' })]],
    ['이동', [past({ transitionType: 'MOVE', fromWarehouseId: 'w-1' })]],
    [
      '취소된 기록과 그 반대 기록',
      [
        past(),
        shipped({ id: 'e-2', reversalOfEventId: 'e-1', reason: 'REVERSAL' }),
      ],
    ],
  ])('입고할 때 %s 은 묻지 않는다', async (_name, rows) => {
    history.mockResolvedValue(rows);
    await tryIn();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(inbound).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['재고조정', [shipped({ reason: '재고조정 · 분실' })]],
    ['주문 출고', [shipped({ transitionType: 'SHIP', reason: null })]],
    ['다른 창고', [shipped({ fromWarehouseId: 'w-2' })]],
    ['입고', [past()]],
    [
      '취소된 출고',
      [
        shipped(),
        past({
          id: 'e-2',
          transitionType: 'ADJUST_UP',
          reversalOfEventId: 'e-1',
        }),
      ],
    ],
  ])('출고할 때 %s 은 묻지 않는다', async (_name, rows) => {
    history.mockResolvedValue(rows);
    open('out');
    await type('화이트 출고수량', '3');
    await press('출고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(adjust).toHaveBeenCalledTimes(1);
  });

  it('기록을 못 읽은 옵션은 빼고 읽은 옵션만 묻는다', async () => {
    history.mockImplementation(async ({ skuId }) => {
      if (skuId === 'sku-2') throw new Error('끊김');

      return [past()];
    });
    open('in');
    await type('화이트 입고수량', '3');
    await type('블랙 입고수량', '2');
    await press('입고하기');

    expect(await screen.findByText(IN_ASK)).toBeTruthy();
  });

  it('기록을 못 읽으면 바로 보낸다', async () => {
    history.mockRejectedValue(new Error('끊김'));
    await tryIn();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(history).toHaveBeenCalledTimes(1);
    expect(inbound).toHaveBeenCalledTimes(1);
  });

  it('기록이 3초 안에 안 오면 바로 보낸다', async () => {
    history.mockImplementation(() => new Promise(() => {}));
    await tryIn();
    await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
    expect(inbound).not.toHaveBeenCalled();

    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1), {
      timeout: 3_500,
    });
  });

  it('기록을 읽는 사이 창이 사라지면 보내지 않는다', async () => {
    let finish = () => {};
    history.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([past()]);
        })
    );
    const view = open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
    view.unmount();
    finish();

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(inbound).not.toHaveBeenCalled();
  });

  it('이 창에서 연속으로 찍은 것은 묻지 않는다', async () => {
    found();
    history.mockImplementation(async () =>
      sent().map((body, i) =>
        past({
          id: `e-${i}`,
          skuId: 'sku-9',
          quantity: 1,
          occurredAt: minutesAgo(0),
          idempotencyKey: `inbound.simple:${body.idempotencyKey}:0`,
        })
      )
    );
    open('in');
    await tab('바코드입고');
    await type('바코드 번호', '8801{Enter}');
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    await type('바코드 번호', '8801{Enter}');

    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: '또 입고' })).toBeNull();
    expect(history).toHaveBeenCalledTimes(2);
  });

  const PEN_ASK = (io: string) =>
    `3분 전에 펜슬 1개가 ${io}됐어요. 또 ${io}할까요?`;
  const askByScan = async (mode: 'in' | 'out' = 'in') => {
    const io = mode === 'in' ? '입고' : '출고';
    const row = { skuId: 'sku-9', quantity: 1 };

    found();
    history.mockResolvedValue([mode === 'in' ? past(row) : shipped(row)]);
    open(mode);
    await tab(`바코드${io}`);
    await type('바코드 번호', '8801{Enter}');
    await screen.findByText(PEN_ASK(io));
  };

  it('바코드 물음이 떠 있는 동안 찍은 것은 들어가지도 보내지도 않는다', async () => {
    await askByScan();
    expect(document.activeElement).toBe(field('바코드 번호'));

    await userEvent.keyboard('7702');
    expect(field('바코드 번호').value).toBe('');
    expect(field('바코드 번호').readOnly).toBe(true);
    await userEvent.keyboard('{Enter}');
    expect(
      screen.getByText(
        '위 물음에 먼저 답하고, 방금 찍은 바코드는 다시 찍어 주세요'
      )
    ).toBeTruthy();
    expect(screen.getByText(PEN_ASK('입고'))).toBeTruthy();
    expect(inbound).not.toHaveBeenCalled();
    expect(getSkus).toHaveBeenCalledTimes(1);

    await press('또 입고');
    await told('펜슬 1개 입고 · 정해진 선반이 없어 적치에 남겼어요');
    expect(sent().map((body) => body.items)).toEqual([
      [{ skuId: 'sku-9', quantity: 1 }],
    ]);
  });

  it.each(['또 입고', '취소'])(
    '%s 를 누르면 바코드 칸이 비어 열리고 포커스가 돌아온다',
    async (name) => {
      await askByScan();
      await userEvent.keyboard('7702');
      await press(name);

      expect(document.activeElement).toBe(field('바코드 번호'));
      expect(field('바코드 번호').readOnly).toBe(false);
      await userEvent.keyboard('9904');
      expect(field('바코드 번호').value).toBe('9904');
    }
  );

  it('기록을 읽는 사이 찍다 만 글자는 다음 바코드에 섞이지 않는다', async () => {
    found();
    let finish = () => {};
    history.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([past({ skuId: 'sku-9', quantity: 1 })]);
        })
    );
    open('in');
    await tab('바코드입고');
    await type('바코드 번호', '8801{Enter}');
    await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
    await userEvent.keyboard('77');
    await act(async () => finish());
    await screen.findByText(PEN_ASK('입고'));
    await userEvent.keyboard('02');
    await press('취소');

    expect(field('바코드 번호').value).toBe('');
  });

  it.each(['또 입고', '취소'])(
    '%s 에 포커스가 있어도 스캐너의 Enter 로는 눌리지 않는다',
    async (name) => {
      await askByScan();
      screen.getByRole('button', { name }).focus();
      await userEvent.keyboard('7702{Enter}');

      expect(screen.getByText(PEN_ASK('입고'))).toBeTruthy();
      expect(inbound).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['in', '또 입고'],
    ['out', '또 출고'],
  ] as const)(
    '%s: 물은 뒤 권한이 사라지면 %s 를 누를 수 없다',
    async (mode, name) => {
      await askByScan(mode);
      mockHeld = [];
      await userEvent.keyboard('{Enter}');

      expect(isOff('button', name)).toBe(true);
      await press(name);
      expect(inbound).not.toHaveBeenCalled();
      expect(adjust).not.toHaveBeenCalled();
    }
  );

  it('물은 뒤 다른 입출고가 걸려 있으면 또 입고를 누를 수 없다', async () => {
    await askByScan();
    await act(() =>
      pendingIoOf('me')
        .send(
          {
            mode: 'in',
            key: 'k-1',
            warehouse: { id: 'w-1', name: '부천 물류창고' },
            lines: [{ skuId: 'sku-1', name: '화이트', quantity: 3 }],
            body: {
              warehouseId: 'w-1',
              items: [{ skuId: 'sku-1', quantity: 3 }],
            },
          },
          async () => {
            throw lost();
          }
        )
        .catch(() => {})
    );

    expect(screen.getByText(UNSURE)).toBeTruthy();
    expect(isOff('button', '또 입고')).toBe(true);
  });

  it('다시 확인할 때는 묻지 않는다', async () => {
    inbound.mockRejectedValueOnce(lost());
    await tryIn();
    await screen.findByText(UNSURE);
    history.mockResolvedValue([past()]);
    await press('다시 확인');

    await confirmed('화이트 3개 입고');
    expect(history).toHaveBeenCalledTimes(1);
  });
});

describe('저장하는 사이', () => {
  it('뒤 옵션 재고가 줄면 뒤 옵션은 빼지 않는다', async () => {
    adjust.mockImplementationOnce(async () => {
      stock['sku-2'] = [on('loc-b', 1)];
    });
    open('out');
    await type('화이트 출고수량', '3');
    await type('블랙 출고수량', '2');
    await press('출고하기');

    expect(await alertText()).toBe('블랙 재고가 1개뿐이에요');
    expect(adjusted().map((body) => body.skuId)).toEqual(['sku-1']);
  });

  it('뒤 옵션이 옮겨지면 새 위치와 수량으로 뺀다', async () => {
    adjust.mockImplementationOnce(async () => {
      stock['sku-2'] = [on('loc-z', 7)];
    });
    open('out');
    await type('화이트 출고수량', '3');
    await type('블랙 출고수량', '2');
    await press('출고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(adjusted()[1]).toMatchObject({
      locationId: 'loc-z',
      expectedQuantity: 7,
    });
  });

  it.each([
    ['성공', false],
    ['실패', true],
  ])('창이 사라진 뒤 바코드입고가 %s하면 알린다', async (_name, fails) => {
    found();
    let finish = () => {};
    inbound.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finish = () => (fails ? reject(lost()) : resolve(received));
        })
    );
    const view = open('in');
    await tab('바코드입고');
    await type('바코드 번호', '8801{Enter}');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
    view.unmount();
    finish();

    await waitFor(() =>
      expect(fails ? toast.error : toast.success).toHaveBeenCalledWith(
        fails
          ? '부천 물류창고 상품 입고: 펜슬 1개: 결과를 확인하지 못했어요. 입고·출고 창을 다시 열어 확인해 주세요'
          : '부천 물류창고 상품 입고: 펜슬 1개 저장했어요.'
      )
    );
  });

  it('재고를 읽는 사이 창이 사라지면 빼지 않는다', async () => {
    let finish = () => {};
    const read = jest.mocked(stocksClient.getSkuWarehouseStock);
    read.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ summary: null, details: stock['sku-1'] });
        })
    );
    const view = open('out');
    await type('화이트 출고수량', '3');
    await press('출고하기');
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    view.unmount();
    finish();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '부천 물류창고 상품 출고: 화이트 3개: 창이 닫혀 저장하지 않았어요'
      )
    );
    expect(adjust).not.toHaveBeenCalled();
  });
});

describe('바코드', () => {
  it('찍을 때마다 수량에 포장단위를 곱해 입고하고 창은 열려 있다', async () => {
    found(20);
    open('in');
    await tab('바코드입고');
    await type('수량', '2');
    await type('바코드 번호', '8801{Enter}');

    await told('펜슬 40개 입고 · 정해진 선반이 없어 적치에 남겼어요');
    expect(screen.queryByRole('status')).toBeNull();
    expect(getSkus).toHaveBeenCalledWith({ barcode: '8801' });
    expect(sent()).toEqual([
      {
        warehouseId: 'w-1',
        items: [{ skuId: 'sku-9', quantity: 40 }],
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(field('바코드 번호').value).toBe('');
    expect(onDone).not.toHaveBeenCalled();

    await type('바코드 번호', '8801{Enter}');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(2));
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
  });

  it('바코드출고는 조정으로 뺀다', async () => {
    found();
    open('out');
    await tab('바코드출고');
    await type('바코드 번호', '8801{Enter}');

    await screen.findByText('펜슬 1개 출고했어요');
    expect(adjusted()).toEqual([
      expect.objectContaining({
        skuId: 'sku-9',
        locationId: 'loc-c',
        delta: -1,
      }),
    ]);
  });

  it('없는 바코드는 번호와 함께 알린다', async () => {
    getSkus.mockResolvedValue({ items: [], total: 0, limit: 0, offset: 0 });
    open('in');
    await tab('바코드입고');
    await type('바코드 번호', '9999{Enter}');

    expect(await alertText()).toBe('등록되지 않은 바코드예요 9999');
    expect(inbound).not.toHaveBeenCalled();
  });

  it('수량칸에 바코드가 찍히거나 수량이 0 이면 보내지 않는다', async () => {
    open('in');
    await tab('바코드입고');
    await type('수량', '88012345');
    await type('바코드 번호', '8801{Enter}');
    expect(await alertText()).toBe(SCANNED_INTO_QTY);

    await type('수량', '0');
    await type('바코드 번호', '8801{Enter}');
    expect(await alertText()).toBe('수량을 넣어 주세요');
    expect(inbound).not.toHaveBeenCalled();
  });

  it('처리하는 중에 찍은 바코드는 다시 찍어 달라고 하고 끝나도 그 안내가 남는다', async () => {
    found();
    let finish = () => {};
    inbound.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(received);
        })
    );
    open('in');
    await tab('바코드입고');
    await type('바코드 번호', '8801{Enter}');
    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
    await type('바코드 번호', '7702{Enter}');

    const again = '앞 바코드를 처리하는 중이에요. 7702 를 다시 찍어 주세요';
    expect(await alertText()).toBe(again);

    finish();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(await alertText()).toBe(again);
    expect(inbound).toHaveBeenCalledTimes(1);
  });
});

describe('칸', () => {
  it('원가는 권한이 있을 때만 보인다', () => {
    open('in');
    expect(screen.getByRole('columnheader', { name: '원가' })).toBeTruthy();
    expect(screen.getByText('2,100원')).toBeTruthy();
    cleanup();

    open('in', false);
    expect(screen.queryByRole('columnheader', { name: '원가' })).toBeNull();
    expect(screen.queryByText('2,100원')).toBeNull();
  });

  it('서버가 받지 않는 칸은 없고 작업메모 안내 글자가 있다', () => {
    open('out');

    for (const name of [/차수/, /작업처리여부/, /인쇄대기/]) {
      expect(screen.queryByText(name)).toBeNull();
      expect(screen.queryByLabelText(name)).toBeNull();
    }
    expect(field('작업메모').placeholder).toBe('(선택)');
  });

  it('입고는 현장 작업 권한, 출고는 조정 권한으로 켠다', () => {
    mockHeld = ['inventory.stock.operate'];
    open('in');
    expect(
      screen.getByRole('button', { name: '입고하기' }).hasAttribute('disabled')
    ).toBe(false);
    cleanup();

    open('out');
    expect(
      screen.getByRole('button', { name: '출고하기' }).hasAttribute('disabled')
    ).toBe(true);
  });
});

describe('입고하면서 선반까지 넣기', () => {
  const shelfOf = (name: string) =>
    screen.getByRole<HTMLInputElement>('combobox', { name: `${name} 위치` });
  const typeShelf = async (name: string, text: string) => {
    await userEvent.clear(shelfOf(name));

    if (text) await userEvent.type(shelfOf(name), text);
  };
  const stopped = async (name: string) => {
    await waitFor(() => expect(document.activeElement).toBe(shelfOf(name)));
    expect(shelfOf(name).getAttribute('aria-invalid')).toBe('true');
    expect(inbound).not.toHaveBeenCalled();
  };
  const known = group({
    skus: [{ ...two.skus[0], ...Z0209 }, two.skus[1]],
  });
  const openKnown = () => {
    usual['sku-1'] = Z0209;

    return open('in', true, known);
  };

  it('정해진 선반이 미리 채워지고 그 선반으로 보낸다', async () => {
    openKnown();
    expect(shelfOf('화이트').value).toBe('Z-02-09');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('화이트 3개 → Z-02-09')
    );
    expect(sent()[0].items).toEqual([
      { skuId: 'sku-1', quantity: 3, locationId: 'id-Z-02-09' },
    ]);
  });

  it('적은 선반은 저장할 때 찾아 기억하라고 보내고, 남은 것은 몇 건인지 알린다', async () => {
    open('in', true, three);
    stock['sku-3'] = [];
    await type('화이트 입고수량', '3');
    await type('블랙 입고수량', '2');
    await typeShelf('화이트', 'a0102');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        '화이트 외 1건 입고 · 1건은 물류앱 적치에서 넣어요'
      )
    );
    expect(sent()[0].items).toEqual([
      {
        skuId: 'sku-1',
        quantity: 3,
        locationId: 'id-A-01-02',
        rememberAsUsual: true,
      },
      { skuId: 'sku-2', quantity: 2 },
    ]);
    expect(Object.keys(sent()[0].items[1])).toEqual(['skuId', 'quantity']);
  });

  it('서버가 기억하지 못하는 상품이면 기억하라고 보내지 않는다', async () => {
    usual['sku-1'] = { ...NO_USUAL, canRememberUsual: false };
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'A-01-02{Enter}');
    await press('입고하기');

    await waitFor(() => expect(inbound).toHaveBeenCalled());
    expect(sent()[0].items).toEqual([
      { skuId: 'sku-1', quantity: 3, locationId: 'id-A-01-02' },
    ]);
  });

  it('정해진 선반이 있는 상품의 선반을 비우면 막고 그 칸으로 간다', async () => {
    openKnown();
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', '');
    await press('입고하기');

    await refused('화이트를 넣을 선반을 골라 주세요');
    await stopped('화이트');

    await typeShelf('화이트', 'Z-02');
    expect(shelfOf('화이트').getAttribute('aria-invalid')).toBe('true');
    await typeShelf('화이트', 'Z-02-10{Enter}');
    await waitFor(() =>
      expect(shelfOf('화이트').getAttribute('aria-invalid')).toBeNull()
    );
  });

  it('다시 눌렀을 때 확인하는 동안에도, 수량이나 다른 칸이 틀려도 앞서 틀린 칸의 표시는 남는다', async () => {
    const red = (name: string) => shelfOf(name).getAttribute('aria-invalid');
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'q0101');
    await press('입고하기');
    await stopped('화이트');

    await type('화이트 입고수량', '0');
    await press('입고하기');
    await refused('입고수량을 넣어 주세요');
    await waitFor(() =>
      expect(document.activeElement).toBe(field('화이트 입고수량'))
    );
    expect(red('화이트')).toBe('true');

    await userEvent.clear(field('화이트 입고수량'));
    await type('블랙 입고수량', '1');
    await typeShelf('블랙', 'q0202');
    await press('입고하기');
    await stopped('블랙');
    expect(red('화이트')).toBe('true');

    let answer = () => {};
    jest.mocked(stocksClient.getSkuWarehouseStock).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ summary: null, details: [], ...NO_USUAL });
        })
    );
    await press('입고하기');
    expect(red('블랙')).toBe('true');
    await act(async () => answer());
  });

  it('틀린 칸의 정해진 선반을 읽지 못했다가 읽혀도, 적은 선반을 확인하기 전에는 표시가 남는다', async () => {
    const red = () => shelfOf('블랙').getAttribute('aria-invalid');
    open('in');
    await type('화이트 입고수량', '3');
    await type('블랙 입고수량', '1');
    await typeShelf('블랙', 'q0202');
    await press('입고하기');
    await stopped('블랙');

    const read = jest.mocked(stocksClient.getSkuWarehouseStock);
    const works = read.getMockImplementation();
    read.mockImplementation(async (skuId) => {
      if (skuId === 'sku-2') throw new Error('끊김');

      return { summary: null, details: [], ...NO_USUAL };
    });
    await press('입고하기');
    await screen.findByText(/정해진 선반을 읽지 못해/);
    expect(red()).toBe('true');

    read.mockImplementation(works);
    await typeShelf('화이트', 'q0101');
    await press('입고하기');
    await stopped('화이트');
    expect(red()).toBe('true');

    await typeShelf('블랙', '');
    expect(red()).toBeNull();
  });

  it('정해진 선반이 없는 상품은 틀린 번호를 지우기만 해도 표시가 풀린다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'q0101');
    await press('입고하기');
    await stopped('화이트');

    await typeShelf('화이트', '');
    expect(shelfOf('화이트').getAttribute('aria-invalid')).toBeNull();
  });

  it.each([
    [[], '없는 위치예요 Q-01-01 · 관리자에게 요청해 주세요'],
    [
      ['inventory.master.write'],
      '없는 위치예요 Q-01-01 · 위치 칸에서 고르거나 새로 만들어 주세요',
    ],
  ])('없는 선반이면 보내지 않는다 (권한 %j)', async (more, said) => {
    mockHeld.push(...more);
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'q0101');
    await press('입고하기');

    await refused(said);
    await stopped('화이트');
  });

  it('선반을 찾지 못하는 상태면 없는 위치라고 하지 않고 적은 것을 둔다', async () => {
    jest.mocked(locationsClient.list).mockRejectedValue(new Error('끊김'));
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'a0102');
    await press('입고하기');

    await stopped('화이트');
    expect(screen.getAllByRole('alert').map((e) => e.textContent)).toContain(
      '끊김'
    );
    expect(isOff('button', '입고하기')).toBe(false);
    expect(shelfOf('화이트').value).toBe('a0102');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ['칸이 없으면', {}],
    ['번호가 비었으면', { usualShelfId: 'x', usualShelfCode: null }],
  ])('다시 읽은 정해진 선반에 %s 보내지 않는다', async (_name, read) => {
    usual['sku-1'] = read;
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    expect(await alertText()).toBe(
      '정해진 선반을 읽지 못해 입고하지 않았어요. 관리자에게 문의해 주세요'
    );
    expect(toast.error).not.toHaveBeenCalled();
    await stopped('화이트');
  });

  it('다른 창에서 정해진 선반이 바뀌었으면 보내지 않고 새 선반을 보이며, 다시 누르면 그 선반으로 보낸다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    usual['sku-1'] = Z0209;
    await press('입고하기');

    await refused(
      '확인하는 사이 내용이 바뀌어 입고하지 않았어요. 다시 눌러 주세요'
    );
    expect(inbound).not.toHaveBeenCalled();
    expect(shelfOf('화이트').value).toBe('Z-02-09');

    await press('입고하기');
    await waitFor(() => expect(inbound).toHaveBeenCalled());
    expect(sent()[0].items[0].locationId).toBe('id-Z-02-09');
  });

  it('서버가 선반을 거절하면 이유를 남기고 적은 선반과 수량을 둔다', async () => {
    const said = '이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요';
    inbound.mockRejectedValueOnce(
      new CustomError({ message: said, statusCode: 400 })
    );
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'A-01-02{Enter}');
    await press('입고하기');

    expect(await alertText()).toBe(said);
    expect(shelfOf('화이트').value).toBe('A-01-02');
    expect(field('화이트 입고수량').value).toBe('3');
  });

  it('결과를 모르면 다시 확인이 선반까지 같은 본문을 같은 키로 보낸다', async () => {
    inbound.mockRejectedValueOnce(lost());
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'A-01-02{Enter}');
    await press('입고하기');
    await screen.findByText(
      '부천 물류창고 입고(화이트 3개 → A-01-02)의 결과를 확인하지 못했어요'
    );
    expect(shelfOf('화이트').disabled).toBe(true);

    await press('다시 확인');
    await confirmed('화이트 3개 → A-01-02 입고', '');
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('위치 칸의 Enter 는 입고하지 않고 수량 칸으로 가며, 목록의 Esc 는 창을 닫지 않는다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    await typeShelf('화이트', 'A-01-02{Enter}');

    await waitFor(() =>
      expect(document.activeElement).toBe(field('화이트 입고수량'))
    );
    expect(inbound).not.toHaveBeenCalled();

    await userEvent.click(shelfOf('화이트'));
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('위치 도움말은 물음표로 열고, 다시 누르거나 Esc 로 닫는다', async () => {
    const title = '선반까지 한 번에 넣을 수 있어요';
    open('in');
    expect(
      screen
        .getByRole('button', { name: '위치 도움말' })
        .getAttribute('aria-haspopup')
    ).toBe('dialog');
    await press('위치 도움말');
    expect(
      screen.getByRole('dialog', { name: '위치 도움말' }).textContent
    ).toContain(title);
    await press('위치 도움말');
    expect(screen.queryByText(title)).toBeNull();

    await press('위치 도움말');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText(title)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('입고하기는 스크롤되는 옵션 목록 밖에 있다', () => {
    open('in');
    const list = screen
      .getByRole('columnheader', { name: '옵션이름' })
      .closest('table')?.parentElement;

    expect(list?.classList.contains('overflow-auto')).toBe(true);
    expect(list?.contains(shelfOf('블랙'))).toBe(true);
    expect(list?.contains(field('작업메모'))).toBe(false);
    expect(
      list?.contains(screen.getByRole('button', { name: '입고하기' }))
    ).toBe(false);
  });

  it('틀린 수량 칸의 테두리는 위치 칸과 같은 색이고, 출고는 원래 색이다', () => {
    const red = 'aria-invalid:border-[#d70015]';
    open('in');
    expect(shelfOf('화이트').classList.contains(red)).toBe(true);
    expect(field('화이트 입고수량').classList.contains(red)).toBe(true);
    cleanup();

    open('out');
    expect(field('화이트 출고수량').classList.contains(red)).toBe(false);
  });

  it('출고 창의 위치는 글자 그대로고 선반을 읽지 않는다', () => {
    open('out');

    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: '위치 도움말' })).toBeNull();
    expect(screen.getAllByText('CC-03-02')).toHaveLength(2);
    expect(stocksClient.getSkuWarehouseStock).not.toHaveBeenCalled();
    expect(locationsClient.list).not.toHaveBeenCalled();
  });

  it('또 입고할지 묻는 사이 정해진 선반이 바뀌면 옛 선반으로 보내지 않는다', async () => {
    const at = new Date(Date.now() - 200_000).toISOString();
    history.mockResolvedValue([
      {
        id: 'e-1',
        skuId: 'sku-1',
        toWarehouseId: 'w-1',
        transitionType: 'RECEIVE',
        quantity: 3,
        occurredAt: at,
        recordedAt: at,
        eventStatus: 'POSTED',
        reason: 'simple_inbound',
      },
    ]);
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await screen.findByRole('button', { name: '또 입고' });
    usual['sku-1'] = Z0209;
    await press('또 입고');

    await refused(
      '확인하는 사이 내용이 바뀌어 입고하지 않았어요. 다시 눌러 주세요'
    );
    expect(inbound).not.toHaveBeenCalled();
  });

  it('바코드입고는 정해진 선반으로 바로 넣는다', async () => {
    found();
    usual['sku-9'] = Z0209;
    open('in');
    await tab('바코드입고');
    await type('바코드 번호', '8801{Enter}');

    await told('펜슬 1개 → Z-02-09');
    expect(screen.queryByRole('status')).toBeNull();
    expect(sent()[0].items).toEqual([
      { skuId: 'sku-9', quantity: 1, locationId: 'id-Z-02-09' },
    ]);
  });

  it('바코드입고도 정해진 선반을 읽지 못하면 넣지 않는다', async () => {
    found();
    jest
      .mocked(stocksClient.getSkuWarehouseStock)
      .mockRejectedValue(new Error('끊김'));
    open('in');
    await tab('바코드입고');
    await type('바코드 번호', '8801{Enter}');

    expect(await alertText()).toBe(
      '정해진 선반을 읽지 못해 입고하지 않았어요. 끊김'
    );
    expect(inbound).not.toHaveBeenCalled();
  });
});
