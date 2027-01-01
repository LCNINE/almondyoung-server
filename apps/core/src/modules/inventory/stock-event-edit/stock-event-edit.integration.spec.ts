import { randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { ConflictError } from '@app/shared';
import {
  buildWiring,
  inRollbackTx,
  makeInboundReceiptKernel,
  makeInboundReceiptStateReader,
  makeInboundService,
  type Database,
} from '../inbound/services/__fixtures__/inbound-harness';
import { InboundReceiptKernel } from '../inbound/kernel/inbound-receipt.kernel';
import { PurchaseOrderHeaderDeriver } from '../procurement/services/purchase-order-header.deriver';
import { PurchaseOrderManager } from '../procurement/services/purchase-order.manager';
import { PurchaseOrderReader } from '../procurement/services/purchase-order.reader';
import { PurchaseOrderReceivingManager } from '../procurement/services/purchase-order-receiving.manager';
import { DbTx, wmsSchema, wmsTables } from '../schema/inventory.schema';
import { StockEventListReader } from '../stock-projection/services/stock-event-list.reader';
import { StockProjectionManager } from '../stock-projection/services/stock-projection.manager';
import type { EditStockEventDto } from './stock-event-edit.dto';
import { StockEventEditManager } from './stock-event-edit.manager';
import { StockEventEditReader } from './stock-event-edit.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const ACTOR = '10000000-0000-4000-8000-000000000001';
const EDITOR = { permissions: { operate: true, adjust: true, cost: true }, actorId: ACTOR };

function wire(db: Database) {
  const { dbService, sellable, idempotency, command, eventStore, guard, reservations } = buildWiring(db);
  const kernel = makeInboundReceiptKernel(db);
  const orders = new PurchaseOrderReader(dbService);
  const deriver = new PurchaseOrderHeaderDeriver();
  const receiving = new PurchaseOrderReceivingManager(dbService, kernel, idempotency, deriver, orders, sellable);
  const list = new StockEventListReader(dbService);
  const reader = new StockEventEditReader(
    dbService,
    list,
    makeInboundReceiptStateReader(db),
    receiving,
    guard,
    reservations,
  );

  return {
    command,
    receiving,
    reader,
    list,
    projection: new StockProjectionManager(dbService, eventStore, command),
    inbound: makeInboundService(db),
    orderManager: new PurchaseOrderManager(dbService, orders, deriver, sellable),
    manager: new StockEventEditManager(dbService, reader, idempotency, command, kernel, receiving),
  };
}

/** npm run test:core:integration:local -- stock-event-edit.integration */
describeIfDb('입출고 기록 하나 조회와 수정 (PostgreSQL)', () => {
  jest.setTimeout(120_000);

  let client: postgres.Sql;
  let db: Database;
  let app: ReturnType<typeof wire>;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 3 });
    db = drizzle(client, { schema: wmsSchema });
    app = wire(db);
  });

  afterAll(async () => {
    await client.end();
  });

  async function seed(tx: DbTx) {
    const suffix = randomUUID();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `event-edit-wh-${suffix}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `event-edit-holder-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'event edit sku', code: `EVENT-EDIT-${suffix}`, holderId: holder.id })
      .returning();
    const [shelf] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: `EE-${suffix}`, locationType: 'zone' })
      .returning();

    return { warehouseId: warehouse.id, skuId: sku.id, shelfId: shelf.id };
  }

  async function receiveOrder(tx: DbTx, f: { warehouseId: string; skuId: string }) {
    const [supplier] = await tx
      .insert(wmsTables.suppliers)
      .values({ name: `event-edit-supplier-${randomUUID()}`, defaultWarehouseId: f.warehouseId })
      .returning();
    const [order] = await tx
      .insert(wmsTables.purchaseOrders)
      .values({
        type: 'domestic',
        supplierId: supplier.id,
        status: 'created',
        sourceWarehouseId: f.warehouseId,
        destinationWarehouseId: f.warehouseId,
        requiresTransfer: false,
      })
      .returning();
    await tx.insert(wmsTables.purchaseOrderLines).values({ poId: order.id, skuId: f.skuId, quantity: 10 });
    await app.orderManager.orderLine(order.id, f.skuId, { orderedQty: 10 }, ACTOR, tx);
    await app.receiving.receive(
      order.id,
      { warehouseId: f.warehouseId, lines: [{ skuId: f.skuId, quantity: 7 }], idempotencyKey: randomUUID() },
      tx,
    );
    const receiptLines = wmsTables.inboundReceiptLines;
    const [{ eventId, lineId }] = await tx
      .select({ eventId: receiptLines.eventId, lineId: receiptLines.id })
      .from(receiptLines)
      .where(eq(receiptLines.skuId, f.skuId));
    if (!eventId) throw new Error('arrival line was not created');

    const lines = wmsTables.purchaseOrderLines;
    const receivedQty = async () => {
      const [line] = await tx.select({ qty: lines.receivedQty }).from(lines).where(eq(lines.poId, order.id));

      return line.qty;
    };

    return { eventId, lineId, supplierId: supplier.id, receivedQty };
  }

  async function receive(tx: DbTx, f: { warehouseId: string; skuId: string }, quantity: number) {
    const { lines } = await app.inbound.simpleInbound(
      { warehouseId: f.warehouseId, items: [{ skuId: f.skuId, quantity }], idempotencyKey: randomUUID() },
      tx,
    );
    const [line] = lines;
    if (!line?.eventId) throw new Error('arrival line was not created');

    return { lineId: line.id, eventId: line.eventId, receiptId: line.receiptId };
  }

  const onHand = async (tx: DbTx, skuId: string, warehouseId: string) => {
    const ledgers = wmsTables.stockLedgers;
    const [row] = await tx
      .select({ qty: sql<number>`coalesce(sum(${ledgers.qty}), 0)::int` })
      .from(ledgers)
      .where(and(eq(ledgers.skuId, skuId), eq(ledgers.warehouseId, warehouseId), eq(ledgers.stockState, 'ON_HAND')));

    return row.qty;
  };

  const edit = async (tx: DbTx, eventId: string, change: Partial<EditStockEventDto>) => {
    const { lastEditId } = await app.reader.getDetail(eventId, { includeCost: true }, tx);

    return app.manager.edit(eventId, { idempotencyKey: randomUUID(), lastEditId, ...change }, EDITOR, tx);
  };

  it('입고를 줄이고 늘리면 재고와 수정 내역이 따라온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId } = await receive(tx, f, 20);

      const reduced = await edit(tx, eventId, { quantity: 13 });
      expect(reduced).toMatchObject({ quantity: 13, cancelableQty: 13, minQuantity: 1, maxQuantity: null });
      expect(reduced.lastEditId).not.toBeNull();

      const grown = await edit(tx, eventId, { quantity: 25 });
      expect(grown).toMatchObject({ quantity: 25, cancelableQty: 25 });
      expect(grown.lastEditId).not.toBe(reduced.lastEditId);
      expect(await onHand(tx, f.skuId, f.warehouseId)).toBe(25);
    });
  });

  it('수량과 창고를 함께 바꾸면 옛 창고는 0개이고, 새 창고에서 적치하고 취소할 수 있다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = await seed(tx);
      const { eventId, lineId, receiptId } = await receive(tx, from, 20);

      const moved = await edit(tx, eventId, { quantity: 13, warehouseId: to.warehouseId });

      expect(moved).toMatchObject({ quantity: 13, warehouseId: to.warehouseId, warehouseLock: null });
      expect(await onHand(tx, from.skuId, from.warehouseId)).toBe(0);
      expect(await onHand(tx, from.skuId, to.warehouseId)).toBe(13);

      const receipts = wmsTables.inboundReceipts;
      const [old] = await tx.select().from(receipts).where(eq(receipts.id, receiptId));
      const [next] = await tx
        .select()
        .from(receipts)
        .where(eq(receipts.id, moved.receiptId ?? ''));
      expect(old).toMatchObject({ status: 'voided', totalQuantity: 0 });
      expect(next).toMatchObject({ method: old.method, occurredAt: old.occurredAt, journalId: old.journalId });

      await app.inbound.putawayFromOrigin(
        { lineId, toLocationId: to.shelfId, quantity: 3, idempotencyKey: randomUUID() },
        tx,
      );
      await expect(app.reader.getDetail(eventId, { includeCost: false }, tx)).resolves.toMatchObject({
        putawayQty: 3,
        minQuantity: 3,
        deleteLock: '3개를 이미 선반에 넣어서 삭제할 수 없어요. 삭제하려면 물류앱에서 적치를 먼저 취소해 주세요.',
      });

      await app.inbound.cancelInbound({ lineId, quantity: 10, idempotencyKey: randomUUID() }, tx, ACTOR);
      expect(await onHand(tx, from.skuId, to.warehouseId)).toBe(3);
    });
  });

  it('창고를 옮긴 입고를 전부 취소하면 새 창고에서만 빠진다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = await seed(tx);
      const { eventId, lineId } = await receive(tx, from, 5);

      await edit(tx, eventId, { warehouseId: to.warehouseId });
      await app.inbound.cancelInbound({ lineId, quantity: 5, idempotencyKey: randomUUID() }, tx, ACTOR);

      expect(await onHand(tx, from.skuId, from.warehouseId)).toBe(0);
      expect(await onHand(tx, from.skuId, to.warehouseId)).toBe(0);
    });
  });

  it('발주 입고는 발주의 받은 수량을 함께 고치고 남은 수량까지만 늘린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId, receivedQty } = await receiveOrder(tx, f);

      await expect(edit(tx, eventId, { quantity: 11 })).rejects.toThrow('발주에 남은 수량은 3개예요');
      await expect(edit(tx, eventId, { quantity: 10 })).resolves.toMatchObject({ quantity: 10, maxQuantity: 10 });
      await edit(tx, eventId, { quantity: 4 });

      expect(await receivedQty()).toBe(4);
    });
  });

  it('발주 입고를 늘리면서 옮기면 새 창고에만 재고가 있고, 같은 키를 다시 보내도 한 번만 바뀐다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = await seed(tx);
      const { eventId, receivedQty } = await receiveOrder(tx, from);
      const dto = { idempotencyKey: randomUUID(), lastEditId: null, quantity: 10, warehouseId: to.warehouseId };
      const { stockEvents, stockEventEdits } = wmsTables;
      const countCorrections = () => tx.$count(stockEvents, eq(stockEvents.correctsEventId, eventId));
      const countEdits = () => tx.$count(stockEventEdits, eq(stockEventEdits.eventId, eventId));

      const first = await app.manager.edit(eventId, dto, EDITOR, tx);
      const again = await app.manager.edit(eventId, dto, EDITOR, tx);

      expect(first).toMatchObject({ quantity: 10, warehouseId: to.warehouseId });
      expect(again).toEqual(first);
      expect(await onHand(tx, from.skuId, from.warehouseId)).toBe(0);
      expect(await onHand(tx, from.skuId, to.warehouseId)).toBe(10);
      expect(await receivedQty()).toBe(10);
      expect(await countCorrections()).toBe(2);
      expect(await countEdits()).toBe(1);
    });
  });

  it('수량을 줄인 뒤 창고 이동이 실패하면 전부 되돌아간다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = await seed(tx);
      const { eventId } = await receive(tx, from, 20);
      const failing = jest.spyOn(InboundReceiptKernel.prototype, 'moveLineWarehouse');
      failing.mockRejectedValueOnce(new ConflictError('이동 실패'));

      try {
        // 바깥 트랜잭션을 살려 둔 채 수정만 되돌리려고 savepoint 안에서 부른다
        const edited = tx.transaction((inner) => edit(inner, eventId, { quantity: 13, warehouseId: to.warehouseId }));

        await expect(edited).rejects.toThrow('이동 실패');
      } finally {
        failing.mockRestore();
      }

      await expect(app.reader.getDetail(eventId, { includeCost: false }, tx)).resolves.toMatchObject({
        quantity: 20,
        warehouseId: from.warehouseId,
        lastEditId: null,
      });
      expect(await onHand(tx, from.skuId, from.warehouseId)).toBe(20);
      expect(await onHand(tx, from.skuId, to.warehouseId)).toBe(0);
    });
  });

  it('재고 조정 -3 을 -1 로 고치면 2개가 돌아온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const place = { skuId: f.skuId, warehouseId: f.warehouseId, locationId: f.shelfId };
      await app.command.adjustUp({ ...place, quantity: 10 }, tx);
      const { eventId } = await app.command.adjustDown({ ...place, quantity: 3 }, tx);

      const edited = await edit(tx, eventId, { quantity: 1 });

      expect(edited).toMatchObject({ quantity: -1, minQuantity: 1, maxQuantity: 10 });
      expect(await onHand(tx, f.skuId, f.warehouseId)).toBe(9);
    });
  });

  it('저장된 원가가 없는 옛 기록에도 원가를 적고, 처리완료하면 메모가 옮겨진다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId } = await receive(tx, f, 2);
      await tx.delete(wmsTables.stockEventDetails).where(eq(wmsTables.stockEventDetails.eventId, eventId));

      const priced = await edit(tx, eventId, { unitCost: 900, memo: '상자 눌림', noteStatus: 'in_progress' });
      expect(priced).toMatchObject({ unitCost: 900, memo: '상자 눌림', noteStatus: 'in_progress' });

      const finished = await edit(tx, eventId, { noteStatus: 'done' });
      expect(finished).toMatchObject({
        memo: null,
        noteStatus: 'done',
        lastEditId: priced.lastEditId,
        notes: [{ memo: '상자 눌림', actorId: ACTOR }],
      });
    });
  });

  it('연 뒤 늘어난 기록은 삭제하지 않고 409 이며, 새로 불러온 값으로는 삭제한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const direct = await seed(tx);
      const received = await receive(tx, direct, 5);
      const ordered = await seed(tx);
      const order = await receiveOrder(tx, ordered);
      const lines = wmsTables.inboundReceiptLines;
      const [orderLine] = await tx.select({ id: lines.id }).from(lines).where(eq(lines.eventId, order.eventId));
      const removals = [
        {
          eventId: received.eventId,
          remove: (inner: DbTx, quantity: number, lastEditId: string | null) =>
            app.inbound.cancelInbound(
              { lineId: received.lineId, quantity, lastEditId, idempotencyKey: randomUUID() },
              inner,
              ACTOR,
            ),
        },
        {
          eventId: order.eventId,
          remove: (inner: DbTx, quantity: number, lastEditId: string | null) =>
            app.receiving.cancelReceiptLine(
              orderLine.id,
              { quantity, lastEditId, idempotencyKey: randomUUID() },
              inner,
              ACTOR,
            ),
        },
      ];

      for (const { eventId, remove } of removals) {
        const opened = await app.reader.getDetail(eventId, { includeCost: false }, tx);
        const grown = await edit(tx, eventId, { quantity: opened.quantity + 1 });

        const removed = tx.transaction(async (inner) => {
          await remove(inner, opened.quantity, opened.lastEditId);
        });

        await expect(removed).rejects.toThrow('다른 사람이 먼저 고쳤어요');
        await expect(app.reader.getDetail(eventId, { includeCost: false }, tx)).resolves.toMatchObject({
          quantity: opened.quantity + 1,
        });

        await remove(tx, grown.quantity, grown.lastEditId);
      }

      expect(await onHand(tx, direct.skuId, direct.warehouseId)).toBe(0);
      expect(await onHand(tx, ordered.skuId, ordered.warehouseId)).toBe(0);
      expect(await order.receivedQty()).toBe(0);
    });
  });

  it('늘리거나 옮긴 발주 입고는 수량 없이 취소되지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const to = await seed(tx);

      for (const change of [{ quantity: 10 }, { warehouseId: to.warehouseId }]) {
        const f = await seed(tx);
        const { eventId, lineId, receivedQty } = await receiveOrder(tx, f);
        await edit(tx, eventId, change);
        const before = await receivedQty();

        await expect(
          tx.transaction((inner) =>
            app.receiving.cancelReceiptLine(lineId, { idempotencyKey: randomUUID() }, inner, ACTOR),
          ),
        ).rejects.toThrow('입고 수량이나 창고가 바뀌었어요');
        expect(await receivedQty()).toBe(before);
      }
    });
  });

  it('창고를 옮긴 뒤 옛 창고를 보고 한 취소와 회송은 409 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = await seed(tx);
      const { eventId, lineId } = await receive(tx, from, 5);
      await edit(tx, eventId, { warehouseId: to.warehouseId });
      const seen = (expectedWarehouseId: string) => ({
        lineId,
        quantity: 1,
        expectedWarehouseId,
        idempotencyKey: randomUUID(),
      });

      for (const method of ['cancelInbound', 'returnInbound'] as const) {
        await expect(
          tx.transaction((inner) => app.inbound[method](seen(from.warehouseId), inner, ACTOR)),
        ).rejects.toThrow('이 입고는 다른 창고로 옮겨졌어요');
        await app.inbound[method](seen(to.warehouseId), tx, ACTOR);
      }

      expect(await onHand(tx, from.skuId, to.warehouseId)).toBe(3);
    });
  });

  it('목록 줄의 마지막 수정은 상세와 같고, 재고 조정 취소는 그 값이 다르면 409 다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const place = { skuId: f.skuId, warehouseId: f.warehouseId, locationId: f.shelfId };
      const { eventId } = await app.command.adjustUp({ ...place, quantity: 10 }, tx);
      const row = async () => {
        const query = { eventId, searchBy: 'all' as const, page: 1, limit: 1 };

        return (await app.list.listWarehouseEvents(query, { includeCost: false }, tx)).data[0];
      };
      expect((await row()).lastEditId).toBeNull();

      await edit(tx, eventId, { quantity: 8 });
      const { lastEditId } = await edit(tx, eventId, { quantity: 6 });
      expect((await row()).lastEditId).toBe(lastEditId);

      await expect(
        tx.transaction((inner) => app.projection.cancelEvent(eventId, { lastEditId: null }, ACTOR, inner)),
      ).rejects.toThrow('다른 사람이 먼저 고쳤어요');
      await app.projection.cancelEvent(eventId, { lastEditId }, ACTOR, tx);
      expect(await onHand(tx, f.skuId, f.warehouseId)).toBe(0);
    });
  });

  it('내역의 공급처는 고칠 때 보이던 발주 공급처이고, 상품의 공급처가 바뀌어도 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId, supplierId } = await receiveOrder(tx, f);
      await tx.delete(wmsTables.stockEventDetails).where(eq(wmsTables.stockEventDetails.eventId, eventId));

      await edit(tx, eventId, { quantity: 5 });
      const [other] = await tx
        .insert(wmsTables.suppliers)
        .values({ name: `event-edit-other-${randomUUID()}` })
        .returning();
      await tx
        .update(wmsTables.purchaseOrders)
        .set({ supplierId: other.id })
        .where(eq(wmsTables.purchaseOrders.supplierId, supplierId));

      const edits = await tx
        .select({
          before: wmsTables.stockEventEdits.supplierIdBefore,
          after: wmsTables.stockEventEdits.supplierIdAfter,
        })
        .from(wmsTables.stockEventEdits)
        .where(eq(wmsTables.stockEventEdits.eventId, eventId));
      expect(edits).toEqual([{ before: supplierId, after: supplierId }]);
    });
  });

  it('남이 바꾼 메모는 덮거나 완료하지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId, lineId } = await receive(tx, f, 2);
      await edit(tx, eventId, { memo: '눌림' });
      const seen = { seenMemo: '눌림', seenNoteStatus: 'none' as const };
      const lines = wmsTables.inboundReceiptLines;
      await tx.update(lines).set({ memo: '물류앱 메모' }).where(eq(lines.id, lineId));

      for (const change of [{ memo: '내 메모' }, { noteStatus: 'done' as const }]) {
        await expect(tx.transaction((inner) => edit(inner, eventId, { ...change, ...seen }))).rejects.toThrow(
          '다른 사람이 먼저 고쳤어요',
        );
      }

      await expect(edit(tx, eventId, { noteStatus: 'done', ...seen, seenMemo: '물류앱 메모' })).resolves.toMatchObject({
        memo: null,
        notes: [{ memo: '물류앱 메모' }],
      });
    });
  });

  // 두 커넥션이 같은 기록을 봐야 해서 시드를 커밋한다. 이름이 겹치지 않는 행이 남는다.
  it('같은 화면에서 동시에 고치면 한 명만 성공한다', async () => {
    const { f, eventId } = await db.transaction(async (tx) => {
      const seeded = await seed(tx);

      return { f: seeded, eventId: (await receive(tx, seeded, 20)).eventId };
    });
    const change = (quantity: number) =>
      app.manager.edit(eventId, { idempotencyKey: randomUUID(), lastEditId: null, quantity }, EDITOR);

    const results = await Promise.allSettled([change(13), change(15)]);
    const refused = results.filter((result) => result.status === 'rejected');

    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toBeInstanceOf(ConflictError);

    const { quantity } = await app.reader.getDetail(eventId, { includeCost: false });
    expect([13, 15]).toContain(quantity);
    await db.transaction(async (tx) => expect(await onHand(tx, f.skuId, f.warehouseId)).toBe(quantity));
  });

  const commitReceipt = () =>
    db.transaction(async (tx) => {
      const from = await seed(tx);
      const to = await seed(tx);

      return { from, to, ...(await receive(tx, from, 5)) };
    });

  it('같은 키로 동시에 취소하면 둘 다 성공하고 한 번만 빠진다', async () => {
    const { from, eventId, lineId } = await commitReceipt();
    const dto = { lineId, quantity: 2, idempotencyKey: randomUUID() };

    const results = await Promise.allSettled([
      app.inbound.cancelInbound(dto, undefined, ACTOR),
      app.inbound.cancelInbound(dto, undefined, ACTOR),
    ]);

    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
    await db.transaction(async (tx) => {
      expect(await onHand(tx, from.skuId, from.warehouseId)).toBe(3);
      expect(await tx.$count(wmsTables.stockEventEdits, eq(wmsTables.stockEventEdits.eventId, eventId))).toBe(1);
    });
  });

  it('다른 키로 동시에 전부 취소하면 하나만 성공한다', async () => {
    const { from, eventId, lineId } = await commitReceipt();
    const cancel = () =>
      app.inbound.cancelInbound({ lineId, quantity: 5, idempotencyKey: randomUUID() }, undefined, ACTOR);

    const results = await Promise.allSettled([cancel(), cancel()]);
    const refused = results.filter((result) => result.status === 'rejected');

    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toMatchObject({ message: '취소할 수 있는 수량은 0개예요' });
    await db.transaction(async (tx) => {
      expect(await onHand(tx, from.skuId, from.warehouseId)).toBe(0);
      expect(await tx.$count(wmsTables.stockEventEdits, eq(wmsTables.stockEventEdits.eventId, eventId))).toBe(1);
    });
  });

  it('창고 옮기기와 회송이 겹치면 하나만 성공하고 재고가 어긋나지 않는다', async () => {
    const { from, to, eventId, lineId } = await commitReceipt();

    const [moved, returned] = await Promise.allSettled([
      app.manager.edit(
        eventId,
        { idempotencyKey: randomUUID(), lastEditId: null, warehouseId: to.warehouseId },
        EDITOR,
      ),
      app.inbound.returnInbound(
        { lineId, quantity: 2, expectedWarehouseId: from.warehouseId, idempotencyKey: randomUUID() },
        undefined,
        ACTOR,
      ),
    ]);

    expect([moved.status, returned.status].sort()).toEqual(['fulfilled', 'rejected']);
    await db.transaction(async (tx) => {
      const left = [await onHand(tx, from.skuId, from.warehouseId), await onHand(tx, from.skuId, to.warehouseId)];

      expect(left).toEqual(moved.status === 'fulfilled' ? [0, 5] : [3, 0]);
    });
  });
});
