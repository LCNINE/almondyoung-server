import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq, sql } from 'drizzle-orm';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import {
  buildWiring,
  Database,
  inRollbackTx,
  makeInboundPutawayReader,
  makeInboundReceiptStateReader,
  makeInboundService,
} from './__fixtures__/inbound-harness';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('적치 취소와 오늘 적치 목록 (PostgreSQL)', () => {
  jest.setTimeout(120_000);

  let client: postgres.Sql;
  let db: Database;
  const USER_ID = randomUUID();

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: wmsSchema });
  });

  afterAll(async () => {
    await client.end();
  });

  async function seed(tx: DbTx) {
    const suffix = randomUUID().slice(0, 8);
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `cancel-wh-${suffix}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `cancel-holder-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: '적치 취소 상품', code: `PC-${randomUUID()}`, holderId: holder.id })
      .returning();
    const shelf = await zone(tx, warehouse.id);

    return { warehouse, sku, shelf };
  }

  async function zone(tx: DbTx, warehouseId: string) {
    const [loc] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId, code: `S-${randomUUID().slice(0, 6)}`, locationType: 'zone', isActive: true })
      .returning();

    return loc;
  }

  async function receiveAndPutaway(tx: DbTx, warehouseId: string, skuId: string, shelfId: string, quantity: number) {
    const service = makeInboundService(db);
    const received = await service.simpleInbound(
      { warehouseId, items: [{ skuId, quantity }], idempotencyKey: randomUUID() },
      tx,
    );
    const lineId = received.lines[0].id;
    await service.putawayFromOrigin(
      { lineId, toLocationId: shelfId, quantity, shelfInput: 'typed', idempotencyKey: randomUUID() },
      tx,
    );
    const [log] = await tx
      .select({ id: wmsTables.inboundWorkLogs.id })
      .from(wmsTables.inboundWorkLogs)
      .where(and(eq(wmsTables.inboundWorkLogs.lineId, lineId), eq(wmsTables.inboundWorkLogs.type, 'PUTAWAY')));

    return { lineId, workLogId: log.id };
  }

  async function shelfQty(tx: DbTx, skuId: string, locationId: string) {
    const [row] = await tx
      .select({ qty: sql<number>`COALESCE(SUM(${wmsTables.stockLedgers.qty}), 0)::int` })
      .from(wmsTables.stockLedgers)
      .where(
        and(
          eq(wmsTables.stockLedgers.skuId, skuId),
          eq(wmsTables.stockLedgers.locationId, locationId),
          eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
        ),
      );

    return row.qty;
  }

  const cancel = (tx: DbTx, workLogId: string) =>
    makeInboundService(db).cancelPutaway({ workLogId, idempotencyKey: randomUUID() }, tx, USER_ID);

  it('취소하면 선반에서 빠져 적치 대기로 돌아가고, 오늘 목록에 취소됨으로 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, sku, shelf } = await seed(tx);
      const { lineId, workLogId } = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 4);

      await cancel(tx, workLogId);

      expect(await shelfQty(tx, sku.id, shelf.id)).toBe(0);
      const state = await makeInboundReceiptStateReader(db).getLineState({ lineId, warehouseId: warehouse.id }, tx);
      expect(state).toMatchObject({ putawayFromOriginQty: 0, pendingQty: 4, canPutaway: true });

      const today = await makeInboundPutawayReader(db).listToday({ warehouseId: warehouse.id }, tx);
      expect(today.items).toEqual([
        expect.objectContaining({
          workLogId,
          skuId: sku.id,
          skuName: '적치 취소 상품',
          quantity: 4,
          toLocationCode: shelf.code,
          shelfInput: 'typed',
          canceled: true,
          canCancel: false,
        }),
      ]);
    });
  });

  it('오늘 목록은 그 창고의 적치만 최신 먼저 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, sku, shelf } = await seed(tx);
      const other = await seed(tx);
      const first = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 1);
      await tx
        .update(wmsTables.inboundWorkLogs)
        .set({ timestamp: sql`now() - interval '1 minute'` })
        .where(eq(wmsTables.inboundWorkLogs.id, first.workLogId));
      const second = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 2);
      await receiveAndPutaway(tx, other.warehouse.id, other.sku.id, other.shelf.id, 3);

      const today = await makeInboundPutawayReader(db).listToday({ warehouseId: warehouse.id }, tx);

      expect(today.items.map((item) => item.workLogId)).toEqual([second.workLogId, first.workLogId]);
      expect(today.items[0]).toMatchObject({ canceled: false, canCancel: true });
    });
  });

  it('선반에서 이미 빠졌으면 거절하고 아무것도 바꾸지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, sku, shelf } = await seed(tx);
      const elsewhere = await zone(tx, warehouse.id);
      const { workLogId } = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 4);
      await buildWiring(db).command.moveInternal(
        {
          skuId: sku.id,
          warehouseId: warehouse.id,
          fromLocationId: shelf.id,
          toLocationId: elsewhere.id,
          quantity: 2,
          reason: 'test_move',
          idempotencyKey: randomUUID(),
        },
        tx,
      );

      await expect(cancel(tx, workLogId)).rejects.toThrow(
        new ConflictError('선반에 남은 수량이 모자라요. 이미 출고했거나 옮긴 물건이에요'),
      );
      expect(await shelfQty(tx, sku.id, shelf.id)).toBe(2);
    });
  });

  it('묶음 출고가 집어 간 수량이 있으면 목록에서 취소할 수 없다고 보인다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, sku, shelf } = await seed(tx);
      const { workLogId } = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 4);
      const [batch] = await tx
        .insert(wmsTables.outboundBatches)
        .values({ batchNumber: `pc-${randomUUID()}`, warehouseId: warehouse.id, pickingMethod: 'individual' })
        .returning();
      const [session] = await tx
        .insert(wmsTables.batchInventorySessions)
        .values({ batchId: batch.id })
        .returning();
      await tx.insert(wmsTables.batchInventorySessionBalances).values({
        sessionId: session.id,
        skuId: sku.id,
        sourceLocationId: shelf.id,
        custodyType: 'AT_SOURCE',
        qty: 1,
      });

      const today = await makeInboundPutawayReader(db).listToday({ warehouseId: warehouse.id }, tx);

      expect(today.items[0]).toMatchObject({ workLogId, canceled: false, canCancel: false });
    });
  });

  it('어제 적치는 취소할 수 없다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, sku, shelf } = await seed(tx);
      const { workLogId } = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 1);
      await tx
        .update(wmsTables.inboundWorkLogs)
        .set({ timestamp: sql`now() - interval '1 day'` })
        .where(eq(wmsTables.inboundWorkLogs.id, workLogId));

      await expect(cancel(tx, workLogId)).rejects.toThrow(new BadRequestError('오늘 적치한 것만 취소할 수 있어요'));
    });
  });

  it('두 번 취소하면 거절한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, sku, shelf } = await seed(tx);
      const { workLogId } = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 1);
      await cancel(tx, workLogId);

      await expect(cancel(tx, workLogId)).rejects.toThrow(new ConflictError('이미 취소한 적치예요'));
    });
  });

  it('취소한 뒤 다시 적치할 수 있다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, sku, shelf } = await seed(tx);
      const { lineId, workLogId } = await receiveAndPutaway(tx, warehouse.id, sku.id, shelf.id, 3);
      await cancel(tx, workLogId);

      await makeInboundService(db).putawayFromOrigin(
        { lineId, toLocationId: shelf.id, quantity: 3, shelfInput: 'scan', idempotencyKey: randomUUID() },
        tx,
      );

      expect(await shelfQty(tx, sku.id, shelf.id)).toBe(3);
    });
  });

  it('없는 기록이나 적치가 아닌 기록은 찾을 수 없다고 한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const missing = randomUUID();

      await expect(cancel(tx, missing)).rejects.toThrow(new NotFoundError(`적치 기록을 찾을 수 없어요: ${missing}`));
    });
  });
});
