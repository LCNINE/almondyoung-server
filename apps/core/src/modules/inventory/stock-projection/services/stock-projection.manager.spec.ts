import { DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { StockEventStore, type StockEventOwner } from '../../core/repositories/stock-event.store';
import { InventoryCommandService } from '../../core/services/inventory-command.service';
import { readStockEventSnapshots, withStockEventEdits } from '../../core/services/stock-event-edits';
import { wmsSchema } from '../../schema/inventory.schema';
import {
  CORRECTION_EVENT_CANCEL_MESSAGE,
  NOTHING_LEFT_CANCEL_MESSAGE,
  PUTAWAY_EVENT_CANCEL_MESSAGE,
  RECEIPT_EVENT_CANCEL_MESSAGE,
  REVERSAL_EVENT_CANCEL_MESSAGE,
  StockProjectionManager,
} from './stock-projection.manager';

jest.mock('../../core/services/stock-event-edits', () => ({
  readStockEventSnapshots: jest.fn(),
  withStockEventEdits: jest.fn(),
}));

const inbound = {
  skuId: 'sku',
  fromWarehouseId: null,
  fromLocationId: null,
  toWarehouseId: 'warehouse',
  toLocationId: 'location',
};
const outbound = {
  skuId: 'sku',
  fromWarehouseId: 'warehouse',
  fromLocationId: 'location',
  toWarehouseId: null,
  toLocationId: null,
};

function makeManager({
  owner = null,
  corrected,
  remaining = 0,
}: { owner?: StockEventOwner | null; corrected?: object; remaining?: number } = {}) {
  const calls: string[] = [];
  const query = {
    from: () => query,
    innerJoin: () => query,
    where: () => query,
    limit: () => {
      calls.push('corrections');

      return Promise.resolve(corrected ? [corrected] : []);
    },
  };
  const trx = { select: () => query };
  const store = {
    findEventOwner: jest.fn(() => {
      calls.push('owner');

      return Promise.resolve(owner);
    }),
    reverseEvent: jest.fn().mockResolvedValue({ id: 'reversal' }),
  };
  const command = { adjustUp: jest.fn(), adjustDown: jest.fn() };

  jest.mocked(withStockEventEdits).mockImplementation((_tx, _input, fn) => {
    calls.push('lock');

    return fn();
  });
  jest
    .mocked(readStockEventSnapshots)
    .mockResolvedValue([
      { eventId: 'e1', warehouseId: 'warehouse', supplierId: null, quantity: remaining, unitCost: null },
    ]);

  const manager = new StockProjectionManager(
    { run: (work: (tx: unknown) => unknown) => work(trx) } as unknown as DbService<typeof wmsSchema>,
    store as unknown as StockEventStore,
    command as unknown as InventoryCommandService,
  );

  return { manager, store, command, trx, calls };
}

describe('StockProjectionManager.cancelEvent', () => {
  it.each<[StockEventOwner, string]>([
    ['receipt', RECEIPT_EVENT_CANCEL_MESSAGE],
    ['putaway', PUTAWAY_EVENT_CANCEL_MESSAGE],
    ['correction', CORRECTION_EVENT_CANCEL_MESSAGE],
    ['reversal', REVERSAL_EVENT_CANCEL_MESSAGE],
  ])('%s 기록은 같은 트랜잭션에서 확인해 되돌리지 않고 409 로 안내한다', async (owner, message) => {
    const { manager, store, trx } = makeManager({ owner });

    const cancelled = manager.cancelEvent('e1', { reason: 'test' });

    await expect(cancelled).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelled).rejects.toThrow(message);
    expect(store.findEventOwner).toHaveBeenCalledWith('e1', trx);
    expect(store.reverseEvent).not.toHaveBeenCalled();
  });

  it('고친 적 없는 기록은 그대로 반대 기록을 만들고, 잠근 뒤에 판단한다', async () => {
    const { manager, store, command, trx, calls } = makeManager();

    await manager.cancelEvent('e1', { reason: 'test' }, 'actor');

    expect(withStockEventEdits).toHaveBeenLastCalledWith(
      trx,
      { eventIds: ['e1'], work: '선택 취소', actorId: 'actor' },
      expect.any(Function),
    );
    expect(calls).toEqual(['lock', 'owner', 'corrections']);
    expect(store.reverseEvent).toHaveBeenCalledWith('e1', 'test', trx);
    expect(command.adjustDown).not.toHaveBeenCalled();
    expect(command.adjustUp).not.toHaveBeenCalled();
  });

  it.each([null, 'edit'])('화면에서 본 마지막 수정(%s)을 수정 잠금에 넘긴다', async (lastEditId) => {
    const { manager } = makeManager();

    await manager.cancelEvent('e1', { lastEditId });

    expect(jest.mocked(withStockEventEdits).mock.lastCall?.[1]).toMatchObject({ lastEditId });
  });

  it('마지막 수정을 안 보내면 null 이 아니라 undefined 로 넘긴다', async () => {
    const { manager } = makeManager();

    await manager.cancelEvent('e1', { reason: 'test' });

    expect(jest.mocked(withStockEventEdits).mock.lastCall?.[1].lastEditId).toBeUndefined();
  });

  it('3개에서 5개로 고친 늘리기를 취소하면 5개를 뺀다', async () => {
    const { manager, store, command, trx } = makeManager({ corrected: inbound, remaining: 5 });

    await manager.cancelEvent('e1', { reason: ' test ' });

    expect(command.adjustDown).toHaveBeenCalledWith(
      {
        skuId: 'sku',
        warehouseId: 'warehouse',
        locationId: 'location',
        quantity: 5,
        reason: 'test',
        correctsEventId: 'e1',
      },
      trx,
    );
    expect(command.adjustUp).not.toHaveBeenCalled();
    expect(store.reverseEvent).not.toHaveBeenCalled();
  });

  it('고친 빼기를 취소하면 남은 수량을 같은 자리에 되돌려 넣는다', async () => {
    const { manager, command, trx } = makeManager({ corrected: outbound, remaining: 2 });

    await manager.cancelEvent('e1');

    expect(command.adjustUp).toHaveBeenCalledWith(
      {
        skuId: 'sku',
        warehouseId: 'warehouse',
        locationId: 'location',
        quantity: 2,
        reason: '선택 취소',
        correctsEventId: 'e1',
      },
      trx,
    );
    expect(command.adjustDown).not.toHaveBeenCalled();
  });

  it('고쳐서 남은 수량이 없으면 409 로 거절한다', async () => {
    const { manager, command } = makeManager({ corrected: inbound, remaining: 0 });

    const cancelled = manager.cancelEvent('e1');

    await expect(cancelled).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelled).rejects.toThrow(NOTHING_LEFT_CANCEL_MESSAGE);
    expect(command.adjustDown).not.toHaveBeenCalled();
  });
});
