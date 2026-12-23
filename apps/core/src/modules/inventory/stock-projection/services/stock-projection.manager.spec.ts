import { DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { wmsSchema } from '../../schema/inventory.schema';
import {
  PUTAWAY_EVENT_CANCEL_MESSAGE,
  RECEIPT_EVENT_CANCEL_MESSAGE,
  StockProjectionManager,
} from './stock-projection.manager';

const TRX = { trx: true };

function makeManager(receiptLine: { receiptId: string; lineId: string } | null, isPutaway = false) {
  const store = {
    findReceiptLineByEvent: jest.fn().mockResolvedValue(receiptLine),
    isPutawayEvent: jest.fn().mockResolvedValue(isPutaway),
    reverseEvent: jest.fn().mockResolvedValue({ id: 'reversal' }),
  };
  const dbService = { run: (work: (trx: unknown) => unknown) => work(TRX) };
  const manager = new StockProjectionManager(
    dbService as unknown as DbService<typeof wmsSchema>,
    store as unknown as StockEventStore,
  );

  return { manager, store };
}

describe('StockProjectionManager.cancelEvent', () => {
  it('입고 회차에서 생긴 기록은 되돌리지 않고 입고 화면으로 보낸다', async () => {
    const { manager, store } = makeManager({ receiptId: 'r1', lineId: 'l1' });

    const cancelled = manager.cancelEvent('e1', 'test');

    await expect(cancelled).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelled).rejects.toThrow(RECEIPT_EVENT_CANCEL_MESSAGE);
    expect(store.findReceiptLineByEvent).toHaveBeenCalledWith('e1', TRX);
    expect(store.reverseEvent).not.toHaveBeenCalled();
  });

  it('적치에서 생긴 기록은 같은 트랜잭션에서 확인해 되돌리지 않고 적치 취소로 보낸다', async () => {
    const { manager, store } = makeManager(null, true);

    const cancelled = manager.cancelEvent('e3', 'test');

    await expect(cancelled).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelled).rejects.toThrow(PUTAWAY_EVENT_CANCEL_MESSAGE);
    expect(store.isPutawayEvent).toHaveBeenCalledWith('e3', TRX);
    expect(store.reverseEvent).not.toHaveBeenCalled();
  });

  it('입고 회차·적치와 상관없는 기록은 그대로 반대 기록을 만든다', async () => {
    const { manager, store } = makeManager(null);

    await manager.cancelEvent('e2', 'test');

    expect(store.reverseEvent).toHaveBeenCalledWith('e2', 'test', TRX);
  });
});
