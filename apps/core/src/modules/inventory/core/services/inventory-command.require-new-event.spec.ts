import { ConflictError } from '@app/shared';
import { StockEventStore } from '../repositories/stock-event.store';
import { InventoryCommandService } from './inventory-command.service';

const EXISTING = { id: 'old-event' };

/** 이벤트 키가 이미 쓰인 DB 를 흉내 낸다 — 삽입은 비고, 조회는 옛 이벤트를 돌려준다. */
function build() {
  const trx = {
    insert: () => ({
      values: () => ({ onConflictDoNothing: () => ({ returning: () => Promise.resolve([]) }) }),
    }),
    query: { stockEvents: { findFirst: () => Promise.resolve(EXISTING) } },
  };
  const dbService = { run: (fn: (tx: unknown) => unknown) => fn(trx) } as never;
  const store = new StockEventStore(dbService, {} as never, {} as never);
  const command = new InventoryCommandService(dbService, store, {} as never, {} as never, {} as never);

  return (extra: { requireNewEvent?: true } = {}) =>
    command.moveInternal({
      skuId: 'sku',
      warehouseId: 'warehouse',
      fromLocationId: 'zone',
      toLocationId: 'shelf',
      quantity: 1,
      idempotencyKey: 'k',
      ...extra,
    });
}

describe('InventoryCommandService.moveInternal 이미 쓴 이벤트 키', () => {
  it('새 이벤트를 요구하면 옛 이벤트를 성공으로 보지 않고 409', async () => {
    await expect(build()({ requireNewEvent: true })).rejects.toBeInstanceOf(ConflictError);
  });

  it('요구하지 않으면 지금처럼 옛 이벤트를 돌려준다', async () => {
    await expect(build()()).resolves.toEqual({ eventId: 'old-event' });
  });
});
