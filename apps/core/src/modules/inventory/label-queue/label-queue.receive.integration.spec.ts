import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbService } from '@app/db';
import { ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../schema/inventory.schema';
import { inRollbackTx, seedHolder } from '../../fulfillment/services/__support__';
import { makeInboundService } from '../inbound/services/__fixtures__/inbound-harness';
import { InventoryIdempotencyService } from '../core/services/inventory-idempotency.service';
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
  let observer: postgres.Sql;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);
    db = dbService.db;
    observer = postgres(DATABASE_URL ?? '', { max: 1 });
    manager = new LabelQueueManager(
      dbService,
      new LabelQueueReader(dbService),
      makeInboundService(db),
      new InventoryIdempotencyService(dbService),
    );
  });

  afterAll(async () => {
    await observer.end();
    await dbService.onApplicationShutdown();
  });

  async function keyRows(trx: DbTx, key: string) {
    return trx
      .select({ endpoint: wmsTables.inventoryIdempotencyRequests.endpoint })
      .from(wmsTables.inventoryIdempotencyRequests)
      .where(eq(wmsTables.inventoryIdempotencyRequests.key, key));
  }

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
      expect(await keyRows(trx, `${key}:inbound`)).toEqual([]);
    });
  });

  it('없는 창고면 NotFoundError 이고 줄도 멱등 기록도 그대로다', async () => {
    await inRollbackTx(db, async (trx) => {
      const skuId = await seedSku(trx);
      const pendingLine = await seedLine(trx, skuId, false, 3);
      const key = randomUUID();

      await expect(
        trx.transaction((inner) =>
          manager.receive({ ids: [pendingLine], warehouseId: randomUUID(), idempotencyKey: key }, undefined, inner),
        ),
      ).rejects.toBeInstanceOf(NotFoundError);

      expect(await linesOf(trx, [skuId])).toEqual([{ id: pendingLine, skuId, received: false, copies: 3 }]);
      expect(await keyRows(trx, key)).toEqual([]);
      expect(await keyRows(trx, `${key}:inbound`)).toEqual([]);
    });
  });

  it('같은 키와 같은 ids 로 다시 오면 첫 응답을 그대로 돌려주고 다시 입고하지 않는다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuId = await seedSku(trx);
      const pendingLine = await seedLine(trx, skuId, false, 3);
      const key = randomUUID();

      const first = await manager.receive({ ids: [pendingLine], warehouseId, idempotencyKey: key }, undefined, trx);
      const again = await manager.receive(
        { ids: [pendingLine.toUpperCase()], warehouseId, idempotencyKey: key },
        undefined,
        trx,
      );

      expect(first.received).toBe(1);
      expect(again).toEqual(first);
      expect(await receiveEvents(trx, warehouseId)).toEqual([{ skuId, quantity: 3 }]);
      expect(await linesOf(trx, [skuId])).toEqual([{ id: first.lineIds[0], skuId, received: true, copies: 3 }]);
    });
  });

  it('같은 키로 다른 ids 가 오면 충돌이고 새 미입고 줄은 그대로다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuId = await seedSku(trx);
      const lineA = await seedLine(trx, skuId, false, 3);
      const key = randomUUID();
      await manager.receive({ ids: [lineA], warehouseId, idempotencyKey: key }, undefined, trx);
      const lineB = await seedLine(trx, skuId, false, 3);

      await expect(
        trx.transaction((inner) =>
          manager.receive({ ids: [lineB], warehouseId, idempotencyKey: key }, undefined, inner),
        ),
      ).rejects.toBeInstanceOf(ConflictError);

      expect(await receiveEvents(trx, warehouseId)).toEqual([{ skuId, quantity: 3 }]);
      const lines = await linesOf(trx, [skuId]);
      expect(lines.find((l) => l.id === lineB)).toEqual({ id: lineB, skuId, received: false, copies: 3 });
      expect(lines.find((l) => l.received)).toMatchObject({ copies: 3 });
    });
  });

  describe('동시 실행 (실제 커밋)', () => {
    const created: { warehouseId?: string; skuId?: string; holderId?: string; key?: string } = {};

    afterEach(async () => {
      if (created.skuId) await observer`delete from label_queue_lines where sku_id = ${created.skuId}`;
      if (created.key) {
        await observer`delete from inventory_idempotency_requests where key in (${created.key}, ${`${created.key}:inbound`})`;
      }
      if (created.skuId) await observer`delete from skus where id = ${created.skuId}`;
      if (created.holderId) await observer`delete from holders where id = ${created.holderId}`;
      if (created.warehouseId) await observer`delete from warehouses where id = ${created.warehouseId}`;
    });

    async function waitForLockWait(): Promise<void> {
      for (let i = 0; i < 100; i += 1) {
        const rows = await observer`
          select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and query ilike '%label_queue_lines%'`;
        if (rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('receive 가 잠금을 기다리지 않았다');
    }

    it('consume 이 입고됨 줄을 쥔 동안 receive 가 오면 교착 없이 끝난다', async () => {
      const [lowId, highId] = [randomUUID(), randomUUID()].sort();
      const [warehouse] = await db
        .insert(wmsTables.warehouses)
        .values({ name: `lq-wh-${randomUUID().slice(0, 8)}` })
        .returning();
      created.warehouseId = warehouse.id;
      const [holder] = await db
        .insert(wmsTables.holders)
        .values({ name: `lq-holder-${randomUUID().slice(0, 8)}` })
        .returning();
      created.holderId = holder.id;
      const [sku] = await db
        .insert(wmsTables.skus)
        .values({ name: 'lq-concurrency', code: `LQC-${randomUUID()}`, holderId: holder.id })
        .returning();
      created.skuId = sku.id;
      await db.insert(labelQueueLines).values([
        { id: lowId, skuId: sku.id, received: true, copies: 4 },
        { id: highId, skuId: sku.id, received: false, copies: 3 },
      ]);
      const key = randomUUID();
      created.key = key;

      let receiving: Promise<{ received: number; lineIds: string[] }> | undefined;
      await db.transaction(async (trx) => {
        await trx.select().from(labelQueueLines).where(eq(labelQueueLines.id, lowId)).for('update');
        receiving = manager.receive({ ids: [highId], warehouseId: warehouse.id, idempotencyKey: key });
        await waitForLockWait();
        await manager.consume(
          [
            { id: lowId, copies: 1 },
            { id: highId, copies: 3 },
          ],
          trx,
        );
      });

      await expect(receiving).resolves.toEqual({ received: 0, lineIds: [] });
      const rows = await db.select().from(labelQueueLines).where(eq(labelQueueLines.skuId, sku.id));
      expect(rows.map((r) => ({ id: r.id, received: r.received, copies: r.copies }))).toEqual([
        { id: lowId, received: true, copies: 3 },
      ]);
    });
  });
});
