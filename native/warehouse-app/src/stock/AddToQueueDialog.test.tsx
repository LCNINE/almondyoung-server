import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';

const reply = (call: Call) => {
  if (call.path.startsWith('/inventory/stocks/summary/by-group'))
    return page([
      group({
        skus: [
          sku(),
          sku({ skuId: 'sku-2', skuName: '블랙', skuCode: 'C-2' }),
          sku({ skuId: 'sku-3', skuName: '레드', skuCode: 'C-3' }),
        ],
      }),
    ]);
  if (call.path.startsWith('/inventory/label-queue?')) return { lines: [] };
  if (call.path === '/inventory/label-queue') return { added: 3 };

  return {};
};

async function openAdd() {
  const view = renderStock(reply);
  await screen.findByText('화이트');
  fireEvent.click(
    screen.getByRole('checkbox', { name: '프로 엣지 반영구 디자인 펜슬 선택' })
  );
  fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);
  fireEvent.click(screen.getByRole('menuitem', { name: '인쇄대기에 추가' }));

  return {
    ...view,
    box: await screen.findByRole('dialog', { name: '인쇄대기에 추가' }),
  };
}

const added = (calls: Call[]) =>
  calls.filter(
    (c) => c.method === 'POST' && c.path === '/inventory/label-queue'
  );

describe('인쇄대기에 추가 창', () => {
  it('고른 옵션을 1장씩 미입고로 넣는다', async () => {
    const { box, calls } = await openAdd();

    expect(within(box).getByLabelText('화이트 매수')).toHaveValue('1');
    fireEvent.click(within(box).getByRole('button', { name: '3줄 추가' }));

    await waitFor(() => expect(added(calls)).toHaveLength(1));
    expect(added(calls)[0].body).toEqual({
      items: [
        { skuId: 'sku-1', copies: 1, received: false },
        { skuId: 'sku-2', copies: 1, received: false },
        { skuId: 'sku-3', copies: 1, received: false },
      ],
    });
    expect(
      screen.queryByRole('dialog', { name: '인쇄대기에 추가' })
    ).toBeNull();
  });

  it('전체적용은 모든 옵션 매수를 같게 맞춘다', async () => {
    const { box, calls } = await openAdd();

    fireEvent.change(within(box).getByLabelText('전체 매수'), {
      target: { value: '4' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '전체적용' }));
    fireEvent.change(within(box).getByLabelText('블랙 매수'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '3줄 추가' }));

    await waitFor(() => expect(added(calls)).toHaveLength(1));
    expect(added(calls)[0].body).toEqual({
      items: [
        { skuId: 'sku-1', copies: 4, received: false },
        { skuId: 'sku-2', copies: 2, received: false },
        { skuId: 'sku-3', copies: 4, received: false },
      ],
    });
  });
});
