/**
 * @jest-environment jsdom
 */
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import { replenishmentClient } from '@/lib/api/domains/inventory/replenishment.client';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type { PermissionedAction } from '@/lib/auth/mutation-permission';
import type {
  SkuOverrideRowDto,
  StockDetailDto,
} from '@/lib/types/dto/inventory';
import { group, sku } from '../../utils/__fixtures__/stock';
import { SCANNED_INTO_QTY } from '../../utils/stock-write';
import { AdjustDialog } from './adjust-dialog';

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { adjustStock: jest.fn(), getSkuWarehouseStock: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/locations.client', () => ({
  locationsClient: { list: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/replenishment.client', () => ({
  SKU_OVERRIDES_MAX_LIMIT: 500,
  replenishmentClient: {
    rules: { getSkuOverrides: jest.fn(), putSkuOverride: jest.fn() },
  },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

let mockHeld = ['inventory.stock.adjust', 'inventory.master.write'];

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: ({ permission }: PermissionedAction) =>
      Array.isArray(permission) &&
      permission.some((key: string) => mockHeld.includes(key)),
  }),
}));

const adjust = jest.mocked(stocksClient.adjustStock);
const read = jest.mocked(stocksClient.getSkuWarehouseStock);
const rules = jest.mocked(replenishmentClient.rules.getSkuOverrides);
const putRule = jest.mocked(replenishmentClient.rules.putSkuOverride);
const CHANGED = '그 사이 재고가 바뀌었어요. 창을 닫고 다시 열어 주세요';

const on = (locationId: string, quantity: number): StockDetailDto => ({
  locationId,
  locationCode: locationId,
  locationName: locationId,
  stockState: 'ON_HAND',
  quantity,
});

const rule = (over: Partial<SkuOverrideRowDto> = {}): SkuOverrideRowDto => ({
  skuId: 'sku-1',
  skuCode: 'C-1',
  skuName: '화이트',
  mode: 'excluded',
  excludedUntil: '2027-01-31',
  safetyStock: 3,
  alpha: 1.2,
  memo: '단종 예정',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const two = group({
  skus: [
    sku({
      skuId: 'sku-1',
      skuName: '화이트',
      skuCode: 'C-1',
      onHandQuantity: 6,
      safetyStock: 3,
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

const open = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AdjustDialog
        group={two}
        warehouse={{ id: 'w-1', name: '부천 물류창고' }}
        onClose={onClose}
        onDone={onDone}
      />
    </QueryClientProvider>
  );

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

const type = async (name: string, value: string) => {
  await userEvent.clear(field(name));
  if (value) await userEvent.type(field(name), value);
};

const why = (value: string) =>
  userEvent.selectOptions(screen.getByLabelText('사유'), value);
const save = () =>
  userEvent.click(screen.getByRole('button', { name: '변경하기' }));
const alertText = async () => (await screen.findByRole('alert')).textContent;
const bodies = () => adjust.mock.calls.map(([body]) => body);

beforeEach(() => {
  jest.resetAllMocks();
  mockHeld = ['inventory.stock.adjust', 'inventory.master.write'];
  stock = { 'sku-1': [on('loc-a', 6)], 'sku-2': [on('loc-b', 9)] };
  read.mockImplementation(async (skuId) => ({
    summary: null,
    details: stock[skuId],
  }));
  adjust.mockResolvedValue(undefined);
  rules.mockResolvedValue({ items: [rule()] });
  putRule.mockResolvedValue(rule());
});

afterEach(cleanup);

describe('현재재고', () => {
  it('차이와 그 위치의 지금 수량, 사유, 키를 보낸다', async () => {
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('재고를 화이트 4개로 바꿨어요')
    );
    expect(read).toHaveBeenCalledWith('sku-1', 'w-1');
    expect(bodies()).toEqual([
      {
        skuId: 'sku-1',
        warehouseId: 'w-1',
        locationId: 'loc-a',
        delta: -2,
        expectedQuantity: 6,
        reason: '재고조정 · 파손',
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(putRule).not.toHaveBeenCalled();
  });

  it('메모는 그 옵션의 사유 뒤에 붙는다', async () => {
    open();
    await type('화이트 현재재고변경', '4');
    await type('화이트 작업메모', '뚜껑 깨짐');
    await type('블랙 현재재고변경', '10');
    await why('기타');
    await save();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(bodies().map((body) => body.reason)).toEqual([
      '재고조정 · 기타 · 뚜껑 깨짐',
      '재고조정 · 기타',
    ]);
  });

  it('사유를 안 고르면 부르지 않는다', async () => {
    open();
    await type('화이트 현재재고변경', '4');
    await save();

    expect(await alertText()).toBe('사유를 골라 주세요');
    expect(read).not.toHaveBeenCalled();
    expect(adjust).not.toHaveBeenCalled();
  });

  it('재고가 없던 옵션은 입고기본존에 넣는다', async () => {
    stock['sku-2'] = [];
    jest.mocked(locationsClient.list).mockResolvedValue({
      items: [
        {
          id: 'base',
          warehouseId: 'w-1',
          code: 'IN',
          locationType: 'zone',
          displayName: '입고기본존',
          capacityLimit: null,
          fifoRank: null,
          isExpirySeparated: false,
          isActive: true,
          isSystem: true,
          systemRole: 'inbound_default',
          notes: null,
          createdAt: '',
          updatedAt: '',
          rackId: null,
          binIdentifier: null,
        },
      ],
      total: 1,
      page: 1,
      limit: 100,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdjustDialog
          group={group({
            skus: [sku({ skuId: 'sku-2', skuName: '블랙', onHandQuantity: 0 })],
          })}
          warehouse={{ id: 'w-1', name: '부천 물류창고' }}
          onClose={onClose}
          onDone={onDone}
        />
      </QueryClientProvider>
    );
    await type('블랙 현재재고변경', '5');
    await why('실사 조정');
    await save();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(locationsClient.list).toHaveBeenCalledWith('w-1', {
      isSystem: true,
      limit: 100,
    });
    expect(bodies()).toEqual([
      expect.objectContaining({
        locationId: 'base',
        delta: 5,
        expectedQuantity: 0,
      }),
    ]);
  });

  it('하나라도 위치가 여러 곳이면 아무 옵션도 바꾸지 않는다', async () => {
    stock['sku-2'] = [on('loc-b', 4), on('loc-c', 5)];
    open();
    await type('화이트 현재재고변경', '4');
    await type('블랙 현재재고변경', '10');
    await why('분실');
    await save();

    expect(await alertText()).toBe(
      '블랙: 위치가 여러 곳이라 여기서 바꿀 수 없어요'
    );
    expect(adjust).not.toHaveBeenCalled();
  });

  it('창에 보이던 재고와 새로 읽은 재고가 다르면 부르지 않는다', async () => {
    stock['sku-1'] = [on('loc-a', 5)];
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();

    expect(await alertText()).toBe(CHANGED);
    expect(adjust).not.toHaveBeenCalled();
  });

  it('남이 먼저 목표 수량으로 바꿨어도 내가 바꾼 것으로 치지 않는다', async () => {
    stock['sku-1'] = [on('loc-a', 4)];
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();

    expect(await alertText()).toBe(CHANGED);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('서버가 재고가 바뀌었다고 하면 다시 열라고 한다', async () => {
    adjust.mockRejectedValue(
      new CustomError({
        message: '그사이 재고가 5개로 바뀌었습니다.',
        statusCode: 409,
        response: { code: 'STOCK_QUANTITY_CHANGED' },
      })
    );
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();

    expect(await alertText()).toBe(CHANGED);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('다시 저장', () => {
  const lost = () => new CustomError({ message: '응답 없음', statusCode: 500 });

  it('반영된 첫째는 건너뛰고 둘째는 같은 키로 다시 보낸다', async () => {
    adjust.mockImplementationOnce(async () => {
      stock['sku-1'] = [on('loc-a', 4)];
    });
    adjust.mockRejectedValueOnce(lost());
    open();
    await type('화이트 현재재고변경', '4');
    await type('블랙 현재재고변경', '7');
    await why('파손');
    await save();
    await screen.findByRole('alert');
    await save();

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        '재고를 화이트 4개, 블랙 7개로 바꿨어요'
      )
    );
    expect(bodies().map((body) => body.skuId)).toEqual([
      'sku-1',
      'sku-2',
      'sku-2',
    ]);
    expect(bodies()[2]).toEqual(bodies()[1]);
  });

  it('응답만 못 받고 이미 목표 수량이면 다시 보내지 않고 끝낸다', async () => {
    adjust.mockImplementationOnce(async () => {
      stock['sku-1'] = [on('loc-a', 4)];
      throw lost();
    });
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();
    await screen.findByRole('alert');
    await save();

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('재고를 화이트 4개로 바꿨어요')
    );
    expect(adjust).toHaveBeenCalledTimes(1);
  });

  it('응답을 못 받은 뒤 수량을 고치면 새 키로 보낸다', async () => {
    adjust.mockRejectedValueOnce(lost());
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();
    await screen.findByRole('alert');
    await type('화이트 현재재고변경', '5');
    await save();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [first, second] = bodies();
    expect(second).toMatchObject({ delta: -1, expectedQuantity: 6 });
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('거절된 요청은 남이 목표 수량으로 바꿔도 끝난 것으로 치지 않는다', async () => {
    adjust.mockRejectedValueOnce(
      new CustomError({ message: '묶인 재고예요', statusCode: 400 })
    );
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();
    expect(await alertText()).toBe('묶인 재고예요');

    stock['sku-1'] = [on('loc-a', 4)];
    await save();

    await waitFor(async () => expect(await alertText()).toBe(CHANGED));
    expect(onDone).not.toHaveBeenCalled();
  });

  it('반영됐는데 응답을 못 받은 뒤 수량을 고치면 보내지 않는다', async () => {
    adjust.mockImplementationOnce(async () => {
      stock['sku-1'] = [on('loc-a', 4)];
      throw lost();
    });
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();
    await screen.findByRole('alert');
    await type('화이트 현재재고변경', '5');
    await save();

    await waitFor(async () => expect(await alertText()).toBe(CHANGED));
    expect(adjust).toHaveBeenCalledTimes(1);
  });
});

describe('안정재고', () => {
  it('사유 없이 저장되고 나머지 설정은 그대로 돌려보낸다', async () => {
    open();
    await type('화이트 안정재고변경', '8');
    await save();

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('안정재고를 바꿨어요')
    );
    expect(rules).toHaveBeenCalledWith('C-1');
    expect(putRule.mock.calls).toEqual([
      [
        'sku-1',
        {
          mode: 'excluded',
          excludedUntil: '2027-01-31',
          alpha: 1.2,
          memo: '단종 예정',
          safetyStock: 8,
        },
      ],
    ]);
    expect(adjust).not.toHaveBeenCalled();
  });

  it('설정이 없던 옵션은 기본값으로 만든다', async () => {
    rules.mockResolvedValue({ items: [] });
    open();
    await type('블랙 안정재고변경', '2');
    await save();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(putRule.mock.calls).toEqual([
      [
        'sku-2',
        {
          mode: 'auto',
          excludedUntil: null,
          alpha: null,
          memo: null,
          safetyStock: 2,
        },
      ],
    ]);
  });

  it('잘린 목록에서 못 찾으면 덮어쓰지 않는다', async () => {
    rules.mockResolvedValue({
      items: Array.from({ length: 500 }, (_, i) =>
        rule({ skuId: `other-${i}` })
      ),
    });
    open();
    await type('블랙 안정재고변경', '2');
    await save();

    expect(await alertText()).toBe(
      '안정재고 설정을 찾지 못했어요. 관리자에게 문의해 주세요'
    );
    expect(putRule).not.toHaveBeenCalled();
  });

  it('안정재고만 실패하면 다시 눌러도 재고는 한 번만 바뀐다', async () => {
    putRule.mockRejectedValueOnce(new Error('끊김'));
    open();
    await type('화이트 현재재고변경', '4');
    await type('화이트 안정재고변경', '8');
    await why('파손');
    await save();
    await screen.findByRole('alert');
    await save();

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(putRule).toHaveBeenCalledTimes(2);
  });
});

describe('막기', () => {
  it('바꾼 것이 없으면 부르지 않고 닫는다', async () => {
    open();
    await type('화이트 현재재고변경', '6');
    await type('화이트 안정재고변경', '3');
    await save();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(adjust).not.toHaveBeenCalled();
    expect(putRule).not.toHaveBeenCalled();
  });

  it.each(['화이트 현재재고변경', '화이트 안정재고변경'])(
    '%s 칸에 바코드가 찍히면 부르지 않는다',
    async (name) => {
      open();
      await type(name, '12345678');
      await why('파손');
      await save();

      expect(await alertText()).toBe(SCANNED_INTO_QTY);
      expect(adjust).not.toHaveBeenCalled();
      expect(putRule).not.toHaveBeenCalled();
    }
  );

  it('저장하는 동안 닫거나 다시 저장할 수 없다', async () => {
    let finish = () => {};
    adjust.mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    open();
    await type('화이트 현재재고변경', '4');
    await why('파손');
    await save();
    await waitFor(() => expect(adjust).toHaveBeenCalledTimes(1));

    await userEvent.type(field('화이트 작업메모'), '{Enter}');
    await userEvent.keyboard('{Escape}');

    expect(
      screen
        .getAllByRole('button', { name: /변경하기|^닫기$/ })
        .map((button) => button.hasAttribute('disabled'))
    ).toEqual([true, true]);
    expect(onClose).not.toHaveBeenCalled();
    expect(adjust).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('저장하다 창이 사라지면 나머지는 저장하지 않고 알린다', async () => {
    let finish = () => {};
    adjust.mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    const view = open();
    await type('화이트 현재재고변경', '4');
    await type('블랙 현재재고변경', '7');
    await why('파손');
    await save();
    await waitFor(() => expect(adjust).toHaveBeenCalledTimes(1));

    view.unmount();
    finish();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        '창이 닫혀 나머지는 저장하지 않았어요'
      )
    );
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('칸', () => {
  it('작업메모 안내 글자가 있다', () => {
    open();

    expect(field('화이트 작업메모').placeholder).toBe('(선택)');
  });

  it('조정 권한만 있으면 안정재고 칸을 끈다', () => {
    mockHeld = ['inventory.stock.adjust'];
    open();

    expect(field('화이트 현재재고변경').disabled).toBe(false);
    expect(field('화이트 안정재고변경').disabled).toBe(true);
  });

  it('기준정보 권한만 있으면 현재재고 칸을 끈다', () => {
    mockHeld = ['inventory.master.write'];
    open();

    expect(field('화이트 현재재고변경').disabled).toBe(true);
    expect(field('화이트 안정재고변경').disabled).toBe(false);
  });
});
