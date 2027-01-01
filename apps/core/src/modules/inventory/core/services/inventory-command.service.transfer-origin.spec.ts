import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { EventsModule } from '@app/events';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { StockAllocationPort } from '../../shared/ports/stock-allocation.port';
import { wmsTables } from '../../schema/inventory.schema';
import { StockEventStore } from '../repositories/stock-event.store';
import { BatchControlledStockGuard } from './batch-controlled-stock.guard';
import { InventoryCommandService } from './inventory-command.service';
import { LocationService } from './location.service';

jest.mock('../../shared/availability/inbound-origin-availability', () => ({
  assertInboundOriginRemovalAllowed: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../shared/locks/reservation-invariant', () => ({
  assertReservationInvariant: jest.fn().mockResolvedValue(undefined),
}));

const SKU = 'sku-1';
const FROM = 'wh-from';
const TO = 'wh-to';
const TRANSIT = 'loc-transit';

async function setup() {
  const events: Record<string, unknown>[] = [];
  const rowsOf = (table: unknown, fields: unknown) => {
    if (table === wmsTables.stockLedgers) {
      return [{ qty: 10 }];
    }

    return table === wmsTables.stockEvents && !fields ? events.slice(-1) : [];
  };
  const chain = (rows: unknown[]) => {
    const builder = {
      from: () => builder,
      innerJoin: () => builder,
      groupBy: () => builder,
      where: () => builder,
      limit: () => builder,
      for: () => builder,
      set: () => builder,
      onConflictDoNothing: () => builder,
      onConflictDoUpdate: () => builder,
      returning: () => builder,
      then: (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(rows).then(resolve, reject),
    };

    return builder;
  };
  const tx = {
    execute: jest.fn().mockResolvedValue([]),
    query: {
      skus: { findFirst: jest.fn().mockResolvedValue({ id: SKU, name: '재고' }) },
      stockLedgers: { findFirst: jest.fn().mockResolvedValue(null) },
    },
    select: (fields?: unknown) => ({ from: (table: unknown) => chain(rowsOf(table, fields)) }),
    update: () => chain([{}]),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        if (table !== wmsTables.stockEvents) {
          return chain([]);
        }

        events.push({ id: `event-${events.length + 1}`, ...values });

        return chain(events.slice(-1));
      },
    }),
  };
  const recalculate = jest.fn().mockResolvedValue([]);
  const moduleRef = await Test.createTestingModule({
    providers: [
      InventoryCommandService,
      StockEventStore,
      { provide: DbService, useValue: { db: tx, run: (body: (trx: typeof tx) => unknown) => body(tx) } },
      { provide: EventsModule.getPublisherToken(INVENTORY_STREAM.topic.topic), useValue: {} },
      { provide: ProductSellableQuantityService, useValue: { recalculateAndPublishForSku: recalculate } },
      { provide: StockAllocationPort, useValue: { lockBoxes: jest.fn(), settleAfterLedger: jest.fn() } },
      { provide: BatchControlledStockGuard, useValue: { assertRemovalAllowed: jest.fn() } },
      {
        provide: LocationService,
        useValue: {
          ensureSystemLocations: jest.fn(),
          getSystemLocationByRole: jest.fn().mockResolvedValue({ id: TRANSIT }),
        },
      },
    ],
  }).compile();

  return {
    command: moduleRef.get(InventoryCommandService),
    store: moduleRef.get(StockEventStore),
    lastChanges: () => recalculate.mock.calls.at(-1)?.[2],
  };
}

describe('재계산이 듣는 재고 변화', () => {
  const ship = { skuId: SKU, fromWarehouseId: FROM, fromLocationId: 'loc-shelf', quantity: 3 };
  const arrive = { ...ship, fromLocationId: TRANSIT, toWarehouseId: TO, toLocationId: 'loc-inbound' };

  it('창고 사이 이동은 떠날 때 빼고, 도착할 때 어느 창고에서 떠났는지 함께 알린다', async () => {
    const { command, lastChanges } = await setup();

    await command.transferShip(ship);
    expect(lastChanges()).toEqual({ onHandChanges: [{ skuId: SKU, warehouseId: FROM, delta: -3 }] });

    await command.transferReceive(arrive);
    expect(lastChanges()).toEqual({
      onHandChanges: [{ skuId: SKU, warehouseId: TO, delta: 3, transferredFrom: FROM }],
    });
  });

  it('떠난 이동을 되돌리면 떠났던 창고에서 온 것으로 알린다', async () => {
    const { command, store, lastChanges } = await setup();
    const { eventId } = await command.transferShip(ship);

    await store.reverseEvent(eventId ?? '');

    expect(lastChanges()).toEqual({
      onHandChanges: [{ skuId: SKU, warehouseId: FROM, delta: 3, transferredFrom: FROM }],
    });
  });

  it('도착한 이동을 되돌리면 도착 창고에서 뺀다', async () => {
    const { command, store, lastChanges } = await setup();
    const { eventId } = await command.transferReceive(arrive);

    await store.reverseEvent(eventId ?? '');

    expect(lastChanges()).toEqual({ onHandChanges: [{ skuId: SKU, warehouseId: TO, delta: -3 }] });
  });

  it('보통 입고는 떠난 창고 없이 알린다', async () => {
    const { command, lastChanges } = await setup();

    await command.receive({ skuId: SKU, toWarehouseId: TO, toLocationId: 'loc-inbound', quantity: 3 });

    expect(lastChanges()).toEqual({ onHandChanges: [{ skuId: SKU, warehouseId: TO, delta: 3 }] });
  });
});
