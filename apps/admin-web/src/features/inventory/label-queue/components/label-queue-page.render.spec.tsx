/** @jest-environment jsdom */

import { randomUUID } from 'node:crypto';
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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import {
  labelQueueClient,
  type LabelQueueLine,
} from '@/lib/api/domains/inventory/label-queue.client';
import { locationsClient } from '@/lib/api/domains/inventory/locations.client';
import type { PermissionedAction } from '@/lib/auth/mutation-permission';
import { useCreateShelf } from '@/lib/services/inventory';
import { printLabelImages } from '@/features/inventory/labels/lib/print-labels';
import { locationRow } from '../../status/utils/__fixtures__/stock';
import { pendingReceiveOf } from '../lib/pending-receive';
import {
  LabelQueuePage,
  PRINT_KEPT,
  PRINT_KEPT_CHANGED,
  PRINT_NOTICE,
  QUEUE_CHANGED,
  QUEUE_LOAD_FAILED,
  RECEIVED_COPIES_CHANGED,
  RECEIVED_PRINT_AGAIN,
} from './label-queue-page';

const mockSkuImages = jest.fn();

jest.mock('@/lib/api/domains/inventory/label-queue.client', () => ({
  labelQueueClient: {
    list: jest.fn(),
    add: jest.fn(),
    setCopies: jest.fn(),
    remove: jest.fn(),
    consume: jest.fn(),
    receive: jest.fn(),
  },
}));
jest.mock('@/lib/api/domains/inventory/locations.client', () => ({
  locationsClient: { list: jest.fn(), createShelf: jest.fn() },
}));
jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: {
    getSkuWarehouseStock: async () => ({ summary: null, details: [] }),
  },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockHeld: string[] = [];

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
let mockMe: { id: string } | undefined;
let mockWarehouses: { id: string; name: string }[] = [];

const mockGetMe = jest.fn();

jest.mock('@/lib/api/domains/users', () => ({
  userApi: { getMe: () => mockGetMe() },
}));
jest.mock('@/lib/services/users', () => ({
  useMe: () => ({ data: mockMe }),
}));
jest.mock('@/lib/services/inventory', () => ({
  ...jest.requireActual<typeof import('@/lib/services/inventory')>(
    '@/lib/services/inventory'
  ),
  useWarehouses: () => ({ data: mockWarehouses }),
  useSkuLabelImages: () => ({ mutateAsync: mockSkuImages }),
}));
jest.mock('@/features/inventory/labels/lib/print-labels', () => ({
  printLabelImages: jest.fn(),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const api = jest.mocked(labelQueueClient);
const print = jest.mocked(printLabelImages);

const IMAGE = { widthMm: 50, heightMm: 30, copies: 1, png: 'iVBORw0KGgo=' };

const line = (
  over: Partial<LabelQueueLine> & { id: string; skuId: string }
): LabelQueueLine => ({
  skuCode: `CODE-${over.skuId}`,
  barcode: `880${over.skuId}`,
  productName: `상품${over.skuId}`,
  optionName: `옵션${over.skuId}`,
  supplierName: '가나상사',
  received: true,
  copies: 2,
  deleted: false,
  createdAt: '2026-12-21T00:00:00Z',
  usualShelfId: null,
  usualShelfCode: null,
  canRememberUsual: true,
  landed: null,
  ...over,
});

const batch = (labels: number, skipped: { ref: string }[] = []) => ({
  format: 'png' as const,
  data: '',
  images: labels ? [IMAGE] : [],
  labels,
  skipped: skipped.map((s) => ({
    ...s,
    code: null,
    reason: 'NO_BARCODE' as const,
  })),
});

/** 받은 항목마다 그 장수의 그림을 하나씩 그린다. */
const drawItems = ({
  items,
}: {
  items: { skuId: string; copies: number }[];
}) => ({
  ...batch(items.reduce((sum, item) => sum + item.copies, 0)),
  images: items.map(({ copies }) => ({ ...IMAGE, copies })),
});

const shelves = (search: string) => {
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });

  return { promise, resolve };
}

let queryClient: QueryClient;

function setup(initialWarehouseId = 'w1') {
  render(
    <QueryClientProvider client={queryClient}>
      <LabelQueuePage initialWarehouseId={initialWarehouseId} />
    </QueryClientProvider>
  );
}

const pick = (name: string) =>
  fireEvent.click(screen.getByRole('checkbox', { name: `${name} 선택` }));
const printButton = () =>
  screen.getByRole('button', { name: /^선택한 \d+줄 인쇄/ });

const allPrinted = async () =>
  userEvent.click(
    await screen.findByRole('button', { name: '네, 목록에서 빼기' })
  );

beforeAll(() => {
  if (!globalThis.crypto.randomUUID)
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: randomUUID,
    });
});

beforeEach(() => {
  jest.resetAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  window.localStorage.clear();
  api.consume.mockResolvedValue({ consumed: 1, removed: 1 });
  print.mockResolvedValue(undefined);
  mockHeld = ['inventory.stock.read', 'inventory.stock.operate'];
  mockMe = { id: 'me' };
  mockGetMe.mockImplementation(async () => mockMe);
  mockWarehouses = [
    { id: 'w1', name: '부천 창고' },
    { id: 'w2', name: '둘째 창고' },
  ];
  jest
    .mocked(locationsClient.list)
    .mockImplementation(async (_warehouseId, filters) =>
      shelves(filters?.isSystem === false ? (filters.search ?? '') : 'none')
    );
});

afterEach(async () => {
  for (const user of ['me', 'other']) {
    const store = pendingReceiveOf(user);
    const left = store.get();

    if (left) await store.send(left.request, async () => {});
  }

  cleanup();
});

const changed = () =>
  new CustomError({
    message: QUEUE_CHANGED,
    statusCode: 409,
    response: { code: 'LABEL_QUEUE_CHANGED' },
  });

describe('LabelQueuePage', () => {
  it('shows the lines with received state and marks deleted options', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a', skuId: '1', received: true }),
      line({ id: 'b', skuId: '2', received: false, barcode: null }),
      line({ id: 'c', skuId: '3', deleted: true }),
    ]);
    setup();

    expect(await screen.findByText('바코드 인쇄대기 목록 3줄')).toBeTruthy();
    expect(screen.getByText(PRINT_NOTICE)).toBeTruthy();
    expect(screen.getByText('8801')).toBeTruthy();
    expect(screen.getByText('CODE-2')).toBeTruthy();
    expect(screen.getAllByText('입고됨')).toHaveLength(2);
    expect(screen.getByText('미입고')).toBeTruthy();
    expect(screen.getByText(/삭제된 옵션 · 인쇄 안 됨/)).toBeTruthy();
    expect((printButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('tells a load failure apart from an empty list', async () => {
    api.list.mockRejectedValueOnce(new Error('boom'));
    setup();

    expect(await screen.findByText(QUEUE_LOAD_FAILED)).toBeTruthy();
    expect(screen.queryByText('인쇄대기 줄이 없어요')).toBeNull();

    api.list.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(await screen.findByText('인쇄대기 줄이 없어요')).toBeTruthy();
    expect(screen.queryByText(QUEUE_LOAD_FAILED)).toBeNull();
  });

  it('asks before printing unreceived lines', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a', skuId: '1', received: true }),
      line({ id: 'b', skuId: '2', received: false, copies: 4 }),
    ]);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 2줄');
    pick('상품1 옵션1');
    pick('상품2 옵션2');

    expect(printButton().textContent).toBe('선택한 2줄 인쇄 · 6장');
    fireEvent.click(printButton());

    const dialog = screen.getByRole('dialog');

    expect(
      within(dialog).getByText(
        '미입고 1줄은 인쇄 후 다 나왔다고 답하면 목록에서 빠져요. 먼저 입고할까요?'
      )
    ).toBeTruthy();
    expect(
      within(dialog).getByText('입고는 매수만큼, 부천 창고로 해요.')
    ).toBeTruthy();
    expect(within(dialog).getByText('4장')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '취소' })).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: '입고 없이 인쇄' })
    ).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: '입고하고 인쇄' })
    ).toBeTruthy();
    expect(mockSkuImages).not.toHaveBeenCalled();
  });

  it('prints received lines and consumes after the print window, leaving skipped and deleted lines', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a', skuId: '1', copies: 2 }),
      line({ id: 'b', skuId: '2', copies: 3 }),
      line({ id: 'c', skuId: '3', copies: 1, deleted: true }),
    ]);
    const order: string[] = [];

    mockSkuImages.mockResolvedValue(batch(2, [{ ref: '2' }]));
    print.mockImplementation(async () => {
      order.push('print');
    });
    api.consume.mockImplementation(async () => {
      order.push('consume');

      return { consumed: 1, removed: 1 };
    });
    setup();
    await screen.findByText('바코드 인쇄대기 목록 3줄');
    fireEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    fireEvent.click(printButton());
    fireEvent.click(printButton());

    await allPrinted();
    await waitFor(() => expect(api.consume).toHaveBeenCalled());
    expect(mockSkuImages).toHaveBeenCalledTimes(1);
    expect(mockSkuImages).toHaveBeenCalledWith({
      size: '50x30',
      items: [
        { skuId: '1', copies: 2 },
        { skuId: '2', copies: 3 },
      ],
    });
    expect(print).toHaveBeenCalledWith([IMAGE], {
      waitForAfterPrint: true,
      isCancelled: expect.any(Function),
    });
    expect(order).toEqual(['print', 'consume']);
    expect(api.consume).toHaveBeenCalledWith([{ id: 'a', copies: 2 }]);
    expect(
      await screen.findByText(/바코드를 못 그린 1줄은 남겨 뒀어요/)
    ).toBeTruthy();
  });

  it('does not consume when the print window fails', async () => {
    api.list.mockResolvedValue([line({ id: 'a', skuId: '1' })]);
    mockSkuImages.mockResolvedValue(batch(2));
    print.mockRejectedValue(new Error('인쇄 창을 열 수 없습니다.'));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());

    expect(await screen.findByText('인쇄 창을 열 수 없습니다.')).toBeTruthy();
    expect(api.consume).not.toHaveBeenCalled();
  });

  it('names the lines and copies to lower when consume fails, without retrying', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a', skuId: '1', copies: 2 }),
      line({ id: 'b', skuId: '2', copies: 3, received: false }),
    ]);
    mockSkuImages.mockResolvedValue(batch(5));
    api.consume.mockRejectedValue(
      new CustomError({ message: '거절', statusCode: 400 })
    );
    setup();
    await screen.findByText('바코드 인쇄대기 목록 2줄');
    fireEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    fireEvent.click(printButton());
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '입고 없이 인쇄',
      })
    );

    await allPrinted();

    const alert = await screen.findByText(/목록에서 빼지 못했어요/);

    expect(alert.textContent).toContain('상품1 · 옵션1 (입고됨) 2장');
    expect(alert.textContent).toContain('상품2 · 옵션2 (미입고) 3장');
    expect(alert.textContent).not.toMatch(/줄을 지워|삭제해/);
    expect(api.consume).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText(RECEIVED_PRINT_AGAIN, { exact: false })
    ).toBeNull();
    expect(
      (
        screen.getByRole('checkbox', {
          name: '상품1 옵션1 선택',
        }) as HTMLInputElement
      ).checked
    ).toBe(false);
  });

  it('stops before any request when the selection is over the total limit', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a', skuId: '1', copies: 200 }),
      line({ id: 'b', skuId: '2', copies: 200 }),
      line({ id: 'c', skuId: '3', copies: 200, received: false }),
    ]);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 3줄');
    fireEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    fireEvent.click(printButton());

    expect(
      await screen.findByText(
        '한 번에 500장까지 인쇄할 수 있어요. 지금 600장이에요'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.receive).not.toHaveBeenCalled();
    expect(mockSkuImages).not.toHaveBeenCalled();
  });

  it('receives then prints only the picked copies on the returned line', async () => {
    const before = [
      line({ id: 'a-in', skuId: '1', copies: 5, received: true }),
      line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      line({ id: 'b', skuId: '2', copies: 2 }),
    ];

    api.list.mockResolvedValueOnce(before).mockResolvedValueOnce(before);
    api.list.mockResolvedValue([
      line({ id: 'a-in', skuId: '1', copies: 8 }),
      line({ id: 'b', skuId: '2', copies: 2 }),
    ]);
    api.receive.mockResolvedValue({ received: 1, lineIds: ['a-in'] });
    mockSkuImages.mockResolvedValue(batch(5));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 3줄');
    fireEvent.click(
      screen.getAllByRole('checkbox', { name: '상품1 옵션1 선택' })[1]
    );
    pick('상품2 옵션2');
    fireEvent.click(printButton());
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '입고하고 인쇄',
      })
    );

    await allPrinted();
    await waitFor(() => expect(api.consume).toHaveBeenCalled());
    expect(api.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        ids: ['a-out'],
        warehouseId: 'w1',
        expected: [{ id: 'a-out', copies: 3 }],
      })
    );
    expect(mockSkuImages).toHaveBeenCalledWith({
      size: '50x30',
      items: [
        { skuId: '1', copies: 3 },
        { skuId: '2', copies: 2 },
      ],
    });
    expect(api.consume).toHaveBeenCalledWith([
      { id: 'a-in', copies: 3 },
      { id: 'b', copies: 2 },
    ]);
    expect(
      screen.queryByText(RECEIVED_PRINT_AGAIN, { exact: false })
    ).toBeNull();
  });

  it('prints nothing when the returned ids do not cover a picked sku and asks to pick again', async () => {
    const before = [
      line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      line({ id: 'b', skuId: '2', copies: 2 }),
    ];

    api.list.mockResolvedValueOnce(before).mockResolvedValueOnce(before);
    api.list.mockResolvedValue([
      line({ id: 'a-in', skuId: '1', copies: 3 }),
      line({ id: 'b', skuId: '2', copies: 2 }),
    ]);
    api.receive.mockResolvedValue({ received: 1, lineIds: [] });
    mockSkuImages.mockResolvedValue(batch(2));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 2줄');
    fireEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    fireEvent.click(printButton());
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '입고하고 인쇄',
      })
    );

    expect(await screen.findByText(RECEIVED_COPIES_CHANGED)).toBeTruthy();
    expect(mockSkuImages).not.toHaveBeenCalled();
    expect(api.consume).not.toHaveBeenCalled();
  });

  it('shows the print-again notice together with a print error after receiving', async () => {
    const before = [
      line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
    ];

    api.list.mockResolvedValueOnce(before).mockResolvedValueOnce(before);
    api.list.mockResolvedValue([line({ id: 'a-in', skuId: '1', copies: 3 })]);
    api.receive.mockResolvedValue({ received: 1, lineIds: ['a-in'] });
    mockSkuImages.mockRejectedValue(new Error('라벨을 만들지 못했어요'));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '입고하고 인쇄',
      })
    );

    expect(
      await screen.findByText(`${RECEIVED_PRINT_AGAIN}. 라벨을 만들지 못했어요`)
    ).toBeTruthy();
    expect(api.consume).not.toHaveBeenCalled();
  });

  it('reuses the receive key after an unknown failure and drops it after a rejection', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
    ]);
    api.receive
      .mockRejectedValueOnce(
        new CustomError({ message: '네트워크', statusCode: 500 })
      )
      .mockRejectedValueOnce(
        new CustomError({ message: '거절', statusCode: 400 })
      )
      .mockResolvedValue({ received: 1, lineIds: ['a-in'] });
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');

    const receiveButton = screen.getByRole('button', {
      name: '미입고 1줄 입고하기',
    });

    fireEvent.click(receiveButton);
    fireEvent.click(receiveButton);
    fireEvent.click(await screen.findByRole('button', { name: '다시 확인' }));
    await screen.findByText('부천 창고에 입고하지 못했어요. 거절');
    fireEvent.click(receiveButton);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '미입고 1줄 입고 · 선반 0줄, 적치에 남김 1줄'
      )
    );

    const keys = api.receive.mock.calls.map(([body]) => body.idempotencyKey);

    expect(api.receive).toHaveBeenCalledTimes(3);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('blocks printing while a copies change is saving and until the list is reloaded', async () => {
    const lines = [line({ id: 'a', skuId: '1', copies: 2 })];
    const saved = deferred<LabelQueueLine>();
    const reload = deferred<LabelQueueLine[]>();

    api.list
      .mockResolvedValueOnce(lines)
      .mockReturnValueOnce(reload.promise)
      .mockResolvedValue([{ ...lines[0], copies: 7 }]);
    api.setCopies.mockReturnValue(saved.promise);
    mockSkuImages.mockResolvedValue(batch(7));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');

    const copies = screen.getByRole('textbox', { name: '상품1 옵션1 매수' });

    fireEvent.change(copies, { target: { value: '7' } });
    fireEvent.blur(copies);

    expect((printButton() as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole('combobox', { name: /정렬/ }) as HTMLSelectElement)
        .disabled
    ).toBe(true);

    await act(async () => saved.resolve({ ...lines[0], copies: 7 }));
    expect((printButton() as HTMLButtonElement).disabled).toBe(true);

    await act(async () => reload.resolve([{ ...lines[0], copies: 7 }]));
    await waitFor(() =>
      expect((printButton() as HTMLButtonElement).disabled).toBe(false)
    );
    expect(api.setCopies).toHaveBeenCalledWith('a', 7);
    expect(printButton().textContent).toBe('선택한 1줄 인쇄 · 7장');
  });

  it('keeps printing off when the list cannot be reloaded after a copies change', async () => {
    const lines = [line({ id: 'a', skuId: '1', copies: 2 })];

    api.list.mockResolvedValueOnce(lines).mockRejectedValue(new Error('boom'));
    api.setCopies.mockResolvedValue({ ...lines[0], copies: 7 });
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');

    const copies = screen.getByRole('textbox', { name: '상품1 옵션1 매수' });

    fireEvent.change(copies, { target: { value: '7' } });
    fireEvent.blur(copies);

    expect(await screen.findByText(QUEUE_LOAD_FAILED)).toBeTruthy();
    expect((printButton() as HTMLButtonElement).disabled).toBe(true);

    api.list.mockResolvedValue([{ ...lines[0], copies: 7 }]);
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() =>
      expect((printButton() as HTMLButtonElement).disabled).toBe(false)
    );
    expect(printButton().textContent).toBe('선택한 1줄 인쇄 · 7장');
  });

  it('asks to check the list first when the consume outcome is unknown', async () => {
    api.list.mockResolvedValue([line({ id: 'a', skuId: '1', copies: 2 })]);
    mockSkuImages.mockResolvedValue(batch(2));
    api.consume.mockRejectedValue(
      new CustomError({ message: '네트워크', statusCode: 500 })
    );
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());

    await allPrinted();

    const alert = await screen.findByText(/뺐는지 확인하지 못했어요/);

    expect(alert.textContent).toContain(
      '목록을 다시 불러와 먼저 확인하고, 아직 줄지 않은 줄만'
    );
    expect(alert.textContent).toContain('상품1 · 옵션1 (입고됨) 2장');
    expect(api.consume).toHaveBeenCalledTimes(1);
  });

  it('does not consume when the print window did not open', async () => {
    api.list.mockResolvedValue([line({ id: 'a', skuId: '1' })]);
    mockSkuImages.mockResolvedValue(batch(2));
    print.mockRejectedValue(
      new Error('인쇄 창이 열리지 않았어요. 다시 인쇄해 주세요.')
    );
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());

    expect(
      await screen.findByText('인쇄 창이 열리지 않았어요. 다시 인쇄해 주세요.')
    ).toBeTruthy();
    expect(api.consume).not.toHaveBeenCalled();
  });

  it('keeps receiving off while a copies change is saving or the list failed to reload', async () => {
    const lines = [
      line({ id: 'a-out', skuId: '1', copies: 2, received: false }),
    ];
    const saved = deferred<LabelQueueLine>();

    api.list.mockResolvedValueOnce(lines).mockRejectedValue(new Error('boom'));
    api.setCopies.mockReturnValue(saved.promise);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');

    const receiveButton = () =>
      screen.getByRole('button', {
        name: '미입고 1줄 입고하기',
      }) as HTMLButtonElement;

    expect(receiveButton().disabled).toBe(false);

    const copies = screen.getByRole('textbox', { name: '상품1 옵션1 매수' });

    fireEvent.change(copies, { target: { value: '7' } });
    fireEvent.blur(copies);
    expect(receiveButton().disabled).toBe(true);

    await act(async () => saved.resolve({ ...lines[0], copies: 7 }));
    expect(await screen.findByText(QUEUE_LOAD_FAILED)).toBeTruthy();
    expect(receiveButton().disabled).toBe(true);
    fireEvent.click(receiveButton());
    expect(api.receive).not.toHaveBeenCalled();
  });

  it('keeps receiving off when the warehouse from the query is not in the list', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a-out', skuId: '1', copies: 2, received: false }),
    ]);
    setup('w-gone');
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');

    expect(
      (
        screen.getByRole('button', {
          name: '미입고 1줄 입고하기',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);

    fireEvent.click(printButton());

    expect(
      (
        within(screen.getByRole('dialog')).getByRole('button', {
          name: '입고하고 인쇄',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it('closes the unreceived question with Escape', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a-out', skuId: '1', copies: 2, received: false }),
    ]);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mockSkuImages).not.toHaveBeenCalled();
  });

  it('reloads the list once after one copies change and once after applying to all', async () => {
    api.list.mockResolvedValue([
      line({ id: 'a', skuId: '1', copies: 2 }),
      line({ id: 'b', skuId: '2', copies: 3 }),
      line({ id: 'c', skuId: '3', copies: 4 }),
    ]);
    api.setCopies.mockImplementation(async (id, copies) =>
      line({ id, skuId: id, copies })
    );
    setup();
    await screen.findByText('바코드 인쇄대기 목록 3줄');
    expect(api.list).toHaveBeenCalledTimes(1);

    const copies = screen.getByRole('textbox', { name: '상품1 옵션1 매수' });

    fireEvent.change(copies, { target: { value: '9' } });
    fireEvent.blur(copies);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));

    fireEvent.change(screen.getByRole('textbox', { name: '전체 매수' }), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByRole('button', { name: '장씩 전체적용' }));

    await screen.findByText('모든 줄을 5장으로 맞췄어요');
    expect(api.setCopies).toHaveBeenCalledTimes(4);
    expect(api.list).toHaveBeenCalledTimes(3);
  });

  it('starts the receive warehouse from the query and saves the label size', async () => {
    api.list.mockResolvedValue([]);
    setup('w1');
    await screen.findByText('인쇄대기 줄이 없어요');

    expect(
      (screen.getByRole('combobox', { name: '입고 창고' }) as HTMLSelectElement)
        .value
    ).toBe('w1');
    fireEvent.change(screen.getByRole('combobox', { name: /라벨 크기/ }), {
      target: { value: '30x10' },
    });
    expect(window.localStorage.getItem('inventory.skuLabelSize')).toBe('30x10');
  });

  it('reloads the list when the window comes back, unless a copies edit is unsaved', async () => {
    api.list
      .mockResolvedValueOnce([line({ id: 'a', skuId: '1', copies: 2 })])
      .mockResolvedValue([line({ id: 'a', skuId: '1', copies: 5 })]);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');

    const copies = () =>
      screen.getByRole<HTMLInputElement>('textbox', {
        name: '상품1 옵션1 매수',
      });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(copies().value).toBe('5'));
    expect(api.list).toHaveBeenCalledTimes(2);

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));

    fireEvent.change(copies(), { target: { value: '9' } });
    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

    expect(api.list).toHaveBeenCalledTimes(3);
    expect(copies().value).toBe('9');
  });

  it('does not reload on focus while printing', async () => {
    const printing = deferred<void>();

    api.list.mockResolvedValue([line({ id: 'a', skuId: '1', copies: 2 })]);
    mockSkuImages.mockResolvedValue(batch(2));
    print.mockReturnValue(printing.promise);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());
    await waitFor(() => expect(print).toHaveBeenCalled());

    const calls = api.list.mock.calls.length;

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(api.list).toHaveBeenCalledTimes(calls);

    await act(async () => printing.resolve());
  });

  it('stops printing when the copies changed elsewhere and shows the new copies', async () => {
    api.list
      .mockResolvedValueOnce([line({ id: 'a', skuId: '1', copies: 2 })])
      .mockResolvedValue([line({ id: 'a', skuId: '1', copies: 5 })]);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());

    expect(await screen.findByText(QUEUE_CHANGED)).toBeTruthy();
    expect(mockSkuImages).not.toHaveBeenCalled();
    expect(
      screen.getByRole<HTMLInputElement>('textbox', {
        name: '상품1 옵션1 매수',
      }).value
    ).toBe('5');
  });

  it.each([
    [
      '입고 없이 인쇄',
      [line({ id: 'a-out', skuId: '1', copies: 3, received: true })],
    ],
  ])('stops %s when the picked line changed elsewhere', async (name, now) => {
    api.list
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockResolvedValue(now);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name })
    );

    expect(await screen.findByText(QUEUE_CHANGED)).toBeTruthy();
    expect(api.receive).not.toHaveBeenCalled();
    expect(mockSkuImages).not.toHaveBeenCalled();
  });

  it('shows the change when the server says the copies seen are no longer there', async () => {
    api.list
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockResolvedValue([
        line({ id: 'a-out', skuId: '1', copies: 4, received: false }),
      ]);
    api.receive.mockRejectedValue(changed());
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: '입고하고 인쇄',
      })
    );

    expect(await screen.findByText(QUEUE_CHANGED)).toBeTruthy();
    expect(api.receive).toHaveBeenCalledWith(
      expect.objectContaining({ expected: [{ id: 'a-out', copies: 3 }] })
    );
    expect(mockSkuImages).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(printButton().textContent).toBe('선택한 1줄 인쇄 · 4장')
    );
  });

  it('stops receiving when the picked line is gone', async () => {
    api.list
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockResolvedValue([]);
    api.receive.mockRejectedValue(changed());
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(
      screen.getByRole('button', { name: '미입고 1줄 입고하기' })
    );

    expect(await screen.findByText(QUEUE_CHANGED)).toBeTruthy();
    expect(api.receive).toHaveBeenCalledWith(
      expect.objectContaining({ expected: [{ id: 'a-out', copies: 3 }] })
    );
    expect(await screen.findByText('인쇄대기 줄이 없어요')).toBeTruthy();
  });

  it('keeps the lines held when the question opened, even if coming back reloads newer copies', async () => {
    api.list
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockResolvedValue([
        line({ id: 'a-out', skuId: '1', copies: 6, received: false }),
      ]);
    api.receive.mockRejectedValue(changed());
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());

    const dialog = screen.getByRole('dialog');

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^선택한 1줄 인쇄/, hidden: true })
          .textContent
      ).toBe('선택한 1줄 인쇄 · 6장')
    );
    expect(within(dialog).getByText('3장')).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole('button', { name: '입고하고 인쇄' })
    );

    expect(await screen.findByText(QUEUE_CHANGED)).toBeTruthy();
    expect(api.receive).not.toHaveBeenCalled();
  });

  it('locks copies editing while coming back reloads the list', async () => {
    const reload = deferred<LabelQueueLine[]>();

    api.list
      .mockResolvedValueOnce([line({ id: 'a', skuId: '1', copies: 2 })])
      .mockReturnValueOnce(reload.promise);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');

    const copies = screen.getByRole<HTMLInputElement>('textbox', {
      name: '상품1 옵션1 매수',
    });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(copies.disabled).toBe(true));
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '장씩 전체적용' })
        .disabled
    ).toBe(true);

    await act(async () =>
      reload.resolve([line({ id: 'a', skuId: '1', copies: 4 })])
    );
    await waitFor(() => expect(copies.disabled).toBe(false));
    expect(copies.value).toBe('4');
  });

  it('keeps copies editing locked until the list reloads after the server says the copies changed', async () => {
    const reload = deferred<LabelQueueLine[]>();

    api.list
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockResolvedValueOnce([
        line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      ])
      .mockReturnValueOnce(reload.promise);
    api.receive.mockRejectedValue(changed());
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(
      screen.getByRole('button', { name: '미입고 1줄 입고하기' })
    );

    const copies = screen.getByRole<HTMLInputElement>('textbox', {
      name: '상품1 옵션1 매수',
    });

    await waitFor(() => expect(api.receive).toHaveBeenCalled());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(copies.disabled).toBe(true);

    await act(async () =>
      reload.resolve([
        line({ id: 'a-out', skuId: '1', copies: 4, received: false }),
      ])
    );

    expect(await screen.findByText(QUEUE_CHANGED)).toBeTruthy();
    await waitFor(() => expect(copies.disabled).toBe(false));
    expect(copies.value).toBe('4');
  });
});

describe('들어갈 선반', () => {
  const USUAL = {
    usualShelfId: 'id-Z-02-09',
    usualShelfCode: 'Z-02-09',
    canRememberUsual: false,
  };
  const known = line({ id: 'k', skuId: '1', received: false, ...USUAL });
  const fresh = line({ id: 'n', skuId: '2', received: false, copies: 3 });
  const shelfOf = (n: number) =>
    screen.getByRole<HTMLInputElement>('combobox', {
      name: `상품${n} 옵션${n} 선반`,
    });
  const typeShelf = async (n: number, text: string) => {
    await userEvent.clear(shelfOf(n));

    if (text) await userEvent.type(shelfOf(n), text);
  };
  const receiveAll = () =>
    userEvent.click(
      screen.getByRole('button', { name: /^미입고 \d+줄 입고하기/ })
    );
  const bodies = () =>
    api.receive.mock.calls.map(([{ idempotencyKey: _, ...body }]) => body);
  const openTwo = async (lines = [known, fresh]) => {
    api.list.mockResolvedValue(lines);
    api.receive.mockResolvedValue({ received: 2, lineIds: ['k-in', 'n-in'] });
    setup();
    await screen.findByText(`바코드 인쇄대기 목록 ${lines.length}줄`);
    fireEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
  };
  const lost = () => new CustomError({ message: '끊김', statusCode: 500 });

  it('미입고 줄은 정해진 선반을 미리 채우고, 입고된 줄은 들어간 곳을 보인다', async () => {
    await openTwo([
      known,
      line({
        id: 'c',
        skuId: '3',
        landed: { code: 'A-01-02', pending: false },
      }),
      line({ id: 'd', skuId: '4', landed: { code: null, pending: true } }),
    ]);

    expect(
      screen.getByRole('columnheader', { name: '들어갈 선반' })
    ).toBeTruthy();
    expect(shelfOf(1).value).toBe('Z-02-09');
    expect(screen.getByText('A-01-02')).toBeTruthy();
    expect(screen.getByText('입고존 · 적치 대기')).toBeTruthy();
    expect(api.list).toHaveBeenCalledWith('created', 'w1');
  });

  it('선반이 있는 줄만 선반을 보내고 몇 줄이 적치에 남았는지 알린다', async () => {
    await openTwo();
    await receiveAll();

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '미입고 2줄 입고 · 선반 1줄, 적치에 남김 1줄'
      )
    );
    expect(bodies()).toEqual([
      {
        ids: ['k', 'n'],
        warehouseId: 'w1',
        expected: [
          { id: 'k', copies: 2 },
          { id: 'n', copies: 3 },
        ],
        shelves: [{ id: 'k', locationId: 'id-Z-02-09' }],
      },
    ]);
  });

  it('선반을 고른 줄이 없으면 shelves 를 싣지 않는다', async () => {
    await openTwo([fresh]);
    await receiveAll();

    await waitFor(() => expect(api.receive).toHaveBeenCalled());
    expect(bodies()[0]).not.toHaveProperty('shelves');
  });

  it('적은 선반은 입고할 때 찾아 기억하라고 보낸다', async () => {
    await openTwo([fresh]);
    await typeShelf(2, 'a0102');
    await receiveAll();

    await waitFor(() => expect(api.receive).toHaveBeenCalled());
    expect(bodies()[0].shelves).toEqual([
      { id: 'n', locationId: 'id-A-01-02', rememberAsUsual: true },
    ]);
  });

  it('선반을 이어 찍으면 다음 미입고 줄의 선반 칸으로 간다', async () => {
    await openTwo();
    await typeShelf(1, 'Z-02-10{Enter}');

    await waitFor(() => expect(document.activeElement).toBe(shelfOf(2)));
  });

  it.each(['입고하기', '입고하고 인쇄'])(
    '%s: 정해진 선반이 있는 줄을 비우면 보내지 않고 그 칸으로 간다',
    async (name) => {
      await openTwo();
      await typeShelf(1, '');

      if (name === '입고하기') {
        await receiveAll();
      } else {
        await userEvent.click(printButton());
        await userEvent.click(screen.getByRole('button', { name }));
      }

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          '옵션1을 넣을 선반을 골라 주세요'
        )
      );
      expect(shelfOf(1).getAttribute('aria-invalid')).toBe('true');
      await waitFor(() => expect(document.activeElement).toBe(shelfOf(1)));
      expect(api.receive).not.toHaveBeenCalled();
    }
  );

  const stopped = async (n: number) => {
    await waitFor(() => expect(document.activeElement).toBe(shelfOf(n)));
    expect(shelfOf(n).getAttribute('aria-invalid')).toBe('true');
    expect(api.receive).not.toHaveBeenCalled();
  };

  it.each([
    [false, '없는 위치예요 Q-01-01 · 관리자에게 요청해 주세요'],
    [true, '없는 위치예요 Q-01-01 · 위치 칸에서 고르거나 새로 만들어 주세요'],
  ])(
    '없는 선반이면 보내지 않고 그 칸으로 간다 (만들 권한 %s)',
    async (can, said) => {
      if (can) mockHeld.push('inventory.master.write');

      await openTwo([fresh]);
      await typeShelf(2, 'q0101');
      await receiveAll();

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said));
      await stopped(2);
    }
  );

  it('틀린 칸의 표시는 맞는 선반을 고를 때까지 남는다', async () => {
    await openTwo([fresh]);
    await typeShelf(2, 'q0101');
    await receiveAll();
    await stopped(2);

    await typeShelf(2, 'A-01');
    expect(shelfOf(2).getAttribute('aria-invalid')).toBe('true');
    await typeShelf(2, 'A-01-02{Enter}');
    await waitFor(() =>
      expect(shelfOf(2).getAttribute('aria-invalid')).toBeNull()
    );
  });

  it('선반을 찾지 못하는 상태면 없는 위치라고 하지 않고 그 칸으로 간다', async () => {
    await openTwo([fresh]);
    jest.mocked(locationsClient.list).mockRejectedValue(new Error('끊김'));
    await typeShelf(2, 'a0102');
    await receiveAll();

    await stopped(2);
    expect(screen.getAllByRole('alert').map((e) => e.textContent)).toContain(
      '끊김'
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(shelfOf(2).value).toBe('a0102');
  });

  it.each([
    [{ usualShelfId: undefined, usualShelfCode: undefined }],
    [{ usualShelfId: 'x', usualShelfCode: null }],
  ])('정해진 선반을 읽지 못한 줄이면 막고 화면에 남긴다 %j', async (over) => {
    await openTwo([line({ id: 'n', skuId: '2', received: false, ...over })]);
    await receiveAll();

    await stopped(2);
    expect(screen.getByRole('alert').textContent).toBe(
      '정해진 선반을 읽지 못해 입고하지 않았어요. 관리자에게 문의해 주세요'
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('입고 없이 인쇄는 비운 선반을 보지 않는다', async () => {
    mockSkuImages.mockResolvedValue(batch(5));
    await openTwo();
    await typeShelf(1, '');
    await userEvent.click(printButton());
    await userEvent.click(
      screen.getByRole('button', { name: '입고 없이 인쇄' })
    );

    await allPrinted();
    await waitFor(() => expect(api.consume).toHaveBeenCalled());
    expect(api.receive).not.toHaveBeenCalled();
  });

  it('창고를 바꾸면 적던 선반을 비우고 그 창고의 정해진 선반을 읽는다', async () => {
    await openTwo();
    await typeShelf(2, 'a01');
    api.list.mockImplementation(async (_sort, at) =>
      at === 'w2'
        ? [
            { ...known, usualShelfId: 'id-A-01-02', usualShelfCode: 'A-01-02' },
            fresh,
          ]
        : [known, fresh]
    );
    fireEvent.change(screen.getByRole('combobox', { name: '입고 창고' }), {
      target: { value: 'w2' },
    });

    await waitFor(() => expect(shelfOf(1).value).toBe('A-01-02'));
    expect(shelfOf(2).value).toBe('');
    await receiveAll();
    await waitFor(() => expect(api.receive).toHaveBeenCalled());
    expect(bodies()[0]).toMatchObject({
      warehouseId: 'w2',
      shelves: [{ id: 'k', locationId: 'id-A-01-02' }],
    });
  });

  it('결과를 모르면 입력을 잠그고, 다시 확인을 눌러야 처음 본문과 키로 다시 보낸다', async () => {
    await openTwo();
    await typeShelf(2, 'A-01-02{Enter}');
    api.receive.mockRejectedValueOnce(lost());
    await receiveAll();

    expect(
      await screen.findByText(
        '부천 창고에 상품1 옵션1 2장 외 1건을 입고했는지 아직 확인하지 못했어요'
      )
    ).toBeTruthy();
    expect(shelfOf(2).disabled).toBe(true);
    expect(shelfOf(2).value).toBe('A-01-02');
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: '입고 창고' })
        .disabled
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /^선택한/ })
        .disabled
    ).toBe(true);

    api.receive.mockRejectedValueOnce(
      new CustomError({ message: '권한 없음', statusCode: 403 })
    );
    await userEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await screen.findByText(
      '부천 창고 입고를 아직 확인하지 못했어요. 잠시 뒤 다시 확인을 눌러 주세요'
    );
    await userEvent.click(screen.getByRole('button', { name: '다시 확인' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const [first, second, third] = api.receive.mock.calls.map(([body]) => body);
    expect(first.shelves).toHaveLength(2);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
  });

  it('서버가 선반을 거절하면 이유를 남기고 적은 선반을 둔다', async () => {
    const said = '이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요';
    await openTwo([fresh]);
    await typeShelf(2, 'A-01-02{Enter}');
    api.receive.mockRejectedValueOnce(
      new CustomError({ message: said, statusCode: 400 })
    );
    await receiveAll();

    expect(await screen.findByText(said)).toBeTruthy();
    expect(shelfOf(2).value).toBe('A-01-02');
    expect(shelfOf(2).disabled).toBe(false);
  });

  const CHANGED =
    '확인하는 사이 내용이 바뀌어 입고하지 않았어요. 다시 눌러 주세요';
  const receiveAndPrint = async () => {
    await userEvent.click(printButton());
    await userEvent.click(
      screen.getByRole('button', { name: '입고하고 인쇄' })
    );
  };

  it.each([
    ['입고하기', receiveAll],
    ['입고하고 인쇄', receiveAndPrint],
  ])(
    '%s: 서버의 정해진 선반이 그 사이 바뀌었으면 보내지 않고, 다시 누르면 새 선반으로 보낸다',
    async (_name, go) => {
      const other = line({ id: 'o', skuId: '3', received: false });
      mockSkuImages.mockImplementation(async (body) => drawItems(body));
      await openTwo([fresh, other]);
      await typeShelf(3, 'A-01-02{Enter}');
      api.list.mockResolvedValue([{ ...fresh, ...USUAL }, other]);
      await go();

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
      expect(api.receive).not.toHaveBeenCalled();
      expect(mockSkuImages).not.toHaveBeenCalled();
      await waitFor(() => expect(shelfOf(2).value).toBe('Z-02-09'));
      expect(shelfOf(3).value).toBe('A-01-02');
      expect(printButton().textContent).toBe('선택한 2줄 인쇄 · 5장');

      await go();
      await waitFor(() => expect(api.receive).toHaveBeenCalledTimes(1));
      expect(bodies()[0].shelves).toEqual([
        { id: 'n', locationId: 'id-Z-02-09' },
        { id: 'o', locationId: 'id-A-01-02', rememberAsUsual: true },
      ]);
    }
  );

  it('확인 창이 떠 있는 동안 목록이 갱신돼 정해진 선반이 바뀌면 보내지 않는다', async () => {
    await openTwo([fresh]);
    await userEvent.click(printButton());
    api.list.mockResolvedValue([{ ...fresh, ...USUAL }]);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    const go = () => screen.getByRole('button', { name: '입고하고 인쇄' });
    await waitFor(() => expect(go().hasAttribute('disabled')).toBe(false));
    await userEvent.click(go());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
    expect(api.receive).not.toHaveBeenCalled();
    expect(shelfOf(2).value).toBe('Z-02-09');
  });

  it('다시 눌렀을 때 목록을 읽지 못하거나 다른 칸이 틀려도 앞서 틀린 칸의 표시는 남는다', async () => {
    const other = line({ id: 'o', skuId: '3', received: false });
    const red = (n: number) => shelfOf(n).getAttribute('aria-invalid');
    await openTwo([fresh, other]);
    await typeShelf(2, 'q0101');
    await receiveAll();
    await stopped(2);

    api.list.mockRejectedValueOnce(new Error('끊김'));
    await receiveAll();
    await screen.findByText(QUEUE_LOAD_FAILED);
    expect(red(2)).toBe('true');

    await typeShelf(3, 'a0102');
    jest
      .mocked(locationsClient.list)
      .mockImplementation(async (_warehouseId, filters) => {
        if (filters?.search === 'A0102' || filters?.search === 'A-01-02') {
          throw new Error('끊김');
        }

        return shelves('none');
      });
    await receiveAll();
    await waitFor(() => expect(document.activeElement).toBe(shelfOf(3)));
    expect([red(2), red(3)]).toEqual(['true', 'true']);
  });

  it('보내기 직전에 목록을 읽지 못하면 보내지 않고, 다시 누르면 보낸다', async () => {
    await openTwo([fresh]);
    api.list.mockRejectedValueOnce(new Error('끊김'));
    await receiveAll();

    expect(await screen.findByText(QUEUE_LOAD_FAILED)).toBeTruthy();
    expect(api.receive).not.toHaveBeenCalled();

    await receiveAll();
    await waitFor(() => expect(api.receive).toHaveBeenCalledTimes(1));
  });

  it('선반을 확인하는 사이 매수가 바뀌었으면 보내지 않는다', async () => {
    await openTwo([fresh]);
    api.list.mockResolvedValue([{ ...fresh, copies: 9 }]);
    await receiveAll();

    expect(await screen.findByText(QUEUE_CHANGED)).toBeTruthy();
    expect(api.receive).not.toHaveBeenCalled();
  });

  it('먼저 나가 있던 목록 응답을 새로 읽은 것으로 치지 않는다', async () => {
    await openTwo([fresh]);
    const search = deferred<ReturnType<typeof shelves>>();
    const early = deferred<LabelQueueLine[]>();
    await typeShelf(2, 'a0102');
    jest.mocked(locationsClient.list).mockReturnValue(search.promise);
    await receiveAll();
    api.list
      .mockReturnValueOnce(early.promise)
      .mockResolvedValue([{ ...fresh, ...USUAL }]);
    act(
      () => void queryClient.invalidateQueries({ queryKey: ['label-queue'] })
    );
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await act(async () => search.resolve(shelves('A-01-02')));
    await act(async () => early.resolve([fresh]));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
    expect(api.receive).not.toHaveBeenCalled();
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
  });

  it('선반을 새로 만들면 인쇄대기 목록도 다시 읽는다', async () => {
    const { result } = renderHook(() => useCreateShelf(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    await openTwo([fresh]);
    const before = api.list.mock.calls.length;
    jest
      .mocked(locationsClient.createShelf)
      .mockResolvedValue({ id: 'new', code: 'Z-02-11' });
    await act(async () => {
      await result.current.mutateAsync({ warehouseId: 'w1', code: 'Z-02-11' });
    });

    await waitFor(() =>
      expect(api.list.mock.calls.length).toBeGreaterThan(before)
    );
  });

  describe('결과를 모르는 입고', () => {
    const UNSURE = /입고했는지 아직 확인하지 못했어요/;
    const recheckButton = () =>
      screen.findByRole('button', { name: '다시 확인' });
    /** 입고됨 5장에 미입고 3장을 더해 8장이 되는 상품. */
    const merged = async () => {
      mockSkuImages.mockImplementation(async (body) => drawItems(body));
      await openTwo([line({ id: 'in', skuId: '2', copies: 5 }), fresh]);
      fireEvent.click(
        screen.getAllByRole('checkbox', { name: '상품2 옵션2 선택' })[0]
      );
      api.receive.mockRejectedValueOnce(lost());
      await receiveAndPrint();
      await screen.findByText(UNSURE);
      api.list.mockResolvedValue([line({ id: 'in', skuId: '2', copies: 8 })]);
      api.receive.mockResolvedValue({ received: 1, lineIds: ['in'] });
    };

    it('입고하고 인쇄였으면 확인된 뒤 고른 매수만 한 번 인쇄한다', async () => {
      await merged();
      expect(print).not.toHaveBeenCalled();
      await userEvent.click(await recheckButton());

      await allPrinted();
      await waitFor(() =>
        expect(api.consume).toHaveBeenCalledWith([{ id: 'in', copies: 3 }])
      );
      expect(print).toHaveBeenCalledTimes(1);
      expect(mockSkuImages.mock.calls.map(([body]) => body.items)).toEqual([
        [{ skuId: '2', copies: 3 }],
      ]);
      const [first, second] = api.receive.mock.calls;
      expect(second).toEqual(first);
    });

    it('그 사이 매수가 줄었으면 인쇄하지 않고 다시 고르게 한다', async () => {
      await merged();
      api.list.mockResolvedValue([line({ id: 'in', skuId: '2', copies: 2 })]);
      await userEvent.click(await recheckButton());

      expect(await screen.findByText(RECEIVED_COPIES_CHANGED)).toBeTruthy();
      expect(toast.success).toHaveBeenCalled();
      expect(mockSkuImages).not.toHaveBeenCalled();
      expect(api.consume).not.toHaveBeenCalled();
      expect(printButton().textContent).toBe('선택한 0줄 인쇄 · 0장');
    });

    it('그 창고가 목록에서 사라져도 보낸 창고의 이름으로 알린다', async () => {
      await merged();
      cleanup();
      mockWarehouses = [{ id: 'w2', name: '둘째 창고' }];
      setup('w2');

      expect((await screen.findByText(UNSURE)).textContent).toContain(
        '부천 창고에 상품2 옵션2 3장을'
      );
      await userEvent.click(await recheckButton());
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          '부천 창고에 미입고 1줄 입고 · 선반 0줄, 적치에 남김 1줄'
        )
      );
    });

    it('화면을 떠났다 돌아오면 남아 있고, 확인돼도 인쇄하거나 줄을 고르지 않는다', async () => {
      await merged();
      cleanup();
      setup('w2');

      expect((await screen.findByText(UNSURE)).textContent).toContain(
        '부천 창고에 상품2 옵션2 3장을'
      );
      expect(printButton().hasAttribute('disabled')).toBe(true);
      await userEvent.click(await recheckButton());

      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      const [first, second] = api.receive.mock.calls;
      expect(second).toEqual(first);
      expect(second[0].warehouseId).toBe('w1');
      await waitFor(() => expect(screen.queryByText(UNSURE)).toBeNull());
      expect(print).not.toHaveBeenCalled();
      expect(mockSkuImages).not.toHaveBeenCalled();
      expect(printButton().textContent).toBe('선택한 0줄 인쇄 · 0장');
    });

    it('보내는 중에 떠나면 돌아온 화면은 잠겨 있고, 늦게 성공해도 인쇄하지 않는다', async () => {
      const sending =
        deferred<Awaited<ReturnType<typeof labelQueueClient.receive>>>();
      mockSkuImages.mockImplementation(async (body) => drawItems(body));
      await openTwo([fresh]);
      api.receive.mockReturnValue(sending.promise);
      await receiveAndPrint();
      await waitFor(() => expect(api.receive).toHaveBeenCalledTimes(1));
      cleanup();
      setup();
      await screen.findByText('바코드 인쇄대기 목록 1줄');

      expect(screen.getByText(/입고를 보내고 있어요/)).toBeTruthy();
      expect(shelfOf(2).disabled).toBe(true);
      await act(async () => sending.resolve({ received: 1, lineIds: ['n'] }));

      await waitFor(() => expect(shelfOf(2).disabled).toBe(false));
      expect(mockSkuImages).not.toHaveBeenCalled();
      expect(print).not.toHaveBeenCalled();
    });

    it('다른 사용자에게는 보이지도 막지도 않고, 본인이 돌아오면 남아 있다', async () => {
      await merged();
      cleanup();
      mockMe = { id: 'other' };
      setup();
      await screen.findByText('바코드 인쇄대기 목록 1줄');
      expect(screen.queryByText(UNSURE)).toBeNull();
      expect(
        screen.getByRole<HTMLSelectElement>('combobox', { name: '입고 창고' })
          .disabled
      ).toBe(false);
      cleanup();

      mockMe = { id: 'me' };
      setup();
      expect(await screen.findByText(UNSURE)).toBeTruthy();
    });

    it('다른 탭에서 계정이 바뀌었으면 앞 사람의 입고를 다시 보내지 않고 지금 계정으로 바꾼다', async () => {
      await merged();
      mockGetMe.mockResolvedValue({ id: 'other' });
      await userEvent.click(await recheckButton());

      expect(await screen.findByText(/로그인한 계정이 바뀌어/)).toBeTruthy();
      expect(api.receive).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryData(['auth', 'me'])).toEqual({ id: 'other' });
    });

    it('다시 확인할 때 계정을 읽지 못하면 보내지 않고, 읽히면 같은 요청으로 확인한다', async () => {
      await merged();
      mockGetMe.mockRejectedValueOnce(new Error('끊김'));
      await userEvent.click(await recheckButton());

      expect(
        await screen.findByText(/내 계정을 확인하지 못해 보내지 않았어요/)
      ).toBeTruthy();
      expect(api.receive).toHaveBeenCalledTimes(1);

      await userEvent.click(await recheckButton());
      await waitFor(() => expect(api.receive).toHaveBeenCalledTimes(2));
      const [first, second] = api.receive.mock.calls;
      expect(second).toEqual(first);
    });

    it('누구인지 모르면 입고를 보내지 않는다', async () => {
      mockMe = undefined;
      await openTwo([fresh]);
      await receiveAll();

      expect(
        await screen.findByText(
          '내 계정을 확인하지 못했어요. 새로고침한 뒤 다시 눌러 주세요'
        )
      ).toBeTruthy();
      expect(api.receive).not.toHaveBeenCalled();
    });

    it('권한이 사라지면 다시 확인할 수 없고, 권한이 돌아오면 같은 요청으로 확인한다', async () => {
      await merged();
      cleanup();
      mockHeld = ['inventory.stock.read'];
      setup();

      expect(await screen.findByText(UNSURE)).toBeTruthy();
      expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
      cleanup();

      mockHeld = ['inventory.stock.read', 'inventory.stock.operate'];
      setup();
      await userEvent.click(await recheckButton());
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      const [first, second] = api.receive.mock.calls;
      expect(second).toEqual(first);
    });

    it('다시 확인한 답이 목록이 바뀌었다는 거절이면 남은 요청을 풀고 새 키로 보내게 한다', async () => {
      await openTwo([fresh]);
      api.receive
        .mockRejectedValueOnce(lost())
        .mockRejectedValueOnce(changed());
      await receiveAll();
      await userEvent.click(await recheckButton());

      expect(
        await screen.findByText(
          `부천 창고에 입고하지 못했어요. ${QUEUE_CHANGED}`
        )
      ).toBeTruthy();
      expect(screen.queryByText(UNSURE)).toBeNull();
      await receiveAll();
      await waitFor(() => expect(api.receive).toHaveBeenCalledTimes(3));
      const keys = api.receive.mock.calls.map(([b]) => b.idempotencyKey);
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
    });
  });

  it('입고 권한이 없으면 선반 칸이 없다', async () => {
    mockHeld = ['inventory.stock.read'];
    await openTwo();

    expect(screen.queryByRole('combobox', { name: /선반$/ })).toBeNull();
  });
});

describe('인쇄 창이 닫힌 뒤', () => {
  const ask = () =>
    screen.findByRole('dialog', { name: '바코드가 다 나왔나요?' });
  const isPicked = (name: string) =>
    screen.getByRole<HTMLInputElement>('checkbox', { name: `${name} 선택` })
      .checked;
  const openAndPrint = async () => {
    api.list.mockResolvedValue([line({ id: 'a', skuId: '1', copies: 2 })]);
    mockSkuImages.mockResolvedValue(batch(2));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());
    await ask();
  };

  it('다 나왔는지 답하기 전에는 빼지 않는다', async () => {
    await openAndPrint();

    expect(print).toHaveBeenCalledTimes(1);
    expect(api.consume).not.toHaveBeenCalled();
    await allPrinted();
    await waitFor(() =>
      expect(api.consume).toHaveBeenCalledWith([{ id: 'a', copies: 2 }])
    );
  });

  it.each([
    [
      '아니요를 누르면',
      () =>
        userEvent.click(
          screen.getByRole('button', { name: '아니요, 그대로 두기' })
        ),
    ],
    ['Esc 로 닫으면', () => userEvent.keyboard('{Escape}')],
    ['그대로 Enter 를 치면', () => userEvent.keyboard('{Enter}')],
  ])('%s 빼지 않고 고른 줄로 다시 인쇄할 수 있다', async (_name, answer) => {
    await openAndPrint();
    await answer();

    expect(await screen.findByText(PRINT_KEPT)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.consume).not.toHaveBeenCalled();
    expect(isPicked('상품1 옵션1')).toBe(true);

    fireEvent.click(printButton());
    await ask();
    expect(print).toHaveBeenCalledTimes(2);
  });

  it('입고하고 인쇄한 것도 아니요면 두고, 입고된 줄이 골라져 있다', async () => {
    const before = [
      line({ id: 'out', skuId: '1', copies: 3, received: false }),
    ];
    api.list
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(before)
      .mockResolvedValue([line({ id: 'in', skuId: '1', copies: 3 })]);
    api.receive.mockResolvedValue({ received: 1, lineIds: ['in'] });
    mockSkuImages.mockResolvedValue(batch(3));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());
    fireEvent.click(screen.getByRole('button', { name: '입고하고 인쇄' }));
    await ask();
    fireEvent.click(
      screen.getByRole('button', { name: '아니요, 그대로 두기' })
    );

    expect(await screen.findByText(PRINT_KEPT)).toBeTruthy();
    expect(api.consume).not.toHaveBeenCalled();
    expect(isPicked('상품1 옵션1')).toBe(true);
    expect(
      screen.queryByText(RECEIVED_PRINT_AGAIN, { exact: false })
    ).toBeNull();
  });

  it('입고하고 인쇄한 것이 아니요인데 합쳐져 매수가 늘어난 줄은 고르지 않고 알린다', async () => {
    const before = [
      line({ id: 'out', skuId: '1', copies: 3, received: false }),
      line({ id: 'b', skuId: '2', copies: 2 }),
    ];
    api.list
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(before)
      .mockResolvedValue([
        line({ id: 'in', skuId: '1', copies: 8 }),
        line({ id: 'b', skuId: '2', copies: 2 }),
      ]);
    api.receive.mockResolvedValue({ received: 1, lineIds: ['in'] });
    mockSkuImages.mockResolvedValue(batch(5));
    setup();
    await screen.findByText('바코드 인쇄대기 목록 2줄');
    fireEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    fireEvent.click(printButton());
    fireEvent.click(screen.getByRole('button', { name: '입고하고 인쇄' }));
    await ask();
    fireEvent.click(
      screen.getByRole('button', { name: '아니요, 그대로 두기' })
    );

    expect(await screen.findByText(PRINT_KEPT_CHANGED)).toBeTruthy();
    expect(api.consume).not.toHaveBeenCalled();
    expect(isPicked('상품1 옵션1')).toBe(false);
    expect(isPicked('상품2 옵션2')).toBe(true);
  });
});

describe('한 줄이 200장을 넘으면', () => {
  const parts = (id: 'id' | 'skuId', value: string, ...copies: number[]) =>
    copies.map((n) => ({ [id]: value, copies: n }));
  const sum = (items: readonly { copies: number }[]) =>
    items.reduce((total, item) => total + item.copies, 0);
  /** 번마다 그려 달라고 한 장수, 인쇄 창에 넘긴 장수, 목록에서 뺀 장수. */
  const sheetsOf = () => ({
    drawn: mockSkuImages.mock.calls.map(([body]) => sum(body.items)),
    printed: print.mock.calls.map(([images]) => sum(images)),
    consumed: api.consume.mock.calls.map(([items]) => sum(items)),
  });
  const draws = () =>
    mockSkuImages.mockImplementation(async (body) => drawItems(body));
  const openOne = async (copies: number) => {
    api.list.mockResolvedValue([line({ id: 'a', skuId: '1', copies })]);
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
  };

  it('나눠 모두 인쇄하고 같은 줄에서 나눠 뺀다', async () => {
    draws();
    await openOne(220);

    const copies = screen.getByRole<HTMLInputElement>('textbox', {
      name: '상품1 옵션1 매수',
    });
    expect(copies.value).toBe('220');
    fireEvent.blur(copies);
    expect(api.setCopies).not.toHaveBeenCalled();

    fireEvent.click(printButton());
    await allPrinted();
    await waitFor(() => expect(api.consume).toHaveBeenCalled());
    expect(mockSkuImages.mock.calls[0][0].items).toEqual(
      parts('skuId', '1', 200, 20)
    );
    expect(api.consume).toHaveBeenCalledWith(parts('id', 'a', 200, 20));
    expect(sheetsOf()).toEqual({
      drawn: [220],
      printed: [220],
      consumed: [220],
    });
  });

  it('미입고 620장을 입고하고 인쇄하면 500장을 먼저 인쇄한다', async () => {
    const before = [
      line({ id: 'out', skuId: '1', copies: 620, received: false }),
    ];
    api.list
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(before)
      .mockResolvedValue([line({ id: 'in', skuId: '1', copies: 620 })]);
    api.receive.mockResolvedValue({ received: 1, lineIds: ['in'] });
    draws();
    setup();
    await screen.findByText('바코드 인쇄대기 목록 1줄');
    pick('상품1 옵션1');
    fireEvent.click(printButton());
    fireEvent.click(screen.getByRole('button', { name: '입고하고 인쇄' }));

    await allPrinted();
    await waitFor(() => expect(api.consume).toHaveBeenCalled());
    expect(sheetsOf()).toEqual({
      drawn: [500],
      printed: [500],
      consumed: [500],
    });
  });

  it('인쇄할 그림을 푸는 사이 화면을 떠나면 인쇄 창을 열지 않게 하고 매수를 빼지 않는다', async () => {
    const opening = deferred<void>();
    let isCancelled = () => false;
    draws();
    await openOne(2);
    print.mockImplementation(async (_images, options) => {
      isCancelled = options?.isCancelled ?? isCancelled;
      await opening.promise;

      if (isCancelled()) throw new Error('멈춤');
    });
    fireEvent.click(printButton());
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(isCancelled()).toBe(false);

    cleanup();
    expect(isCancelled()).toBe(true);
    await act(async () => opening.resolve());
    expect(api.consume).not.toHaveBeenCalled();
  });

  it('입고됨 190장에 30장을 입고하고 인쇄하면 220장을 나눠 인쇄한다', async () => {
    const before = [
      line({ id: 'in', skuId: '1', copies: 190 }),
      line({ id: 'out', skuId: '1', copies: 30, received: false }),
    ];
    api.list
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(before)
      .mockResolvedValue([line({ id: 'in', skuId: '1', copies: 220 })]);
    api.receive.mockResolvedValue({ received: 1, lineIds: ['in'] });
    draws();
    setup();
    await screen.findByText('바코드 인쇄대기 목록 2줄');
    fireEvent.click(screen.getByRole('checkbox', { name: '모두 선택' }));
    fireEvent.click(printButton());
    fireEvent.click(screen.getByRole('button', { name: '입고하고 인쇄' }));

    await allPrinted();
    await waitFor(() => expect(api.consume).toHaveBeenCalled());
    expect(api.consume).toHaveBeenCalledWith(parts('id', 'in', 200, 20));
    expect(sheetsOf()).toEqual({
      drawn: [220],
      printed: [220],
      consumed: [220],
    });
  });

  it.each([
    ['바로 되면', false],
    ['한 번 실패하면', true],
  ])(
    '한 줄이 620장이면 500장을 먼저 인쇄하고, 이어서 누른 120장이 %s 그 120장만 다시 인쇄한다',
    async (_name, failsOnce) => {
      let left = 620;
      const now = () => [line({ id: 'a', skuId: '1', copies: left })];
      draws();
      await openOne(620);
      api.list.mockImplementation(async () => (left > 0 ? now() : []));
      api.consume.mockImplementation(async (items) => {
        left -= sum(items);

        return { consumed: sum(items), removed: left > 0 ? 0 : 1 };
      });

      expect(printButton().textContent).toBe(
        '선택한 1줄 인쇄 · 620장 중 500장'
      );
      fireEvent.click(printButton());
      await allPrinted();
      await screen.findByText(
        '바코드 500장을 인쇄 창으로 보냈어요. 120장은 목록에 남겨 뒀어요'
      );
      expect(api.consume).toHaveBeenCalledWith(parts('id', 'a', 200, 200, 100));

      pick('상품1 옵션1');
      expect(printButton().textContent).toBe('선택한 1줄 인쇄 · 120장');

      if (failsOnce) {
        print.mockRejectedValueOnce(new Error('인쇄 창이 막혔어요'));
        fireEvent.click(printButton());
        await screen.findByText('인쇄 창이 막혔어요');
        expect(api.consume).toHaveBeenCalledTimes(1);
        expect(printButton().textContent).toBe('선택한 1줄 인쇄 · 120장');
      }

      fireEvent.click(printButton());
      await allPrinted();
      await screen.findByText('인쇄대기 줄이 없어요');

      const tried = failsOnce ? [500, 120, 120] : [500, 120];
      expect(sheetsOf()).toEqual({
        drawn: tried,
        printed: tried,
        consumed: [500, 120],
      });
    }
  );
});
