import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbService } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../schema/inventory.schema';
import { inRollbackTx, seedHolder } from '../../fulfillment/services/__support__';
import { makeInboundService } from '../inbound/services/__fixtures__/inbound-harness';
import { InventoryIdempotencyService } from '../core/services/inventory-idempotency.service';
import { labelQueueLines } from './label-queue.schema';
import { LabelQueueChangedError, LabelQueueManager, lockLabelQueue } from './label-queue.manager';
import { LabelQueueReader } from './label-queue.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('LabelQueueManager.receive (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);

  let dbService: DbService<typeof wmsSchema>;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let manager: LabelQueueManager;
  let reader: LabelQueueReader;
  let observer: postgres.Sql;

  beforeAll(() => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);
    db = dbService.db;
    observer = postgres(DATABASE_URL ?? '', { max: 1 });
    reader = new LabelQueueReader(dbService);
    manager = new LabelQueueManager(
      dbService,
      reader,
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

  it('합쳐서 200 을 넘어도 매수를 잃지 않고, 더 쌓으면 그만큼 늘며, 나눠 비울 수 있다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuId = await seedSku(trx);
      const receivedLine = await seedLine(trx, skuId, true, 190);
      const pendingLine = await seedLine(trx, skuId, false, 30);
      const full = (copies: number) => [{ id: receivedLine, skuId, received: true, copies }];

      await manager.receive({ ids: [pendingLine], warehouseId, idempotencyKey: randomUUID() }, undefined, trx);
      expect(await linesOf(trx, [skuId])).toEqual(full(220));
      expect((await reader.get(receivedLine, trx))?.copies).toBe(220);

      await manager.add([{ skuId, copies: 10, received: true }], trx);
      expect(await linesOf(trx, [skuId])).toEqual(full(230));

      const consumed = await manager.consume(
        [
          { id: receivedLine, copies: 200 },
          { id: receivedLine, copies: 30 },
        ],
        trx,
      );
      expect(consumed).toEqual({ consumed: 1, removed: 1 });
      expect(await linesOf(trx, [skuId])).toEqual([]);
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

  it('화면 매수가 하나라도 다르면 LABEL_QUEUE_CHANGED 이고 아무것도 입고하지 않는다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuA = await seedSku(trx);
      const skuB = await seedSku(trx);
      const lineA = await seedLine(trx, skuA, false, 3);
      const lineB = await seedLine(trx, skuB, false, 2);

      await expect(
        manager.receive(
          {
            ids: [lineA, lineB],
            warehouseId,
            idempotencyKey: randomUUID(),
            expected: [
              { id: lineA, copies: 3 },
              { id: lineB, copies: 5 },
            ],
          },
          undefined,
          trx,
        ),
      ).rejects.toBeInstanceOf(LabelQueueChangedError);
      expect(await receiveEvents(trx, warehouseId)).toEqual([]);
      expect((await linesOf(trx, [skuA, skuB])).sort((x, y) => x.copies - y.copies)).toEqual([
        { id: lineB, skuId: skuB, received: false, copies: 2 },
        { id: lineA, skuId: skuA, received: false, copies: 3 },
      ]);
    });
  });

  it('매수가 같아도 확인 뒤 옵션이 삭제됐으면 LABEL_QUEUE_CHANGED 이고 아무것도 입고하지 않는다', async () => {
    await inRollbackTx(db, async (trx) => {
      const warehouseId = await seedWarehouse(trx);
      const skuId = await seedSku(trx);
      const lineId = await seedLine(trx, skuId, false, 3);

      await trx.update(wmsTables.skus).set({ isDeleted: true }).where(eq(wmsTables.skus.id, skuId));

      await expect(
        manager.receive(
          { ids: [lineId], warehouseId, idempotencyKey: randomUUID(), expected: [{ id: lineId, copies: 3 }] },
          undefined,
          trx,
        ),
      ).rejects.toBeInstanceOf(LabelQueueChangedError);
      expect(await receiveEvents(trx, warehouseId)).toEqual([]);
      expect(await linesOf(trx, [skuId])).toEqual([{ id: lineId, skuId, received: false, copies: 3 }]);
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

  describe('선반까지 넣기', () => {
    async function seedShelf(trx: DbTx, warehouseId: string, code: string) {
      const [shelf] = await trx
        .insert(wmsTables.locations)
        .values({ warehouseId, code, locationType: 'zone', isActive: true })
        .returning();
      return shelf.id;
    }

    const anyText: unknown = expect.any(String);

    async function onHand(trx: DbTx, skuId: string) {
      return trx
        .select({
          code: wmsTables.locations.code,
          system: wmsTables.locations.isSystem,
          qty: wmsTables.stockLedgers.qty,
        })
        .from(wmsTables.stockLedgers)
        .innerJoin(wmsTables.locations, eq(wmsTables.locations.id, wmsTables.stockLedgers.locationId))
        .where(eq(wmsTables.stockLedgers.skuId, skuId));
    }

    async function lineOf(trx: DbTx, warehouseId: string, skuId: string) {
      return (await reader.listForWarehouse('created', warehouseId, trx)).find((line) => line.skuId === skuId);
    }

    it('선반을 고른 줄만 그 선반에 넣고 기억하며, 나머지는 입고존에서 적치를 기다린다', async () => {
      await inRollbackTx(db, async (trx) => {
        const warehouseId = await seedWarehouse(trx);
        const shelfId = await seedShelf(trx, warehouseId, 'Z-02-09');
        const skuA = await seedSku(trx);
        const skuB = await seedSku(trx);
        const lineA = await seedLine(trx, skuA, false, 3);
        const lineB = await seedLine(trx, skuB, false, 2);

        const result = await manager.receive(
          {
            ids: [lineA, lineB],
            warehouseId,
            idempotencyKey: randomUUID(),
            shelves: [{ id: lineA, locationId: shelfId, rememberAsUsual: true }],
          },
          undefined,
          trx,
        );

        expect(result.received).toBe(2);
        expect(await onHand(trx, skuA)).toEqual([{ code: 'Z-02-09', system: false, qty: 3 }]);
        expect(await onHand(trx, skuB)).toEqual([{ code: anyText, system: true, qty: 2 }]);
        expect(await lineOf(trx, warehouseId, skuA)).toMatchObject({
          usualShelfId: shelfId,
          usualShelfCode: 'Z-02-09',
          canRememberUsual: false,
          landed: { code: 'Z-02-09', pending: false },
        });
        expect(await lineOf(trx, warehouseId, skuB)).toMatchObject({
          usualShelfId: null,
          usualShelfCode: null,
          canRememberUsual: true,
          landed: { code: null, pending: true },
        });
      });
    });

    it('넣을 수 없는 선반이 있으면 줄도 원장도 그대로다', async () => {
      await inRollbackTx(db, async (trx) => {
        const warehouseId = await seedWarehouse(trx);
        const foreign = await seedShelf(trx, await seedWarehouse(trx), 'FAR');
        const skuA = await seedSku(trx);
        const skuB = await seedSku(trx);
        const lineA = await seedLine(trx, skuA, false, 3);
        const lineB = await seedLine(trx, skuB, false, 2);

        await expect(
          trx.transaction((inner) =>
            manager.receive(
              {
                ids: [lineA, lineB],
                warehouseId,
                idempotencyKey: randomUUID(),
                shelves: [{ id: lineB, locationId: foreign }],
              },
              undefined,
              inner,
            ),
          ),
        ).rejects.toBeInstanceOf(BadRequestError);

        expect(await receiveEvents(trx, warehouseId)).toEqual([]);
        expect((await linesOf(trx, [skuA, skuB])).map((line) => line.received)).toEqual([false, false]);
      });
    });

    it('들어간 곳은 이 창고의 가장 최근 입고로 보이고, 적치가 끝났거나 취소했거나 기록이 없으면 비운다', async () => {
      await inRollbackTx(db, async (trx) => {
        const warehouseId = await seedWarehouse(trx);
        const elsewhere = await seedWarehouse(trx);
        const shelfId = await seedShelf(trx, warehouseId, 'Z-02-09');
        const skuId = await seedSku(trx);
        const inbound = makeInboundService(db);
        const receive = async (locationId?: string) => {
          const { lines } = await inbound.simpleInbound(
            { warehouseId, items: [{ skuId, quantity: 2, locationId }], idempotencyKey: randomUUID() },
            trx,
          );
          return lines[0].id;
        };
        const landed = async (at = warehouseId) => (await lineOf(trx, at, skuId))?.landed;
        await seedLine(trx, skuId, true, 2);

        expect(await landed()).toBeNull();

        await receive(shelfId);
        expect(await landed()).toEqual({ code: 'Z-02-09', pending: false });
        expect(await landed(elsewhere)).toBeNull();

        const canceled = await receive();
        expect(await landed()).toEqual({ code: null, pending: true });
        await inbound.cancelInbound({ lineId: canceled, quantity: 2, idempotencyKey: randomUUID() }, trx);
        expect(await landed()).toEqual({ code: 'Z-02-09', pending: false });

        const stored = await receive();
        await inbound.putawayFromOrigin(
          { lineId: stored, toLocationId: shelfId, quantity: 2, idempotencyKey: randomUUID() },
          trx,
        );
        expect(await landed()).toBeNull();
      });
    });

    it('가장 최근 입고의 자리가 다른 창고 것이면, 그 코드도 더 옛 입고도 보이지 않고 비운다', async () => {
      await inRollbackTx(db, async (trx) => {
        const warehouseId = await seedWarehouse(trx);
        const shelfId = await seedShelf(trx, warehouseId, 'Z-02-09');
        const foreign = await seedShelf(trx, await seedWarehouse(trx), 'FAR');
        const skuId = await seedSku(trx);
        await seedLine(trx, skuId, true, 2);
        const lineIds: string[] = [];
        for (let i = 0; i < 2; i += 1) {
          const { lines } = await makeInboundService(db).simpleInbound(
            { warehouseId, items: [{ skuId, quantity: 1, locationId: shelfId }], idempotencyKey: randomUUID() },
            trx,
          );
          lineIds.push(lines[0].id);
        }
        await trx
          .update(wmsTables.inboundReceiptLines)
          .set({ originLocationId: foreign })
          .where(eq(wmsTables.inboundReceiptLines.id, lineIds[1]));

        expect((await lineOf(trx, warehouseId, skuId))?.landed).toBeNull();
      });
    });
  });

  describe('동시 실행 (실제 커밋)', () => {
    let seeded: { warehouseId: string; skuId: string; holderId: string; keys: string[] } | undefined;

    afterEach(async () => {
      if (!seeded) return;
      const { warehouseId, skuId, holderId, keys } = seeded;
      seeded = undefined;
      const journals = await observer`select journal_id from inbound_receipts where warehouse_id = ${warehouseId}`;
      const journalIds = journals.map((row) => String(row.journal_id));
      await observer`delete from inbound_work_logs where warehouse_id = ${warehouseId}`;
      await observer`delete from inbound_receipt_lines where receipt_id in (select id from inbound_receipts where warehouse_id = ${warehouseId})`;
      await observer`delete from stock_events where sku_id = ${skuId}`;
      await observer`delete from stock_ledgers where sku_id = ${skuId}`;
      await observer`delete from inbound_receipts where warehouse_id = ${warehouseId}`;
      if (journalIds.length > 0) await observer`delete from stock_journals where id in ${observer(journalIds)}`;
      await observer`delete from locations where warehouse_id = ${warehouseId}`;
      await observer`delete from inventory_idempotency_requests where key in ${observer(keys)}`;
      await observer`delete from label_queue_lines where sku_id = ${skuId}`;
      await observer`delete from skus where id = ${skuId}`;
      await observer`delete from holders where id = ${holderId}`;
      await observer`delete from warehouses where id = ${warehouseId}`;
    });

    async function seedCommitted(keys: string[]) {
      const [warehouse] = await db
        .insert(wmsTables.warehouses)
        .values({ name: `lq-wh-${randomUUID().slice(0, 8)}` })
        .returning();
      const [holder] = await db
        .insert(wmsTables.holders)
        .values({ name: `lq-holder-${randomUUID().slice(0, 8)}` })
        .returning();
      const [sku] = await db
        .insert(wmsTables.skus)
        .values({ name: 'lq-concurrency', code: `LQC-${randomUUID()}`, holderId: holder.id })
        .returning();
      seeded = { warehouseId: warehouse.id, skuId: sku.id, holderId: holder.id, keys };
      return { warehouseId: warehouse.id, skuId: sku.id };
    }

    async function committedLines(skuId: string) {
      const rows = await db.select().from(labelQueueLines).where(eq(labelQueueLines.skuId, skuId));
      return rows.map((r) => ({ id: r.id, received: r.received, copies: r.copies }));
    }

    async function committedReceiveCount(skuId: string) {
      const rows =
        await observer`select count(*)::int as n from stock_events where sku_id = ${skuId} and transition_type = 'RECEIVE'`;
      return Number(rows[0].n);
    }

    function deadlocks(results: PromiseSettledResult<unknown>[]) {
      return results.filter((r) => r.status === 'rejected' && String(r.reason).includes('deadlock'));
    }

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

    it('화면 매수를 보낸 receive 가 큐 줄을 기다리는 사이 옵션 삭제가 커밋되면 입고하지 않는다', async () => {
      const key = randomUUID();
      const { warehouseId, skuId } = await seedCommitted([key, `${key}:inbound`]);
      const [pending] = await db.insert(labelQueueLines).values({ skuId, received: false, copies: 3 }).returning();

      let receiving: Promise<{ received: number; lineIds: string[] }> | undefined;
      await db.transaction(async (trx) => {
        await trx.select().from(labelQueueLines).where(eq(labelQueueLines.id, pending.id)).for('update');
        receiving = manager.receive({
          ids: [pending.id],
          warehouseId,
          idempotencyKey: key,
          expected: [{ id: pending.id, copies: 3 }],
        });
        receiving.catch(() => undefined);
        await waitForLockWait();
        await db.update(wmsTables.skus).set({ isDeleted: true }).where(eq(wmsTables.skus.id, skuId));
      });

      await expect(receiving).rejects.toBeInstanceOf(LabelQueueChangedError);
      expect(await committedReceiveCount(skuId)).toBe(0);
      expect(await committedLines(skuId)).toEqual([{ id: pending.id, received: false, copies: 3 }]);
    });

    it('consume 이 인쇄대기를 쥔 동안 receive 가 오면 교착 없이 끝난다', async () => {
      const key = randomUUID();
      const { warehouseId, skuId } = await seedCommitted([key, `${key}:inbound`]);
      const [lowId, highId] = [randomUUID(), randomUUID()].sort();
      await db.insert(labelQueueLines).values([
        { id: lowId, skuId, received: true, copies: 4 },
        { id: highId, skuId, received: false, copies: 3 },
      ]);

      let receiving: Promise<{ received: number; lineIds: string[] }> | undefined;
      await db.transaction(async (trx) => {
        await lockLabelQueue(trx);
        await trx.select().from(labelQueueLines).where(eq(labelQueueLines.id, lowId)).for('update');
        receiving = manager.receive({ ids: [highId], warehouseId, idempotencyKey: key });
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
      expect(await committedLines(skuId)).toEqual([{ id: lowId, received: true, copies: 3 }]);
    });

    it('입고됨 줄이 없을 때 add 와 receive 가 함께 와도 교착 없이 한 줄로 모인다', async () => {
      const key = randomUUID();
      const { warehouseId, skuId } = await seedCommitted([key, `${key}:inbound`]);
      const [pending] = await db.insert(labelQueueLines).values({ skuId, received: false, copies: 3 }).returning();

      const results = await Promise.allSettled([
        manager.add([{ skuId, copies: 2, received: true }]),
        manager.receive({ ids: [pending.id], warehouseId, idempotencyKey: key }),
      ]);

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(await committedLines(skuId)).toEqual([expect.objectContaining({ received: true, copies: 5 })]);
      expect(await committedReceiveCount(skuId)).toBe(1);
    });

    it('바깥 키 K 와 K:inbound 인 receive 가 같은 줄로 함께 와도 교착 없이 한 번만 입고한다', async () => {
      const key = randomUUID();
      const { warehouseId, skuId } = await seedCommitted([key, `${key}:inbound`, `${key}:inbound:inbound`]);
      const [pending] = await db.insert(labelQueueLines).values({ skuId, received: false, copies: 3 }).returning();

      const results = await Promise.allSettled([
        manager.receive({ ids: [pending.id], warehouseId, idempotencyKey: key }),
        manager.receive({ ids: [pending.id], warehouseId, idempotencyKey: `${key}:inbound` }),
      ]);

      expect(deadlocks(results)).toEqual([]);
      expect(await committedReceiveCount(skuId)).toBe(1);
      expect(await committedLines(skuId)).toEqual([expect.objectContaining({ received: true, copies: 3 })]);
    });
  });
});
