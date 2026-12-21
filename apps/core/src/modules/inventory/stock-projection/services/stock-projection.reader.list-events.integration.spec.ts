import { randomUUID } from 'crypto';
import { formatInTimeZone } from 'date-fns-tz';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbService } from '@app/db';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { StockEventStore } from '../../core/repositories/stock-event.store';
import { DeferredStockAllocation } from '../../shared/ports/stock-allocation.port';
import { StockProjectionReader } from './stock-projection.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('StockProjectionReader.listWarehouseEvents (PostgreSQL, rollback-only)', () => {
  jest.setTimeout(120_000);

  let sql: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let eventStore: StockEventStore;
  let reader: StockProjectionReader;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: wmsSchema });
    const dbService = {
      db,
      run: <T>(fn: (tx: DbTx) => Promise<T>, tx?: DbTx): Promise<T> =>
        tx ? fn(tx) : db.transaction((inner) => fn(inner as unknown as DbTx)),
    } as unknown as DbService<typeof wmsSchema>;
    const sellable = {
      recalculateAndPublishForSku: jest.fn().mockResolvedValue(undefined),
    } as unknown as ProductSellableQuantityService;
    eventStore = new StockEventStore(dbService, sellable, new DeferredStockAllocation());
    reader = new StockProjectionReader(dbService, eventStore);
  });

  afterAll(async () => {
    await sql.end();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      db.transaction(async (tx) => {
        await fn(tx as unknown as DbTx);
        throw new Rollback('intentional rollback');
      }),
    ).rejects.toThrow(Rollback);
  }

  it('취소한 기록은 원본이 취소됨, 반대 기록이 취소 기록으로 나온다', async () => {
    await inRollbackTx(async (tx) => {
      const suffix = randomUUID();
      const [warehouse] = await tx
        .insert(wmsTables.warehouses)
        .values({ name: `list-events-wh-${suffix}` })
        .returning();
      const [holder] = await tx
        .insert(wmsTables.holders)
        .values({ name: `list-events-holder-${suffix}` })
        .returning();
      const [sku] = await tx
        .insert(wmsTables.skus)
        .values({ name: 'list-events-sku', code: `LIST-EVENTS-${suffix}`, holderId: holder.id })
        .returning();
      const [location] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: warehouse.id, code: `LIST-EVENTS-${suffix}`, locationType: 'zone' })
        .returning();

      const kept = await eventStore.createEvent(
        {
          skuId: sku.id,
          toWarehouseId: warehouse.id,
          toLocationId: location.id,
          toState: 'ON_HAND',
          transitionType: 'RECEIVE',
          quantity: 5,
          occurredAt: new Date(),
        },
        tx,
      );
      const cancelled = await eventStore.createEvent(
        {
          skuId: sku.id,
          toWarehouseId: warehouse.id,
          toLocationId: location.id,
          toState: 'ON_HAND',
          transitionType: 'RECEIVE',
          quantity: 2,
          occurredAt: new Date(),
        },
        tx,
      );
      if (!kept || !cancelled) throw new Error('event not created');
      await eventStore.reverseEvent(cancelled.id, 'test', tx);

      const today = formatInTimeZone(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
      const { data, total } = await reader.listWarehouseEvents(
        { warehouseId: warehouse.id, from: today, to: today, page: 1, limit: 20 },
        tx,
      );

      expect(total).toBe(3);
      const byId = new Map(data.map((row) => [row.id, row]));
      expect(byId.get(kept.id)).toMatchObject({ cancelled: false, isReversal: false });
      expect(byId.get(cancelled.id)).toMatchObject({ cancelled: true, isReversal: false });
      const reversal = data.find((row) => row.id !== kept.id && row.id !== cancelled.id);
      expect(reversal).toMatchObject({ isReversal: true, quantity: -2 });
    });
  });
});
