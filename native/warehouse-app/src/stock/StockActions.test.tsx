import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  groupCalls,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';
import type { StockGroup } from './types';

const three = group({
  skus: [
    sku({ skuId: 'sku-p', skuName: '화이트', stockType: 'physical' }),
    sku({ skuId: 'sku-i', skuName: '블랙', stockType: 'infinite' }),
    sku({ skuId: 'sku-d', skuName: '레드', stockType: 'drop_shipped' }),
  ],
});

const reply =
  (data: StockGroup[] = [three], total = data.length) =>
  (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group')) {
      return page(data, total);
    }

    return {};
  };

const skuPuts = (calls: Call[]) =>
  calls.filter(
    (c) => c.method === 'PUT' && c.path.startsWith('/inventory/skus/')
  );

async function pickAllAndRun(name: string) {
  const view = renderStock(reply());
  await screen.findByText('화이트');

  fireEvent.click(
    screen.getByRole('checkbox', { name: '프로 엣지 반영구 디자인 펜슬 선택' })
  );
  fireEvent.click(
    screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
  );
  fireEvent.click(screen.getByRole('menuitem', { name }));

  return view;
}

describe('재고연동사용·미사용', () => {
  it('미사용은 실재고 옵션만 무제한으로 바꾸고 직배송은 건너뛴다', async () => {
    const { calls } = await pickAllAndRun('재고연동미사용');

    const box = await screen.findByRole('dialog', { name: '재고연동미사용' });
    expect(within(box).getByText('1개 바꿨어요')).toBeInTheDocument();
    expect(within(box).getByText('1개는 건너뛰었어요')).toBeInTheDocument();
    expect(
      within(box).getByText(
        '프로 엣지 반영구 디자인 펜슬 · 레드 · 직배송·위탁 옵션은 바꾸지 않았어요'
      )
    ).toBeInTheDocument();
    expect(within(box).queryByText(/블랙/)).toBeNull();
    expect(skuPuts(calls)).toEqual([
      expect.objectContaining({
        path: '/inventory/skus/sku-p',
        body: { stockType: 'infinite' },
      }),
    ]);
  });

  it('사용은 무제한 옵션을 실재고로 바꾼다', async () => {
    const { calls } = await pickAllAndRun('재고연동사용');

    const box = await screen.findByRole('dialog', { name: '재고연동사용' });
    expect(within(box).getByText('1개 바꿨어요')).toBeInTheDocument();
    expect(skuPuts(calls)).toEqual([
      expect.objectContaining({
        path: '/inventory/skus/sku-i',
        body: { stockType: 'physical' },
      }),
    ]);
  });

  it('실패한 옵션은 이름과 이유를 보이고, 끝나면 목록을 다시 부른다', async () => {
    const { calls } = renderStock((call) => {
      if (call.method === 'PUT') {
        throw new Error('권한이 없어요');
      }

      return reply()(call);
    });
    await screen.findByText('화이트');
    const before = groupCalls(calls).length;

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '재고연동미사용' }));

    const box = await screen.findByRole('dialog', { name: '재고연동미사용' });
    expect(within(box).getByText('0개 바꿨어요')).toBeInTheDocument();
    expect(within(box).getByText('1개는 못 했어요')).toBeInTheDocument();
    expect(
      within(box).getByText(/^프로 엣지 반영구 디자인 펜슬 · 화이트 · /)
    ).toBeInTheDocument();
    await waitFor(() => expect(groupCalls(calls).length).toBe(before + 1));

    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog', { name: '재고연동미사용' })).toBeNull();
  });

  it('아래 도구줄의 옵션 메뉴도 같은 항목이 켜진다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[1]
    );

    const menu = screen.getByRole('menu');
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동사용' })
    ).toBeEnabled();
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동미사용' })
    ).toBeEnabled();
  });

  it('목록을 다시 받기 전까지는 항목이 꺼져 있다', async () => {
    let release = () => {};
    let held = false;
    const { calls } = renderStock((call) => {
      if (held && call.path.startsWith('/inventory/stocks/summary/by-group')) {
        return new Promise((resolve) => {
          release = () => resolve(page([three]));
        });
      }

      if (call.method === 'PUT') {
        held = true;
      }

      return reply()(call);
    });
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '재고연동미사용' }));
    await waitFor(() => expect(skuPuts(calls)).toHaveLength(1));
    await waitFor(() => expect(groupCalls(calls).length).toBeGreaterThan(1));

    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );
    expect(
      screen.getByRole('menuitem', { name: '재고연동사용' })
    ).toBeDisabled();
    expect(screen.queryByRole('dialog', { name: '재고연동미사용' })).toBeNull();

    release();

    await screen.findByRole('dialog', { name: '재고연동미사용' });
    expect(
      screen.getByRole('menuitem', { name: '재고연동사용' })
    ).toBeEnabled();
  });

  it('2쪽으로 넘기면 1쪽에서 고른 옵션이 없어 항목이 꺼진다', async () => {
    const { calls } = renderStock(reply([three], 60));
    await screen.findByText('화이트');

    fireEvent.click(screen.getByRole('checkbox', { name: '화이트 선택' }));
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() =>
      expect(groupCalls(calls).at(-1)?.path).toContain('page=2')
    );
    fireEvent.click(
      screen.getAllByRole('button', { name: /^선택된 옵션 설정/ })[0]
    );

    const menu = screen.getByRole('menu');
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동사용' })
    ).toBeDisabled();
    expect(
      within(menu).getByRole('menuitem', { name: '재고연동미사용' })
    ).toBeDisabled();
  });
});
