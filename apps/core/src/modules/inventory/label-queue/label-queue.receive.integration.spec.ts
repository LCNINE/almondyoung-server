import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbService } from '@app/db';
import { DbTx, wmsSchema, wmsTables } from '../schema/inventory.schema';
import { inRollbackTx, seedHolder } from '../../fulfillment/services/__support__';
import { makeInboundService } from '../inbound/services/__fixtures__/inbound-harness';
import { labelQueueLines } from './label-queue.schema';
import { LabelQueueManager } from './label-queue.manager';
import { LabelQueueReader } from './label-queue.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('LabelQueueManager.receive (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);

  let dbService: DbService<typeof wmsSchema>;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let manager: LabelQueueManager;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);
    db = dbService.db;
    manager = new LabelQueueManager(dbService, new LabelQueueReader(dbService), makeInboundService(db));
  });

  afterAll(async () => {
    await dbService.onApplicationShutdown();
  });

  async function seedWarehouse(trx: DbTx) {
    const [warehouse] = await trx
      .insert(wmsTables.warehouses)
      .values({ name: `lq-wh-${randomUUID().slice(0, 8)}` })
      .returning();
    return warehouse.id;
  }

  async function seedSku(trx: DbTx) {
    const { holderId } = await seedHolder(trx);
    const [sku] = await trx
      .insert(wmsTables.skus)
      .values({ name: 'lq-receive', code: `LQR-${randomUUID()}`, holderId })
      .returning();
    return sku.id;
  }

  async function seedLine(trx: DbTx, skuId: string, received: boolean, copies: number) {
    const [line] = await trx.insert(labelQueueLines).values({ skuId, received, copies }).returning();
    return line.id;
  }

  async function linesOf(trx: DbTx, skuIds: string[]) {
    return trx
      .select({
        id: labelQueueLines.id,
        skuId: labelQueueLines.skuId,
        received: labelQueueLines.received,
        copies: labelQueueLines.copies,
      })
      .from(labelQueueLines)
      .where(inArray(labelQueueLines.skuId, skuIds));
  }

  async function receiveEvents(trx: DbTx, warehouseId: string) {
    return trx
      .select({ skuId: wmsTables.stockEvents.skuId, quantity: wmsTables.stockEvents.quantity })
      .from(wmsTables.stockEvents)
      .where(
        and(eq(wmsTables.stockEvents.toWarehouseId, warehouseId), eq(wmsTables.stockEvents.transitionType, 'RECEIVE')),
      );
  }

  it('미입고 두 줄을 매수만큼 입고하고 입고됨으로 옮긴다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuA = await seedSku(trx);
      const skuB = await seedSku(trx);
      const lineA = await seedLine(trx, skuA, false, 3);
      const lineB = await seedLine(trx, skuB, false, 2);

      const result = await manager.receive(
        { ids: [lineA, lineB], warehouseId, idempotencyKey: randomUUID() },
        undefined,
        trx,
      );

      expect(result.received).toBe(2);
      const events = await receiveEvents(trx, warehouseId);
      expect(events.map((e) => [e.skuId, e.quantity]).sort()).toEqual(
        [
          [skuA, 3],
          [skuB, 2],
        ].sort(),
      );
      const memos = await trx
        .select({ memo: wmsTables.inboundReceiptLines.memo })
        .from(wmsTables.inboundReceiptLines)
        .where(inArray(wmsTables.inboundReceiptLines.skuId, [skuA, skuB]));
      expect(memos.map((m) => m.memo)).toEqual(['인쇄대기에서 입고', '인쇄대기에서 입고']);
      const lines = await linesOf(trx, [skuA, skuB]);
      expect(lines).toHaveLength(2);
      expect(lines.every((l) => l.received)).toBe(true);
      expect(new Set(result.lineIds)).toEqual(new Set(lines.map((l) => l.id)));
    });
  });

  it('같은 SKU 의 입고됨 줄이 있으면 그 줄에 매수를 더하고 미입고 줄은 지운다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuId = await seedSku(trx);
      const receivedLine = await seedLine(trx, skuId, true, 4);
      const pendingLine = await seedLine(trx, skuId, false, 3);

      const result = await manager.receive(
        { ids: [pendingLine.toUpperCase()], warehouseId, idempotencyKey: randomUUID() },
        undefined,
        trx,
      );

      expect(result).toEqual({ received: 1, lineIds: [receivedLine] });
      expect(await linesOf(trx, [skuId])).toEqual([{ id: receivedLine, skuId, received: true, copies: 7 }]);
    });
  });

  it('입고됨 줄과 없는 id 는 건너뛴다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuA = await seedSku(trx);
      const skuB = await seedSku(trx);
      const pendingLine = await seedLine(trx, skuA, false, 2);
      const receivedLine = await seedLine(trx, skuB, true, 5);

      const result = await manager.receive(
        { ids: [pendingLine, receivedLine, randomUUID()], warehouseId, idempotencyKey: randomUUID() },
        undefined,
        trx,
      );

      expect(result.received).toBe(1);
      expect(await receiveEvents(trx, warehouseId)).toEqual([{ skuId: skuA, quantity: 2 }]);
      const lines = await linesOf(trx, [skuA, skuB]);
      expect(lines.find((l) => l.skuId === skuB)).toEqual({ id: receivedLine, skuId: skuB, received: true, copies: 5 });
      expect(lines.find((l) => l.skuId === skuA)).toMatchObject({ received: true, copies: 2 });
    });
  });

  it('미입고가 하나도 없으면 입고하지 않고 0 을 돌려준다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuId = await seedSku(trx);
      const receivedLine = await seedLine(trx, skuId, true, 5);
      const key = randomUUID();

      const result = await manager.receive({ ids: [receivedLine], warehouseId, idempotencyKey: key }, undefined, trx);

      expect(result).toEqual({ received: 0, lineIds: [] });
      expect(await receiveEvents(trx, warehouseId)).toEqual([]);
      const keys = await trx
        .select({ id: wmsTables.inventoryIdempotencyRequests.id })
        .from(wmsTables.inventoryIdempotencyRequests)
        .where(eq(wmsTables.inventoryIdempotencyRequests.key, key));
      expect(keys).toEqual([]);
    });
  });

  it('입고가 실패하면 줄도 멱등 기록도 그대로다', async () => {
    await inRollbackTx(db, async (trx) => {
      const skuId = await seedSku(trx);
      const pendingLine = await seedLine(trx, skuId, false, 3);
      const key = randomUUID();

      await expect(
        trx.transaction((inner) =>
          manager.receive({ ids: [pendingLine], warehouseId: randomUUID(), idempotencyKey: key }, undefined, inner),
        ),
      ).rejects.toThrow();

      expect(await linesOf(trx, [skuId])).toEqual([{ id: pendingLine, skuId, received: false, copies: 3 }]);
      const keys = await trx
        .select({ id: wmsTables.inventoryIdempotencyRequests.id })
        .from(wmsTables.inventoryIdempotencyRequests)
        .where(eq(wmsTables.inventoryIdempotencyRequests.key, key));
      expect(keys).toEqual([]);
    });
  });
});
