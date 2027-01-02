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
    query: {
      stockEvents: { findFirst: () => Promise.resolve(EXISTING) },
      skus: { findFirst: () => Promise.resolve({ id: 'sku', name: '상품' }) },
      stockLedgers: { findFirst: () => Promise.resolve(undefined) },
    },
  };
  const dbService = { run: (fn: (tx: unknown) => unknown) => fn(trx) } as never;
  const store = new StockEventStore(dbService, {} as never, {} as never);
  const command = new InventoryCommandService(dbService, store, {} as never, {} as never, {} as never);

  const moveInternal = (extra: { requireNewEvent?: true } = {}) =>
    command.moveInternal({
      skuId: 'sku',
      warehouseId: 'warehouse',
      fromLocationId: 'zone',
      toLocationId: 'shelf',
      quantity: 1,
      idempotencyKey: 'k',
      ...extra,
    });
  const receive = (extra: { requireNewEvent?: true } = {}) =>
    command.receive({
      skuId: 'sku',
      toWarehouseId: 'warehouse',
      toLocationId: 'zone',
      quantity: 1,
      idempotencyKey: 'k',
      ...extra,
    });

  return { moveInternal, receive };
}

describe.each(['adjustUp', 'adjustDown'] as const)('InventoryCommandService.%s 이미 쓴 이벤트 키', (method) => {
  const build = (existing: { id: string }[]) => {
    const query = { from: () => query, where: () => query, limit: () => Promise.resolve(existing) };
    const trx = {
      select: () => query,
      execute: () => Promise.resolve([]),
      query: {
        skus: { findFirst: () => Promise.resolve({ id: 'sku', name: '상품' }) },
        stockLedgers: { findFirst: () => Promise.resolve({ qty: 10 }) },
      },
    };
    const createEvent = jest.fn<Promise<unknown>, unknown[]>(() => Promise.resolve({ id: 'event' }));
    const command = new InventoryCommandService(
      { run: (fn: (tx: unknown) => unknown) => fn(trx) } as never,
      { lockAllocationBoxes: jest.fn(), assertRemovable: jest.fn(), createEvent } as never,
      {} as never,
      {} as never,
    );
    const adjust = (correctsEventId?: string) =>
      command[method]({
        skuId: 'sku',
        warehouseId: 'warehouse',
        locationId: 'zone',
        quantity: 1,
        idempotencyKey: 'k',
        correctsEventId,
      });

    return { adjust, createEvent };
  };

  it('기록을 고치는 조정이면 409', async () => {
    const { adjust, createEvent } = build([EXISTING]);

    await expect(adjust('original')).rejects.toBeInstanceOf(ConflictError);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('일반 조정은 지금처럼 옛 이벤트를 돌려준다', async () => {
    await expect(build([EXISTING]).adjust()).resolves.toEqual({ eventId: 'old-event' });
  });

  it('기록을 고치는 조정만 새 이벤트를 요구한다', async () => {
    const { adjust, createEvent } = build([]);

    await adjust('original');
    await adjust();

    expect(createEvent.mock.calls.map(([input]) => (input as { requireNewEvent?: true }).requireNewEvent)).toEqual([
      true,
      undefined,
    ]);
  });
});

describe.each(['moveInternal', 'receive'] as const)('InventoryCommandService.%s 이미 쓴 이벤트 키', (method) => {
  it('새 이벤트를 요구하면 옛 이벤트를 성공으로 보지 않고 409', async () => {
    await expect(build()[method]({ requireNewEvent: true })).rejects.toBeInstanceOf(ConflictError);
  });

  it('요구하지 않으면 지금처럼 옛 이벤트를 돌려준다', async () => {
    await expect(build()[method]()).resolves.toEqual({ eventId: 'old-event' });
  });
});
