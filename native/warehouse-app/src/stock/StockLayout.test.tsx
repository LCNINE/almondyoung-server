import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  group,
  groupCalls,
  page,
  renderStock,
  type Call,
} from './__fixtures__/renderStock';

it('위에서 창고를 바꾸면 이전 창고 목록을 지우고 새 창고 재고를 읽는다', async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { calls } = renderStock(async (call: Call) => {
    if (call.path === '/inventory/warehouses')
      return [
        { id: 'w-1', name: '부천 물류창고', location: null },
        { id: 'w-2', name: '중국 물류창고', location: null },
      ];
    if (call.path.includes('warehouseId=w-2')) await gate;
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([group()]);

    return { data: [], total: 0 };
  });
  await screen.findByText('화이트');
  const picker = screen.getByLabelText('창고 바꾸기');
  await waitFor(() => expect(picker).toBeEnabled());

  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole('option', { name: '중국 물류창고' }));

  expect(
    await screen.findByRole('status', { name: '재고 목록 불러오는 중' })
  ).toBeInTheDocument();
  expect(screen.queryByText('화이트')).toBeNull();

  release();
  await screen.findByText('화이트');
  expect(groupCalls(calls).at(-1)?.path).toContain('warehouseId=w-2');
});
