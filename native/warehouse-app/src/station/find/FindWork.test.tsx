import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  BARCODE_LABEL_PRINTER_KEY,
  type PrintRaw,
} from '../../core/hardware/print/labelPrinter';
import {
  ApiError,
  ConflictError,
  type ApiClient,
} from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import type { LocationContentItem } from '../../domains/movement/types';
import type { StockDetailRow } from '../../domains/inventory/types';
import {
  press,
  renderStation,
  scan,
  stationPrefs,
  typeHuman,
} from '../outbound/__fixtures__/renderStation';
import { FindWork } from './FindWork';

const SHELVES: Record<string, { id: string; code: string }> = {
  'A-01-01': { id: 'loc-a', code: 'A-01-01' },
  'B-01-01': { id: 'loc-b', code: 'B-01-01' },
  'E-09-09': { id: 'loc-e', code: 'E-09-09' },
  'IN-01': { id: 'zone-1', code: 'IN-01' },
};

const SKUS: Record<string, { id: string; name: string; code: string }> = {
  '8801': { id: 's1', name: '실크모', code: 'S1' },
  '8802': { id: 's2', name: '다크 브라운', code: 'S2' },
  '8809': { id: 's9', name: '어디에도 없는 것', code: 'S9' },
};

const line = (
  skuId: string,
  skuName: string,
  quantity: number,
  extra: Partial<LocationContentItem> = {}
): LocationContentItem => ({
  skuId,
  skuCode: skuId.toUpperCase(),
  skuName,
  stockState: 'ON_HAND',
  quantity,
  inboundPendingQty: 0,
  generallyMovableQty: quantity,
  imageFileIds: [],
  barcode: `88${skuId}`,
  ...extra,
});

const CONTENTS: Record<string, LocationContentItem[]> = {
  'loc-a': [
    line('s1', '실크모', 20, { generallyMovableQty: 18 }),
    line('s2', '다크 브라운', 35),
    line('s3', '다크 브라운 J컬', 1, { generallyMovableQty: 0 }),
    line('s4', '깨진 것', 2, { stockState: 'DEFECTIVE' }),
  ],
  'loc-b': [line('s1', '실크모', 25)],
  'loc-e': [line('s4', '깨진 것', 3, { stockState: 'DEFECTIVE' })],
  'zone-1': [line('s9', '어디에도 없는 것', 1), line('s2', '다크 브라운', 4)],
};

const detail = (
  locationId: string,
  locationCode: string,
  quantity: number,
  stockState = 'ON_HAND'
): StockDetailRow => ({ locationId, locationCode, stockState, quantity });

const STOCK: Record<string, StockDetailRow[]> = {
  s1: [detail('loc-a', 'A-01-01', 20), detail('loc-b', 'B-01-01', 25)],
  s2: [
    detail('loc-a', 'A-01-01', 35),
    detail('zone-1', 'IN-01', 4),
    detail('loc-b', 'B-01-01', 0),
  ],
  s3: [detail('loc-a', 'A-01-01', 1)],
  s9: [detail('zone-1', 'IN-01', 1)],
};

interface AdjustBody {
  skuId: string;
  locationId: string;
  delta: number;
  reason: string;
  expectedQuantity?: number;
}

interface MoveBody {
  warehouseId: string;
  lines: {
    skuId: string;
    fromLocationId: string;
    toLocationId: string;
    quantity: number;
    memo?: string;
  }[];
}

interface Call {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

async function setup(
  hooks: {
    oldCore?: boolean;
    contentsFail?: boolean;
    contentsGate?: (id: string) => Promise<void> | undefined;
    shelfGate?: (code: string) => Promise<void> | undefined;
    stockAdjust?: boolean;
    capable?: boolean;
    printer?: boolean;
    move?: (body: MoveBody) => Promise<void> | void;
    labels?: (path: string) => {
      data: string;
      labels: number;
      skipped: unknown[];
    };
    adjust?: (
      body: AdjustBody,
      shelf: LocationContentItem[]
    ) => Promise<void> | void;
  } = {}
) {
  const calls: Call[] = [];
  const shelves = structuredClone(CONTENTS);
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path === '/movement/move') {
        const body = o.body as MoveBody;
        await hooks.move?.(body);
        for (const moved of body.lines) {
          const from = shelves[moved.fromLocationId]?.find(
            (item) => item.skuId === moved.skuId
          );
          if (from) {
            from.quantity -= moved.quantity;
            from.generallyMovableQty -= moved.quantity;
          }
        }

        return {};
      }
      if (o.path.startsWith('/inventory/labels/')) {
        return (
          hooks.labels?.(o.path) ?? { data: '^XA^XZ', labels: 1, skipped: [] }
        );
      }
      if (o.path === '/inventory/stocks/adjust') {
        const body = o.body as AdjustBody;
        const shelf = shelves[body.locationId] ?? [];
        await hooks.adjust?.(body, shelf);
        const row = shelf.find(
          (item) => item.skuId === body.skuId && item.stockState === 'ON_HAND'
        );
        if (row) row.quantity += body.delta;

        return { eventId: 'e1' };
      }
      if (o.path.startsWith('/locations/warehouses/')) {
        const qs = new URLSearchParams(o.path.split('?')[1]);
        const search = qs.get('search') ?? '';
        if (search === 'ERR') throw new ApiError('GET → 503', 503);

        await hooks.shelfGate?.(search);

        const found = SHELVES[search];
        const system = found?.id.startsWith('zone');
        const visible =
          found && !(system && qs.get('isSystem') === 'false') ? [found] : [];

        return { items: visible, total: visible.length };
      }
      if (o.path.startsWith('/inventory/skus?barcode=')) {
        const sku = SKUS[o.path.split('=')[1]];

        return sku
          ? [{ ...sku, currentStock: 0, safetyStock: 0, imageFileIds: [] }]
          : [];
      }
      const contents = /^\/inventory\/stocks\/location\/([^/?]+)$/.exec(o.path);
      if (contents) {
        if (hooks.contentsFail) throw new ApiError('GET → 503', 503);

        const id = contents[1];
        await hooks.contentsGate?.(id);
        const code = Object.values(SHELVES).find((s) => s.id === id)?.code;
        const items = (shelves[id] ?? []).map((item) => {
          if (!hooks.oldCore) return item;

          const { imageFileIds: _i, barcode: _b, ...rest } = item;

          return rest;
        });

        return { locationId: id, locationCode: code, warehouseId: 'w1', items };
      }
      const stock = /^\/inventory\/stocks\/sku\/([^/]+)\/warehouse\//.exec(
        o.path
      );
      if (stock) return { summary: null, details: STOCK[stock[1]] ?? [] };

      throw new Error(`${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = {
    ...createTestWorkRuntime(client),
    getCapabilities: async () => ({
      inboundWorkflowConsistency: hooks.capable !== false,
    }),
    getPermissions: async () =>
      hooks.stockAdjust === false ? { stockAdjust: false } : {},
  } as unknown as WorkRuntime;
  const print = vi.fn<PrintRaw>(async () => {});
  const prefs = stationPrefs(
    hooks.printer === false
      ? {}
      : { [BARCODE_LABEL_PRINTER_KEY]: 'spooler://XP-DT108B' }
  );
  const view = renderStation(() => <FindWork prefs={prefs} print={print} />, {
    runtime,
    prefs,
    path: '/inventory',
  });

  await waitFor(() =>
    expect(screen.getByRole('region', { name: '찾기' })).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );

  return {
    view,
    calls,
    print,
    moves: () => calls.filter((call) => call.path === '/movement/move'),
    labelCalls: () =>
      calls.filter((call) => call.path.startsWith('/inventory/labels/')),
    adjusts: () =>
      calls.filter((call) => call.path === '/inventory/stocks/adjust'),
  };
}

const shelfList = () => screen.getByRole('list', { name: '선반의 상품' });

const rowOf = (name: string) =>
  shelfList().querySelector(`[data-sku-name="${name}"]`) as HTMLElement | null;

const side = () => screen.getByRole('region', { name: '고른 상품' });

const openShelf = async (code: string) => {
  scan(code);
  await waitFor(() =>
    expect(
      screen.getByText(`찾기 · 선반 ${code}을 찍었어요`)
    ).toBeInTheDocument()
  );
};

describe('FindWork', () => {
  it('처음에는 상품이나 선반을 찍으라고 하고 왼쪽은 선반을 찍으라는 안내다', async () => {
    await setup();

    expect(screen.getByText('상품이나 선반을 찍으세요')).toBeInTheDocument();
    expect(
      screen.getByText('선반을 찍으면 그 선반의 상품이 나와요')
    ).toBeInTheDocument();
  });

  it('선반을 찍으면 그 선반의 판매 가능 상품과 합계가 보이고 첫 줄을 고른다', async () => {
    await setup();

    await openShelf('A-01-01');

    await waitFor(() => expect(rowOf('실크모')).not.toBeNull());
    expect(screen.getByText('A-01-01에 있는 상품')).toBeInTheDocument();
    expect(screen.getByTestId('shelf-total')).toHaveTextContent('56');
    expect(screen.getByText('개 · 3종')).toBeInTheDocument();
    expect(rowOf('깨진 것')).toBeNull();
    expect(rowOf('실크모')).toHaveAttribute('aria-current', 'true');
    expect(rowOf('실크모')).toHaveTextContent('88s1');
    await waitFor(() =>
      expect(within(side()).getByText('실크모')).toBeInTheDocument()
    );
  });

  it('상품을 찍으면 오른쪽에 모두 몇 개 몇 곳인지와 선반별 수가 보인다', async () => {
    await setup();
    await openShelf('A-01-01');

    scan('8801');

    await waitFor(() =>
      expect(
        screen.getByText('찾기 · 상품 실크모을 찍었어요')
      ).toBeInTheDocument()
    );
    await waitFor(() =>
      expect(
        within(side()).getByText('모두 45개 · 선반 2곳')
      ).toBeInTheDocument()
    );
    const here = within(side()).getByRole('button', { name: /A-01-01/ });
    expect(here).toHaveTextContent('지금 보는 선반');
    expect(here).toHaveTextContent('20');
    expect(
      within(side()).getByRole('button', { name: /B-01-01/ })
    ).toHaveTextContent('25');
    expect(rowOf('실크모')).toHaveAttribute('aria-current', 'true');
  });

  it('선반 없이 상품만 찍으면 왼쪽은 선반을 찍으라는 안내 그대로다', async () => {
    await setup();

    scan('8801');

    await waitFor(() =>
      expect(
        within(side()).getByText('모두 45개 · 선반 2곳')
      ).toBeInTheDocument()
    );
    expect(
      screen.getByText('선반을 찍으면 그 선반의 상품이 나와요')
    ).toBeInTheDocument();
  });

  it('다른 선반을 찍으면 고른 상품이 그 선반에 있을 때 그 줄을 고른다', async () => {
    await setup();
    await openShelf('A-01-01');
    await waitFor(() => expect(rowOf('다크 브라운')).not.toBeNull());
    await userEvent.click(rowOf('다크 브라운') as HTMLElement);

    await openShelf('IN-01');

    await waitFor(() =>
      expect(rowOf('다크 브라운')).toHaveAttribute('aria-current', 'true')
    );
  });

  it('오른쪽 선반 줄을 누르면 그 선반이 왼쪽에 열린다(시스템 칸도)', async () => {
    await setup();
    scan('8802');
    await waitFor(() =>
      expect(
        within(side()).getByText('모두 39개 · 선반 2곳')
      ).toBeInTheDocument()
    );

    await userEvent.click(
      within(side()).getByRole('button', { name: /IN-01/ })
    );

    await waitFor(() =>
      expect(screen.getByText('IN-01에 있는 상품')).toBeInTheDocument()
    );
    await waitFor(() =>
      expect(rowOf('다크 브라운')).toHaveAttribute('aria-current', 'true')
    );
  });

  it('빈 선반, 찾지 못한 코드, 선반 조회 실패를 가른다', async () => {
    await setup();

    await openShelf('E-09-09');
    await waitFor(() =>
      expect(screen.getByText('이 선반은 비어 있어요')).toBeInTheDocument()
    );
    expect(screen.getByTestId('shelf-total')).toHaveTextContent('0');

    scan('nope');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '찾지 못했어요 · 다시 찍어 주세요'
      )
    );

    scan('ERR');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '선반을 찾지 못했어요 · 다시 찍어 주세요'
      )
    );
  });

  it('선반 내용을 못 읽으면 그렇게 알린다', async () => {
    await setup({ contentsFail: true });

    await openShelf('A-01-01');

    await waitFor(() =>
      expect(
        screen.getByText('선반의 상품을 불러오지 못했어요')
      ).toBeInTheDocument()
    );
  });

  it('↑↓ 로 왼쪽 줄을 고른다', async () => {
    await setup();
    await openShelf('A-01-01');
    await waitFor(() =>
      expect(rowOf('실크모')).toHaveAttribute('aria-current', 'true')
    );

    await typeHuman(['ArrowDown']);
    await waitFor(() =>
      expect(rowOf('다크 브라운')).toHaveAttribute('aria-current', 'true')
    );

    await typeHuman(['ArrowDown', 'ArrowDown', 'ArrowUp']);
    await waitFor(() =>
      expect(rowOf('다크 브라운')).toHaveAttribute('aria-current', 'true')
    );
  });

  it('옛 core 응답이면 바코드 자리에 skuCode 가 보인다', async () => {
    await setup({ oldCore: true });

    await openShelf('A-01-01');

    await waitFor(() => expect(rowOf('실크모')).toHaveTextContent('S1'));
  });

  it('선반 내용이 늦게 와도 그사이 찍은 상품을 첫 줄로 덮지 않는다', async () => {
    let release: () => void = () => undefined;
    await setup({
      contentsGate: (id) =>
        id === 'loc-a'
          ? new Promise<void>((resolve) => {
              release = resolve;
            })
          : undefined,
    });

    await openShelf('A-01-01');
    scan('8809');
    await waitFor(() =>
      expect(
        screen.getByText('찾기 · 상품 어디에도 없는 것을 찍었어요')
      ).toBeInTheDocument()
    );
    release();

    await waitFor(() => expect(rowOf('실크모')).not.toBeNull());
    expect(within(side()).getByText('어디에도 없는 것')).toBeInTheDocument();
    expect(rowOf('실크모')).not.toHaveAttribute('aria-current');
  });

  it('스캔 조회 중에 다른 선반을 누르면 늦게 끝난 스캔이 그 선반을 되돌리지 않는다', async () => {
    let release: () => void = () => undefined;
    await setup({
      shelfGate: (code) =>
        code === 'A-01-01'
          ? new Promise<void>((resolve) => {
              release = resolve;
            })
          : undefined,
    });
    scan('8801');
    await waitFor(() =>
      expect(
        within(side()).getByText('모두 45개 · 선반 2곳')
      ).toBeInTheDocument()
    );

    scan('A-01-01');
    await userEvent.click(
      within(side()).getByRole('button', { name: /B-01-01/ })
    );
    await waitFor(() =>
      expect(screen.getByText('B-01-01에 있는 상품')).toBeInTheDocument()
    );
    release();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('B-01-01에 있는 상품')).toBeInTheDocument();
  });

  describe('수 고치기', () => {
    const countButton = (name: string) =>
      within(rowOf(name) as HTMLElement).getByRole('button', {
        name: /개 고치기$/,
      });
    const dialog = () =>
      screen.getByRole('dialog', { name: '수량을 고치는 사유' });
    const saveButton = () =>
      within(dialog()).getByRole('button', { name: /개로 저장/ });

    const openSilk = async () => {
      await openShelf('A-01-01');
      await waitFor(() => expect(rowOf('실크모')).not.toBeNull());
      await waitFor(() => expect(countButton('실크모')).toBeEnabled());
      await userEvent.click(countButton('실크모'));
    };

    it('수량을 누르면 창이 열리고 키로 새 수를 넣는다 · 사유를 고르기 전과 수가 그대로일 때는 저장이 꺼진다', async () => {
      await setup();
      await openSilk();

      expect(screen.getByText('A-01-01에 있는 상품')).toBeInTheDocument();
      expect(
        screen.getByText('· 숫자를 누르면 고칠 수 있어요')
      ).toBeInTheDocument();
      expect(dialog()).toHaveTextContent('그대로예요');
      expect(saveButton()).toBeDisabled();

      await typeHuman(['1', '8']);

      expect(dialog()).toHaveTextContent('20→18개 · 2개 줄어요');
      expect(saveButton()).toHaveTextContent('18개로 저장');
      expect(saveButton()).toBeDisabled();

      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );
      expect(saveButton()).toBeEnabled();

      await userEvent.click(
        within(dialog()).getByRole('button', { name: '처음 수' })
      );
      expect(dialog()).toHaveTextContent('20→20개 · 그대로예요');
      expect(saveButton()).toBeDisabled();
    });

    it('분실을 고르고 저장하면 기대 수량과 함께 보내고 토스트를 띄운 뒤 다시 읽은 수를 보인다', async () => {
      const { adjusts } = await setup();
      await openSilk();
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );

      await userEvent.click(saveButton());

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          '실크모 A-01-01 18개로 고쳤어요'
        )
      );
      expect(adjusts()).toHaveLength(1);
      expect(adjusts()[0].body).toMatchObject({
        skuId: 's1',
        warehouseId: expect.any(String),
        locationId: 'loc-a',
        delta: -2,
        reason: '분실',
        expectedQuantity: 20,
      });
      expect(
        screen.queryByRole('dialog', { name: '수량을 고치는 사유' })
      ).toBeNull();
      await waitFor(() =>
        expect(
          rowOf('실크모')?.querySelector('[data-col="count"]')
        ).toHaveTextContent('18')
      );
    });

    it('창 안에서 ←→ 로 사유를 고르고 Enter 로 저장하며 Esc 로 그만둔다', async () => {
      const { adjusts } = await setup();
      await openSilk();

      await typeHuman(['Escape']);
      expect(
        screen.queryByRole('dialog', { name: '수량을 고치는 사유' })
      ).toBeNull();
      expect(adjusts()).toHaveLength(0);

      await userEvent.click(countButton('실크모'));
      await typeHuman(['2', '5', 'ArrowRight', 'ArrowRight', 'ArrowRight']);
      expect(
        within(dialog()).getByRole('button', { name: '발견' })
      ).toHaveAttribute('aria-pressed', 'true');
      await typeHuman(['ArrowLeft']);
      expect(
        within(dialog()).getByRole('button', { name: '분실' })
      ).toHaveAttribute('aria-pressed', 'true');

      await typeHuman(['Enter']);

      await waitFor(() => expect(adjusts()).toHaveLength(1));
      expect(adjusts()[0].body).toMatchObject({ delta: 5, reason: '분실' });
    });

    it('↑↓ 로 고른 줄에서 Enter 를 누르면 그 줄의 창이 열린다', async () => {
      await setup();
      await openShelf('A-01-01');
      await waitFor(() => expect(countButton('실크모')).toBeEnabled());

      await typeHuman(['ArrowDown', 'Enter']);

      expect(dialog()).toHaveTextContent('다크 브라운 · 선반 A-01-01');
      expect(dialog()).toHaveTextContent('35→35개');
    });

    it('그사이 수가 바뀌었다는 거절이면 다시 읽은 수를 처음 수로 둔다', async () => {
      await setup({
        adjust: (_body, shelf) => {
          const row = shelf.find((item) => item.skuId === 's1');
          if (row) row.quantity = 25;

          throw new ConflictError('changed', 'STOCK_QUANTITY_CHANGED');
        },
      });
      await openSilk();
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );

      await userEvent.click(saveButton());

      await waitFor(() =>
        expect(within(dialog()).getByRole('alert')).toHaveTextContent(
          '그사이 수가 25개로 바뀌었어요 · 다시 확인해 주세요'
        )
      );
      expect(dialog()).toHaveTextContent('25→25개');
    });

    it.each([
      [
        new ConflictError('batch', 'BATCH_CONTROLLED_STOCK'),
        '출고 작업에 잡힌 수라 더 줄일 수 없어요',
      ],
      [
        new ConflictError('inbound', 'INBOUND_ORIGIN_STOCK_PROTECTED'),
        '아직 적치하지 않은 입고 수라 줄일 수 없어요',
      ],
      [
        new ConflictError(
          '주문이 잡아 둔 재고라 줄일 수 없습니다(창고 재고 20, 줄일 수량 2, 작업 중 예약 19).',
          'Conflict'
        ),
        '작업 중인 주문이 잡아 둔 수라 줄일 수 없어요 · 실사로 맞춰 주세요',
      ],
    ])('거절 %#: 그 까닭을 창에 보인다', async (error, text) => {
      await setup({
        adjust: () => {
          throw error;
        },
      });
      await openSilk();
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );

      await userEvent.click(saveButton());

      await waitFor(() =>
        expect(within(dialog()).getByRole('alert')).toHaveTextContent(text)
      );
    });

    it('거절 뒤 다시 누르면 새 멱등 키로 보내고, 보내는 동안 두 번 눌러도 요청은 하나다', async () => {
      let release: () => void = () => undefined;
      let first = true;
      const { adjusts } = await setup({
        adjust: async () => {
          if (first) {
            first = false;
            throw new ConflictError('batch', 'BATCH_CONTROLLED_STOCK');
          }
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      });
      await openSilk();
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );
      await userEvent.click(saveButton());
      await waitFor(() =>
        expect(within(dialog()).getByRole('alert')).toBeInTheDocument()
      );

      await userEvent.click(saveButton());
      await typeHuman(['Enter']);
      await waitFor(() => expect(adjusts()).toHaveLength(2));
      release();

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('18개로 고쳤어요')
      );
      expect(adjusts()).toHaveLength(2);
      expect(adjusts()[1].idempotencyKey).not.toBe(adjusts()[0].idempotencyKey);
    });

    it('재고 조정 권한이 없으면 수는 글자로 보이고 고칠 수 있다는 말이 없다', async () => {
      await setup({ stockAdjust: false });
      await openShelf('A-01-01');
      await waitFor(() => expect(rowOf('실크모')).not.toBeNull());

      expect(
        within(rowOf('실크모') as HTMLElement).queryByRole('button', {
          name: /개 고치기$/,
        })
      ).toBeNull();
      expect(screen.queryByText('· 숫자를 누르면 고칠 수 있어요')).toBeNull();
    });

    it('조정 결과를 모르는 작업이 있으면 수량 버튼이 꺼진다', async () => {
      await setup({
        adjust: () => {
          throw new Error('network');
        },
      });
      await openSilk();
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );

      await userEvent.click(saveButton());

      await waitFor(() => expect(countButton('다크 브라운')).toBeDisabled());
    });

    it('창이 열려 있을 때 스캔은 무시한다', async () => {
      await setup();
      await openSilk();

      scan('B-01-01');

      expect(dialog()).toBeInTheDocument();
      expect(screen.getByText('A-01-01에 있는 상품')).toBeInTheDocument();
    });

    it('선반 조회가 늦게 끝나도 열어 둔 창은 처음 선반의 수를 고친다', async () => {
      let release: () => void = () => undefined;
      const { adjusts } = await setup({
        shelfGate: (code) =>
          code === 'B-01-01'
            ? new Promise<void>((resolve) => {
                release = resolve;
              })
            : undefined,
      });
      await openSilk();
      await typeHuman(['Escape']);

      scan('B-01-01');
      await userEvent.click(countButton('실크모'));
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.getByText('A-01-01에 있는 상품')).toBeInTheDocument();
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );
      await userEvent.click(saveButton());

      await waitFor(() => expect(adjusts()).toHaveLength(1));
      expect(adjusts()[0].body).toMatchObject({ locationId: 'loc-a' });
    });

    it('창이 열리면 초점이 창 안으로 가고 Enter 는 저장만 한다', async () => {
      const { adjusts } = await setup();
      await openSilk();

      expect(dialog()).toContainElement(document.activeElement as HTMLElement);

      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '처음 수' })
      );
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '처음 수' })
      );
      await typeHuman(['1', '8']);
      await userEvent.keyboard('{Enter}');

      await waitFor(() => expect(adjusts()).toHaveLength(1));
      expect(adjusts()[0].body).toMatchObject({ delta: -2 });
    });

    it('Tab 으로 저장 버튼에 간 뒤 Enter 를 누르면 한 번 저장한다', async () => {
      const { adjusts } = await setup();
      await openSilk();
      await typeHuman(['1', '8']);
      await userEvent.click(
        within(dialog()).getByRole('button', { name: '분실' })
      );

      saveButton().focus();
      await userEvent.keyboard('{Enter}');

      await waitFor(() => expect(adjusts()).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(adjusts()).toHaveLength(1);
    });

    it('창을 Esc 로 닫으면 초점이 수량 버튼으로 돌아온다', async () => {
      await setup();
      await openSilk();

      await userEvent.keyboard('{Escape}');
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: '수량을 고치는 사유' })
        ).toBeNull()
      );
      expect(document.activeElement).toBe(countButton('실크모'));
    });

    it('999,999 를 넘는 수는 받지 않는다', async () => {
      await setup();
      await openSilk();

      await typeHuman(['9', '9', '9', '9', '9', '9', '9']);

      expect(dialog()).toHaveTextContent('20→999999개');
    });
  });

  describe('옮기기·라벨·실사', () => {
    const actionButton = (name: RegExp) => screen.getByRole('button', { name });

    const openSilkShelf = async () => {
      await openShelf('A-01-01');
      await waitFor(() =>
        expect(rowOf('실크모')).toHaveAttribute('aria-current', 'true')
      );
      await waitFor(() =>
        expect(actionButton(/^다른 선반으로 옮기기/)).toBeEnabled()
      );
    };

    it('F8 을 누르면 옮길 수(일반 이동 가능 수)로 키패드가 열리고 상한도 그 수다', async () => {
      await setup();
      await openSilkShelf();

      press('F8');

      await waitFor(() =>
        expect(
          screen.getByText('옮길 선반을 찍으세요 · 18개')
        ).toBeInTheDocument()
      );
      expect(
        screen.getByRole('group', { name: '숫자 키패드' })
      ).toBeInTheDocument();

      await typeHuman(['5']);
      expect(
        screen.getByText('옮길 선반을 찍으세요 · 5개')
      ).toBeInTheDocument();

      await typeHuman(['9']);
      expect(
        screen.getByText('옮길 선반을 찍으세요 · 18개')
      ).toBeInTheDocument();
    });

    it('선반을 찍으면 그 선반으로 옮기고 토스트를 띄운다', async () => {
      const { moves } = await setup();
      await openSilkShelf();
      press('F8');
      await typeHuman(['5']);

      scan('B-01-01');

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'A-01-01 → B-01-01 · 5개 옮겼어요'
        )
      );
      expect(moves()).toHaveLength(1);
      expect(moves()[0]).toMatchObject({
        body: {
          lines: [
            {
              skuId: 's1',
              fromLocationId: 'loc-a',
              toLocationId: 'loc-b',
              quantity: 5,
              memo: '재배치',
            },
          ],
        },
      });
      expect(screen.getByText('상품이나 선반을 찍으세요')).toBeInTheDocument();
      await waitFor(() =>
        expect(
          rowOf('실크모')?.querySelector('[data-col="count"]')
        ).toHaveTextContent('15')
      );
    });

    it('보내는 동안 다시 찍어도 요청은 하나이고, 거절 뒤 다시 찍으면 새 멱등 키로 보낸다', async () => {
      let release: () => void = () => undefined;
      let first = true;
      const { moves } = await setup({
        move: async () => {
          if (first) {
            first = false;
            throw new ConflictError(
              'inactive',
              'MOVEMENT_DESTINATION_INACTIVE'
            );
          }
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      });
      await openSilkShelf();
      press('F8');

      scan('B-01-01');
      await waitFor(() =>
        expect(screen.getByRole('alert')).toBeInTheDocument()
      );
      expect(
        screen.getByText('옮길 선반을 찍으세요 · 18개')
      ).toBeInTheDocument();

      scan('B-01-01');
      await waitFor(() => expect(moves()).toHaveLength(2));
      scan('B-01-01');
      release();

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('18개 옮겼어요')
      );
      expect(moves()).toHaveLength(2);
      expect(moves()[1].idempotencyKey).not.toBe(moves()[0].idempotencyKey);
    });

    it('서버가 이동을 지원하지 않으면 F8 이 꺼지고 업데이트 안내가 보인다', async () => {
      await setup({ capable: false });
      await openShelf('A-01-01');
      await waitFor(() =>
        expect(rowOf('실크모')).toHaveAttribute('aria-current', 'true')
      );

      await waitFor(() =>
        expect(
          screen.getByText('앱과 서버 업데이트를 확인한 뒤 다시 시도해 주세요.')
        ).toBeInTheDocument()
      );
      expect(actionButton(/^다른 선반으로 옮기기/)).toBeDisabled();
    });

    it('같은 선반이면 같은 선반이라 하고, 상품을 찍으면 선반을 찍으라 하며, Esc 는 옮기기를 그만둔다', async () => {
      const { moves } = await setup();
      await openSilkShelf();
      press('F8');

      scan('A-01-01');
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(
          '같은 선반이에요 · 다른 선반을 찍어 주세요'
        )
      );

      scan('8802');
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(
          '선반을 찍어 주세요'
        )
      );
      expect(within(side()).getByText('실크모')).toBeInTheDocument();

      press('Escape');
      await waitFor(() =>
        expect(screen.getByText('상품이나 선반을 찍으세요')).toBeInTheDocument()
      );
      expect(moves()).toHaveLength(0);
    });

    it('선반이 안 열렸거나 고른 상품이 그 선반에 없거나 옮길 수 있는 수가 0 이면 F8 이 꺼진다', async () => {
      await setup();
      scan('8801');
      await waitFor(() =>
        expect(
          within(side()).getByText('모두 45개 · 선반 2곳')
        ).toBeInTheDocument()
      );
      expect(actionButton(/^다른 선반으로 옮기기/)).toBeDisabled();

      await openShelf('B-01-01');
      await waitFor(() => expect(rowOf('실크모')).not.toBeNull());
      scan('8809');
      await waitFor(() =>
        expect(within(side()).getByText('어디에도 없는 것')).toBeInTheDocument()
      );
      expect(actionButton(/^다른 선반으로 옮기기/)).toBeDisabled();

      await openShelf('A-01-01');
      await waitFor(() => expect(rowOf('다크 브라운 J컬')).not.toBeNull());
      await userEvent.click(rowOf('다크 브라운 J컬') as HTMLElement);
      expect(actionButton(/^다른 선반으로 옮기기/)).toBeDisabled();
    });

    it('F9 는 고른 상품 라벨 1장을 기기 크기로 보내고 토스트를 띄운다', async () => {
      const { labelCalls, print } = await setup();
      await openSilkShelf();

      press('F9');

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          '라벨 1장을 프린터로 보냈어요'
        )
      );
      expect(labelCalls()[0]).toMatchObject({
        path: '/inventory/labels/skus',
        body: { size: '50x30', items: [{ skuId: 's1', copies: 1 }] },
      });
      expect(print).toHaveBeenCalledTimes(1);
    });

    it('라벨 프린터가 없으면 서버를 부르지 않고 설정 안내를 보인다', async () => {
      const { labelCalls } = await setup({ printer: false });
      await openSilkShelf();

      press('F9');

      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(
          '라벨 프린터를 설정에서 골라 주세요'
        )
      );
      expect(labelCalls()).toHaveLength(0);
    });

    it('F10 은 지금 선반 라벨을 보내고 토스트를 띄운다', async () => {
      const { labelCalls } = await setup();
      await openSilkShelf();

      press('F10');

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          '선반 라벨을 프린터로 보냈어요'
        )
      );
      expect(labelCalls()[0]).toMatchObject({
        path: '/inventory/labels/locations',
        body: { locationIds: ['loc-a'] },
      });
    });

    it('F11 은 실사 화면으로 간다', async () => {
      const { view } = await setup();

      press('F11');

      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe('/stocktaking')
      );
    });

    it('목적 선반을 찾는 중에 Esc 로 그만두면 이동을 보내지 않는다', async () => {
      let release: () => void = () => undefined;
      const { moves } = await setup({
        shelfGate: (code) =>
          code === 'B-01-01'
            ? new Promise<void>((resolve) => {
                release = resolve;
              })
            : undefined,
      });
      await openSilkShelf();
      press('F8');
      await screen.findByText('옮길 선반을 찍으세요 · 18개');

      scan('B-01-01');
      press('Escape');
      release();
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(moves()).toHaveLength(0);
      expect(screen.getByText('상품이나 선반을 찍으세요')).toBeInTheDocument();
    });

    it('이동 결과를 모를 때 Esc 로 나오면 다른 선반은 계속 찍어 볼 수 있다', async () => {
      await setup({
        move: () => {
          throw new Error('network');
        },
      });
      await openSilkShelf();
      press('F8');
      scan('B-01-01');
      await waitFor(() =>
        expect(screen.getByRole('region', { name: '찾기' })).toHaveAttribute(
          'aria-busy',
          'true'
        )
      );

      press('Escape');
      scan('IN-01');

      await waitFor(() =>
        expect(screen.getByText('IN-01에 있는 상품')).toBeInTheDocument()
      );
    });

    it('옮기는 중에는 수량 버튼이 꺼진다', async () => {
      await setup();
      await openSilkShelf();

      press('F8');

      await screen.findByText('옮길 선반을 찍으세요 · 18개');
      expect(
        within(rowOf('실크모') as HTMLElement).getByRole('button', {
          name: /개 고치기$/,
        })
      ).toBeDisabled();
    });

    it('옮길 수를 지운 뒤 누른 숫자는 뒤에 붙는다', async () => {
      await setup();
      await openSilkShelf();
      press('F8');
      await screen.findByText('옮길 선반을 찍으세요 · 18개');

      await typeHuman(['Backspace', '2']);

      expect(
        screen.getByText('옮길 선반을 찍으세요 · 12개')
      ).toBeInTheDocument();
    });

    it('이동 결과를 모르는 작업이 있으면 F8 이 꺼진다', async () => {
      await setup({
        move: () => {
          throw new Error('network');
        },
      });
      await openSilkShelf();
      press('F8');

      scan('B-01-01');

      await waitFor(() =>
        expect(actionButton(/^다른 선반으로 옮기기/)).toBeDisabled()
      );
    });
  });
});
