import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BARCODE_LABEL_PRINTER_KEY } from '../core/hardware/print/labelPrinter';
import {
  group,
  page,
  renderStock,
  stationPrefs,
  type Call,
} from './__fixtures__/renderStock';
import type { LabelQueueLine } from './labelQueue';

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

function server(
  opts: {
    skipped?: { ref: string; code: string | null; reason: string }[];
  } = {}
) {
  let lines = start();

  return (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([group()]);
    if (call.path.startsWith('/inventory/label-queue?')) return { lines };
    if (call.path === '/inventory/warehouses')
      return [{ id: 'w-1', name: '부천 물류창고', location: null }];
    if (call.path === '/inventory/labels/skus')
      return {
        format: 'zpl',
        data: '^XA^XZ',
        labels: 7,
        skipped: opts.skipped ?? [],
      };
    if (call.path === '/inventory/label-queue/receive') {
      lines = [
        ...lines.filter((l) => l.id !== 'q4'),
        line({ id: 'q5', skuId: 'sku-4', optionName: '블루', copies: 2 }),
      ];

      return { received: 1, lineIds: ['q5'] };
    }
    if (call.path === '/inventory/label-queue/consume')
      return { consumed: 1, removed: 1 };
    if (call.path === '/inventory/label-queue/delete') return { deleted: 1 };
    if (call.method === 'PATCH') return line({});

    return {};
  };
}

async function openQueue(
  opts: { printer?: boolean; print?: () => Promise<void> } & Parameters<
    typeof server
  >[0] = {}
) {
  const prefs = stationPrefs();
  if (opts.printer !== false) prefs.set(BARCODE_LABEL_PRINTER_KEY, 'usb:zebra');
  const print = vi.fn(opts.print ?? (async () => {}));
  const view = renderStock(server(opts), { prefs, print });
  await screen.findByText('프로 엣지 반영구 디자인 펜슬');
  fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);
  fireEvent.click(
    await screen.findByRole('menuitem', { name: '인쇄대기 목록 4' })
  );
  const box = await screen.findByRole('dialog', { name: '인쇄대기 목록 4줄' });
  await within(box).findByText('블루');

  return { ...view, print, box };
}

const pick = (box: HTMLElement, option: string) =>
  fireEvent.click(within(box).getByLabelText(`펜슬 ${option} 선택`));

const bodyOf = (calls: Call[], path: string) =>
  calls.filter((c) => c.path === path).map((c) => c.body);

describe('바코드 인쇄대기 창', () => {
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

    fireEvent.click(
      within(box).getByRole('button', { name: /선택한 2줄 인쇄/ })
    );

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
  });

  it('라벨 프린터가 없으면 목록에서 빼지 않는다', async () => {
    const { box, calls } = await openQueue({ printer: false });
    pick(box, '화이트');

    fireEvent.click(
      within(box).getByRole('button', { name: /선택한 1줄 인쇄/ })
    );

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

    fireEvent.click(
      within(box).getByRole('button', { name: /선택한 1줄 인쇄/ })
    );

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

    fireEvent.click(
      within(box).getByRole('button', { name: /선택한 2줄 인쇄/ })
    );

    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/consume')).toEqual([
        { items: [{ id: 'q1', copies: 10 }] },
      ])
    );
  });

  it('미입고가 섞이면 먼저 묻고, 입고하고 인쇄하면 입고한 줄로 인쇄한다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '화이트');
    pick(box, '블루');

    fireEvent.click(
      within(box).getByRole('button', { name: /선택한 2줄 인쇄/ })
    );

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
    expect(receive.body).toMatchObject({
      ids: ['q4'],
      warehouseId: 'w-1',
      contractVersion: 2,
    });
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
        { id: 'q5', copies: 2 },
      ],
    });
  });

  it('입고 없이 인쇄하면 입고하지 않고 고른 줄 그대로 인쇄한다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '화이트');
    pick(box, '블루');
    fireEvent.click(
      within(box).getByRole('button', { name: /선택한 2줄 인쇄/ })
    );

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
    fireEvent.click(
      within(box).getByRole('button', { name: /선택한 1줄 인쇄/ })
    );

    const ask = await screen.findByRole('dialog', { name: /먼저 입고할까요/ });
    fireEvent.click(within(ask).getByRole('button', { name: '취소' }));

    expect(
      screen.queryByRole('dialog', { name: /먼저 입고할까요/ })
    ).toBeNull();
    expect(bodyOf(calls, '/inventory/label-queue/receive')).toHaveLength(0);
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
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

  it('선택삭제는 고른 줄을, 전체삭제는 모두 지운다', async () => {
    const { box, calls } = await openQueue();
    pick(box, '블랙');

    fireEvent.click(within(box).getByRole('button', { name: '선택삭제' }));
    await waitFor(() =>
      expect(bodyOf(calls, '/inventory/label-queue/delete')).toEqual([
        { ids: ['q2'] },
      ])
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
    });
    expect(bodyOf(calls, '/inventory/labels/skus')).toHaveLength(0);
  });
});
