import { DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { StockEventStore, type StockEventOwner } from '../../core/repositories/stock-event.store';
import { wmsSchema } from '../../schema/inventory.schema';
import {
  CORRECTION_EVENT_CANCEL_MESSAGE,
  PUTAWAY_EVENT_CANCEL_MESSAGE,
  RECEIPT_EVENT_CANCEL_MESSAGE,
  StockProjectionManager,
} from './stock-projection.manager';

const TRX = { trx: true };

function makeManager(owner: StockEventOwner | null) {
  const store = {
    findEventOwner: jest.fn().mockResolvedValue(owner),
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
  it.each<[StockEventOwner, string]>([
    ['receipt', RECEIPT_EVENT_CANCEL_MESSAGE],
    ['putaway', PUTAWAY_EVENT_CANCEL_MESSAGE],
    ['correction', CORRECTION_EVENT_CANCEL_MESSAGE],
  ])('%s 기록은 같은 트랜잭션에서 확인해 되돌리지 않고 409 로 안내한다', async (owner, message) => {
    const { manager, store } = makeManager(owner);

    const cancelled = manager.cancelEvent('e1', 'test');

    await expect(cancelled).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelled).rejects.toThrow(message);
    expect(store.findEventOwner).toHaveBeenCalledWith('e1', TRX);
    expect(store.reverseEvent).not.toHaveBeenCalled();
  });

  it('입고 회차·적치와 상관없는 기록은 그대로 반대 기록을 만든다', async () => {
    const { manager, store } = makeManager(null);

    await manager.cancelEvent('e2', 'test');

    expect(store.reverseEvent).toHaveBeenCalledWith('e2', 'test', TRX);
  });
});
