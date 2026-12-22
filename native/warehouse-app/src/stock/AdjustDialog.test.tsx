import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';

const twoOptions = group({
  skus: [
    sku(),
    sku({
      skuId: 'sku-2',
      skuName: '블랙',
      skuCode: 'C-2',
      onHandQuantity: 0,
      safetyStock: null,
    }),
  ],
});

function reply(
  details: Record<string, Array<{ locationId: string; quantity: number }>> = {}
) {
  return (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([twoOptions]);
    if (call.path.startsWith('/locations/warehouses/'))
      return {
        items: [
          {
            id: 'base',
            code: 'IN',
            displayName: '입고기본존',
            systemRole: 'inbound_default',
          },
        ],
        total: 1,
      };
    const m = call.path.match(
      /^\/inventory\/stocks\/sku\/([^/]+)\/warehouse\/w-1$/
    );
    if (m)
      return {
        summary: null,
        details: (details[m[1]] ?? []).map((d) => ({
          ...d,
          locationCode: d.locationId,
          stockState: 'ON_HAND',
        })),
      };
    if (call.path.startsWith('/replenishment/rules/skus?'))
      return { items: [] };

    return {};
  };
}

async function openAdjust(
  r = reply({ 'sku-1': [{ locationId: 'loc-a', quantity: 3 }] })
) {
  const view = renderStock(r);
  await screen.findByText('화이트');
  fireEvent.click(screen.getByRole('button', { name: '조정' }));

  return {
    ...view,
    dialog: await screen.findByRole('dialog', { name: '재고조정' }),
  };
}

const writes = (calls: Call[]) =>
  calls.filter((c) => c.method === 'POST' || c.method === 'PUT');

describe('2-④ 재고조정 창', () => {
  it('새 재고를 넣으면 차이만큼 조정하고 바뀐 재고를 알려 준다', async () => {
    const { calls, dialog } = await openAdjust();

    fireEvent.change(within(dialog).getByLabelText('화이트 현재재고변경'), {
      target: { value: '5' },
    });
    fireEvent.change(within(dialog).getByLabelText('화이트 작업메모'), {
      target: { value: '실사' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    expect(
      await screen.findByText('재고를 화이트 5개로 바꿨어요')
    ).toBeInTheDocument();
    const adjust = calls.find((c) => c.path === '/inventory/stocks/adjust');
    expect(adjust?.body).toMatchObject({
      skuId: 'sku-1',
      warehouseId: 'w-1',
      locationId: 'loc-a',
      delta: 2,
      reason: '재고조정 · 실사',
    });
    expect(screen.queryByRole('dialog', { name: '재고조정' })).toBeNull();
  });

  it('재고가 없던 옵션은 입고기본존에 넣는다', async () => {
    const { calls, dialog } = await openAdjust();

    fireEvent.change(within(dialog).getByLabelText('블랙 현재재고변경'), {
      target: { value: '4' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/inventory/stocks/adjust')?.body
      ).toMatchObject({
        skuId: 'sku-2',
        locationId: 'base',
        delta: 4,
        reason: '재고조정',
      })
    );
  });

  it('안정재고를 바꾸면 보충 설정에 저장한다', async () => {
    const { calls, dialog } = await openAdjust();

    fireEvent.change(within(dialog).getByLabelText('화이트 안정재고변경'), {
      target: { value: '4' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    expect(await screen.findByText('안정재고를 바꿨어요')).toBeInTheDocument();
    expect(writes(calls)).toEqual([
      expect.objectContaining({
        method: 'PUT',
        path: '/replenishment/rules/skus/sku-1',
        body: expect.objectContaining({ safetyStock: 4 }),
      }),
    ]);
  });

  it('아무것도 바꾸지 않으면 서버를 부르지 않고 닫는다', async () => {
    const { calls, dialog } = await openAdjust();

    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '재고조정' })).toBeNull()
    );
    expect(writes(calls)).toEqual([]);
  });

  it('재고가 여러 위치에 있으면 바꾸지 않고 알려 준다', async () => {
    const { calls, dialog } = await openAdjust(
      reply({
        'sku-1': [
          { locationId: 'a', quantity: 1 },
          { locationId: 'b', quantity: 2 },
        ],
      })
    );

    fireEvent.change(within(dialog).getByLabelText('화이트 현재재고변경'), {
      target: { value: '1' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '화이트: 위치가 여러 곳이라 여기서 바꿀 수 없어요'
    );
    expect(writes(calls)).toEqual([]);
  });

  it('창고는 지금 창고 이름만 보인다', async () => {
    const { dialog } = await openAdjust();

    expect(within(dialog).getByText('부천 물류창고')).toBeInTheDocument();
  });
});

describe('2-④ 재고조정 창 — 동시 변경과 재시도', () => {
  it('목록 이후 재고가 바뀌었으면 저장 직전 재고를 기준으로 차이를 계산한다', async () => {
    const { calls, dialog } = await openAdjust(
      reply({ 'sku-1': [{ locationId: 'loc-a', quantity: 5 }] })
    );

    fireEvent.change(within(dialog).getByLabelText('화이트 현재재고변경'), {
      target: { value: '6' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/inventory/stocks/adjust')?.body
      ).toMatchObject({
        delta: 1,
        expectedQuantity: 5,
      })
    );
  });

  it('한 옵션이 저장된 뒤 다음 옵션이 실패해도 목록을 새로 불러오고, 다시 저장하면 새 키를 쓴다', async () => {
    let fail = true;
    const base = reply({ 'sku-1': [{ locationId: 'loc-a', quantity: 3 }] });
    const { calls, dialog } = await openAdjust((call) => {
      if (call.method === 'PUT' && fail) throw new Error('down');

      return base(call);
    });
    const listCalls = () =>
      calls.filter((c) =>
        c.path.startsWith('/inventory/stocks/summary/by-group')
      ).length;
    const before = listCalls();

    fireEvent.change(within(dialog).getByLabelText('화이트 현재재고변경'), {
      target: { value: '5' },
    });
    fireEvent.change(within(dialog).getByLabelText('화이트 안정재고변경'), {
      target: { value: '9' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    await within(dialog).findByRole('alert');
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));

    fail = false;
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '재고조정' })).toBeNull()
    );
    const keys = calls
      .filter((c) => c.path === '/inventory/stocks/adjust')
      .map((c) => c.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('재고칸에 바코드가 찍히면 저장하지 않는다', async () => {
    const { calls, dialog } = await openAdjust();

    fireEvent.change(within(dialog).getByLabelText('화이트 현재재고변경'), {
      target: { value: '8801234567890' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '변경하기' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '수량칸에 바코드가 찍혔어요'
    );
    expect(
      calls.some((c) => c.method !== 'GET' && c.method !== undefined)
    ).toBe(false);
  });
});
