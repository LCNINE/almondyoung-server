import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  BARCODE_LABEL_PRINTER_KEY,
  PRINTER_FAILURE_MESSAGE,
} from '../core/hardware/print/labelPrinter';
import { ApiError, NetworkError } from '../core/data/httpClient';
import {
  createOperationStore,
  type OperationStore,
} from '../core/operations/operationStore';
import {
  group,
  page,
  renderStock,
  stationPrefs,
  type Call,
} from './__fixtures__/renderStock';
import type { LabelQueueLine } from './labelQueue';
import {
  QUEUE_CHANGED,
  QUEUE_LOAD_FAILED,
  RECEIVED_PRINT_AGAIN,
} from './LabelQueueWindow';

const line = (over: Partial<LabelQueueLine>): LabelQueueLine => ({
  id: 'q1',
  skuId: 'sku-1',
  skuCode: 'C-1',
  barcode: '8800000000011',
  productName: '펜슬',
  optionName: '화이트',
  supplierName: '대한상사',
  received: true,
  copies: 10,
  deleted: false,
  createdAt: '2026-12-21T00:00:00.000Z',
  ...over,
});

const start = () => [
  line({}),
  line({ id: 'q2', skuId: 'sku-2', optionName: '블랙', copies: 8 }),
  line({ id: 'q3', skuId: 'sku-3', optionName: '레드', copies: 6 }),
  line({
    id: 'q4',
    skuId: 'sku-4',
    optionName: '블루',
    copies: 2,
    received: false,
  }),
];

interface Skip {
  ref: string;
  code: string | null;
  reason: string;
}

interface State {
  lines: LabelQueueLine[];
  skipped: Skip[];
  listFails: boolean;
  listFailsAfterReceive: boolean;
  consumeFails: boolean;
  patchFails: Set<string>;
  patchGate: Promise<void> | null;
  listFailsAfterPatch: boolean;
  receiveReturnsNoIds: boolean;
  deleteOnReceive: string[];
  receiveErrors: Error[];
  nameListGate: Promise<void> | null;
  listGate: Promise<void> | null;
  vanishOnReceive: string[];
  /** 창고마다 상품의 정해진 선반 */
  usual: Record<string, Record<string, Partial<LabelQueueLine>>>;
  shelfGate: Promise<void> | null;
  createShelf: boolean;
}

const noUsual = {
  usualShelfId: null,
  usualShelfCode: null,
  canRememberUsual: true,
  landed: null,
};
const usualAt = (code: string, id = `loc-${code}`) => ({
  usualShelfId: id,
  usualShelfCode: code,
  canRememberUsual: false,
});
const SHELVES = ['Z-02-09', 'Z-02-11', 'A-01-03'];

function server(over: Partial<State> = {}) {
  const state: State = {
    lines: start(),
    skipped: [],
    listFails: false,
    listFailsAfterReceive: false,
    consumeFails: false,
    patchFails: new Set(),
    patchGate: null,
    listFailsAfterPatch: false,
    receiveReturnsNoIds: false,
    deleteOnReceive: [],
    receiveErrors: [],
    nameListGate: null,
    listGate: null,
    vanishOnReceive: [],
    usual: {},
    shelfGate: null,
    createShelf: false,
    ...over,
  };

  const reply = async (call: Call) => {
    const body = call.body as Record<string, unknown>;

    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([group()]);
    if (call.path.startsWith('/inventory/label-queue?')) {
      if (state.nameListGate && call.path.includes('sort=name'))
        await state.nameListGate;
      if (state.listGate) await state.listGate;
      if (state.listFails) throw new Error('list down');

      const at = new URLSearchParams(call.path.split('?')[1]).get(
        'warehouseId'
      );

      return {
        lines: state.lines.map((l) => ({
          ...(at && { ...noUsual, ...state.usual[at]?.[l.skuId] }),
          ...l,
        })),
      };
    }
    if (/^\/inventory\/stocks\/sku\/[^/]+\/warehouse\//.test(call.path))
      return { summary: null, details: [] };
    if (call.path === '/inventory/work-context')
      return { permissions: { createShelf: state.createShelf } };
    if (/^\/locations\/warehouses\/[^/]+\?/.test(call.path)) {
      if (state.shelfGate) await state.shelfGate;

      const at = call.path.split('/')[3].split('?')[0];
      const term =
        new URLSearchParams(call.path.split('?')[1]).get('search') ?? '';
      const items = SHELVES.filter((code) => code.includes(term)).map(
        (code) => ({ id: at === 'w-1' ? `loc-${code}` : `${at}-${code}`, code })
      );

      return { items, total: items.length };
    }
    if (call.path === '/inventory/warehouses')
      return [
        { id: 'w-1', name: '부천 물류창고', location: null },
        { id: 'w-2', name: '둘째 창고', location: null },
      ];
    if (call.path === '/inventory/labels/skus') {
      const items = body.items as { skuId: string; copies: number }[];
      const skipped = state.skipped.filter((s) =>
        items.some((i) => i.skuId === s.ref)
      );
      const labels = items
        .filter((i) => !skipped.some((s) => s.ref === i.skuId))
        .reduce((t, i) => t + i.copies, 0);

      return { format: 'zpl', data: '^XA^XZ', labels, skipped };
    }
    if (call.path === '/inventory/label-queue/receive') {
      const error = state.receiveErrors.shift();

      if (error) throw error;

      const seen = body.expected as { id: string; copies: number }[];
      const changed = (body.ids as string[]).some((id) => {
        const waiting = state.lines.find((l) => l.id === id && !l.received);

        return seen.find((e) => e.id === id)?.copies !== waiting?.copies;
      });

      if (changed)
        throw new ApiError(QUEUE_CHANGED, 409, 'LABEL_QUEUE_CHANGED');

      state.lines = state.lines.filter(
        (l) => !state.vanishOnReceive.includes(l.skuId)
      );

      const lineIds: string[] = [];

      for (const id of body.ids as string[]) {
        const waiting = state.lines.find((l) => l.id === id && !l.received);

        if (!waiting) continue;

        const into = state.lines.find(
          (l) => l.skuId === waiting.skuId && l.received
        );
        state.lines = state.lines.filter((l) => l.id !== id);

        if (into) {
          into.copies += waiting.copies;
          lineIds.push(into.id);
        } else {
          const moved = { ...waiting, id: `${id}r`, received: true };
          state.lines.push(moved);
          lineIds.push(moved.id);
        }
      }
      if (state.listFailsAfterReceive) state.listFails = true;

      for (const row of state.lines)
        if (state.deleteOnReceive.includes(row.id)) row.deleted = true;

      return state.receiveReturnsNoIds
        ? { received: 0, lineIds: [] }
        : { received: lineIds.length, lineIds };
    }
    if (call.path === '/inventory/label-queue/consume') {
      if (state.consumeFails) throw new Error('consume down');

      return { consumed: 1, removed: 0 };
    }
    if (call.path === '/inventory/label-queue/delete') return { deleted: 1 };
    if (call.method === 'PATCH') {
      const id = call.path.split('/').at(-1)!;

      if (state.patchGate) await state.patchGate;
      if (state.patchFails.has(id)) throw new Error('patch down');

      const row = state.lines.find((l) => l.id === id)!;
      row.copies = body.copies as number;

      if (state.listFailsAfterPatch) state.listFails = true;

      return row;
    }

    return {};
  };

  return { state, reply };
}

async function openQueue(
  opts: {
    printer?: boolean;
    print?: () => Promise<void>;
    title?: string;
    keepAll?: boolean;
    store?: OperationStore;
  } & Partial<State> = {}
) {
  const { printer, print: send, title, keepAll, store, ...over } = opts;
  const prefs = stationPrefs();
  if (printer !== false) prefs.set(BARCODE_LABEL_PRINTER_KEY, 'usb:zebra');
  const print = vi.fn(send ?? (async () => {}));
  const { state, reply } = server(over);
  const view = renderStock(reply, { prefs, print, store });
  await screen.findByText('프로 엣지 반영구 디자인 펜슬');
  fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: `인쇄대기 목록 ${state.lines.length}`,
    })
  );
  const box = await screen.findByRole('dialog', {
    name: title ?? `인쇄대기 목록 ${state.lines.length}줄`,
  });
  await within(box).findByText(state.lines[0].optionName);
  if (!keepAll) fireEvent.click(within(box).getByLabelText('모두 선택'));

  return { ...view, print, box, state };
}

const pick = (box: HTMLElement, option: string) =>
  fireEvent.click(within(box).getByLabelText(`펜슬 ${option} 선택`));

const bodyOf = (calls: Call[], path: string) =>
  calls.filter((c) => c.path === path).map((c) => c.body);

const printButton = (box: HTMLElement) =>
  within(box).getByRole('button', { name: /^선택한 \d+줄 인쇄/ });

describe('바코드 인쇄대기 창', () => {
  it('열면 모든 줄이 골라져 있고, 하나를 풀면 그 줄만 빠진다', async () => {
    const { box } = await openQueue({ keepAll: true });

    expect(within(box).getByLabelText('모두 선택')).toBeChecked();
    expect(printButton(box)).toHaveTextContent('선택한 4줄 인쇄 · 26장');

    pick(box, '화이트');

    expect(within(box).getByLabelText('모두 선택')).not.toBeChecked();
    expect(printButton(box)).toHaveTextContent('선택한 3줄 인쇄 · 16장');
  });

  it('줄 4개를 보여 주고 고른 줄 수와 장수를 버튼에 적는다', async () => {
    const { box } = await openQueue();

    expect(within(box).getAllByRole('row')).toHaveLength(5);
    pick(box, '화이트');
    pick(box, '블랙');
    pick(box, '레드');

    expect(
      within(box).getByRole('button', { name: '선택한 3줄 인쇄 · 24장' })
    ).toBeEnabled();
  });

  it('입고된 줄만 고르면 인쇄하고 보낸 매수만큼 목록에서 뺀다', async () => {
    const { box, calls, print } = await openQueue();
    pick(box, '화이트');
    pick(box, '블랙');

    fireEvent.click(printButton(box));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(1)
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toEqual({
      size: '50x30',
      items: [
        { skuId: 'sku-1', copies: 10 },
        { skuId: 'sku-2', copies: 8 },
      ],
    });
    expect(print).toHaveBeenCalledWith('usb:zebra', '^XA^XZ');
    expect(bodyOf(calls, '/inventory/label-queue/consume')[0]).toEqual({
      items: [
        { id: 'q1', copies: 10 },
        { id: 'q2', copies: 8 },
      ],
    });
    expect(
      await within(box).findByText('바코드 18장을 인쇄했어요')
    ).toBeInTheDocument();
  });

  it('라벨 프린터가 없으면 목록에서 빼지 않는다', async () => {
    const { box, calls } = await openQueue({ printer: false });
    pick(box, '화이트');

    fireEvent.click(printButton(box));

    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(0);
  });

  it('프린터로 못 보내면 목록에서 빼지 않는다', async () => {
    const { box, calls } = await openQueue({
      print: async () => {
        throw new Error('down');
      },
    });
    pick(box, '화이트');

    fireEvent.click(printButton(box));

    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(1);
    expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(0);
  });

  it('라벨을 못 그린 옵션의 줄은 목록에 남긴다', async () => {
    const { box, calls } = await openQueue({
      skipped: [{ ref: 'sku-2', code: 'C-2', reason: 'NO_BARCODE' }],
    });
    pick(box, '화이트');
    pick(box, '블랙');

    fireEvent.click(printButton(box));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q1', copies: 10 }] },
      ])
    );
  });

  it('지운 옵션의 줄은 보이지만 인쇄 요청에도 목록 빼기에도 넣지 않는다', async () => {
    const { box, calls } = await openQueue({
      lines: [
        line({}),
        line({ id: 'q9', skuId: 'sku-9', optionName: '퍼플', deleted: true }),
      ],
    });
    expect(within(box).getByText(/인쇄 안 됨/)).toBeInTheDocument();
    pick(box, '화이트');
    pick(box, '퍼플');

    expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 10장');
    fireEvent.click(printButton(box));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q1', copies: 10 }] },
      ])
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toMatchObject({
      items: [{ skuId: 'sku-1', copies: 10 }],
    });
  });

  it('미입고가 섞이면 먼저 묻고, 입고하고 인쇄하면 입고한 줄로 인쇄한다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '화이트');
    pick(box, '블루');

    fireEvent.click(printButton(box));

    const ask = await screen.findByRole('dialog', {
      name: '미입고 1줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?',
    });
    expect(
      within(ask).getByText('입고는 매수만큼, 부천 물류창고로 해요.')
    ).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole('button', { name: '입고하고 인쇄' }));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(1)
    );
    const receive = calls.find(
      (c) => c.path === '/inventory/label-queue/receive'
    )!;
    expect(receive.body).toMatchObject({ ids: ['q4'], warehouseId: 'w-1' });
    expect(receive.idempotencyKey).toBe(
      (receive.body as { idempotencyKey: string }).idempotencyKey
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toMatchObject({
      items: [
        { skuId: 'sku-1', copies: 10 },
        { skuId: 'sku-4', copies: 2 },
      ],
    });
    expect(bodyOf(calls, '/inventory/label-queue/consume')[0]).toEqual({
      items: [
        { id: 'q1', copies: 10 },
        { id: 'q4r', copies: 2 },
      ],
    });
  });

  it('입고하고 인쇄는 고르지 않은 입고됨 줄에 합쳐져도 고른 매수만 인쇄하고 뺀다', async () => {
    const { box, calls, state } = await openQueue({
      lines: [
        line({}),
        line({
          id: 'q6',
          optionName: '화이트 미입고',
          copies: 2,
          received: false,
        }),
      ],
    });
    pick(box, '화이트 미입고');

    fireEvent.click(printButton(box));
    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(within(ask).getByRole('button', { name: '입고하고 인쇄' }));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q1', copies: 2 }] },
      ])
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toMatchObject({
      items: [{ skuId: 'sku-1', copies: 2 }],
    });
    expect(state.lines.find((l) => l.id === 'q1')?.copies).toBe(12);
  });

  it('같은 옵션의 입고됨·미입고 줄을 모두 고르면 둘을 더한 매수만 인쇄한다', async () => {
    const { box, calls } = await openQueue({
      lines: [
        line({}),
        line({
          id: 'q6',
          optionName: '화이트 미입고',
          copies: 2,
          received: false,
        }),
      ],
    });
    pick(box, '화이트');
    pick(box, '화이트 미입고');

    fireEvent.click(printButton(box));
    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(within(ask).getByRole('button', { name: '입고하고 인쇄' }));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q1', copies: 12 }] },
      ])
    );
  });

  it('입고 뒤 목록을 다시 못 읽으면 인쇄하지 않고 다시 눌러 달라고 한다', async () => {
    const { box, calls } = await openQueue({ listFailsAfterReceive: true });
    pick(box, '블루');

    fireEvent.click(printButton(box));
    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(within(ask).getByRole('button', { name: '입고하고 인쇄' }));

    expect(
      await within(box).findByText(RECEIVED_PRINT_AGAIN)
    ).toBeInTheDocument();
    expect(bodyOf(calls, '/inventory/label-queue/receive')).toHaveLength(1);
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
    expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(0);
  });

  it('입고하고 돌려받은 줄이 목록에 없으면 인쇄하지 않는다', async () => {
    const { box, calls } = await openQueue({ vanishOnReceive: ['sku-4'] });
    pick(box, '블루');

    fireEvent.click(printButton(box));
    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(within(ask).getByRole('button', { name: '입고하고 인쇄' }));

    expect(
      await within(box).findByText(RECEIVED_PRINT_AGAIN)
    ).toBeInTheDocument();
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
  });

  it('입고 없이 인쇄하면 입고하지 않고 고른 줄 그대로 인쇄한다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '화이트');
    pick(box, '블루');
    fireEvent.click(printButton(box));

    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(
      within(ask).getByRole('button', { name: '입고 없이 인쇄' })
    );

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        {
          items: [
            { id: 'q1', copies: 10 },
            { id: 'q4', copies: 2 },
          ],
        },
      ])
    );
    expect(bodyOf(calls, '/inventory/label-queue/receive')).toHaveLength(0);
  });

  it('취소하면 입고도 인쇄도 하지 않는다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '블루');
    fireEvent.click(printButton(box));

    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(within(ask).getByRole('button', { name: '취소' }));

    expect(
      screen.queryByRole('dialog', { name: /먼저 입고할까요/ })
    ).toBeNull();
    expect(bodyOf(calls, '/inventory/label-queue/receive')).toHaveLength(0);
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
  });

  it('고른 장수가 한 번 인쇄 상한을 넘으면 묻지도 인쇄하지도 않는다', async () => {
    const { box, calls } = await openQueue({
      lines: [
        line({ copies: 200 }),
        line({ id: 'q2', skuId: 'sku-2', optionName: '블랙', copies: 200 }),
        line({
          id: 'q3',
          skuId: 'sku-3',
          optionName: '레드',
          copies: 150,
          received: false,
        }),
      ],
    });
    pick(box, '화이트');
    pick(box, '블랙');
    pick(box, '레드');

    fireEvent.click(printButton(box));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '한 번에 500장까지 인쇄할 수 있어요. 지금 550장이에요'
    );
    expect(
      screen.queryByRole('dialog', { name: /먼저 입고할까요/ })
    ).toBeNull();
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
  });

  it('인쇄는 됐는데 목록 빼기가 실패하면 따로 알리고 다시 빼지 않는다', async () => {
    const { box, calls } = await openQueue({ consumeFails: true });
    pick(box, '화이트');

    fireEvent.click(printButton(box));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '바코드는 인쇄됐는데 목록에서 빼지 못했어요. 아래 줄의 매수를 인쇄한 장수만큼 줄여 주세요. 펜슬 · 화이트 (입고됨) 10장'
    );
    expect(within(box).getByRole('alert')).not.toHaveTextContent('지워');
    expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(1);
    expect(printButton(box)).toHaveAccessibleName('선택한 0줄 인쇄 · 0장');
  });

  it('인쇄하는 동안은 창을 닫을 수 없다', async () => {
    let finish = () => {};
    const { box, calls } = await openQueue({
      print: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    pick(box, '화이트');
    fireEvent.click(printButton(box));

    await waitFor(() =>
      expect(within(box).getByRole('button', { name: '닫기' })).toBeDisabled()
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.getByRole('dialog', { name: /인쇄대기 목록/ })
    ).toBeInTheDocument();

    await act(async () => finish());
    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(1)
    );
    expect(within(box).getByRole('button', { name: '닫기' })).toBeEnabled();
  });

  it('매수 칸을 고치고 벗어나면 그 줄 매수를 저장한다', async () => {
    const { box, calls } = await openQueue();
    const input = within(box).getByLabelText('펜슬 화이트 매수');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(
        calls.find(
          (c) => c.method === 'PATCH' && c.path === '/inventory/label-queue/q1'
        )?.body
      ).toEqual({ copies: 5 })
    );
  });

  it('매수를 저장하는 동안은 매수 칸과 인쇄를 잠그고, 다시 읽은 매수로 인쇄한다', async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { box, calls } = await openQueue({ patchGate: gate });
    pick(box, '화이트');
    const input = within(box).getByLabelText('펜슬 화이트 매수');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);

    await waitFor(() => expect(printButton(box)).toBeDisabled());
    expect(within(box).getByLabelText('펜슬 블랙 매수')).toBeDisabled();

    await act(async () => open());
    await waitFor(() => expect(printButton(box)).toBeEnabled());
    expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 5장');
    expect(within(box).getByLabelText('펜슬 화이트 매수')).toHaveValue('5');

    fireEvent.click(printButton(box));
    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q1', copies: 5 }] },
      ])
    );
  });

  it('전체적용 도중 실패하면 몇 줄 맞췄고 몇 줄 못 바꿨는지 알린다', async () => {
    const { box } = await openQueue({ patchFails: new Set(['q3']) });

    fireEvent.change(within(box).getByLabelText('전체 매수'), {
      target: { value: '3' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '장씩 전체적용' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '2줄은 3장으로 맞췄고, 나머지 2줄은 못 바꿨어요'
    );
    await waitFor(() =>
      expect(within(box).getByLabelText('펜슬 블랙 매수')).toHaveValue('3')
    );
  });

  it('목록을 못 불러오면 빈 목록 대신 못 불러왔다고 보인다', async () => {
    const { reply, state } = server({ listFails: true });
    renderStock(reply);
    await screen.findByText('프로 엣지 반영구 디자인 펜슬');
    fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);
    fireEvent.click(
      await screen.findByRole('menuitem', { name: '인쇄대기 목록 (못 불러옴)' })
    );

    const box = await screen.findByRole('dialog', { name: '인쇄대기 목록' });
    expect(await within(box).findByText(QUEUE_LOAD_FAILED)).toBeInTheDocument();
    expect(state.lines).toHaveLength(4);
  });

  it('선택삭제는 고른 줄을, 전체삭제는 모두 지운다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '블랙');

    fireEvent.click(within(box).getByRole('button', { name: '선택삭제' }));
    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/delete')).toEqual([
        { ids: ['q2'] },
      ])
    );

    await waitFor(() =>
      expect(
        within(box).getByRole('button', { name: '전체삭제' })
      ).toBeEnabled()
    );
    fireEvent.click(within(box).getByRole('button', { name: '전체삭제' }));
    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/delete')).toEqual([
        { ids: ['q2'] },
        { all: true },
      ])
    );
  });

  it('고른 미입고 줄을 지금 창고로 입고한다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '화이트');
    pick(box, '블루');

    fireEvent.click(
      within(box).getByRole('button', { name: '미입고 1줄 입고하기' })
    );

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/receive')).toHaveLength(1)
    );
    expect(bodyOf(calls, '/inventory/label-queue/receive')[0]).toMatchObject({
      ids: ['q4'],
      warehouseId: 'w-1',
      expected: [{ id: 'q4', copies: 2 }],
    });
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
  });

  const receiveAndPrint = async (box: HTMLElement) => {
    fireEvent.click(printButton(box));
    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(within(ask).getByRole('button', { name: '입고하고 인쇄' }));
  };

  const mergeCase = () => [
    line({}),
    line({ id: 'q2', skuId: 'sku-2', optionName: '블랙', copies: 8 }),
    line({ id: 'q6', optionName: '화이트 미입고', copies: 2, received: false }),
  ];

  it('입고가 돌려준 줄이 없으면 같은 옵션의 기존 입고됨 줄이 있어도 인쇄하지 않는다', async () => {
    const { box, calls } = await openQueue({
      lines: mergeCase(),
      receiveReturnsNoIds: true,
    });
    pick(box, '화이트 미입고');

    await receiveAndPrint(box);

    expect(
      await within(box).findByText(RECEIVED_PRINT_AGAIN)
    ).toBeInTheDocument();
    expect(bodyOf(calls, '/inventory/label-queue/receive')).toHaveLength(1);
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
    expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(0);
  });

  it('입고가 돌려준 줄이 없어도 함께 고른 입고됨 줄은 인쇄하고, 다시 눌러 달라고 한다', async () => {
    const { box, calls } = await openQueue({
      lines: mergeCase(),
      receiveReturnsNoIds: true,
    });
    pick(box, '블랙');
    pick(box, '화이트 미입고');

    await receiveAndPrint(box);

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q2', copies: 8 }] },
      ])
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toMatchObject({
      items: [{ skuId: 'sku-2', copies: 8 }],
    });
    expect(
      await within(box).findByText(RECEIVED_PRINT_AGAIN)
    ).toBeInTheDocument();
  });

  it('입고 뒤 다시 읽은 목록에서 지운 옵션이 된 줄은 인쇄하지 않는다', async () => {
    const { box, calls } = await openQueue({ deleteOnReceive: ['q2'] });
    pick(box, '블랙');
    pick(box, '블루');

    await receiveAndPrint(box);

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q4r', copies: 2 }] },
      ])
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toEqual({
      size: '50x30',
      items: [{ skuId: 'sku-4', copies: 2 }],
    });
  });

  it('확인 창이 떠 있는 동안 매수가 늘면 화면이 새 값이어도 입고하고 인쇄를 하지 않고 알린다', async () => {
    const { box, calls, state, queryClient } = await openQueue();
    pick(box, '화이트');
    pick(box, '블랙');
    pick(box, '블루');
    fireEvent.click(printButton(box));
    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });

    state.lines[0].copies = 200;
    state.lines[1].copies = 200;
    state.lines[3].copies = 150;
    await act(() => queryClient.invalidateQueries());
    await waitFor(() =>
      expect(printButton(box)).toHaveAccessibleName('선택한 3줄 인쇄 · 550장')
    );
    fireEvent.click(within(ask).getByRole('button', { name: '입고하고 인쇄' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      QUEUE_CHANGED
    );
    expect(bodyOf(calls, '/inventory/label-queue/receive')).toEqual([
      expect.objectContaining({ expected: [{ id: 'q4', copies: 2 }] }),
    ]);
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
  });

  it('매수를 저장한 뒤 목록을 다시 못 읽으면 다시 불러올 때까지 인쇄를 막는다', async () => {
    const { box, state } = await openQueue({ listFailsAfterPatch: true });
    pick(box, '화이트');
    const input = within(box).getByLabelText('펜슬 화이트 매수');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);

    expect(await within(box).findByText(QUEUE_LOAD_FAILED)).toBeInTheDocument();
    await waitFor(() =>
      expect(within(box).getByLabelText('펜슬 블랙 매수')).toBeEnabled()
    );
    expect(printButton(box)).toBeDisabled();

    state.listFails = false;
    fireEvent.click(within(box).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(printButton(box)).toBeEnabled());
    expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 5장');
    expect(within(box).queryByText(QUEUE_LOAD_FAILED)).toBeNull();
  });

  it('매수를 저장하는 동안은 창을 닫을 수 없다', async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { box } = await openQueue({ patchGate: gate });
    const input = within(box).getByLabelText('펜슬 화이트 매수');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(within(box).getByRole('button', { name: '닫기' })).toBeDisabled()
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.getByRole('dialog', { name: /인쇄대기 목록/ })
    ).toBeInTheDocument();

    await act(async () => open());
    await waitFor(() =>
      expect(within(box).getByRole('button', { name: '닫기' })).toBeEnabled()
    );
  });

  it('입고가 확실히 거절되면 다음에 누를 때 새 요청 키를 쓴다', async () => {
    const { box, calls } = await openQueue({
      receiveErrors: [new ApiError('busy', 409, 'DEADLOCK_RETRY')],
    });
    pick(box, '블루');
    const button = within(box).getByRole('button', {
      name: '미입고 1줄 입고하기',
    });

    fireEvent.click(button);
    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() =>
      expect(
        calls.filter((c) => c.path === '/inventory/label-queue/receive')
      ).toHaveLength(2)
    );
    const [first, second] = calls.filter(
      (c) => c.path === '/inventory/label-queue/receive'
    );
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
  });

  it('입고 결과를 모르면 다음에 누를 때 같은 요청 키로 다시 보낸다', async () => {
    const { box, calls } = await openQueue({
      receiveErrors: [new NetworkError(new Error('timeout'))],
    });
    pick(box, '블루');
    const button = within(box).getByRole('button', {
      name: '미입고 1줄 입고하기',
    });

    fireEvent.click(button);
    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() =>
      expect(
        calls.filter((c) => c.path === '/inventory/label-queue/receive')
      ).toHaveLength(2)
    );
    const [first, second] = calls.filter(
      (c) => c.path === '/inventory/label-queue/receive'
    );
    expect(first.idempotencyKey).toBe(second.idempotencyKey);
  });

  it('입고가 일부 줄을 돌려주지 않았는데 나머지 인쇄도 실패하면 입고 완료 안내와 프린터 오류를 같이 보인다', async () => {
    const { box, calls } = await openQueue({
      lines: mergeCase(),
      receiveReturnsNoIds: true,
      print: async () => {
        throw new Error('down');
      },
    });
    pick(box, '블랙');
    pick(box, '화이트 미입고');

    await receiveAndPrint(box);

    await waitFor(() =>
      expect(within(box).getByRole('alert')).toHaveTextContent(
        RECEIVED_PRINT_AGAIN
      )
    );
    expect(within(box).getByRole('alert')).toHaveTextContent(
      PRINTER_FAILURE_MESSAGE
    );
    expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(0);
  });

  it('입고가 일부 줄을 돌려주지 않았는데 목록 빼기가 실패하면 입고 완료 안내와 줄일 매수를 같이 보인다', async () => {
    const { box } = await openQueue({
      lines: mergeCase(),
      receiveReturnsNoIds: true,
      consumeFails: true,
    });
    pick(box, '블랙');
    pick(box, '화이트 미입고');

    await receiveAndPrint(box);

    await waitFor(() =>
      expect(within(box).getByRole('alert')).toHaveTextContent(
        RECEIVED_PRINT_AGAIN
      )
    );
    expect(within(box).getByRole('alert')).toHaveTextContent(
      '펜슬 · 블랙 (입고됨) 8장'
    );
  });

  it('매수를 저장하고 목록을 다시 못 읽은 동안은 정렬을 바꿔 옛 매수로 인쇄할 수 없다', async () => {
    const { box, calls, state } = await openQueue({
      listFailsAfterPatch: true,
    });
    pick(box, '화이트');
    const input = within(box).getByLabelText('펜슬 화이트 매수');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);

    expect(await within(box).findByText(QUEUE_LOAD_FAILED)).toBeInTheDocument();
    await waitFor(() =>
      expect(within(box).getByLabelText('펜슬 블랙 매수')).toBeEnabled()
    );
    expect(printButton(box)).toBeDisabled();

    state.listFails = false;
    fireEvent.click(within(box).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(printButton(box)).toBeEnabled());
    fireEvent.click(within(box).getByRole('button', { name: '정렬' }));
    fireEvent.click(screen.getByRole('option', { name: /상품명순/ }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.path.startsWith('/inventory/label-queue?sort=name'))
      ).toBe(true)
    );
    await waitFor(() =>
      expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 5장')
    );
    fireEvent.click(printButton(box));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(1)
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toMatchObject({
      items: [{ skuId: 'sku-1', copies: 5 }],
    });
  });

  const chooseSort = async (box: HTMLElement, name: RegExp) => {
    fireEvent.click(within(box).getByRole('button', { name: '정렬' }));
    fireEvent.click(await screen.findByRole('option', { name }));
  };

  it('매수를 저장한 뒤 옛 매수가 남은 정렬로 바꾸면 다시 읽을 때까지 인쇄를 막는다', async () => {
    const { box, calls, state } = await openQueue();
    const nameReads = () =>
      calls.filter((c) => c.path.startsWith('/inventory/label-queue?sort=name'))
        .length;

    await chooseSort(box, /상품명순/);
    await waitFor(() => expect(nameReads()).toBe(1));
    await chooseSort(box, /넣은 순/);
    pick(box, '화이트');
    const input = within(box).getByLabelText('펜슬 화이트 매수');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 5장')
    );
    await waitFor(() => expect(printButton(box)).toBeEnabled());

    let open = () => {};
    state.nameListGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    await chooseSort(box, /상품명순/);
    await waitFor(() => expect(nameReads()).toBe(2));

    expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 10장');
    expect(printButton(box)).toBeDisabled();

    await act(async () => open());

    await waitFor(() =>
      expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 5장')
    );
    await waitFor(() => expect(printButton(box)).toBeEnabled());
    fireEvent.click(printButton(box));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(1)
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toMatchObject({
      items: [{ skuId: 'sku-1', copies: 5 }],
    });
  });

  it('입고하고 고른 줄을 모두 인쇄했는데 목록 빼기만 실패하면 다시 인쇄하라고 하지 않는다', async () => {
    const { box, calls } = await openQueue({ consumeFails: true });
    pick(box, '화이트');
    pick(box, '블루');

    await receiveAndPrint(box);

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(1)
    );
    await waitFor(() =>
      expect(within(box).getByRole('alert')).toHaveTextContent(
        '바코드는 인쇄됐는데 목록에서 빼지 못했어요. 아래 줄의 매수를 인쇄한 장수만큼 줄여 주세요. 펜슬 · 화이트 (입고됨) 10장, 펜슬 · 블루 (입고됨) 2장'
      )
    );
    expect(within(box).getByRole('alert')).not.toHaveTextContent(
      RECEIVED_PRINT_AGAIN
    );
  });

  it('입고하고 고른 줄을 모두 찾았어도 인쇄가 실패하면 입고 완료 안내와 프린터 오류를 같이 보인다', async () => {
    const { box, calls } = await openQueue({
      print: async () => {
        throw new Error('down');
      },
    });
    pick(box, '화이트');
    pick(box, '블루');

    await receiveAndPrint(box);

    await waitFor(() =>
      expect(within(box).getByRole('alert')).toHaveTextContent(
        RECEIVED_PRINT_AGAIN
      )
    );
    expect(within(box).getByRole('alert')).toHaveTextContent(
      PRINTER_FAILURE_MESSAGE
    );
    expect(bodyOf(calls, '/inventory/label-queue/consume')).toHaveLength(0);
  });

  it('매수를 저장하는 동안은 정렬을 바꿀 수 없다', async () => {
    let finish = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { box, calls } = await openQueue({ patchGate: gate });
    pick(box, '화이트');
    const input = within(box).getByLabelText('펜슬 화이트 매수');

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(within(box).getByRole('button', { name: '정렬' })).toBeDisabled()
    );
    fireEvent.click(within(box).getByRole('button', { name: '정렬' }));
    expect(screen.queryByRole('option', { name: /상품명순/ })).toBeNull();

    await act(async () => finish());

    await waitFor(() =>
      expect(within(box).getByRole('button', { name: '정렬' })).toBeEnabled()
    );
    await chooseSort(box, /상품명순/);
    await waitFor(() =>
      expect(printButton(box)).toHaveAccessibleName('선택한 1줄 인쇄 · 5장')
    );
    await waitFor(() => expect(printButton(box)).toBeEnabled());
    fireEvent.click(printButton(box));

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(1)
    );
    expect(bodyOf(calls, '/inventory/labels/skus')[0]).toMatchObject({
      items: [{ skuId: 'sku-1', copies: 5 }],
    });
  });

  const lists = (calls: Call[]) =>
    calls.filter((c) => c.path.startsWith('/inventory/label-queue?')).length;
  const comeBack = () =>
    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });

  it('창으로 돌아오면 목록을 다시 읽고, 저장 안 한 매수 입력이 있으면 다시 읽지 않는다', async () => {
    const { box, calls, state } = await openQueue();
    const input = () => within(box).getByLabelText('펜슬 화이트 매수');
    const before = lists(calls);

    state.lines[0].copies = 15;
    comeBack();
    await waitFor(() => expect(input()).toHaveValue('15'));
    expect(lists(calls)).toBeGreaterThan(before);

    const after = lists(calls);

    fireEvent.change(input(), { target: { value: '7' } });
    state.lines[0].copies = 20;
    comeBack();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

    expect(lists(calls)).toBe(after);
    expect(input()).toHaveValue('7');
  });

  it('다시 읽는 동안은 매수 칸과 전체적용을 잠그고, 사라진 줄의 입력은 지운다', async () => {
    let finish = () => {};
    const { box, state } = await openQueue();
    const input = within(box).getByLabelText('펜슬 레드 매수');

    state.listGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    comeBack();

    await waitFor(() => expect(input).toBeDisabled());
    expect(
      within(box).getByRole('button', { name: '장씩 전체적용' })
    ).toBeDisabled();

    state.lines = state.lines.filter((l) => l.id !== 'q3');
    state.listGate = null;
    await act(async () => finish());

    await waitFor(() =>
      expect(within(box).queryByLabelText('펜슬 레드 매수')).toBeNull()
    );
    expect(within(box).getByLabelText('펜슬 화이트 매수')).toBeEnabled();
  });

  it('인쇄 직전 다른 곳에서 매수가 바뀌었으면 인쇄하지 않고 새 매수를 보인다', async () => {
    const { box, calls, state } = await openQueue();
    pick(box, '화이트');
    state.lines[0].copies = 15;

    fireEvent.click(printButton(box));

    expect(await within(box).findByText(QUEUE_CHANGED)).toBeInTheDocument();
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
    expect(within(box).getByLabelText('펜슬 화이트 매수')).toHaveValue('15');
  });

  it.each(['입고하고 인쇄', '입고 없이 인쇄'])(
    '%s 직전 고른 줄이 바뀌었으면 요청하지 않는다',
    async (name) => {
      const { box, calls, state } = await openQueue();
      pick(box, '블루');
      fireEvent.click(printButton(box));
      const ask = await screen.findByRole('dialog', {
        name: /먼저 입고할까요/,
      });

      state.lines[3].copies = 5;
      fireEvent.click(within(ask).getByRole('button', { name }));

      expect(await within(box).findByText(QUEUE_CHANGED)).toBeInTheDocument();
      expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
      await waitFor(() =>
        expect(within(box).getByLabelText('펜슬 블루 매수')).toHaveValue('5')
      );
    }
  );

  it('입고 직전 고른 줄이 사라졌으면 서버가 거절하고 바뀐 목록을 보인다', async () => {
    const { box, calls, state } = await openQueue();
    pick(box, '블루');
    state.lines = state.lines.filter((l) => l.id !== 'q4');

    fireEvent.click(
      within(box).getByRole('button', { name: '미입고 1줄 입고하기' })
    );

    expect(await within(box).findByText(QUEUE_CHANGED)).toBeInTheDocument();
    expect(bodyOf(calls, '/inventory/label-queue/receive')).toEqual([
      expect.objectContaining({ expected: [{ id: 'q4', copies: 2 }] }),
    ]);
    await waitFor(() =>
      expect(within(box).queryByLabelText('펜슬 블루 매수')).toBeNull()
    );
  });

  it('서버가 매수가 바뀌었다고 하면 목록을 다 읽을 때까지 매수 칸을 잠가 둔다', async () => {
    let finish = () => {};
    const { box, calls, state } = await openQueue();
    pick(box, '블루');
    state.lines[3].copies = 5;
    state.listGate = new Promise<void>((resolve) => {
      finish = resolve;
    });

    fireEvent.click(
      within(box).getByRole('button', { name: '미입고 1줄 입고하기' })
    );

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/receive')).toHaveLength(1)
    );
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(within(box).getByLabelText('펜슬 화이트 매수')).toBeDisabled();
    expect(
      within(box).getByRole('button', { name: '장씩 전체적용' })
    ).toBeDisabled();

    state.listGate = null;
    await act(async () => finish());

    expect(await within(box).findByText(QUEUE_CHANGED)).toBeInTheDocument();
    await waitFor(() =>
      expect(within(box).getByLabelText('펜슬 화이트 매수')).toBeEnabled()
    );
    expect(within(box).getByLabelText('펜슬 블루 매수')).toHaveValue('5');
  });

  const RECEIVE = '/inventory/label-queue/receive';
  const waiting = (over: Partial<LabelQueueLine>) =>
    line({ received: false, copies: 2, ...over });
  /** 블루는 정해진 선반이 있고 그린은 없다 */
  const twoWaiting = (over: Parameters<typeof openQueue>[0] = {}) =>
    openQueue({
      keepAll: true,
      lines: [
        waiting({ id: 'q4', skuId: 'sku-4', optionName: '블루' }),
        waiting({ id: 'q5', skuId: 'sku-5', optionName: '그린', copies: 3 }),
      ],
      usual: { 'w-1': { 'sku-4': usualAt('Z-02-09') } },
      ...over,
    });
  const shelf = (box: HTMLElement, option: string) =>
    within(box).getByRole('combobox', { name: `펜슬 ${option} 선반` });
  const typeShelf = (box: HTMLElement, option: string, value: string) =>
    fireEvent.change(shelf(box, option), { target: { value } });
  const receiveButton = (box: HTMLElement) =>
    within(box).getByRole('button', { name: /^미입고 \d+줄 입고하기/ });
  const receives = (calls: Call[]) => calls.filter((c) => c.path === RECEIVE);
  const settle = () =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  const chooseWarehouse = async (box: HTMLElement, name: string) => {
    fireEvent.click(within(box).getByRole('button', { name: '입고 창고' }));
    fireEvent.click(
      await screen.findByRole('option', { name: new RegExp(name) })
    );
  };

  it('미입고 줄은 정해진 선반을 미리 채우고, 입고된 줄은 들어간 곳을 보인다', async () => {
    const { box, calls } = await openQueue({
      lines: [
        line({ landed: { code: 'A-01-03', pending: false } }),
        line({
          id: 'q2',
          skuId: 'sku-2',
          optionName: '블랙',
          landed: { code: null, pending: true },
        }),
        line({ id: 'q3', skuId: 'sku-3', optionName: '레드' }),
        waiting({ id: 'q4', skuId: 'sku-4', optionName: '블루' }),
        waiting({ id: 'q5', skuId: 'sku-5', optionName: '그린' }),
        waiting({
          id: 'q6',
          skuId: 'sku-6',
          optionName: '퍼플',
          deleted: true,
        }),
      ],
      usual: { 'w-1': { 'sku-4': usualAt('Z-02-09') } },
    });
    const cell = (option: string) =>
      within(box)
        .getByLabelText(`펜슬 ${option} 선택`)
        .closest('tr')!
        .querySelector('.qshelf');

    expect(
      calls.some(
        (c) => c.path === '/inventory/label-queue?sort=created&warehouseId=w-1'
      )
    ).toBe(true);
    expect(within(box).getByText('들어갈 선반')).toBeInTheDocument();
    expect(cell('화이트')).toHaveTextContent('A-01-03');
    expect(cell('블랙')).toHaveTextContent('입고존 · 적치 대기');
    expect(cell('레드')).toHaveTextContent(/^-$/);
    expect(cell('퍼플')).toHaveTextContent(/^-$/);
    expect(shelf(box, '블루')).toHaveValue('Z-02-09');
    expect(cell('블루')).toHaveTextContent('정해진 선반');
    expect(shelf(box, '그린')).toHaveValue('');
    expect(cell('그린')).toHaveTextContent(
      '정해진 선반이 없어요. 비워 두면 적치에 남아요'
    );
  });

  it('선반이 있는 줄만 선반을 보내고, 몇 줄이 적치에 남았는지 알린다', async () => {
    const { box, calls } = await twoWaiting();

    fireEvent.click(receiveButton(box));

    expect(
      await within(box).findByText(
        '미입고 2줄 입고 · 선반 1줄, 적치에 남김 1줄'
      )
    ).toBeInTheDocument();
    expect(receives(calls)).toHaveLength(1);
    expect(receives(calls)[0].body).toMatchObject({
      ids: ['q4', 'q5'],
      shelves: [{ id: 'q4', locationId: 'loc-Z-02-09' }],
    });
    expect(
      (receives(calls)[0].body as { shelves: object[] }).shelves[0]
    ).not.toHaveProperty('rememberAsUsual');
  });

  it('선반을 고른 줄이 없으면 shelves 를 싣지 않는다', async () => {
    const { box, calls } = await twoWaiting({ usual: {} });

    fireEvent.click(receiveButton(box));

    await within(box).findByText('미입고 2줄 입고 · 선반 0줄, 적치에 남김 2줄');
    expect(receives(calls)[0].body).not.toHaveProperty('shelves');
  });

  it('정해진 선반이 없는 줄에 적은 선반은 입고할 때 찾아 기억하라고 보낸다', async () => {
    const { box, calls } = await twoWaiting();
    typeShelf(box, '그린', 'z0211');

    fireEvent.click(receiveButton(box));

    await within(box).findByText('미입고 2줄 입고 · 선반 2줄, 적치에 남김 0줄');
    expect(receives(calls)[0].body).toMatchObject({
      shelves: [
        { id: 'q4', locationId: 'loc-Z-02-09' },
        { id: 'q5', locationId: 'loc-Z-02-11', rememberAsUsual: true },
      ],
    });
  });

  it('선반을 찍고 Enter 를 누르면 그 줄의 매수 칸으로 간다', async () => {
    const { box } = await twoWaiting();
    act(() => shelf(box, '그린').focus());
    typeShelf(box, '그린', 'Z-02-11');

    fireEvent.keyDown(shelf(box, '그린'), { key: 'Enter' });

    await waitFor(() =>
      expect(within(box).getByLabelText('펜슬 그린 매수')).toHaveFocus()
    );
  });

  const begin = {
    입고하기: async (box: HTMLElement) => {
      fireEvent.click(receiveButton(box));
    },
    '입고하고 인쇄': receiveAndPrint,
  };

  it.each(['입고하기', '입고하고 인쇄'] as const)(
    '%s: 정해진 선반이 있는 줄을 비우면 아무것도 보내지 않고 그 칸으로 간다',
    async (how) => {
      const { box, calls } = await twoWaiting();
      typeShelf(box, '블루', '');

      await begin[how](box);

      expect(
        await within(box).findByText('블루를 넣을 선반을 골라 주세요')
      ).toBeInTheDocument();
      await waitFor(() => expect(shelf(box, '블루')).toHaveFocus());
      expect(shelf(box, '블루')).toHaveAttribute('aria-invalid', 'true');
      expect(shelf(box, '그린')).not.toHaveAttribute('aria-invalid');
      expect(receives(calls)).toEqual([]);
      expect(bodyOf(calls, '/inventory/labels/skus')).toEqual([]);

      typeShelf(box, '블루', 'Z');
      expect(shelf(box, '블루')).not.toHaveAttribute('aria-invalid');
    }
  );

  it.each([
    [false, '없는 위치예요 Q-01-01 · 관리자에게 요청해 주세요'],
    [true, '없는 위치예요 Q-01-01 · 위치 칸에서 고르거나 새로 만들어 주세요'],
  ])(
    '없는 선반이면 보내지 않는다 (만들 권한 %s)',
    async (createShelf, said) => {
      const { box, calls } = await twoWaiting({ createShelf });
      await settle();
      typeShelf(box, '그린', 'q0101');

      fireEvent.click(receiveButton(box));

      expect(await within(box).findByText(said)).toBeInTheDocument();
      expect(shelf(box, '그린')).toHaveAttribute('aria-invalid', 'true');
      expect(receives(calls)).toEqual([]);
    }
  );

  it('정해진 선반을 읽지 못한 줄이 있으면 입고존에 넣지 않고 막는다', async () => {
    const { box, calls } = await twoWaiting({
      usual: {
        'w-1': { 'sku-4': { usualShelfId: 'loc-x', usualShelfCode: null } },
      },
    });

    fireEvent.click(receiveButton(box));

    expect(
      await within(box).findByText(/정해진 선반을 읽지 못해 입고하지 않았어요/)
    ).toBeInTheDocument();
    expect(receives(calls)).toEqual([]);
  });

  it('입고 없이 인쇄는 비운 선반을 보지 않는다', async () => {
    const { box, calls } = await twoWaiting();
    typeShelf(box, '블루', '');
    fireEvent.click(printButton(box));
    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });

    fireEvent.click(
      within(ask).getByRole('button', { name: '입고 없이 인쇄' })
    );

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(1)
    );
    expect(receives(calls)).toEqual([]);
  });

  it('입고하고 인쇄도 선반을 보내고, 인쇄가 실패해도 다시 입고하지 않는다', async () => {
    const { box, calls } = await openQueue({
      keepAll: true,
      lines: [waiting({ id: 'q4', skuId: 'sku-4', optionName: '블루' })],
      usual: { 'w-1': { 'sku-4': usualAt('Z-02-09') } },
      print: async () => {
        throw new Error('down');
      },
    });

    await receiveAndPrint(box);

    await waitFor(() =>
      expect(within(box).getByRole('alert')).toHaveTextContent(
        RECEIVED_PRINT_AGAIN
      )
    );
    expect(receives(calls)).toHaveLength(1);
    expect(receives(calls)[0].body).toMatchObject({
      shelves: [{ id: 'q4', locationId: 'loc-Z-02-09' }],
    });

    pick(box, '블루');
    await waitFor(() => expect(printButton(box)).toBeEnabled());
    fireEvent.click(printButton(box));
    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(2)
    );
    expect(receives(calls)).toHaveLength(1);
  });

  it('결과를 모르면 그사이 선반과 매수와 창고가 바뀌어도 처음 본문과 키로 다시 보낸다', async () => {
    const { box, calls, state } = await twoWaiting({
      receiveErrors: [new NetworkError(new Error('timeout'))],
    });

    fireEvent.click(receiveButton(box));
    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(receiveButton(box)).toBeEnabled());

    typeShelf(box, '그린', 'Z-02-11');
    typeShelf(box, '블루', '');
    state.lines[1].copies = 9;
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect(within(box).getByLabelText('펜슬 그린 매수')).toHaveValue('9')
    );
    await chooseWarehouse(box, '둘째 창고');
    await waitFor(() => expect(receiveButton(box)).toBeEnabled());
    fireEvent.click(receiveButton(box));

    await waitFor(() => expect(receives(calls)).toHaveLength(2));
    const [first, second] = receives(calls);
    expect(second.body).toEqual(first.body);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(first.body).toMatchObject({
      warehouseId: 'w-1',
      expected: [
        { id: 'q4', copies: 2 },
        { id: 'q5', copies: 3 },
      ],
      shelves: [{ id: 'q4', locationId: 'loc-Z-02-09' }],
    });
  });

  it('결과를 모르는 줄이 목록에서 사라져도 다시 보내 결과를 확인할 수 있다', async () => {
    const { box, calls, state } = await twoWaiting({
      receiveErrors: [new NetworkError(new Error('timeout'))],
    });

    fireEvent.click(receiveButton(box));
    await within(box).findByRole('alert');
    state.lines = [line({})];
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect(within(box).queryByLabelText('펜슬 블루 선택')).toBeNull()
    );

    await waitFor(() => expect(receiveButton(box)).toBeEnabled());
    fireEvent.click(receiveButton(box));

    await waitFor(() => expect(receives(calls)).toHaveLength(2));
    expect(receives(calls)[1].body).toEqual(receives(calls)[0].body);
  });

  it('앞서 모르던 입고와 다른 줄로 입고하고 인쇄를 누르면 앞 입고만 맞추고 인쇄하지 않는다', async () => {
    const { box, calls } = await twoWaiting({
      receiveErrors: [new NetworkError(new Error('timeout'))],
    });
    fireEvent.click(receiveButton(box));
    await within(box).findByRole('alert');
    await waitFor(() => expect(printButton(box)).toBeEnabled());
    pick(box, '그린');

    await receiveAndPrint(box);

    expect(
      await within(box).findByText(RECEIVED_PRINT_AGAIN)
    ).toBeInTheDocument();
    expect(receives(calls)[1].body).toEqual(receives(calls)[0].body);
    expect(bodyOf(calls, '/inventory/labels/skus')).toEqual([]);
  });

  it('창고를 바꾸면 적던 선반을 비우고 그 창고의 정해진 선반을 읽는다', async () => {
    const { box, calls } = await twoWaiting({
      usual: {
        'w-1': { 'sku-4': usualAt('Z-02-09') },
        'w-2': { 'sku-5': usualAt('A-01-03', 'w-2-A-01-03') },
      },
    });
    typeShelf(box, '블루', 'Z-02-11');
    typeShelf(box, '그린', 'Z-02-11');

    await chooseWarehouse(box, '둘째 창고');

    await waitFor(() => expect(shelf(box, '그린')).toHaveValue('A-01-03'));
    expect(shelf(box, '블루')).toHaveValue('');
    await waitFor(() => expect(receiveButton(box)).toBeEnabled());
    fireEvent.click(receiveButton(box));
    await waitFor(() => expect(receives(calls)).toHaveLength(1));
    expect(receives(calls)[0].body).toMatchObject({
      warehouseId: 'w-2',
      shelves: [{ id: 'q5', locationId: 'w-2-A-01-03' }],
    });
  });

  it('앞 창고에서 찾던 선반이 늦게 와도 바꾼 창고의 칸에 들어가지 않는다', async () => {
    const { box, state } = await twoWaiting();
    let open = () => {};
    state.shelfGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    act(() => shelf(box, '그린').focus());
    typeShelf(box, '그린', 'Z-02-11');
    fireEvent.keyDown(shelf(box, '그린'), { key: 'Enter' });

    await chooseWarehouse(box, '둘째 창고');
    await waitFor(() => expect(shelf(box, '그린')).toHaveValue(''));
    await act(async () => open());
    await settle();

    expect(shelf(box, '그린')).toHaveValue('');
  });

  it('적은 선반은 고르기·풀기·다른 줄 삭제·다시 읽기·정렬에도 그 줄에 남는다', async () => {
    const { box, state } = await twoWaiting();
    typeShelf(box, '그린', 'Z-02-11');

    pick(box, '그린');
    pick(box, '그린');
    state.lines = [
      waiting({ id: 'q9', skuId: 'sku-9', optionName: '퍼플' }),
      state.lines[1],
    ];
    fireEvent.click(
      within(box).getByRole('button', { name: '펜슬 블루 삭제' })
    );

    await waitFor(() => expect(shelf(box, '퍼플')).toHaveValue(''));
    expect(shelf(box, '그린')).toHaveValue('Z-02-11');

    fireEvent.click(within(box).getByRole('button', { name: '정렬' }));
    fireEvent.click(await screen.findByRole('option', { name: /상품명순/ }));
    await waitFor(() => expect(shelf(box, '그린')).toHaveValue('Z-02-11'));
    expect(shelf(box, '퍼플')).toHaveValue('');
  });

  it('선반을 확인하는 사이 다른 선반으로 고치면 보내지 않고 다시 눌러 달라고 한다', async () => {
    const { box, calls, state } = await twoWaiting();
    let open = () => {};
    state.shelfGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    typeShelf(box, '그린', 'Z-02-11');
    fireEvent.click(receiveButton(box));
    typeShelf(box, '그린', 'A-01-03');
    await act(async () => open());

    expect(
      await within(box).findByText(/확인하는 사이 내용이 바뀌어/)
    ).toBeInTheDocument();
    expect(receives(calls)).toEqual([]);
  });

  it('선반을 확인하는 사이 화면이 사라지면 입고를 보내지 않는다', async () => {
    const { box, calls, state, unmount } = await twoWaiting();
    let open = () => {};
    state.shelfGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    typeShelf(box, '그린', 'Z-02-11');
    fireEvent.click(receiveButton(box));
    await settle();

    unmount();
    await act(async () => open());
    await settle();

    expect(receives(calls)).toEqual([]);
  });

  it('서버가 선반을 거절하면 이유를 남기고 적은 선반을 둔다', async () => {
    const said = '이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요';
    const { box } = await twoWaiting({
      receiveErrors: [
        new ApiError(
          'bad',
          400,
          'BAD_REQUEST',
          undefined,
          undefined,
          undefined,
          said
        ),
      ],
    });
    typeShelf(box, '그린', 'Z-02-11');

    fireEvent.click(receiveButton(box));

    expect(await within(box).findByRole('alert')).toHaveTextContent(said);
    expect(shelf(box, '그린')).toHaveValue('Z-02-11');
  });

  it('선반 목록은 화면 기준으로 떠서 표에 잘리지 않고, Esc 는 목록만 닫는다', async () => {
    const { box } = await twoWaiting();
    act(() => shelf(box, '블루').focus());

    const list = await within(box).findByRole('listbox');
    expect(list.closest('.shelflist')).toHaveStyle({ position: 'fixed' });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(within(box).queryByRole('listbox')).toBeNull();
    expect(box).toBeInTheDocument();
  });

  it('결과를 모르는 채 창을 닫을 수 있고, 나중에 입고가 확인돼도 닫힌 창은 인쇄하지 않는다', async () => {
    const down = () => new NetworkError(new Error('timeout'));
    const store = createOperationStore(crypto.randomUUID());
    const { box, calls, print, state } = await twoWaiting({
      store,
      receiveErrors: [down(), down(), down(), down()],
    });
    onlineManager.setOnline(false);

    try {
      await receiveAndPrint(box);
      await waitFor(() => expect(receives(calls)).toHaveLength(4));
      const close = within(box).getByRole('button', { name: '닫기' });
      await waitFor(() => expect(close).toBeEnabled());
      fireEvent.click(close);
      expect(
        screen.queryByRole('dialog', { name: /인쇄대기 목록/ })
      ).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }

    const [op] = await store.pending('worker');
    expect(JSON.parse(op.bodyJson)).toMatchObject({
      shelves: [{ id: 'q4', locationId: 'loc-Z-02-09' }],
    });
    await store.finish(op.id, 'confirmed', { received: 2, lineIds: ['r'] });
    state.lines = [];
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 1200)));

    expect(print).not.toHaveBeenCalled();
    expect(bodyOf(calls, '/inventory/labels/skus')).toEqual([]);
  });

  it('다른 인쇄대기 입고의 결과를 모르면 새로 보내지 않고 먼저 확인해 달라고 한다', async () => {
    const store = createOperationStore(crypto.randomUUID());
    await store.begin({
      id: 'old',
      scope: 'worker',
      resource: `${RECEIVE}:w-1`,
      path: RECEIVE,
      method: 'POST',
      bodyJson: JSON.stringify({ ids: ['q4'], warehouseId: 'w-1' }),
      createdAt: Date.now(),
    });
    await store.finish('old', 'uncertain');
    const { box, calls } = await twoWaiting({ store });

    fireEvent.click(receiveButton(box));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '처리 여부를 먼저 확인해 주세요.'
    );
    expect(receives(calls)).toEqual([]);
  });
});
