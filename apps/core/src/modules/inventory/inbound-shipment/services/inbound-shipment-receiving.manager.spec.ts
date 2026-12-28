import { ConflictError } from '@app/shared';
import { withStockEventEdits } from '../../core/services/stock-event-edits';
import { wmsTables } from '../../schema/inventory.schema';
import { InboundShipmentReceivingManager } from './inbound-shipment-receiving.manager';

jest.mock('../../core/services/stock-event-edits', () => ({ withStockEventEdits: jest.fn() }));
jest.mock('./inbound-shipment-locks', () => ({
  lockInboundShipment: jest.fn().mockResolvedValue({ id: 'shipment', status: 'receiving', closedReason: null }),
  lockInboundShipmentBox: jest.fn().mockResolvedValue({ id: 'box', label: 'L1', status: 'received' }),
}));
jest.mock('./inbound-shipment-affected-skus', () => ({
  boxSkuIds: jest.fn().mockResolvedValue([]),
  shipmentSkuIds: jest.fn().mockResolvedValue([]),
}));
jest.mock('./inbound-shipment-status', () => ({
  refreshInboundShipmentStatus: jest.fn().mockResolvedValue('expected'),
}));

const line = (id: string) => ({
  id: `count-${id}`,
  receiptLineId: `line-${id}`,
  skuId: `sku-${id}`,
  eventId: `event-${id}`,
});

function build(beforeLock: object[], afterLock: object[]) {
  let locked = false;
  const tx = {
    select: () => {
      const query = {
        from: (table: unknown) => {
          expect(table).toBe(wmsTables.inboundShipmentBoxCounts);

          return query;
        },
        innerJoin: () => query,
        where: () => query,
        orderBy: () => query,
        then: (resolve: (rows: object[]) => unknown) => Promise.resolve(locked ? afterLock : beforeLock).then(resolve),
      };

      return query;
    },
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  };
  const cancelLine = jest.fn(({ receiptLineId }: { receiptLineId: string }) =>
    Promise.resolve({ skuId: receiptLineId, eventId: 'reversal', quantity: 1 }),
  );

  jest.mocked(withStockEventEdits).mockImplementation((_tx, _input, fn) => {
    locked = true;

    return fn();
  });

  const manager = new InboundShipmentReceivingManager(
    { cancelLine, lockBoxesForCancel: jest.fn() } as never,
    {
      withIdempotency: (_endpoint: string, _key: string, _body: unknown, handler: (trx: unknown) => unknown) =>
        handler(tx),
    } as never,
    { recalculateAndPublishForSkus: jest.fn() } as never,
  );
  const cancel = () =>
    manager.cancelBoxReceipt('shipment', 'box', { contractVersion: 2, idempotencyKey: 'key' }, 'actor');

  return { cancel, cancelLine, tx };
}

describe('InboundShipmentReceivingManager.cancelBoxReceipt', () => {
  it('상자에 든 입고 기록을 한꺼번에 잠그고 상자 입고 취소로 남긴다', async () => {
    const lines = [line('a'), line('b')];
    const { cancel, cancelLine, tx } = build(lines, lines);

    await expect(cancel()).resolves.toMatchObject({ boxId: 'box', canceledCountIds: ['count-a', 'count-b'] });

    expect(withStockEventEdits).toHaveBeenCalledTimes(1);
    expect(withStockEventEdits).toHaveBeenCalledWith(
      tx,
      { eventIds: ['event-a', 'event-b'], work: '상자 입고 취소', actorId: 'actor' },
      expect.any(Function),
    );
    expect(cancelLine).toHaveBeenCalledTimes(2);
  });

  it('잠그는 사이에 상자의 입고 기록이 바뀌었으면 취소하지 않고 409 로 거절한다', async () => {
    const { cancel, cancelLine } = build([], [line('a')]);

    await expect(cancel()).rejects.toBeInstanceOf(ConflictError);

    expect(cancelLine).not.toHaveBeenCalled();
  });
});
