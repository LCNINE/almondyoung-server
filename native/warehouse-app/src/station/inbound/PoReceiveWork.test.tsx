import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import type { ExpectedArrivalsResult } from '../../domains/inbound/types';
import {
  press,
  renderStation,
  scan,
  stationPrefs,
  typeHuman,
} from '../outbound/__fixtures__/renderStation';
import {
  BARCODE_LABEL_PRINTER_KEY,
  type PrintRaw,
} from '../../core/hardware/print/labelPrinter';
import { SKU_LABEL_SIZE_KEY } from '../../domains/labels/usePrintLabels';
import { PoReceiveWork } from './PoReceiveWork';

vi.mock('../../domains/inbound/saveFeedback', () => ({
  playInboundSaved: vi.fn(),
  playInboundSaveFailed: vi.fn(),
  primeInboundSaveSound: vi.fn(),
}));

const line = (
  skuId: string,
  skuName: string,
  outstandingQty: number,
  extra: Record<string, unknown> = {}
) => ({
  skuId,
  skuName,
  skuCode: skuId.toUpperCase(),
  orderedQty: outstandingQty,
  receivedQty: 0,
  outstandingQty,
  expectedArrival: null,
  ...extra,
});

const ARRIVALS: ExpectedArrivalsResult = {
  warehouseId: 'w-1',
  totalDocuments: 1,
  totalOutstandingQuantity: 23,
  arrivals: [
    {
      source: 'purchase_order',
      documentId: 'po-1',
      type: 'domestic',
      supplier: { id: 'sup-1', name: '르아리컴퍼니' },
      expectedDate: null,
      totalOutstandingQuantity: 23,
      lines: [
        line('s1', '실크모', 10, {
          barcode: '8801',
          usualLocationCode: 'A-01-08',
        }),
        line('s2', '글루', 3, { barcode: '8802' }),
        line('s3', '패드', 10),
      ],
    },
  ],
};

const SKU_OF: Record<string, string> = {
  '8801': 's1',
  '8802': 's2',
  '8803': 's3',
  '7777': 'other',
};

interface Call {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

async function setup(
  hooks: {
    inspect?: () => Promise<void>;
    lookup?: () => Promise<void>;
    labels?: (body: {
      size: string;
      items: { skuId: string; copies: number }[];
    }) => unknown;
    printer?: boolean;
    arrivals?: () => Promise<void>;
    before?: (runtime: WorkRuntime) => Promise<void>;
    wait?: boolean;
  } = {}
) {
  const print = vi.fn<PrintRaw>(async () => {});
  const calls: Call[] = [];
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path.startsWith('/inventory/expected-arrivals')) {
        await hooks.arrivals?.();

        return ARRIVALS;
      }
      if (o.path.startsWith('/inventory/skus?barcode=')) {
        await hooks.lookup?.();
        const id = SKU_OF[o.path.split('=')[1]];

        return id
          ? [
              {
                id,
                code: id,
                name: id,
                currentStock: 0,
                safetyStock: 0,
                barcodes: [],
              },
            ]
          : [];
      }
      if (o.path === '/inventory/labels/skus') {
        const body = o.body as {
          size: string;
          items: { skuId: string; copies: number }[];
        };

        return (
          hooks.labels?.(body) ?? {
            format: 'zpl',
            data: '^XA^XZ',
            labels: body.items[0].copies,
            skipped: [],
          }
        );
      }
      if (o.path === '/purchase-orders/po-1/inspections') {
        await hooks.inspect?.();
        const lines = (
          o.body as { lines: { skuId: string; countedQty: number }[] }
        ).lines;

        return {
          inspectionId: 'i-1',
          poId: 'po-1',
          receiptId: 'r-1',
          extraReceiptId: null,
          lines: lines.map((item) => ({
            skuId: item.skuId,
            receivedQty: item.countedQty,
            extraQty: 0,
            discrepancy: null,
          })),
        };
      }
      throw new Error(`${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;
  await hooks.before?.(runtime);
  const prefs = stationPrefs(
    hooks.printer === false
      ? {}
      : { [BARCODE_LABEL_PRINTER_KEY]: 'spooler://XP-DT108B' }
  );
  const mount = () =>
    renderStation(
      () => <PoReceiveWork poId="po-1" prefs={prefs} print={print} />,
      {
        runtime,
        prefs,
        path: '/inbound',
      }
    );
  const view = mount();
  if (hooks.wait !== false) await settled();

  return {
    view,
    mount,
    runtime,
    print,
    prefs,
    labelCalls: () =>
      calls.filter((call) => call.path === '/inventory/labels/skus'),
    inspections: () =>
      calls.filter((call) => call.path === '/purchase-orders/po-1/inspections'),
  };
}

const settled = async () => {
  await waitFor(() =>
    expect(document.querySelector('[data-sku-name="실크모"]')).not.toBeNull()
  );
  await waitFor(() =>
    expect(screen.getByRole('region', { name: '발주 입고' })).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );
};

const gate = () => {
  let open: (fail?: boolean) => void = () => {};
  const shut = new Promise<void>((resolve, reject) => {
    open = (fail) => (fail ? reject(new Error('lookup 503')) : resolve());
  });

  return { wait: () => shut, open };
};

const slowWrites = (runtime: WorkRuntime, ms: number) => {
  const original = runtime.store.draft.bind(runtime.store);
  runtime.store.draft = (async (...args: Parameters<typeof original>) => {
    if (args.length > 1) await new Promise((r) => setTimeout(r, ms));

    return original(...args);
  }) as typeof original;
};

const lineOf = (name: string) =>
  screen
    .getByRole('list', { name: '이 발주로 올 상품' })
    .querySelector(`[data-sku-name="${name}"]`) as HTMLElement;

const countOf = (name: string) =>
  lineOf(name).querySelector('[data-col="count"]')?.textContent;

async function scanTimes(code: string, times: number, name: string) {
  const before = Number(countOf(name)?.split('/')[0] ?? 0);
  for (let i = 0; i < times; i += 1) {
    scan(code);
    await waitFor(() =>
      expect(Number(countOf(name)?.split('/')[0])).toBe(before + i + 1)
    );
  }
}

const progress = () => screen.getByRole('status', { name: '진행' }).textContent;

describe('PoReceiveWork', () => {
  it('찍을 때마다 1개씩 늘고 합계가 바뀐다', async () => {
    await setup();
    expect(screen.getByText('상품을 찍으세요')).toBeInTheDocument();
    expect(
      screen.getByText(/입고 · 르아리컴퍼니 · 국내 발주/)
    ).toBeInTheDocument();

    await scanTimes('8802', 3, '글루');
    await scanTimes('8801', 4, '실크모');

    expect(countOf('실크모')).toBe('4 / 10');
    expect(progress()).toBe('7 / 23');
    expect(lineOf('실크모')).toHaveAttribute('aria-current', 'true');
    expect(lineOf('실크모').textContent).toContain('8801 · 평소 선반 A-01-08');
    expect(lineOf('글루').textContent).toContain('다 받음');
    const side = screen.getByRole('region', { name: '지금 받는 상품' });
    expect(
      within(side).getByRole('button', { name: '받은 수 4' })
    ).toBeInTheDocument();
    expect(within(side).getByText(/10개가 와야 해요/)).toBeInTheDocument();
  });

  it('가운데 숫자를 누르면 키패드가 열리고 처음 누른 숫자가 새로 쓴다', async () => {
    await setup();
    await scanTimes('8801', 1, '실크모');

    await userEvent.click(screen.getByRole('button', { name: '받은 수 1' }));
    const pad = screen.getByRole('group', { name: '숫자 키패드' });
    await userEvent.click(within(pad).getByRole('button', { name: '1' }));
    await waitFor(() => expect(countOf('실크모')).toBe('1 / 10'));
    await userEvent.click(within(pad).getByRole('button', { name: '2' }));

    await waitFor(() => expect(countOf('실크모')).toBe('12 / 10'));
    expect(lineOf('실크모').textContent).toContain('2개 더 옴');

    await userEvent.click(within(pad).getByRole('button', { name: '확인' }));
    expect(screen.queryByRole('group', { name: '숫자 키패드' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '하나 빼기' }));
    await waitFor(() => expect(countOf('실크모')).toBe('11 / 10'));
  });

  it('방금 찍은 것 되돌리기는 마지막에 센 줄에서 하나 뺀다', async () => {
    await setup();
    await scanTimes('8801', 2, '실크모');
    await scanTimes('8802', 1, '글루');

    press('F9');
    await waitFor(() => expect(countOf('글루')).toBe('0 / 3'));
    expect(countOf('실크모')).toBe('2 / 10');
  });

  it('덜 왔어요로 사유를 고르면 줄에 붙고 본문에 실린다', async () => {
    const { inspections } = await setup();
    await scanTimes('8801', 4, '실크모');

    press('F11');
    expect(
      await screen.findByText('왜 덜 왔는지 고르세요')
    ).toBeInTheDocument();
    await typeHuman(['5']);
    expect(countOf('실크모')).toBe('4 / 10');
    await typeHuman(['2']);
    await waitFor(() =>
      expect(lineOf('실크모').textContent).toContain('· 파손')
    );

    press('F10');
    expect(
      await screen.findByText(/한 번 더 누르면 받은 만큼 입고해요/)
    ).toBeInTheDocument();
    expect(inspections()).toHaveLength(0);
    press('F10');

    await waitFor(() => expect(inspections()).toHaveLength(1));
    expect(inspections()[0].body).toMatchObject({
      warehouseId: 'w-1',
      lines: [
        { skuId: 's1', countedQty: 4, reason: 'damaged' },
        { skuId: 's2', countedQty: 0, reason: 'not_arrived' },
        { skuId: 's3', countedQty: 0, reason: 'not_arrived' },
      ],
    });
    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();
  });

  it('모두 맞으면 오른쪽 입고 끝내기를 두 번 눌러 보낸다', async () => {
    const { inspections } = await setup();
    await scanTimes('8802', 3, '글루');
    await scanTimes('8801', 1, '실크모');
    await typeHuman(['1', '0']);
    await waitFor(() => expect(countOf('실크모')).toBe('10 / 10'));
    await scanTimes('8803', 1, '패드');
    await typeHuman(['1', '0']);
    await waitFor(() => expect(countOf('패드')).toBe('10 / 10'));

    expect(screen.getByText('모두 받았어요')).toBeInTheDocument();
    const side = screen.getByRole('region', { name: '지금 받는 상품' });
    await userEvent.click(
      within(side).getByRole('button', { name: /입고 끝내기/ })
    );
    expect(inspections()).toHaveLength(0);
    await userEvent.click(
      within(side).getByRole('button', { name: /입고 끝내기/ })
    );

    await waitFor(() => expect(inspections()).toHaveLength(1));
    expect(inspections()[0].body).toMatchObject({
      lines: [
        { skuId: 's1', countedQty: 10 },
        { skuId: 's2', countedQty: 3 },
        { skuId: 's3', countedQty: 10 },
      ],
    });
  });

  it('결과를 모르면 보내는 중으로 잠그고, 다시 열면 같은 키·같은 본문으로 보낸다', async () => {
    let release: () => void = () => {};
    const { inspections, view, mount } = await setup({
      inspect: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    await scanTimes('8801', 2, '실크모');
    press('F10');
    press('F10');
    await waitFor(() => expect(inspections()).toHaveLength(1));
    expect(await screen.findByText(/보내는 중/)).toBeInTheDocument();

    scan('8801');
    await act(async () => {});
    expect(countOf('실크모')).toBe('2 / 10');

    view.unmount();
    mount();
    await act(async () => release());

    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();
    const keys = new Set(inspections().map((call) => call.idempotencyKey));
    expect(keys.size).toBe(1);
  });

  it('완료 화면에서는 끝내기를 다시 눌러도 보내지 않는다', async () => {
    const { inspections } = await setup();
    await scanTimes('8801', 2, '실크모');
    press('F10');
    press('F10');
    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();

    press('F10');
    press('F10');
    scan('8801');
    await act(async () => {});

    expect(inspections()).toHaveLength(1);
  });

  it('조회가 늦게 끝나도 그 뒤에 누른 숫자가 이긴다', async () => {
    let gate: Promise<void> | null = null;
    let open: () => void = () => {};
    await setup({ lookup: () => gate ?? Promise.resolve() });
    gate = new Promise((resolve) => {
      open = resolve;
    });

    scan('8801');
    await typeHuman(['5']);
    await act(async () => open());

    await waitFor(() => expect(countOf('실크모')).toBe('5 / 10'));
    await act(async () => {});
    expect(countOf('실크모')).toBe('5 / 10');
  });

  it('숫자를 누르자마자 끝내도 그 숫자가 본문에 실린다', async () => {
    const { inspections } = await setup();
    await scanTimes('8801', 1, '실크모');
    await typeHuman(['7']);
    press('F10');
    press('F10');

    await waitFor(() => expect(inspections()).toHaveLength(1));
    expect(
      (inspections()[0].body as { lines: unknown[] }).lines[0]
    ).toMatchObject({ skuId: 's1', countedQty: 7 });
  });

  it('발주에 없는 상품을 찍으면 알리고 세지 않는다', async () => {
    await setup();
    scan('7777');

    expect(
      await screen.findByText('이 발주에 없는 상품이에요')
    ).toBeInTheDocument();
    expect(progress()).toBe('0 / 23');
  });

  it('상품 라벨 버튼은 받은 수만큼 장수를 보내고 토스트로 알린다', async () => {
    const { labelCalls, print, prefs } = await setup();
    prefs.set(SKU_LABEL_SIZE_KEY, '30x10');
    await scanTimes('8801', 4, '실크모');

    press('F12');

    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(labelCalls()[0].body).toEqual({
      size: '30x10',
      items: [{ skuId: 's1', copies: 4 }],
    });
    expect(
      await screen.findByText('라벨 4장을 프린터로 보냈어요')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /상품 라벨 4장 출력/ })
    ).toBeInTheDocument();
  });

  it('받은 수가 0 이면 라벨 버튼이 꺼진다', async () => {
    await setup();

    expect(
      screen.getByRole('button', { name: /상품 라벨 0장 출력/ })
    ).toBeDisabled();
  });

  it('받은 수가 201 이면 200장만 보내고 한 번에 200장까지 뽑아요 를 보인다', async () => {
    const { labelCalls } = await setup();
    await scanTimes('8801', 1, '실크모');
    await typeHuman(['2', '0', '1']);
    await waitFor(() => expect(countOf('실크모')).toBe('201 / 10'));

    expect(screen.getByText('한 번에 200장까지 뽑아요')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: /상품 라벨 200장 출력/ })
    );

    await waitFor(() => expect(labelCalls()).toHaveLength(1));
    expect(labelCalls()[0].body).toMatchObject({
      items: [{ skuId: 's1', copies: 200 }],
    });
  });

  it('프린터가 없거나 라벨을 못 만들면 알린다', async () => {
    await setup({ printer: false });
    await scanTimes('8801', 1, '실크모');
    press('F12');

    expect(
      await screen.findByText('라벨 프린터를 설정에서 골라 주세요')
    ).toBeInTheDocument();
  });

  it('바코드가 없어 건너뛰면 그 사유를 알린다', async () => {
    const { print } = await setup({
      labels: (body) => ({
        format: 'zpl',
        data: '',
        labels: 0,
        skipped: [
          { ref: body.items[0].skuId, code: null, reason: 'NO_BARCODE' },
        ],
      }),
    });
    await scanTimes('8801', 1, '실크모');
    press('F12');

    expect(
      await screen.findByText('라벨을 만들지 못했어요 · 등록된 바코드가 없어요')
    ).toBeInTheDocument();
    expect(print).not.toHaveBeenCalled();
  });

  it('라벨을 보내는 동안에는 입고를 끝내지 않고, 화면을 닫은 뒤 온 결과는 알리지 않는다', async () => {
    let open: () => void = () => {};
    const { inspections, view } = await setup({
      labels: (body) =>
        new Promise((resolve) => {
          open = () =>
            resolve({
              format: 'zpl',
              data: '^XA^XZ',
              labels: body.items[0].copies,
              skipped: [],
            });
        }),
    });
    await scanTimes('8801', 1, '실크모');
    press('F12');
    press('F10');
    press('F10');
    await act(async () => {});
    expect(inspections()).toHaveLength(0);

    view.unmount();
    await act(async () => open());

    expect(screen.queryByText(/프린터로 보냈어요/)).toBeNull();
  });

  it('느린 조회 중에 끝내기를 두 번 눌러도 먼저 찍은 것까지 보낸다', async () => {
    let gate: Promise<void> | null = null;
    let open: () => void = () => {};
    const { inspections } = await setup({
      lookup: () => gate ?? Promise.resolve(),
    });
    await scanTimes('8801', 2, '실크모');
    gate = new Promise((resolve) => {
      open = resolve;
    });

    scan('8801');
    press('F10');
    press('F10');
    await act(async () => open());

    await waitFor(() => expect(inspections()).toHaveLength(1));
    expect(
      (inspections()[0].body as { lines: unknown[] }).lines[0]
    ).toMatchObject({ skuId: 's1', countedQty: 3 });
  });

  it('기기에 저장하지 못하면 센 것으로 알리지 않는다', async () => {
    const { runtime } = await setup();
    const store = runtime.store;
    const original = store.draft.bind(store);
    store.draft = (async (...args: Parameters<typeof store.draft>) => {
      if (args.length > 1) throw new Error('disk full');

      return original(...args);
    }) as typeof store.draft;

    scan('8801');

    expect(
      await screen.findByText(
        '기기에 저장하지 못했어요 · 화면의 수를 보고 다시 해 주세요'
      )
    ).toBeInTheDocument();
    expect(countOf('실크모')).toBe('0 / 10');
  });

  it('상한을 넘는 수를 누르면 자르지 않고 알린다', async () => {
    await setup();
    await scanTimes('8801', 1, '실크모');
    await userEvent.click(screen.getByRole('button', { name: '받은 수 1' }));
    await typeHuman(['1', '0', '0', '0', '0', '0']);
    await waitFor(() => expect(countOf('실크모')).toBe('100000 / 10'));

    await typeHuman(['0']);

    expect(
      await screen.findByText('한 번에 999,999개까지 셀 수 있어요')
    ).toBeInTheDocument();
    expect(countOf('실크모')).toBe('100000 / 10');
  });

  it('옛 화면에서 하던 검수가 기기에 남아 있으면 그 화면으로 마저 끝낸다', async () => {
    await setup({
      wait: false,
      before: async (runtime) => {
        await runtime.store.draft('fixture:draft:po-inspect:w-1:po-1', () => ({
          counts: { s1: 3 },
          reasons: {},
          step: 'check',
          submitted: null,
          done: null,
        }));
      },
    });

    expect(await screen.findByText('차이 확인')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '발주 입고' })).toBeNull();
  });

  it('다른 입고 작업의 결과를 모르면 기능키로도 끝내지 않는다', async () => {
    const { runtime, inspections } = await setup();
    await scanTimes('8801', 1, '실크모');
    await runtime.store.begin({
      id: 'other',
      scope: 'fixture',
      resource: '/inbound/simple:w',
      path: '/inbound/simple',
      method: 'POST',
      createdAt: Date.now(),
      bodyJson: JSON.stringify({ barcode: '8802', quantity: 1 }),
    });
    await runtime.store.finish('other', 'uncertain');
    await act(async () => runtime.runner.restore());
    await waitFor(() =>
      expect(screen.getByRole('region', { name: '발주 입고' })).toHaveAttribute(
        'aria-busy',
        'true'
      )
    );

    press('F10');
    press('F10');
    await act(async () => {});

    expect(inspections()).toHaveLength(0);
  });

  it('조회에 실패한 스캔 뒤에 눌러 둔 끝내기는 보내지 않는다', async () => {
    const slow = gate();
    let first = true;
    const { inspections } = await setup({
      lookup: async () => {
        if (!first) return;

        first = false;
        await slow.wait();
      },
    });
    scan('8801');
    press('F10');
    await act(async () => {});
    press('F10');
    await act(async () => {});
    slow.open(true);

    expect(
      await screen.findByText('상품을 확인하지 못했어요. 다시 찍어 주세요')
    ).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(inspections()).toHaveLength(0);
  });

  it('저장이 끝나기 전에 나갔다 다시 들어와 끝내도 찍은 수가 실린다', async () => {
    const { runtime, view, mount, inspections } = await setup();
    slowWrites(runtime, 150);
    scan('8801');
    await act(async () => {});
    view.unmount();
    mount();
    await settled();
    await waitFor(() => expect(countOf('실크모')).toBe('1 / 10'));

    press('F10');
    press('F10');

    await waitFor(() => expect(inspections()).toHaveLength(1));
    expect(
      (inspections()[0].body as { lines: { countedQty: number }[] }).lines[0]
    ).toMatchObject({ countedQty: 1 });
  });

  it('발주를 불러오기 전에 찍으면 없는 상품으로 치지 않는다', async () => {
    const slow = gate();
    await setup({ wait: false, arrivals: () => slow.wait() });
    expect(
      await screen.findByText('발주를 불러오는 중이에요')
    ).toBeInTheDocument();

    scan('8801');
    await act(async () => {});
    slow.open();
    await settled();

    expect(screen.queryByText('이 발주에 없는 상품이에요')).toBeNull();
    expect(countOf('실크모')).toBe('0 / 10');
  });

  it('발주를 불러오지 못하면 알리고 다시 불러올 수 있다', async () => {
    let down = true;
    await setup({
      wait: false,
      arrivals: async () => {
        if (down) throw new Error('arrivals 503');
      },
    });
    expect(
      await screen.findByText('발주를 불러오지 못했어요', undefined, {
        timeout: 4000,
      })
    ).toBeInTheDocument();

    down = false;
    await userEvent.click(
      screen.getByRole('button', { name: '다시 불러오기' })
    );

    await settled();
  });

  it('조회 중에 누른 라벨 출력은 방금 찍은 상품으로 뽑는다', async () => {
    const slow = gate();
    let hold = false;
    const { labelCalls } = await setup({
      lookup: async () => {
        if (hold) await slow.wait();
      },
    });
    await scanTimes('8801', 2, '실크모');
    hold = true;
    scan('8802');
    press('F12');
    slow.open();

    await waitFor(() => expect(labelCalls()).toHaveLength(1));
    expect(labelCalls()[0].body).toMatchObject({
      items: [{ skuId: 's2', copies: 1 }],
    });
  });

  it('완료 화면에서 Esc 로 나가면 다시 열 때 새로 센다', async () => {
    const { view, mount } = await setup();
    await scanTimes('8802', 3, '글루');
    press('F10');
    press('F10');
    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();

    press('Escape');
    await act(async () => {});
    view.unmount();
    mount();
    await settled();

    expect(screen.queryByText('입고 검수 완료')).toBeNull();
    expect(countOf('글루')).toBe('0 / 3');
  });

  it('첫 스캔을 조회하는 중에 누른 되돌리기도 그 스캔을 뺀다', async () => {
    const slow = gate();
    await setup({ lookup: () => slow.wait() });
    scan('8801');
    await act(async () => {});
    press('F9');
    slow.open();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));

    expect(countOf('실크모')).toBe('0 / 10');
  });

  it('기기에 저장된 작업을 읽지 못하면 알리고 다시 읽을 수 있다', async () => {
    let broken = true;
    await setup({
      wait: false,
      before: async (runtime) => {
        const original = runtime.store.draft.bind(runtime.store);
        runtime.store.draft = (async (...args: Parameters<typeof original>) => {
          if (
            broken &&
            args.length === 1 &&
            String(args[0]).includes('po-receive')
          )
            throw new Error('disk');

          return original(...args);
        }) as typeof original;
      },
    });
    expect(
      await screen.findByText('기기에 저장된 작업을 읽지 못했어요')
    ).toBeInTheDocument();

    broken = false;
    await userEvent.click(screen.getByRole('button', { name: '다시 읽기' }));

    await settled();
  });

  it('보낼 내용을 기기에 저장하지 못하면 알리고 보내지 않는다', async () => {
    const { runtime, inspections } = await setup();
    await scanTimes('8802', 3, '글루');
    const original = runtime.store.draft.bind(runtime.store);
    runtime.store.draft = (async (...args: Parameters<typeof original>) => {
      if (args.length > 1) throw new Error('disk full');

      return original(...args);
    }) as typeof original;

    press('F10');
    press('F10');

    expect(
      await screen.findByText('기기에 저장하지 못했어요 · 다시 눌러 주세요')
    ).toBeInTheDocument();
    expect(inspections()).toHaveLength(0);
  });

  it('키패드 숫자 저장이 느려도 확인 전에 누른 숫자는 이어 붙는다', async () => {
    const { runtime } = await setup();
    await scanTimes('8801', 1, '실크모');
    slowWrites(runtime, 60);
    await userEvent.click(screen.getByRole('button', { name: '받은 수 1' }));
    const pad = screen.getByRole('group', { name: '숫자 키패드' });

    await userEvent.click(within(pad).getByRole('button', { name: '1' }));
    await userEvent.click(within(pad).getByRole('button', { name: '2' }));
    await userEvent.click(within(pad).getByRole('button', { name: '확인' }));

    await waitFor(() => expect(countOf('실크모')).toBe('12 / 10'));
  });

  it('옛 화면 작업을 읽지 못하면 새로 시작하지 않고 다시 읽게 한다', async () => {
    let broken = true;
    await setup({
      wait: false,
      before: async (runtime) => {
        const original = runtime.store.draft.bind(runtime.store);
        runtime.store.draft = (async (...args: Parameters<typeof original>) => {
          if (
            broken &&
            args.length === 1 &&
            String(args[0]).includes('po-inspect')
          )
            throw new Error('disk');

          return original(...args);
        }) as typeof original;
      },
    });
    expect(
      await screen.findByText('기기에 저장된 작업을 읽지 못했어요')
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '발주 입고' })).toBeNull();

    broken = false;
    await userEvent.click(screen.getByRole('button', { name: '다시 읽기' }));

    await settled();
  });

  it('옛 화면에서 0개로 확인만 해 둔 작업도 옛 화면으로 마저 끝낸다', async () => {
    await setup({
      wait: false,
      before: async (runtime) => {
        await runtime.store.draft('fixture:draft:po-inspect:w-1:po-1', () => ({
          counts: { s1: 0 },
          reasons: {},
          step: 'diff',
          submitted: null,
          done: null,
        }));
      },
    });

    expect(await screen.findByText('차이 확인')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '발주 입고' })).toBeNull();
  });

  it('조회에 실패한 스캔 뒤에 찍은 다른 상품은 그대로 센다', async () => {
    const slow = gate();
    let first = true;
    await setup({
      lookup: async () => {
        if (!first) return;

        first = false;
        await slow.wait();
      },
    });
    scan('8801');
    scan('8802');
    scan('8802');
    slow.open(true);

    expect(
      await screen.findByText('상품을 확인하지 못했어요. 다시 찍어 주세요')
    ).toBeInTheDocument();
    await waitFor(() => expect(countOf('글루')).toBe('2 / 3'));
    expect(countOf('실크모')).toBe('0 / 10');
  });

  it('다른 입고 작업의 결과를 모르면 라벨도 뽑지 않는다', async () => {
    const { runtime, labelCalls } = await setup();
    await scanTimes('8801', 1, '실크모');
    await runtime.store.begin({
      id: 'other',
      scope: 'fixture',
      resource: '/inbound/simple:w',
      path: '/inbound/simple',
      method: 'POST',
      createdAt: Date.now(),
      bodyJson: JSON.stringify({ barcode: '8802', quantity: 1 }),
    });
    await runtime.store.finish('other', 'uncertain');
    await act(async () => runtime.runner.restore());
    await waitFor(() =>
      expect(screen.getByRole('region', { name: '발주 입고' })).toHaveAttribute(
        'aria-busy',
        'true'
      )
    );

    press('F12');
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

    expect(labelCalls()).toHaveLength(0);
  });
});
