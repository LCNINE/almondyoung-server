import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  group,
  page,
  renderStock,
  type Call,
} from './__fixtures__/renderStock';

const event = (over: Record<string, unknown>) => ({
  id: 'e',
  transitionType: 'RECEIVE',
  fromWarehouseId: null,
  fromLocationId: null,
  fromState: null,
  toWarehouseId: 'w-1',
  toLocationId: 'loc-a',
  toState: 'ON_HAND',
  quantity: 5,
  occurredAt: '2026-12-17T01:00:00.000Z',
  reason: null,
  ...over,
});

function reply(unshipped: unknown[] = [], freshStock = 3) {
  return (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group'))
      return page([group()]);
    if (call.path.startsWith('/inventory/stocks/history?'))
      return [
        event({ id: 'e1' }),
        event({
          id: 'e2',
          transitionType: 'ADJUST_DOWN',
          fromWarehouseId: 'w-1',
          fromState: 'ON_HAND',
          toWarehouseId: null,
          toState: null,
          quantity: 2,
          reason: '재고조정',
        }),
      ];
    if (call.path.endsWith('/unshipped-orders')) return { items: unshipped };
    if (call.path === '/inventory/stocks/sku/sku-1/warehouse/w-1')
      return {
        summary: null,
        details: [
          {
            locationId: 'a',
            locationCode: 'A',
            stockState: 'ON_HAND',
            quantity: freshStock,
          },
        ],
      };
    if (call.path === '/inventory/skus/sku-1')
      return {
        id: 'sku-1',
        code: 'C-1',
        name: '화이트',
        safetyStock: 0,
        barcodes: [{ id: 'b', barcode: '8801234', isPrimary: true }],
      };

    return {};
  };
}

async function openHistory(r = reply()) {
  renderStock(r);
  await screen.findByText('화이트');
  fireEvent.click(screen.getByRole('button', { name: '내역' }));

  return screen.findByRole('dialog', { name: '옵션 내역' });
}

describe('옵션 내역 창', () => {
  it('옵션 정보와 입출고 내역을 최근 것부터 보여 주고 당시재고를 거꾸로 계산한다', async () => {
    const dialog = await openHistory();

    expect(await within(dialog).findByText('8801234')).toBeInTheDocument();
    const moves = within(
      within(dialog).getByRole('table', { name: '입출고 내역' })
    )
      .getAllByRole('row')
      .slice(1);
    expect(moves).toHaveLength(2);
    expect(moves[0]).toHaveTextContent('출고');
    expect(moves[0]).toHaveTextContent('재고조정');
    expect(moves[0]).toHaveTextContent('3 개');
    expect(moves[1]).toHaveTextContent('입고');
    expect(moves[1]).toHaveTextContent('5 개');
  });

  it('미발송이 없으면 안내 문구를 보여 준다', async () => {
    const dialog = await openHistory();

    expect(
      await within(dialog).findByText(
        '해당옵션이 매칭된 미발송 주문이 없습니다.'
      )
    ).toBeInTheDocument();
  });

  it('미발송 주문을 표로 보여 준다', async () => {
    const dialog = await openHistory(
      reply([
        {
          fulfillmentOrderItemId: 'f1',
          salesOrderId: 's1',
          orderNo: 'ORD-1',
          channelName: '자사몰',
          orderedAt: '2026-12-16T01:00:00.000Z',
          delayDays: 1,
          customerName: '김*영',
          remainingQuantity: 2,
          reservedQuantity: 0,
          canShip: false,
          progress: 'not_boxed',
        },
      ])
    );

    const row = within(
      await within(dialog).findByRole('table', { name: '미발송 내역' })
    ).getAllByRole('row')[1];
    expect(row).toHaveTextContent('ORD-1');
    expect(row).toHaveTextContent('김*영');
    expect(row).toHaveTextContent('불가');
    expect(row).toHaveTextContent('2 개');
  });

  it('옵션 수정 버튼은 꺼져 있고 닫기로 닫힌다', async () => {
    const dialog = await openHistory();

    expect(
      within(dialog).getByRole('button', { name: '옵션 수정' })
    ).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog', { name: '옵션 내역' })).toBeNull();
  });

  it('당시재고는 지금 실제 재고에서 거꾸로 계산한다', async () => {
    const dialog = await openHistory(reply([], 4));

    const table = await within(dialog).findByRole('table', {
      name: '입출고 내역',
    });
    await waitFor(() =>
      expect(within(table).getAllByRole('row')[1]).toHaveTextContent('4 개')
    );
  });
});
