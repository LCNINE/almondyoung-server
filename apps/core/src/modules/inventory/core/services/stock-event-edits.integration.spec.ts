import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import {
  buildWiring,
  dbServiceFor,
  inRollbackTx,
  makeInboundService,
  type Database,
} from '../../inbound/services/__fixtures__/inbound-harness';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { StockProjectionManager } from '../../stock-projection/services/stock-projection.manager';
import { readStockEventSnapshots, withStockEventEdits } from './stock-event-edits';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const ACTOR = '10000000-0000-4000-8000-000000000001';

/** npm run test:core:integration:local -- stock-event-edits */
describeIfDb('수정·삭제 내역 (PostgreSQL, rollback-only)', () => {
  jest.setTimeout(120_000);

  let client: postgres.Sql;
  let db: Database;
  let wiring: ReturnType<typeof buildWiring>;
  let inbound: ReturnType<typeof makeInboundService>;
  let projection: StockProjectionManager;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: wmsSchema });
    wiring = buildWiring(db);
    inbound = makeInboundService(db);
    projection = new StockProjectionManager(dbServiceFor(db), wiring.eventStore, wiring.command);
  });

  afterAll(async () => {
    await client.end();
  });

  async function seed(tx: DbTx) {
    const suffix = randomUUID();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `edits-wh-${suffix}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `edits-holder-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'edits sku', code: `EDITS-${suffix}`, holderId: holder.id })
      .returning();
    const [shelf] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: `EDITS-${suffix}`, locationType: 'zone' })
      .returning();

    return { warehouseId: warehouse.id, skuId: sku.id, shelfId: shelf.id };
  }

  async function receive(tx: DbTx, f: { warehouseId: string; skuId: string }, quantity: number) {
    const received = await inbound.simpleInbound(
      { warehouseId: f.warehouseId, items: [{ skuId: f.skuId, quantity }], idempotencyKey: randomUUID() },
      tx,
    );
    const line = received.lines[0];
    if (!line?.eventId) throw new Error('arrival line was not created');

    return { lineId: line.id, eventId: line.eventId };
  }

  const editsOf = (tx: DbTx, eventId: string) =>
    tx
      .select()
      .from(wmsTables.stockEventEdits)
      .where(eq(wmsTables.stockEventEdits.eventId, eventId))
      .orderBy(asc(wmsTables.stockEventEdits.quantityAfter));

  const onHand = async (tx: DbTx, f: { warehouseId: string; skuId: string }) => {
    const [row] = await tx
      .select({ qty: sql<number>`coalesce(sum(${wmsTables.stockLedgers.qty}), 0)::int` })
      .from(wmsTables.stockLedgers)
      .where(
        sql`${wmsTables.stockLedgers.skuId} = ${f.skuId} and ${wmsTables.stockLedgers.warehouseId} = ${f.warehouseId} and ${wmsTables.stockLedgers.stockState} = 'ON_HAND'`,
      );

    return row.qty;
  };

  const adjust = (f: { warehouseId: string; skuId: string; shelfId: string }, quantity: number) => ({
    skuId: f.skuId,
    warehouseId: f.warehouseId,
    locationId: f.shelfId,
    quantity,
  });

  async function adjustUp(tx: DbTx, f: Parameters<typeof adjust>[0], quantity: number, correctsEventId?: string) {
    const { eventId } = await wiring.command.adjustUp({ ...adjust(f, quantity), correctsEventId }, tx);

    return eventId;
  }

  async function adjustDown(tx: DbTx, f: Parameters<typeof adjust>[0], quantity: number, correctsEventId?: string) {
    const { eventId } = await wiring.command.adjustDown({ ...adjust(f, quantity), correctsEventId }, tx);

    return eventId;
  }

  it('20개 입고에서 7개를 취소하면 수정, 나머지를 취소하면 삭제로 남고 재전송은 한 번만 남긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      await receive(tx, f, 60);
      const { lineId, eventId } = await receive(tx, f, 20);
      const first = { lineId, quantity: 7, idempotencyKey: randomUUID() };

      await inbound.cancelInbound(first, tx, ACTOR);
      await inbound.cancelInbound(first, tx, ACTOR);
      await inbound.cancelInbound({ lineId, quantity: 13, idempotencyKey: randomUUID() }, tx);

      expect(await editsOf(tx, eventId)).toEqual([
        expect.objectContaining({
          kind: 'delete',
          work: '입고 취소',
          actorId: null,
          quantityBefore: 13,
          quantityAfter: 0,
          stockQtyBefore: 73,
          stockQtyAfter: 60,
        }),
        expect.objectContaining({
          kind: 'edit',
          work: '입고 취소',
          actorId: ACTOR,
          warehouseIdBefore: f.warehouseId,
          warehouseIdAfter: f.warehouseId,
          quantityBefore: 20,
          quantityAfter: 13,
          stockQtyBefore: 80,
          stockQtyAfter: 73,
        }),
      ]);
    });
  });

  it('회송은 남은 수량을 줄이지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { lineId, eventId } = await receive(tx, f, 10);

      await inbound.returnInbound({ lineId, quantity: 4, idempotencyKey: randomUUID() }, tx);

      expect(await readStockEventSnapshots(tx, [eventId])).toEqual([
        { eventId, warehouseId: f.warehouseId, supplierId: null, quantity: 10, unitCost: null },
      ]);
      expect(await editsOf(tx, eventId)).toEqual([]);
    });
  });

  it('적치 취소는 창고 재고가 그대로인 삭제로 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { lineId } = await receive(tx, f, 10);
      const { workLogId } = await inbound.putawayFromOrigin(
        { lineId, toLocationId: f.shelfId, quantity: 4, idempotencyKey: randomUUID() },
        tx,
      );
      const [log] = await tx
        .select({ eventId: wmsTables.inboundWorkLogs.eventId })
        .from(wmsTables.inboundWorkLogs)
        .where(eq(wmsTables.inboundWorkLogs.id, workLogId));

      await inbound.cancelPutaway({ workLogId, idempotencyKey: randomUUID() }, tx, ACTOR);

      expect(await editsOf(tx, log.eventId ?? '')).toEqual([
        expect.objectContaining({
          kind: 'delete',
          work: '적치 취소',
          actorId: ACTOR,
          quantityBefore: 4,
          quantityAfter: 0,
          stockQtyBefore: 10,
          stockQtyAfter: 10,
        }),
      ]);
    });
  });

  it('고친 적 없는 조정은 역분개로 취소하고, 다시 취소하면 409 이며 내역은 한 줄이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      await adjustUp(tx, f, 10);
      const eventId = await adjustDown(tx, f, 3);

      await projection.cancelEvent(eventId, undefined, ACTOR, tx);

      expect(await onHand(tx, f)).toBe(10);
      await expect(projection.cancelEvent(eventId, undefined, ACTOR, tx)).rejects.toBeInstanceOf(ConflictException);
      expect(await editsOf(tx, eventId)).toEqual([
        expect.objectContaining({
          kind: 'delete',
          work: '선택 취소',
          quantityBefore: 3,
          quantityAfter: 0,
          stockQtyBefore: 7,
          stockQtyAfter: 10,
        }),
      ]);

      const [reversal] = await tx
        .select({ id: wmsTables.stockEvents.id })
        .from(wmsTables.stockEvents)
        .where(eq(wmsTables.stockEvents.reversalOfEventId, eventId));
      await expect(projection.cancelEvent(reversal.id, undefined, ACTOR, tx)).rejects.toThrow(
        '취소하면서 생긴 기록은 다시 취소할 수 없어요',
      );
    });
  });

  it('3개에서 5개로 고친 늘리기를 취소하면 5개가 빠지고, 다시 취소하면 409 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      await adjustUp(tx, f, 10);
      const eventId = await adjustUp(tx, f, 3);
      const correctionId = await adjustUp(tx, f, 2, eventId);

      expect(await readStockEventSnapshots(tx, [eventId])).toMatchObject([{ quantity: 5 }]);
      await expect(projection.cancelEvent(correctionId, undefined, ACTOR, tx)).rejects.toThrow(
        '고친 기록은 따로 취소할 수 없어요',
      );

      await projection.cancelEvent(eventId, undefined, ACTOR, tx);

      expect(await onHand(tx, f)).toBe(10);
      expect(await editsOf(tx, eventId)).toEqual([
        expect.objectContaining({
          kind: 'delete',
          quantityBefore: 5,
          quantityAfter: 0,
          stockQtyBefore: 15,
          stockQtyAfter: 10,
        }),
      ]);
      await expect(projection.cancelEvent(eventId, undefined, ACTOR, tx)).rejects.toThrow('이미 취소한 기록이에요');
    });
  });

  it('5개에서 3개로 고친 빼기를 취소하면 3개만 돌아온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      await adjustUp(tx, f, 10);
      const eventId = await adjustDown(tx, f, 5);
      await adjustUp(tx, f, 2, eventId);

      expect(await readStockEventSnapshots(tx, [eventId])).toMatchObject([{ quantity: 3 }]);

      await projection.cancelEvent(eventId, undefined, ACTOR, tx);

      expect(await onHand(tx, f)).toBe(10);
      expect(await readStockEventSnapshots(tx, [eventId])).toMatchObject([{ quantity: 0 }]);
    });
  });

  it('회차가 다른 창고로 옮겨지면 옛 창고의 재고로 전후를 남긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = await seed(tx);
      const { eventId, lineId } = await receive(tx, from, 5);
      await adjustUp(tx, from, 2);

      await withStockEventEdits(tx, { eventIds: [eventId], work: '수정', actorId: ACTOR }, async () => {
        const [line] = await tx
          .select({ originLocationId: wmsTables.inboundReceiptLines.originLocationId })
          .from(wmsTables.inboundReceiptLines)
          .where(eq(wmsTables.inboundReceiptLines.id, lineId));
        const [receipt] = await tx
          .insert(wmsTables.inboundReceipts)
          .values({ method: 'simple', warehouseId: to.warehouseId, occurredAt: new Date(), totalQuantity: 5 })
          .returning();
        await tx
          .update(wmsTables.inboundReceiptLines)
          .set({ receiptId: receipt.id, originLocationId: to.shelfId })
          .where(eq(wmsTables.inboundReceiptLines.id, lineId));
        await wiring.eventStore.createEvent(
          {
            skuId: from.skuId,
            fromWarehouseId: from.warehouseId,
            fromLocationId: line.originLocationId ?? undefined,
            fromState: 'ON_HAND',
            toWarehouseId: to.warehouseId,
            toLocationId: to.shelfId,
            toState: 'ON_HAND',
            transitionType: 'MOVE',
            quantity: 5,
            occurredAt: new Date(),
            correctsEventId: eventId,
          },
          tx,
        );
      });

      expect(await editsOf(tx, eventId)).toEqual([
        expect.objectContaining({
          kind: 'edit',
          work: '수정',
          warehouseIdBefore: from.warehouseId,
          warehouseIdAfter: to.warehouseId,
          quantityBefore: 5,
          quantityAfter: 5,
          stockQtyBefore: 7,
          stockQtyAfter: 2,
        }),
      ]);
    });
  });
});
