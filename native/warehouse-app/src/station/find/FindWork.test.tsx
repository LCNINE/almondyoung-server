import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ApiError, type ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import type { LocationContentItem } from '../../domains/movement/types';
import type { StockDetailRow } from '../../domains/inventory/types';
import {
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
    line('s1', '실크모', 20),
    line('s2', '다크 브라운', 35),
    line('s3', '다크 브라운 J컬', 1),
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

async function setup(
  hooks: {
    oldCore?: boolean;
    contentsFail?: boolean;
    contentsGate?: (id: string) => Promise<void> | undefined;
    shelfGate?: (code: string) => Promise<void> | undefined;
  } = {}
) {
  const calls: { path: string }[] = [];
  const client: ApiClient = {
    request: (async (o: { path: string }) => {
      calls.push(o);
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
        const items = (CONTENTS[id] ?? []).map((item) => {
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
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;
  const view = renderStation(() => <FindWork />, {
    runtime,
    prefs: stationPrefs(),
    path: '/inventory',
  });

  await waitFor(() =>
    expect(screen.getByRole('region', { name: '찾기' })).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );

  return { view, calls };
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
});
