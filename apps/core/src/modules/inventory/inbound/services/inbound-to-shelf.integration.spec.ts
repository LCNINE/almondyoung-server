import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq, inArray } from 'drizzle-orm';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { readShelfOccupants } from '../../stock-projection/services/shelf-occupants';
import { readShelfHistory } from '../../movement/services/shelf-history.reader';
import {
  buildWiring,
  Database,
  inRollbackTx,
  makeInboundPutawayReader,
  makeInboundService,
} from './__fixtures__/inbound-harness';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const SHELF_REFUSED = '이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요';

/** 실행: npm run test:core:integration:local -- inbound-to-shelf */
describeIfDb('입고하면서 선반까지 넣기 (PostgreSQL)', () => {
  jest.setTimeout(120_000);

  let client: postgres.Sql;
  let db: Database;

  beforeAll(() => {
    client = postgres(DATABASE_URL!, { max: 1 });
    db = drizzle(client, { schema: wmsSchema });
  });

  afterAll(async () => {
    await client.end();
  });

  async function seed(tx: DbTx) {
    const suffix = randomUUID();
    const [warehouse, otherWarehouse] = await tx
      .insert(wmsTables.warehouses)
      .values([{ name: `to-shelf-${suffix}` }, { name: `to-shelf-other-${suffix}` }])
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `to-shelf-holder-${suffix}` })
      .returning();
    const [skuA, skuB] = await tx
      .insert(wmsTables.skus)
      .values([
        { name: '선반 입고 A', code: `TO-SHELF-A-${suffix}`, holderId: holder.id },
        { name: '선반 입고 B', code: `TO-SHELF-B-${suffix}`, holderId: holder.id },
      ])
      .returning();
    const [column] = await tx
      .insert(wmsTables.locationColumns)
      .values({ warehouseId: warehouse.id, columnName: 'Z' })
      .returning();
    const location = buildWiring(db).location;
    const shelf1 = await location.createShelf(warehouse.id, { code: 'Z-02-09' }, tx);
    const shelf2 = await location.createShelf(warehouse.id, { code: 'Z-02-11' }, tx);

    return { warehouse, otherWarehouse, skuA, skuB, column, location, shelf1, shelf2 };
  }

  const receive = (tx: DbTx, warehouseId: string, items: Parameters<typeof dtoOf>[1]) =>
    makeInboundService(db).simpleInbound(dtoOf(warehouseId, items), tx);

  function dtoOf(
    warehouseId: string,
    items: { skuId: string; quantity: number; locationId?: string; rememberAsUsual?: boolean }[],
  ) {
    return { warehouseId, items, idempotencyKey: randomUUID() };
  }

  async function onHand(tx: DbTx, skuId: string): Promise<Record<string, number>> {
    const rows = await tx
      .select({ locationId: wmsTables.stockLedgers.locationId, qty: wmsTables.stockLedgers.qty })
      .from(wmsTables.stockLedgers)
      .where(and(eq(wmsTables.stockLedgers.skuId, skuId), eq(wmsTables.stockLedgers.stockState, 'ON_HAND')));

    return Object.fromEntries(rows.filter((row) => row.qty !== 0).map((row) => [row.locationId, row.qty]));
  }

  async function usualOf(tx: DbTx, skuId: string) {
    const [row] = await tx
      .select({ id: wmsTables.skus.primaryLocationId })
      .from(wmsTables.skus)
      .where(eq(wmsTables.skus.id, skuId));

    return row.id;
  }

  it('두 옵션을 다른 두 선반에 넣으면 각 선반에만 재고가 늘고 적치할 것이 남지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, skuB, shelf1, shelf2 } = await seed(tx);

      const { receipt, lines } = await receive(tx, warehouse.id, [
        { skuId: skuA.id, quantity: 10, locationId: shelf1.id },
        { skuId: skuB.id, quantity: 4, locationId: shelf2.id },
      ]);

      expect(await onHand(tx, skuA.id)).toEqual({ [shelf1.id]: 10 });
      expect(await onHand(tx, skuB.id)).toEqual({ [shelf2.id]: 4 });
      expect(receipt).toMatchObject({ locationId: null, totalQuantity: 14 });
      expect(lines.map((line) => line.originLocationId)).toEqual([shelf1.id, shelf2.id]);

      const [log] = await tx
        .select({ toLocationId: wmsTables.inboundWorkLogs.toLocationId })
        .from(wmsTables.inboundWorkLogs)
        .where(eq(wmsTables.inboundWorkLogs.receiptId, receipt.id));
      expect(log.toLocationId).toBeNull();

      const pending = await makeInboundPutawayReader(db).listPending({ warehouseId: warehouse.id }, tx);
      expect(pending.items).toEqual([]);
    });
  });

  it('선반에 바로 넣은 회차의 입고내역 줄은 적치 대기 자리가 아니고 선반 코드를 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, shelf1 } = await seed(tx);
      const { receipt } = await receive(tx, warehouse.id, [{ skuId: skuA.id, quantity: 3, locationId: shelf1.id }]);

      const { items } = await makeInboundService(db).listInboundReceipts(
        { warehouseId: warehouse.id, receiptId: receipt.id },
        tx,
      );

      expect(items[0].lines).toEqual([
        expect.objectContaining({ isStagingOrigin: false, originLocationCode: shelf1.code }),
      ]);
    });
  });

  it('선반을 고른 줄과 안 고른 줄이 섞이면 안 고른 줄만 입고존으로 간다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, skuB, shelf1, location } = await seed(tx);

      const { receipt } = await receive(tx, warehouse.id, [
        { skuId: skuA.id, quantity: 1, locationId: shelf1.id },
        { skuId: skuB.id, quantity: 2 },
      ]);
      const zone = await location.getSystemLocationByRole(warehouse.id, 'inbound_default', tx);

      expect(await onHand(tx, skuA.id)).toEqual({ [shelf1.id]: 1 });
      expect(await onHand(tx, skuB.id)).toEqual({ [zone.id]: 2 });
      expect(receipt.locationId).toBeNull();
    });
  });

  it('정해진 선반이 없으면 넣은 선반을 기억하고, 있으면 다른 선반에 넣어도 그대로 둔다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, skuB, shelf1, shelf2 } = await seed(tx);

      const { receipt } = await receive(tx, warehouse.id, [
        { skuId: skuA.id, quantity: 1, locationId: shelf1.id, rememberAsUsual: true },
        { skuId: skuB.id, quantity: 1, locationId: shelf1.id },
      ]);
      expect(receipt.locationId).toBe(shelf1.id);
      expect(await usualOf(tx, skuA.id)).toBe(shelf1.id);
      expect(await usualOf(tx, skuB.id)).toBeNull();

      await receive(tx, warehouse.id, [{ skuId: skuA.id, quantity: 1, locationId: shelf2.id, rememberAsUsual: true }]);
      expect(await usualOf(tx, skuA.id)).toBe(shelf1.id);
      expect(await onHand(tx, skuA.id)).toEqual({ [shelf1.id]: 1, [shelf2.id]: 1 });
    });
  });

  it('가져온 선반 글자가 등록된 선반이면 이미 정해진 것이라 새로 적지 않고, 아니면 넣은 선반을 기억한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, skuB, shelf1, shelf2 } = await seed(tx);
      await tx.insert(wmsTables.skuShelfPositions).values([
        { skuId: skuA.id, positionCode: 'Z-2-9' },
        { skuId: skuB.id, positionCode: '옛 창고' },
      ]);
      const receiveAt = (skuId: string, locationId: string) =>
        receive(tx, warehouse.id, [{ skuId, quantity: 1, locationId, rememberAsUsual: true }]);

      await receiveAt(skuA.id, shelf2.id);
      expect(await usualOf(tx, skuA.id)).toBeNull();
      await receiveAt(skuA.id, shelf1.id);
      expect(await usualOf(tx, skuA.id)).toBeNull();

      await receiveAt(skuB.id, shelf2.id);
      expect(await usualOf(tx, skuB.id)).toBe(shelf2.id);
    });
  });

  it('가져온 선반이 중지됐으면 없는 것으로 보고 넣은 선반을 기억한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, shelf1, shelf2 } = await seed(tx);
      await tx.insert(wmsTables.skuShelfPositions).values({ skuId: skuA.id, positionCode: 'Z-02-09' });
      await tx.update(wmsTables.locations).set({ isActive: false }).where(eq(wmsTables.locations.id, shelf1.id));

      await receive(tx, warehouse.id, [{ skuId: skuA.id, quantity: 1, locationId: shelf2.id, rememberAsUsual: true }]);

      expect(await usualOf(tx, skuA.id)).toBe(shelf2.id);
    });
  });

  it('입고현황은 줄마다 실제로 넣은 선반을 보인다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, skuB, shelf1, shelf2 } = await seed(tx);
      await receive(tx, warehouse.id, [
        { skuId: skuA.id, quantity: 1, locationId: shelf1.id },
        { skuId: skuB.id, quantity: 1, locationId: shelf2.id },
      ]);

      const { items } = await makeInboundService(tx as unknown as Database).listInboundStatus({
        warehouseId: warehouse.id,
      });

      expect(new Map(items.map((item) => [item.skuId, item.locationId]))).toEqual(
        new Map([
          [skuA.id, shelf1.id],
          [skuB.id, shelf2.id],
        ]),
      );
    });
  });

  it('다른 창고·중지·시스템·없는 선반은 거절하고 원장을 건드리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, otherWarehouse, skuA, skuB, shelf1, shelf2, location } = await seed(tx);
      const [foreign] = await tx
        .insert(wmsTables.locations)
        .values({ warehouseId: otherWarehouse.id, code: 'FAR', locationType: 'zone' })
        .returning();
      await location.ensureSystemLocations(warehouse.id, tx);
      const system = await location.getSystemLocationByRole(warehouse.id, 'return_default', tx);
      await tx.update(wmsTables.locations).set({ isActive: false }).where(eq(wmsTables.locations.id, shelf2.id));

      for (const locationId of [foreign.id, shelf2.id, system.id, randomUUID()]) {
        await expect(
          tx.transaction((savepoint) =>
            receive(savepoint, warehouse.id, [
              { skuId: skuA.id, quantity: 1, locationId: shelf1.id },
              { skuId: skuB.id, quantity: 1, locationId },
            ]),
          ),
        ).rejects.toEqual(new BadRequestError(SHELF_REFUSED));
      }

      expect(await onHand(tx, skuA.id)).toEqual({});
      expect(await onHand(tx, skuB.id)).toEqual({});
    });
  });

  it('선반 입고를 취소하면 그 선반에서 빠진다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, skuA, shelf1, shelf2 } = await seed(tx);
      const { lines } = await receive(tx, warehouse.id, [
        { skuId: skuA.id, quantity: 3, locationId: shelf1.id },
        { skuId: skuA.id, quantity: 2, locationId: shelf2.id },
      ]);

      await makeInboundService(db).cancelInbound(
        { lineId: lines[0].id, quantity: 3, idempotencyKey: randomUUID() },
        tx,
      );

      expect(await onHand(tx, skuA.id)).toEqual({ [shelf2.id]: 2 });
    });
  });

  describe('묶음 적치', () => {
    const putawayBatch = (
      tx: DbTx,
      lines: { lineId: string; quantity: number }[],
      toLocationId: string,
      idempotencyKey = randomUUID(),
      actorId?: string,
    ) =>
      makeInboundService(db).putawayBatchFromOrigin(
        { lines, toLocationId, shelfInput: 'scan', rememberAsUsual: true, idempotencyKey },
        tx,
        actorId,
      );

    async function receiveMany(tx: DbTx, warehouseId: string, skuId: string, quantities: number[]) {
      const lines: { lineId: string; quantity: number }[] = [];
      for (const quantity of quantities) {
        const received = await receive(tx, warehouseId, [{ skuId, quantity }]);
        lines.push({ lineId: received.lines[0].id, quantity });
      }

      return lines;
    }

    it('여러 회차의 같은 상품을 한 선반에 넣고 기억하며, 같은 키로 다시 보내면 더 넣지 않는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouse, skuA, shelf1 } = await seed(tx);
        const lines = await receiveMany(tx, warehouse.id, skuA.id, [1, 2, 3]);
        const key = randomUUID();

        const first = await putawayBatch(tx, lines, shelf1.id, key);
        const again = await putawayBatch(tx, lines, shelf1.id, key);

        expect(first).toMatchObject({ success: true, usualShelfSet: true });
        expect(first.workLogIds).toHaveLength(3);
        expect(again).toEqual(first);
        expect(await onHand(tx, skuA.id)).toEqual({ [shelf1.id]: 6 });
        expect(await usualOf(tx, skuA.id)).toBe(shelf1.id);

        const logs = await tx
          .select({ id: wmsTables.inboundWorkLogs.id, lineId: wmsTables.inboundWorkLogs.lineId })
          .from(wmsTables.inboundWorkLogs)
          .where(and(eq(wmsTables.inboundWorkLogs.skuId, skuA.id), eq(wmsTables.inboundWorkLogs.type, 'PUTAWAY')));
        const lineByLog = new Map(logs.map((log) => [log.id, log.lineId]));
        expect(first.workLogIds.map((id) => lineByLog.get(id))).toEqual(lines.map((line) => line.lineId));
      });
    });

    it('자리에 있던 상품을 옮기고 넣은 뒤, 되돌리면 재고와 정해진 선반이 모두 처음으로 돌아온다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouse, skuA, skuB, shelf1, shelf2 } = await seed(tx);
        const service = makeInboundService(db);
        await receive(tx, warehouse.id, [
          { skuId: skuB.id, quantity: 4, locationId: shelf1.id, rememberAsUsual: true },
        ]);
        const occupants = () => readShelfOccupants(tx, { warehouseId: warehouse.id, search: 'z-02-' });
        const before = await occupants();
        const lines = await receiveMany(tx, warehouse.id, skuA.id, [1, 2]);
        const key = randomUUID();
        const put = (quantity: number, idempotencyKey: string) =>
          tx.transaction((savepoint) =>
            service.putawayBatchFromOrigin(
              {
                lines,
                toLocationId: shelf1.id,
                rememberAsUsual: true,
                displaced: [{ skuId: skuB.id, toLocationId: shelf2.id, quantity }],
                idempotencyKey,
              },
              savepoint,
            ),
          );

        expect(before.map((shelf) => shelf.products)).toEqual([
          [{ skuId: skuB.id, skuName: skuB.name, productName: null, quantity: 4, isUsual: true }],
          [],
        ]);
        await expect(put(3, randomUUID())).rejects.toBeInstanceOf(ConflictError);
        await expect(
          tx.transaction(async (savepoint) => {
            const [late] = await savepoint
              .insert(wmsTables.skus)
              .values({
                name: '늦게 온 상품',
                code: randomUUID(),
                holderId: skuA.holderId,
                primaryLocationId: shelf1.id,
              })
              .returning();
            expect(late.id).toBeDefined();
            await service.putawayBatchFromOrigin(
              {
                lines,
                toLocationId: shelf1.id,
                displaced: [{ skuId: skuB.id, toLocationId: shelf2.id, quantity: 4 }],
                idempotencyKey: randomUUID(),
              },
              savepoint,
            );
          }),
        ).rejects.toThrow('선반에 있는 상품이 달라졌어요');

        await put(4, key);

        expect(await onHand(tx, skuA.id)).toEqual({ [shelf1.id]: 3 });
        expect(await onHand(tx, skuB.id)).toEqual({ [shelf2.id]: 4 });
        expect([await usualOf(tx, skuA.id), await usualOf(tx, skuB.id)]).toEqual([shelf1.id, shelf2.id]);

        await service.undoPutaway({ putawayKeys: [key], idempotencyKey: randomUUID() }, tx);

        expect(await occupants()).toEqual(before);
        expect([await usualOf(tx, skuA.id), await usualOf(tx, skuB.id)]).toEqual([null, shelf1.id]);
        const pending = await makeInboundPutawayReader(db).listPending({ warehouseId: warehouse.id }, tx);
        expect(pending.items.map((item) => item.pendingQty).sort()).toEqual([1, 2]);
      });
    });

    it('재고 없이 자리만 정해진 상품은 정해진 선반만 옮기고, 가져온 번호로 정해진 자리도 찾는다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouse, skuA, skuB, shelf1, shelf2 } = await seed(tx);
        await tx.insert(wmsTables.skuShelfPositions).values({ skuId: skuB.id, positionCode: 'z-2-9' });
        const [shelf] = await readShelfOccupants(tx, { warehouseId: warehouse.id, locationIds: [shelf1.id] });
        const lines = await receiveMany(tx, warehouse.id, skuA.id, [1]);
        const key = randomUUID();

        expect(shelf.products).toEqual([expect.objectContaining({ skuId: skuB.id, quantity: 0, isUsual: true })]);

        const result = await makeInboundService(db).putawayBatchFromOrigin(
          {
            lines,
            toLocationId: shelf1.id,
            displaced: [{ skuId: skuB.id, toLocationId: shelf2.id, quantity: 0 }],
            idempotencyKey: key,
          },
          tx,
        );

        expect(result.displaced).toEqual([
          { skuId: skuB.id, toLocationId: shelf2.id, eventId: null, usualShelfChanged: true, previousShelfId: null },
        ]);
        expect(await usualOf(tx, skuB.id)).toBe(shelf2.id);

        await makeInboundService(db).undoPutaway({ putawayKeys: [key], idempotencyKey: randomUUID() }, tx);

        expect(await usualOf(tx, skuB.id)).toBeNull();
      });
    });

    it('한 줄·묶음 적치의 작업자가 요청마다 저널 하나로 남고, 취소는 취소한 사람이 보인다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouse, skuA, shelf1 } = await seed(tx);
        const [single, ...rest] = await receiveMany(tx, warehouse.id, skuA.id, [1, 2, 3]);
        const [singleWorker, batchWorker, canceler] = [randomUUID(), randomUUID(), randomUUID()];
        const service = makeInboundService(db);
        const dto = { ...single, toLocationId: shelf1.id, idempotencyKey: randomUUID() };
        const key = randomUUID();

        const { workLogId } = await service.putawayFromOrigin(dto, tx, singleWorker);
        await service.putawayFromOrigin(dto, tx, singleWorker);
        await putawayBatch(tx, rest, shelf1.id, key, batchWorker);
        await putawayBatch(tx, rest, shelf1.id, key, batchWorker);
        await service.cancelPutaway({ workLogId, idempotencyKey: randomUUID() }, tx, canceler);

        const journals = await tx
          .select({ sourceType: wmsTables.stockJournals.sourceType, actorId: wmsTables.stockJournals.actorId })
          .from(wmsTables.stockJournals)
          .where(inArray(wmsTables.stockJournals.actorId, [singleWorker, batchWorker, canceler]));
        expect(journals).toHaveLength(2);
        expect(journals).toEqual(
          expect.arrayContaining([
            { sourceType: 'putaway', actorId: singleWorker },
            { sourceType: 'putaway', actorId: batchWorker },
          ]),
        );

        const { items } = await readShelfHistory(tx, { skuId: skuA.id, warehouseId: warehouse.id, kind: 'move' });
        const actors = items.map(({ fromCode, quantity, actorId }) => `${fromCode} ${quantity} ${actorId}`);
        expect(actors.sort()).toEqual(
          [
            `입고존 1 ${singleWorker}`,
            `입고존 2 ${batchWorker}`,
            `입고존 3 ${batchWorker}`,
            `${shelf1.code} 1 ${canceler}`,
          ].sort(),
        );
      });
    });

    /** 거절된 묶음이 남기면 안 되는 것들. */
    async function traces(tx: DbTx, skuId: string, key: string) {
      const events = await tx
        .select({ id: wmsTables.stockEvents.id })
        .from(wmsTables.stockEvents)
        .where(eq(wmsTables.stockEvents.skuId, skuId))
        .orderBy(wmsTables.stockEvents.id);
      const logs = await tx
        .select({ id: wmsTables.inboundWorkLogs.id })
        .from(wmsTables.inboundWorkLogs)
        .where(and(eq(wmsTables.inboundWorkLogs.skuId, skuId), eq(wmsTables.inboundWorkLogs.type, 'PUTAWAY')));
      const requests = await tx
        .select({ id: wmsTables.inventoryIdempotencyRequests.id })
        .from(wmsTables.inventoryIdempotencyRequests)
        .where(eq(wmsTables.inventoryIdempotencyRequests.key, key));
      const counters = await tx
        .select({ id: wmsTables.inboundReceiptLines.id, putaway: wmsTables.inboundReceiptLines.putawayFromOriginQty })
        .from(wmsTables.inboundReceiptLines)
        .where(eq(wmsTables.inboundReceiptLines.skuId, skuId))
        .orderBy(wmsTables.inboundReceiptLines.id);

      return { events, logs, requests, counters, onHand: await onHand(tx, skuId), usual: await usualOf(tx, skuId) };
    }

    it('상품이나 창고가 섞이거나 없는 줄이 있으면 모두 그대로 둔다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouse, otherWarehouse, skuA, skuB, shelf1 } = await seed(tx);
        const [good] = await receiveMany(tx, warehouse.id, skuA.id, [2]);
        const [otherSku] = await receiveMany(tx, warehouse.id, skuB.id, [1]);
        const [otherPlace] = await receiveMany(tx, otherWarehouse.id, skuA.id, [1]);
        const wrong: [{ lineId: string; quantity: number }, Error][] = [
          [otherSku, new BadRequestError('같은 상품만 한 번에 적치할 수 있어요')],
          [otherPlace, new BadRequestError('같은 창고에 들어온 물건만 한 번에 적치할 수 있어요')],
          [{ lineId: randomUUID(), quantity: 1 }, new NotFoundError('입고 줄을 찾을 수 없어요')],
        ];

        for (const [line, error] of wrong) {
          const key = randomUUID();
          const before = await traces(tx, skuA.id, key);

          await expect(
            tx.transaction((savepoint) => putawayBatch(savepoint, [good, line], shelf1.id, key)),
          ).rejects.toEqual(error);
          expect(await traces(tx, skuA.id, key)).toEqual(before);
        }
      });
    });

    it('뒤쪽 줄의 수량이 넘치면 먼저 넣은 줄까지 되돌린다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouse, skuA, shelf1 } = await seed(tx);
        const [good, over] = await receiveMany(tx, warehouse.id, skuA.id, [2, 3]);
        const key = randomUUID();
        const before = await traces(tx, skuA.id, key);
        const worker = randomUUID();

        await expect(
          tx.transaction((savepoint) =>
            putawayBatch(savepoint, [good, { ...over, quantity: 4 }], shelf1.id, key, worker),
          ),
        ).rejects.toThrow('quantity exceeds origin available');

        expect(before).toMatchObject({ logs: [], requests: [], usual: null });
        expect(
          await tx.select().from(wmsTables.stockJournals).where(eq(wmsTables.stockJournals.actorId, worker)),
        ).toEqual([]);
        expect(await traces(tx, skuA.id, key)).toEqual(before);
      });
    });

    it('둘째 줄의 이벤트 키가 이미 쓰였으면 409 이고 첫 줄까지 되돌린다', async () => {
      await inRollbackTx(db, async (tx) => {
        const { warehouse, skuA, shelf1 } = await seed(tx);
        const lines = await receiveMany(tx, warehouse.id, skuA.id, [2, 3]);
        const key = randomUUID();
        // 요청 기록은 30일 뒤 지워지고 이벤트는 남은 상황 — 옛 이벤트가 둘째 줄의 키를 쥐고 있다.
        const [old] = await tx
          .select({ id: wmsTables.stockEvents.id })
          .from(wmsTables.stockEvents)
          .where(eq(wmsTables.stockEvents.skuId, skuA.id))
          .limit(1);
        await tx
          .update(wmsTables.stockEvents)
          .set({ idempotencyKey: `inbound.putaway_batch:${key}:1` })
          .where(eq(wmsTables.stockEvents.id, old.id));
        const before = await traces(tx, skuA.id, key);

        await expect(
          tx.transaction((savepoint) => putawayBatch(savepoint, lines, shelf1.id, key)),
        ).rejects.toBeInstanceOf(ConflictError);

        expect(await traces(tx, skuA.id, key)).toEqual(before);
      });
    });
  });

  it('랙이 없으면 랙까지 만들고, 같은 번호를 다시 만들면 같은 선반을 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, column, location } = await seed(tx);

      const first = await location.createShelf(warehouse.id, { code: 'z-7-5' }, tx);
      const again = await location.createShelf(warehouse.id, { code: 'Z-07-05' }, tx);

      expect(first.code).toBe('Z-07-05');
      expect(again).toEqual(first);

      const racks = await tx
        .select()
        .from(wmsTables.locationRacks)
        .where(and(eq(wmsTables.locationRacks.columnId, column.id), eq(wmsTables.locationRacks.rackNumber, 7)));
      expect(racks).toHaveLength(1);

      const bins = await tx
        .select({ id: wmsTables.locations.id, bin: wmsTables.locations.binIdentifier })
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.rackId, racks[0].id));
      expect(bins).toEqual([{ id: first.id, bin: '05' }]);
    });
  });

  it('같은 칸이 다른 자릿수로 있으면 또 만들지 않고, 중지됐으면 409', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, location, shelf1 } = await seed(tx);
      const [rack] = await tx
        .select({ id: wmsTables.locations.rackId })
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.id, shelf1.id));
      const [legacy] = await tx
        .insert(wmsTables.locations)
        .values({
          warehouseId: warehouse.id,
          code: 'Z-02-005',
          locationType: 'standard',
          rackId: rack.id,
          binIdentifier: '005',
        })
        .returning();

      for (const code of ['Z-02-05', 'Z-02-005']) {
        expect(await location.createShelf(warehouse.id, { code }, tx)).toEqual({ id: legacy.id, code: 'Z-02-005' });
      }

      await tx.update(wmsTables.locations).set({ isActive: false }).where(eq(wmsTables.locations.id, legacy.id));
      await expect(location.createShelf(warehouse.id, { code: 'Z-02-05' }, tx)).rejects.toBeInstanceOf(ConflictError);
    });
  });

  it('중지한 선반 번호와 없는 열은 만들지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouse, location, shelf1 } = await seed(tx);
      await tx.update(wmsTables.locations).set({ isActive: false }).where(eq(wmsTables.locations.id, shelf1.id));

      await expect(location.createShelf(warehouse.id, { code: 'Z-02-09' }, tx)).rejects.toEqual(
        new ConflictError('쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요'),
      );
      await expect(location.createShelf(warehouse.id, { code: 'Q-01-01' }, tx)).rejects.toEqual(
        new BadRequestError('Q열이 없어요. 번호를 다시 확인해 주세요'),
      );
    });
  });
});
