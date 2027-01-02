import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';
import type { StockGroup } from './types';

const three = group({
  skus: [
    sku({ skuId: 'sku-a', skuName: '화이트', variantIds: ['v1', 'v2'] }),
    sku({ skuId: 'sku-b', skuName: '블랙', variantIds: ['v2'] }),
    sku({ skuId: 'sku-c', skuName: '레드', variantIds: [] }),
  ],
});

const reply =
  (data: StockGroup[] = [three], hold?: Promise<unknown>) =>
  (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group')) {
      return page(data);
    }

    if (hold && call.method === 'PUT') {
      return hold.then(() => ({}));
    }

    return {};
  };

const policyPuts = (calls: Call[]) =>
  calls.filter(
    (c) => c.method === 'PUT' && c.path.startsWith('/matchings/variants/')
  );

async function openRestock(menuIndex = 0, hold?: Promise<unknown>) {
  const view = renderStock(reply([three], hold));
  await screen.findByText('화이트');

  fireEvent.click(
    screen.getByRole('checkbox', { name: '프로 엣지 반영구 디자인 펜슬 선택' })
  );
  fireEvent.click(
    screen.getAllByRole('button', { name: /^선택된 상품 설정/ })[menuIndex]
  );
  fireEvent.click(screen.getByRole('menuitem', { name: '입고예정일 설정' }));

  return view;
}

describe('입고예정일 설정', () => {
  it('판매 옵션마다 한 번씩 날짜를 저장하고 연결 안 된 옵션은 건너뛴다', async () => {
    const { calls } = await openRestock();

    const box = await screen.findByRole('dialog', { name: '입고예정일 설정' });
    expect(within(box).getByRole('button', { name: '저장' })).toBeDisabled();

    fireEvent.change(within(box).getByLabelText('입고예정일'), {
      target: { value: '2027-01-15' },
    });
    fireEvent.click(within(box).getByLabelText('대략적인 날짜'));
    fireEvent.click(within(box).getByRole('button', { name: '저장' }));

    await screen.findByText('2개 저장했어요');
    const done = screen.getByRole('dialog', { name: '입고예정일 설정' });
    expect(within(done).queryByLabelText('입고예정일')).toBeNull();
    expect(within(done).getByText('1개는 건너뛰었어요')).toBeInTheDocument();
    expect(
      within(done).getByText(
        '프로 엣지 반영구 디자인 펜슬 · 레드 · 쇼핑몰 상품에 연결 안 된 옵션이에요'
      )
    ).toBeInTheDocument();
    expect(policyPuts(calls)).toEqual([
      expect.objectContaining({
        path: '/matchings/variants/v1/stock-policy',
        body: { restockDate: '2027-01-15', restockApproximate: true },
      }),
      expect.objectContaining({
        path: '/matchings/variants/v2/stock-policy',
        body: { restockDate: '2027-01-15', restockApproximate: true },
      }),
    ]);
    expect(
      screen.getByRole('checkbox', {
        name: '프로 엣지 반영구 디자인 펜슬 선택',
      })
    ).toBeChecked();
  });

  it('날짜 지우기는 날짜와 대략 표시를 함께 비운다', async () => {
    const { calls } = await openRestock(1);

    const box = await screen.findByRole('dialog', { name: '입고예정일 설정' });
    fireEvent.click(within(box).getByRole('button', { name: '날짜 지우기' }));

    await waitFor(() => expect(policyPuts(calls)).toHaveLength(2));
    policyPuts(calls).forEach((c) =>
      expect(c.body).toEqual({ restockDate: null, restockApproximate: false })
    );
    await screen.findByText('2개 저장했어요');
  });

  it('닫기는 아무것도 저장하지 않는다', async () => {
    const { calls } = await openRestock();

    const box = await screen.findByRole('dialog', { name: '입고예정일 설정' });
    fireEvent.click(within(box).getByRole('button', { name: '닫기' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(policyPuts(calls)).toHaveLength(0);
  });

  it('저장하는 동안에는 닫기와 Esc 로 창을 닫지 않는다', async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = await openRestock(0, hold);

    const box = await screen.findByRole('dialog', { name: '입고예정일 설정' });
    fireEvent.change(within(box).getByLabelText('입고예정일'), {
      target: { value: '2027-01-15' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(policyPuts(calls)).toHaveLength(1));

    const close = within(box).getByRole('button', { name: '닫기' });
    expect(close).toBeDisabled();
    fireEvent.click(close);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(within(box).getByLabelText('입고예정일')).toBeInTheDocument();

    release();

    await screen.findByText('2개 저장했어요');
  });
});
