import { ConflictError } from '@app/shared';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { RECEIPT_EVENT_CANCEL_MESSAGE, StockProjectionManager } from './stock-projection.manager';

function makeManager(receiptLine: { receiptId: string; lineId: string } | null) {
  const store = {
    findReceiptLineByEvent: jest.fn().mockResolvedValue(receiptLine),
    reverseEvent: jest.fn().mockResolvedValue({ id: 'reversal' }),
  };
  const manager = new StockProjectionManager(store as unknown as StockEventStore);

  return { manager, store };
}

describe('StockProjectionManager.cancelEvent', () => {
  it('입고 회차에서 생긴 기록은 되돌리지 않고 입고 화면으로 보낸다', async () => {
    const { manager, store } = makeManager({ receiptId: 'r1', lineId: 'l1' });

    const cancelled = manager.cancelEvent('e1', 'test');

    await expect(cancelled).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelled).rejects.toThrow(RECEIPT_EVENT_CANCEL_MESSAGE);
    expect(store.findReceiptLineByEvent).toHaveBeenCalledWith('e1');
    expect(store.reverseEvent).not.toHaveBeenCalled();
  });

  it('입고 회차와 상관없는 기록은 그대로 반대 기록을 만든다', async () => {
    const { manager, store } = makeManager(null);

    await manager.cancelEvent('e2', 'test');

    expect(store.reverseEvent).toHaveBeenCalledWith('e2', 'test');
  });
});
