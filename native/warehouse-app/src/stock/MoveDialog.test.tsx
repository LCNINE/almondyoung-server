import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';
import type { StockDetailRow } from '../domains/inventory/types';
import type { StockGroup } from './types';

const pair = group({
  skus: [
    sku({ skuId: 'sku-a', skuName: '화이트' }),
    sku({ skuId: 'sku-b', skuName: '블랙' }),
  ],
});

const onHand = (
  locationId: string,
  locationCode: string,
  quantity: number
): StockDetailRow => ({
  locationId,
  locationCode,
  stockState: 'ON_HAND',
  quantity,
});

const STOCK: Record<string, StockDetailRow[]> = {
  'sku-a': [onHand('loc-c1', 'C-01', 3)],
  'sku-b': [onHand('loc-c2', 'C-02', 2), onHand('loc-c3', 'C-03', 5)],
  'sku-h': [onHand('loc-c4', 'C-04', 1)],
  'sku-y': [onHand('loc-d1', 'D-01', 2)],
};

const SHELVES = [{ id: 'loc-d1', code: 'D-01' }];

function reply(
  data: StockGroup[] = [pair],
  opts: {
    members?: StockGroup;
    hold?: Promise<unknown>;
    holdStock?: Promise<unknown>;
  } = {}
) {
  return (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group')) {
      return page(data);
    }

    if (call.path.endsWith('/members')) {
      const members = opts.members ?? data[0];

      return {
        members: members.skus.map((s) => ({ id: s.skuId, name: s.skuName })),
      };
    }

    const stock = call.path.match(/^\/inventory\/stocks\/sku\/([^/]+)\//);

    if (stock) {
      const body = { summary: null, details: STOCK[stock[1]] ?? [] };

      if (opts.holdStock) {
        return opts.holdStock.then(() => body);
      }

      return body;
    }

    if (call.path.startsWith('/locations/warehouses/w-1?')) {
      const search = new URLSearchParams(call.path.split('?')[1]).get('search');
      const items = SHELVES.filter((s) => s.code === search);

      return { items, total: items.length };
    }

    if (call.path === '/movement/move' && opts.hold) {
      return opts.hold.then(() => ({}));
    }

    return {};
  };
}

const moves = (calls: Call[]) =>
  calls.filter((c) => c.path === '/movement/move');

async function open(
  menu: '선택된 상품 설정' | '선택된 옵션 설정',
  name: string,
  checkbox: string,
  view: ReturnType<typeof renderStock>
) {
  await screen.findByText('화이트');

  fireEvent.click(screen.getByRole('checkbox', { name: checkbox }));
  fireEvent.click(
    screen.getAllByRole('button', { name: new RegExp(`^${menu}`) })[0]
  );
  fireEvent.click(screen.getByRole('menuitem', { name }));

  const box = await screen.findByRole('dialog', { name });

  return { ...view, box };
}

function setShelf(box: HTMLElement, code: string) {
  const input = within(box).getByLabelText('새 위치');
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('옵션위치수정', () => {
  it('고른 옵션의 재고를 새 위치로 한 번에 옮기고 늘 두는 위치로 기억한다', async () => {
    const { calls, box, queryClient } = await open(
      '선택된 옵션 설정',
      '옵션위치수정',
      '화이트 선택',
      renderStock(reply())
    );

    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await within(box).findByText(/화이트/);
    setShelf(box, 'D-01');
    await within(box).findByText('D-01 확인했어요');
    fireEvent.click(within(box).getByRole('button', { name: '변경하기' }));

    await screen.findByText('1개 옮겼어요');
    const [move] = moves(calls);
    expect(move.method).toBe('POST');
    expect(move.body).toEqual({
      warehouseId: 'w-1',
      idempotencyKey: move.idempotencyKey,
      lines: [
        {
          skuId: 'sku-a',
          fromLocationId: 'loc-c1',
          toLocationId: 'loc-d1',
          quantity: 3,
          rememberAsUsual: true,
        },
      ],
    });
    expect(move.idempotencyKey).toEqual(expect.any(String));
    expect(
      calls.some((c) =>
        c.path.startsWith('/locations/warehouses/w-1?search=D-01')
      )
    ).toBe(true);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['sku-warehouse-stock'],
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stock-groups'] });
  });

  it('선반이 둘인 옵션은 선반마다 옮길 수량을 고친다', async () => {
    const { calls, box } = await open(
      '선택된 옵션 설정',
      '옵션위치수정',
      '블랙 선택',
      renderStock(reply())
    );

    expect(await within(box).findByText('C-02 현재 2개')).toBeInTheDocument();
    expect(within(box).getByText('C-03 현재 5개')).toBeInTheDocument();
    expect(within(box).getByLabelText('블랙 C-03 옮길 수량')).toHaveValue('5');

    fireEvent.change(within(box).getByLabelText('블랙 C-02 옮길 수량'), {
      target: { value: '0' },
    });
    fireEvent.change(within(box).getByLabelText('블랙 C-03 옮길 수량'), {
      target: { value: '4' },
    });
    setShelf(box, 'D-01');
    fireEvent.click(within(box).getByRole('button', { name: '변경하기' }));

    await screen.findByText('1개 옮겼어요');
    expect(moves(calls)[0].body).toMatchObject({
      lines: [
        {
          skuId: 'sku-b',
          fromLocationId: 'loc-c3',
          toLocationId: 'loc-d1',
          quantity: 4,
          rememberAsUsual: true,
        },
      ],
    });
  });

  it('없는 위치면 저장하지 않는다', async () => {
    const { calls, box } = await open(
      '선택된 옵션 설정',
      '옵션위치수정',
      '화이트 선택',
      renderStock(reply())
    );

    await within(box).findByText(/화이트/);
    setShelf(box, 'Z-99');
    expect(await within(box).findByText('없는 위치예요')).toBeInTheDocument();

    fireEvent.click(within(box).getByRole('button', { name: '변경하기' }));
    expect(await within(box).findByText('없는 위치예요')).toBeInTheDocument();
    expect(moves(calls)).toHaveLength(0);
  });

  it('옮기는 동안에는 닫기와 Esc 로 창을 닫지 않는다', async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls, box } = await open(
      '선택된 옵션 설정',
      '옵션위치수정',
      '화이트 선택',
      renderStock(reply([pair], { hold }))
    );

    await within(box).findByText(/화이트/);
    setShelf(box, 'D-01');
    await within(box).findByText('D-01 확인했어요');
    fireEvent.click(within(box).getByRole('button', { name: '변경하기' }));

    await waitFor(() => expect(moves(calls)).toHaveLength(1));

    const close = within(box).getByRole('button', { name: '닫기' });
    expect(close).toBeDisabled();
    fireEvent.click(close);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(within(box).getByLabelText('새 위치')).toBeInTheDocument();

    release();

    await screen.findByText('1개 옮겼어요');
  });
});

describe('옵션위치수정이 최신 재고로 옮긴다', () => {
  it('캐시에 수량이 있어도 새로 받기 전에는 옮기지 않고 받은 수량으로 옮긴다', async () => {
    let release = () => {};
    const holdStock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const view = renderStock(reply([pair], { holdStock }));
    await screen.findByText('화이트');
    view.queryClient.setQueryData(['sku-warehouse-stock', 'sku-a', 'w-1'], {
      summary: null,
      details: [onHand('loc-c1', 'C-01', 1)],
    });

    const { calls, box } = await open(
      '선택된 옵션 설정',
      '옵션위치수정',
      '화이트 선택',
      view
    );

    setShelf(box, 'D-01');
    await within(box).findByText('D-01 확인했어요');
    const save = within(box).getByRole('button', { name: '변경하기' });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(moves(calls)).toHaveLength(0);

    release();

    expect(await within(box).findByText('C-01 현재 3개')).toBeInTheDocument();
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    await screen.findByText('1개 옮겼어요');
    expect(moves(calls)[0].body).toMatchObject({
      lines: [{ skuId: 'sku-a', fromLocationId: 'loc-c1', quantity: 3 }],
    });
  });
});

describe('옵션위치수정이 네트워크가 끊기면 옮기지 않는다', () => {
  it('캐시에 수량이 있어도 한 번도 새로 받지 못했으면 변경하기가 꺼져 있다', async () => {
    const view = renderStock(reply([pair]));
    await screen.findByText('화이트');
    view.queryClient.setQueryData(['sku-warehouse-stock', 'sku-a', 'w-1'], {
      summary: null,
      details: [onHand('loc-c1', 'C-01', 1)],
    });
    onlineManager.setOnline(false);

    try {
      const { calls, box } = await open(
        '선택된 옵션 설정',
        '옵션위치수정',
        '화이트 선택',
        view
      );

      setShelf(box, 'D-01');
      await within(box).findByText('D-01 확인했어요');
      const save = within(box).getByRole('button', { name: '변경하기' });

      expect(save).toBeDisabled();
      fireEvent.click(save);
      expect(moves(calls)).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe('상품위치변경', () => {
  it('검색에 가린 옵션까지 그 상품의 옵션 전부를 옮기고 이미 그 위치인 옵션은 건너뛴다', async () => {
    const visible = group({
      skus: [sku({ skuId: 'sku-a', skuName: '화이트' })],
    });
    const all = group({
      skus: [
        sku({ skuId: 'sku-a', skuName: '화이트' }),
        sku({ skuId: 'sku-h', skuName: '숨은색' }),
        sku({ skuId: 'sku-z', skuName: '빈색' }),
        sku({ skuId: 'sku-y', skuName: '제자리색' }),
      ],
    });
    const { calls, box } = await open(
      '선택된 상품 설정',
      '상품위치변경',
      '화이트 선택',
      renderStock(reply([visible], { members: all }))
    );

    await within(box).findByText(/숨은색/);
    setShelf(box, 'D-01');
    await within(box).findByText('D-01 확인했어요');
    fireEvent.click(within(box).getByRole('button', { name: '변경하기' }));

    await screen.findByText('2개 옮겼어요');
    expect(moves(calls)).toHaveLength(1);
    expect(moves(calls)[0].body).toMatchObject({
      lines: [
        { skuId: 'sku-a', fromLocationId: 'loc-c1', quantity: 3 },
        { skuId: 'sku-h', fromLocationId: 'loc-c4', quantity: 1 },
      ],
    });
    expect(screen.getByText('2개는 건너뛰었어요')).toBeInTheDocument();
    expect(
      screen.getByText(
        '프로 엣지 반영구 디자인 펜슬 · 제자리색 · 이미 그 위치에 있어요'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '프로 엣지 반영구 디자인 펜슬 · 빈색 · 옮길 재고가 없어요'
      )
    ).toBeInTheDocument();
  });

  it('닫기는 아무것도 옮기지 않는다', async () => {
    const { calls, box } = await open(
      '선택된 상품 설정',
      '상품위치변경',
      '화이트 선택',
      renderStock(reply())
    );

    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(moves(calls)).toHaveLength(0);
  });
});
