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
import { CustomError } from '@/lib/api/customError';
import { inboundClient } from '@/lib/api/domains/inventory/inbound.client';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type { PermissionedAction } from '@/lib/auth/mutation-permission';
import type { StockDetailDto } from '@/lib/types/dto/inventory';
import { group, sku } from '../../utils/__fixtures__/stock';
import { SCANNED_INTO_QTY } from '../../utils/stock-write';
import { IoDialog } from './io-dialog';

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { adjustStock: jest.fn(), getSkuWarehouseStock: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: { simple: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: { getSkus: jest.fn() },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

let mockHeld: string[] = [];

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: ({ permission }: PermissionedAction) =>
      Array.isArray(permission) &&
      permission.some((key: string) => mockHeld.includes(key)),
  }),
}));

const inbound = jest.mocked(inboundClient.simple);
const adjust = jest.mocked(stocksClient.adjustStock);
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
const onClose = jest.fn();
const onDone = jest.fn();

const open = (mode: 'in' | 'out', showCost = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IoDialog
        group={two}
        mode={mode}
        warehouse={{ id: 'w-1', name: '부천 물류창고' }}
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
const lost = () => new CustomError({ message: '응답 없음', statusCode: 500 });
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
  mockHeld = ['inventory.stock.operate', 'inventory.stock.adjust'];
  stock = {
    'sku-1': [on('loc-a', 5)],
    'sku-2': [on('loc-b', 9)],
    'sku-9': [on('loc-c', 40)],
  };
  jest
    .mocked(stocksClient.getSkuWarehouseStock)
    .mockImplementation(async (skuId) => ({
      summary: null,
      details: stock[skuId],
    }));
  inbound.mockResolvedValue(received);
  adjust.mockResolvedValue(undefined);
});

afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
});

describe('개별입고', () => {
  it('수량을 넣은 옵션만 한 번에 보낸다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('화이트 3개 입고했어요')
    );
    expect(sent()).toEqual([
      {
        warehouseId: 'w-1',
        items: [{ skuId: 'sku-1', quantity: 3 }],
        idempotencyKey: expect.any(String),
      },
    ]);
  });

  it('메모는 옵션마다 같이 보낸다', async () => {
    open('in');
    await type('화이트 입고수량', '3');
    await type('블랙 입고수량', '2');
    await type('작업메모', '추가분');
    await press('입고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sent()[0].items).toEqual([
      { skuId: 'sku-1', quantity: 3, memo: '추가분' },
      { skuId: 'sku-2', quantity: 2, memo: '추가분' },
    ]);
  });

  it('연결이 끊겨 있어도 나중에 보내려고 미루지 않는다', async () => {
    onlineManager.setOnline(false);
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');

    await waitFor(() => expect(inbound).toHaveBeenCalledTimes(1));
  });

  it('응답을 못 받고 다시 누르면 같은 키로 보낸다', async () => {
    inbound.mockRejectedValueOnce(lost());
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await screen.findByRole('alert');
    await press('입고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual(sent()[0]);
  });

  it('응답을 못 받은 뒤 다시 누른 것이 권한으로 막혀도 키를 버리지 않는다', async () => {
    inbound.mockRejectedValueOnce(lost());
    inbound.mockRejectedValueOnce(
      new CustomError({ message: '권한 없음', statusCode: 403 })
    );
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await screen.findByText('응답 없음');
    await press('입고하기');
    await screen.findByText(/권한 없음/);
    await press('입고하기');

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(new Set(sent().map((body) => body.idempotencyKey)).size).toBe(1);
  });

  it('응답을 못 받은 옵션은 수량을 바꿔 보내지 않는다', async () => {
    inbound.mockRejectedValueOnce(lost());
    open('in');
    await type('화이트 입고수량', '3');
    await press('입고하기');
    await screen.findByRole('alert');
    await type('화이트 입고수량', '4');
    await press('입고하기');

    await screen.findByText(
      '앞에 보낸 입고가 반영됐는지 알 수 없어요. 같은 수량과 메모로 다시 누르거나, 창을 닫고 재고를 확인해 주세요'
    );
    expect(inbound).toHaveBeenCalledTimes(1);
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
    expect(await alertText()).toBe('입고수량을 넣어 주세요');

    await type('화이트 입고수량', '12345678');
    await press('입고하기');
    expect(await alertText()).toBe(SCANNED_INTO_QTY);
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

  it('빠진 옵션은 다시 빼지 않고, 응답을 못 받은 옵션은 재고가 줄었어도 같은 요청을 다시 보낸다', async () => {
    adjust.mockImplementationOnce(async () => {
      stock['sku-1'] = [on('loc-a', 2)];
    });
    adjust.mockImplementationOnce(async () => {
      stock['sku-2'] = [on('loc-b', 1)];
      throw lost();
    });
    open('out');
    await type('화이트 출고수량', '3');
    await type('블랙 출고수량', '8');
    await press('출고하기');
    await screen.findByRole('alert');

    expect(field('화이트 출고수량').value).toBe('');
    await press('출고하기');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('화이트 3개, 블랙 8개 출고했어요')
    );
    expect(adjusted().map((body) => body.skuId)).toEqual([
      'sku-1',
      'sku-2',
      'sku-2',
    ]);
    expect(adjusted()[2]).toEqual(adjusted()[1]);
  });

  it('응답을 못 받은 옵션은 수량을 바꿔 보내지 않는다', async () => {
    adjust.mockRejectedValueOnce(lost());
    open('out');
    await type('화이트 출고수량', '3');
    await press('출고하기');
    await screen.findByRole('alert');
    await type('화이트 출고수량', '2');
    await press('출고하기');

    await screen.findByText(/앞에 보낸 출고가 반영됐는지 알 수 없어요/);
    expect(adjust).toHaveBeenCalledTimes(1);
  });
});

describe('바코드', () => {
  it('찍을 때마다 수량에 포장단위를 곱해 입고하고 창은 열려 있다', async () => {
    found(20);
    open('in');
    await tab('바코드입고');
    await type('수량', '2');
    await type('바코드 번호', '8801{Enter}');

    expect((await screen.findByRole('status')).textContent).toBe(
      '펜슬 40개 입고했어요'
    );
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
    await screen.findByRole('status');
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
