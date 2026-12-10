import { cancellationsFromEvents, customerOrdersFromEvents } from './customer-purchase-backfill-rules';

const created = (payload: Record<string, unknown>) => ({ messageType: 'OrderCreated', occurredAt: null, payload });
const everyone = { has: () => true };

describe('customerOrdersFromEvents', () => {
  it('uses the same key, amount and time as the live consumer', () => {
    const { rows } = customerOrdersFromEvents(
      [
        created({
          orderId: 'wms-1',
          externalOrderId: 'order_1',
          salesChannel: 'medusa',
          customerId: 'u1',
          walletIntentId: 'intent-1',
          totalAmount: 15000,
          createdAt: '2026-07-14T01:00:00.000Z',
        }),
      ],
      new Map(),
      everyone,
    );

    expect(rows).toEqual([
      {
        salesChannel: 'medusa',
        externalOrderId: 'order_1',
        orderId: 'wms-1',
        customerId: 'u1',
        walletIntentId: 'intent-1',
        originalAmount: 15000,
        orderedAt: new Date('2026-07-14T01:00:00.000Z'),
      },
    ]);
  });

  it('fills the intent of an old store order from the commerce payment and counts what stays missing', () => {
    const { rows, stats } = customerOrdersFromEvents(
      [
        created({ orderId: 'a', externalOrderId: 'order_a', salesChannel: 'medusa', customerId: 'u1', totalAmount: 1, createdAt: '2026-01-01T00:00:00Z' }),
        created({ orderId: 'b', externalOrderId: 'order_b', salesChannel: 'medusa', customerId: 'u1', totalAmount: 1, createdAt: '2026-01-01T00:00:00Z' }),
        created({ orderId: 'c', salesChannel: 'naver', customerId: 'u1', totalAmount: 1, createdAt: '2026-01-01T00:00:00Z' }),
      ],
      new Map([['order_a', ['intent-a']]]),
      everyone,
    );

    expect(rows.map((r) => [r.externalOrderId, r.walletIntentId])).toEqual([
      ['order_a', 'intent-a'],
      ['order_b', null],
      ['c', null],
    ]);
    expect(stats).toMatchObject({ intentFromEvent: 0, intentFromCommerce: 1, intentMissing: 2, multiIntent: 0 });
  });

  it('skips orders without a customer and keeps the first event of a redelivered order', () => {
    const { rows, stats } = customerOrdersFromEvents(
      [
        created({ orderId: 'a', externalOrderId: 'order_a', salesChannel: 'medusa', customerId: null, totalAmount: 1, createdAt: '2026-01-01T00:00:00Z' }),
        created({ orderId: 'b', externalOrderId: 'order_b', salesChannel: 'medusa', customerId: 'u1', totalAmount: 100, createdAt: '2026-01-01T00:00:00Z' }),
        created({ orderId: 'b', externalOrderId: 'order_b', salesChannel: 'medusa', customerId: 'u1', totalAmount: 999, createdAt: '2026-01-01T00:00:00Z' }),
      ],
      new Map(),
      everyone,
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].originalAmount).toBe(100);
    expect(stats).toMatchObject({ withoutCustomer: 1, duplicates: 1 });
  });

  it('leaves the intent empty instead of guessing when a store order has more than one live payment', () => {
    const { rows, stats } = customerOrdersFromEvents(
      [created({ orderId: 'a', externalOrderId: 'order_a', salesChannel: 'medusa', customerId: 'u1', totalAmount: 1, createdAt: '2026-01-01T00:00:00Z' })],
      new Map([['order_a', ['intent-1', 'intent-2']]]),
      everyone,
    );

    expect(rows[0].walletIntentId).toBeNull();
    expect(stats).toMatchObject({ multiIntent: 1, intentFromCommerce: 0, intentMissing: 0 });
  });

  it('keeps the amount but drops the link to a permanently deleted customer', () => {
    const { rows, stats } = customerOrdersFromEvents(
      [created({ orderId: 'a', externalOrderId: 'order_a', salesChannel: 'medusa', customerId: 'gone', totalAmount: 5, createdAt: '2026-01-01T00:00:00Z' })],
      new Map(),
      new Set(['u1']),
    );

    expect(rows[0]).toMatchObject({ customerId: null, originalAmount: 5 });
    expect(stats.customerGone).toBe(1);
  });
});

describe('cancellationsFromEvents', () => {
  it('reads the cancellation time from the payload and falls back to when it happened', () => {
    expect(
      cancellationsFromEvents([
        { messageType: 'OrderCancelled', occurredAt: null, payload: { orderId: 'a', externalOrderId: 'order_a', cancelledAt: '2026-01-02T00:00:00Z' } },
        { messageType: 'OrderCancelled', occurredAt: new Date('2026-01-03T00:00:00Z'), payload: { orderId: 'b' } },
        { messageType: 'OrderCreated', occurredAt: null, payload: { orderId: 'c' } },
      ]),
    ).toEqual([
      { salesChannel: null, externalOrderId: 'order_a', orderId: 'a', cancelledAt: new Date('2026-01-02T00:00:00Z') },
      { salesChannel: null, externalOrderId: null, orderId: 'b', cancelledAt: new Date('2026-01-03T00:00:00Z') },
    ]);
  });

  it('keeps the channel and ignores a partial cancellation', () => {
    expect(
      cancellationsFromEvents([
        { messageType: 'OrderCancelled', occurredAt: null, payload: { orderId: 'a', salesChannel: 'naver', externalOrderId: 'n1', cancelledAt: '2026-01-02T00:00:00Z' } },
        {
          messageType: 'OrderCancelled',
          occurredAt: null,
          payload: { orderId: 'b', salesChannel: 'naver', externalOrderId: 'n2', cancelledAt: '2026-01-02T00:00:00Z', cancelledLines: [{ channelOrderItemId: 'l', quantity: 1 }] },
        },
      ]),
    ).toEqual([{ salesChannel: 'naver', externalOrderId: 'n1', orderId: 'a', cancelledAt: new Date('2026-01-02T00:00:00Z') }]);
  });
});
