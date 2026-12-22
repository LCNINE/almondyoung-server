/** @jest-environment jsdom */

import { randomUUID } from 'node:crypto';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { CustomError } from '@/lib/api/customError';
import {
  labelQueueClient,
  type LabelQueueLine,
} from '@/lib/api/domains/inventory/label-queue.client';
import { printLabelImages } from '@/features/inventory/labels/lib/print-labels';
import {
  LabelQueuePage,
  PRINT_NOTICE,
  QUEUE_CHANGED,
  QUEUE_LOAD_FAILED,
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
jest.mock('@/lib/services/inventory', () => ({
  useWarehouses: () => ({ data: [{ id: 'w1', name: '부천 창고' }] }),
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });

  return { promise, resolve };
}

function setup(initialWarehouseId = 'w1') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LabelQueuePage initialWarehouseId={initialWarehouseId} />
    </QueryClientProvider>
  );

  return client;
}

const pick = (name: string) =>
  fireEvent.click(screen.getByRole('checkbox', { name: `${name} 선택` }));
const printButton = () =>
  screen.getByRole('button', { name: /^선택한 \d+줄 인쇄/ });

beforeAll(() => {
  if (!globalThis.crypto.randomUUID)
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: randomUUID,
    });
});

beforeEach(() => {
  jest.resetAllMocks();
  window.localStorage.clear();
  api.consume.mockResolvedValue({ consumed: 1, removed: 1 });
  print.mockResolvedValue(undefined);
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
        '미입고 1줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?'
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

    await waitFor(() => expect(api.consume).toHaveBeenCalled());
    expect(mockSkuImages).toHaveBeenCalledTimes(1);
    expect(mockSkuImages).toHaveBeenCalledWith({
      size: '50x30',
      items: [
        { skuId: '1', copies: 2 },
        { skuId: '2', copies: 3 },
      ],
    });
    expect(print).toHaveBeenCalledWith([IMAGE], { waitForAfterPrint: true });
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

    api.list.mockResolvedValueOnce(before);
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

  it('does not print an unreceived sku the returned ids do not cover and asks to print again', async () => {
    const before = [
      line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
      line({ id: 'b', skuId: '2', copies: 2 }),
    ];

    api.list.mockResolvedValueOnce(before);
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

    expect(await screen.findByText(RECEIVED_PRINT_AGAIN)).toBeTruthy();
    expect(mockSkuImages).toHaveBeenCalledWith({
      size: '50x30',
      items: [{ skuId: '2', copies: 2 }],
    });
    expect(api.consume).toHaveBeenCalledWith([{ id: 'b', copies: 2 }]);
  });

  it('shows the print-again notice together with a print error after receiving', async () => {
    const before = [
      line({ id: 'a-out', skuId: '1', copies: 3, received: false }),
    ];

    api.list.mockResolvedValueOnce(before);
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
    await screen.findByText('네트워크');
    fireEvent.click(receiveButton);
    await screen.findByText('거절');
    fireEvent.click(receiveButton);
    await screen.findByText('미입고 1줄을 입고했어요');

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
    expect(api.receive).toHaveBeenCalledWith(
      expect.objectContaining({ expected: [{ id: 'a-out', copies: 3 }] })
    );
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
