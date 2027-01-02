import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  page,
  renderStock,
  type Call,
} from './__fixtures__/renderStock';

const held = (path: string, value: unknown) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reply = (call: Call) =>
    call.path.startsWith(path)
      ? gate.then(() => value)
      : { data: [], total: 0 };

  return { reply, release: () => release() };
};

describe('표 스켈레톤', () => {
  it('재고 목록은 처음 불러오는 동안만 스켈레톤을 보여 준다', async () => {
    const { reply, release } = held(
      '/inventory/stocks/summary/by-group',
      page([group()])
    );
    renderStock(reply);

    expect(
      await screen.findByRole('status', { name: '재고 목록 불러오는 중' })
    ).toBeInTheDocument();

    release();
    await screen.findByRole('region', { name: '재고 목록' });
    expect(
      screen.queryByRole('status', { name: '재고 목록 불러오는 중' })
    ).toBeNull();
  });

  it('입출고 목록은 표 머리글을 두고 줄만 스켈레톤으로 채운다', async () => {
    const { reply, release } = held('/inventory/stocks/events?', {
      data: [],
      total: 0,
    });
    renderStock(reply, { at: '/stock/log' });
    const table = await screen.findByRole('table', { name: '입출고 목록' });

    await waitFor(() =>
      expect(table.querySelectorAll('.sk').length).toBeGreaterThan(0)
    );

    release();
    await screen.findByText('조건에 맞는 기록이 없어요');
    expect(table.querySelectorAll('.sk')).toHaveLength(0);
  });
});
