import { ConflictError } from '@app/shared';
import { withStockEventEdits } from '../../core/services/stock-event-edits';
import { wmsTables } from '../../schema/inventory.schema';
import { lockInboundShipmentBox } from './inbound-shipment-locks';
import { InboundShipmentReceivingManager } from './inbound-shipment-receiving.manager';

jest.mock('../../core/services/stock-event-edits', () => ({ withStockEventEdits: jest.fn() }));
jest.mock('./inbound-shipment-locks', () => ({
  lockInboundShipment: jest.fn().mockResolvedValue({ id: 'shipment', status: 'receiving', closedReason: null }),
  lockInboundShipmentBox: jest.fn(),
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

function build(lines: object[], { versionAfterLock = 1 } = {}) {
  const reads: unknown[] = [];
  const tx = {
    select: () => {
      let rows: object[] = [];
      const query = {
        from: (table: unknown) => {
          reads.push(table);
          rows = table === wmsTables.inboundShipmentBoxes ? [{ version: 1 }] : lines;

          return query;
        },
        innerJoin: () => query,
        where: () => query,
        orderBy: () => query,
        limit: () => query,
        then: (resolve: (value: object[]) => unknown) => Promise.resolve(rows).then(resolve),
      };

      return query;
    },
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  };
  const cancelLine = jest.fn(({ receiptLineId }: { receiptLineId: string }) =>
    Promise.resolve({ skuId: receiptLineId, eventId: 'reversal', quantity: 1 }),
  );

  jest.mocked(withStockEventEdits).mockReset();
  jest.mocked(withStockEventEdits).mockImplementation((_tx, _input, fn) => fn());
  jest
    .mocked(lockInboundShipmentBox)
    .mockResolvedValue({ id: 'box', label: 'L1', status: 'received', version: versionAfterLock } as never);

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

  return { cancel, cancelLine, tx, reads };
}

describe('InboundShipmentReceivingManager.cancelBoxReceipt', () => {
  it('상자에 든 입고 기록을 한꺼번에 잠그고 상자 입고 취소로 남긴다', async () => {
    const { cancel, cancelLine, tx, reads } = build([line('a'), line('b')]);

    await expect(cancel()).resolves.toMatchObject({ boxId: 'box', canceledCountIds: ['count-a', 'count-b'] });

    expect(reads[0]).toBe(wmsTables.inboundShipmentBoxes);
    expect(withStockEventEdits).toHaveBeenCalledTimes(1);
    expect(withStockEventEdits).toHaveBeenCalledWith(
      tx,
      { eventIds: ['event-a', 'event-b'], work: '상자 입고 취소', actorId: 'actor' },
      expect.any(Function),
    );
    expect(cancelLine).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['수량이 있게 다시 확정', [line('a')]],
    ['0개로 다시 확정', []],
  ])('잠그는 사이에 취소되고 %s된 상자는 취소하지 않고 409 로 거절한다', async (_name, lines) => {
    const { cancel, cancelLine } = build(lines, { versionAfterLock: 3 });

    const cancelled = cancel();

    await expect(cancelled).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelled).rejects.toThrow('방금 이 상자의 입고가 바뀌었어요');
    expect(cancelLine).not.toHaveBeenCalled();
  });
});
