import { randomUUID } from 'crypto';
import { formatInTimeZone } from 'date-fns-tz';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { ConflictError } from '@app/shared';
import {
  buildWiring,
  dbServiceFor,
  inRollbackTx,
  makeInboundService,
  type Database,
} from '../../inbound/services/__fixtures__/inbound-harness';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import type { StockEventListQueryDto } from '../dto/stock-event-list.dto';
import { StockEventEditListReader } from './stock-event-edit-list.reader';
import { StockEventListReader } from './stock-event-list.reader';
import { StockProjectionManager } from './stock-projection.manager';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const ACTOR = '10000000-0000-4000-8000-000000000001';

/** npm run test:core:integration:local -- stock-event-list */
describeIfDb('입출고 목록 (PostgreSQL, rollback-only)', () => {
  jest.setTimeout(120_000);

  let client: postgres.Sql;
  let db: Database;
  let wiring: ReturnType<typeof buildWiring>;
  let inbound: ReturnType<typeof makeInboundService>;
  let reader: StockEventListReader;
  let editReader: StockEventEditListReader;
  let manager: StockProjectionManager;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: wmsSchema });
    wiring = buildWiring(db);
    inbound = makeInboundService(db);
    reader = new StockEventListReader(dbServiceFor(db));
    editReader = new StockEventEditListReader(dbServiceFor(db));
    manager = new StockProjectionManager(dbServiceFor(db), wiring.eventStore, wiring.command);
  });

  afterAll(async () => {
    await client.end();
  });

  async function seedPlace(tx: DbTx) {
    const suffix = randomUUID();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `list-wh-${suffix}` })
      .returning();
    const [shelf] = await tx
      .insert(wmsTables.locations)
      .values({ warehouseId: warehouse.id, code: `LIST-${suffix}`, locationType: 'zone' })
      .returning();

    return { warehouseId: warehouse.id, shelfId: shelf.id };
  }

  async function seed(tx: DbTx) {
    const suffix = randomUUID();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `list-holder-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: `list sku ${suffix}`, code: `LIST-${suffix}`, holderId: holder.id })
      .returning();

    return { ...(await seedPlace(tx)), skuId: sku.id, skuName: sku.name };
  }

  type Seeded = Awaited<ReturnType<typeof seed>>;

  async function addSupplier(tx: DbTx, f: Seeded, name: string) {
    const [supplier] = await tx.insert(wmsTables.suppliers).values({ name }).returning();
    await tx.insert(wmsTables.skuSuppliers).values({ skuId: f.skuId, supplierId: supplier.id });

    return supplier.id;
  }

  async function receive(tx: DbTx, f: Seeded, quantity: number) {
    const received = await inbound.simpleInbound(
      { warehouseId: f.warehouseId, items: [{ skuId: f.skuId, quantity }], idempotencyKey: randomUUID() },
      tx,
    );
    const line = received.lines[0];
    if (!line?.eventId) throw new Error('arrival line was not created');

    return { lineId: line.id, eventId: line.eventId };
  }

  const adjustment = (f: Seeded, quantity: number) => ({
    skuId: f.skuId,
    warehouseId: f.warehouseId,
    locationId: f.shelfId,
    quantity,
  });

  function list(tx: DbTx, f: Seeded, query: Partial<StockEventListQueryDto> = {}) {
    const today = formatInTimeZone(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');

    return reader.listWarehouseEvents(
      { warehouseId: f.warehouseId, from: today, to: today, searchBy: 'all', page: 1, limit: 20, ...query },
      { includeCost: true },
      tx,
    );
  }

  const edits = (tx: DbTx, f: Seeded, kind: 'edit' | 'delete') =>
    editReader.listStockEventEdits({ kind, search: f.skuName, page: 1, limit: 20 }, { includeCost: true }, tx);

  it('일부 취소한 입고는 남은 수량으로, 전부 취소하면 빠지고 삭제된 목록에 나온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { lineId, eventId } = await receive(tx, f, 20);

      await inbound.cancelInbound({ lineId, quantity: 7, idempotencyKey: randomUUID() }, tx, ACTOR);

      const left = await list(tx, f);

      expect(left).toMatchObject({ total: 1, totals: { inQty: 13, outQty: 0, moveQty: 0 } });
      expect(left.data).toEqual([
        expect.objectContaining({
          id: eventId,
          lineId,
          quantity: 13,
          source: 'direct',
          warehouseId: f.warehouseId,
          editable: true,
          cancelled: false,
          isReversal: false,
        }),
      ]);

      await inbound.cancelInbound({ lineId, quantity: 13, idempotencyKey: randomUUID() }, tx, ACTOR);

      expect(await list(tx, f)).toMatchObject({ data: [], total: 0, totals: { inQty: 0, outQty: 0, moveQty: 0 } });
      expect(await edits(tx, f, 'edit')).toMatchObject({
        total: 1,
        data: [{ eventId, before: { quantity: 20 }, after: { quantity: 13 } }],
      });
      expect(await edits(tx, f, 'delete')).toMatchObject({
        total: 1,
        data: [{ eventId, work: '입고 취소', actorId: ACTOR, before: { quantity: 13 }, after: { quantity: 0 } }],
      });
    });
  });

  it('역분개한 기록과 역분개는 둘 다 빠지고, 고친 조정은 고친 수량 한 줄로 나온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const up = await wiring.command.adjustUp(adjustment(f, 10), tx);
      const cancelled = await wiring.command.adjustDown(adjustment(f, 3), tx);
      const changed = await wiring.command.adjustDown(adjustment(f, 5), tx);

      await manager.cancelEvent(cancelled.eventId, undefined, ACTOR, tx);
      await wiring.command.adjustUp({ ...adjustment(f, 2), correctsEventId: changed.eventId }, tx);

      const { data, total, totals } = await list(tx, f);

      expect(total).toBe(2);
      expect(totals).toMatchObject({ inQty: 10, outQty: 3, moveQty: 0 });
      expect(new Map(data.map((row) => [row.id, row.quantity]))).toEqual(
        new Map([
          [up.eventId, 10],
          [changed.eventId, -3],
        ]),
      );
    });
  });

  it('창고를 옮긴 입고는 새 창고에만 나온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = { ...from, ...(await seedPlace(tx)) };
      const { eventId, lineId } = await receive(tx, from, 5);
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

      expect(await list(tx, from)).toMatchObject({ data: [], total: 0 });

      const moved = await list(tx, to);
      const everywhere = await list(tx, to, { warehouseId: undefined, search: from.skuName });

      expect(moved).toMatchObject({ total: 1, totals: { inQty: 5, outQty: 0, moveQty: 0 } });
      expect(moved.data[0]).toMatchObject({ id: eventId, quantity: 5, warehouseId: to.warehouseId });
      expect(moved.data[0].locationCode).toMatch(/^LIST-/);
      expect(everywhere).toEqual(moved);
    });
  });

  it('창고 사이 이동은 고른 창고에 따라 나감, 들어옴, 이동이고 줄과 합계의 방향이 같다', async () => {
    await inRollbackTx(db, async (tx) => {
      const from = await seed(tx);
      const to = { ...from, ...(await seedPlace(tx)) };

      await wiring.command.adjustUp(adjustment(from, 5), tx);
      await wiring.eventStore.createEvent(
        {
          skuId: from.skuId,
          fromWarehouseId: from.warehouseId,
          fromLocationId: from.shelfId,
          fromState: 'ON_HAND',
          toWarehouseId: to.warehouseId,
          toLocationId: to.shelfId,
          toState: 'ON_HAND',
          transitionType: 'MOVE',
          quantity: 2,
          occurredAt: new Date(),
        },
        tx,
      );

      const moves = { type: 'move', search: from.skuName } as const;

      expect(await list(tx, from, moves)).toMatchObject({
        data: [{ direction: 'out', quantity: -2 }],
        totals: { inQty: 0, outQty: 2, moveQty: 0 },
      });
      expect(await list(tx, to, moves)).toMatchObject({
        data: [{ direction: 'in', quantity: 2 }],
        totals: { inQty: 2, outQty: 0, moveQty: 0 },
      });
      expect(await list(tx, to, { ...moves, warehouseId: undefined })).toMatchObject({
        data: [{ direction: 'move', quantity: 2, amount: null }],
        totals: { inQty: 0, outQty: 0, moveQty: 2 },
      });
    });
  });

  it('회차 줄·바코드·공급처가 여러 개여도 한 줄이고 합계가 부풀지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId, lineId } = await receive(tx, f, 4);
      const [line] = await tx
        .select()
        .from(wmsTables.inboundReceiptLines)
        .where(eq(wmsTables.inboundReceiptLines.id, lineId));
      await tx
        .insert(wmsTables.inboundReceiptLines)
        .values({ ...line, id: randomUUID(), createdAt: new Date(line.createdAt.getTime() + 60_000) });
      const code = randomUUID().slice(0, 12);
      await tx.insert(wmsTables.skuBarcodes).values([
        { skuId: f.skuId, barcode: `${code}-1` },
        { skuId: f.skuId, barcode: `${code}-2`, isPrimary: true },
      ]);
      const supplierId = await addSupplier(tx, f, `한국 50% ${code}`);
      await tx
        .update(wmsTables.stockEventDetails)
        .set({ unitCost: 1200 })
        .where(eq(wmsTables.stockEventDetails.eventId, eventId));

      const one = await list(tx, f, { searchBy: 'barcode', search: code });

      expect(one).toMatchObject({ total: 1, totals: { inQty: 4, inAmount: 4800, outAmount: 0 } });
      expect(one.data).toEqual([
        expect.objectContaining({ lineId, barcode: `${code}-2`, supplierId, unitCost: 1200, amount: 4800 }),
      ]);
      expect((await list(tx, f, { supplierId })).total).toBe(1);
      expect((await list(tx, f, { searchBy: 'supplier', search: '50%' })).total).toBe(1);
      expect((await list(tx, f, { searchBy: 'supplier', search: '5_%' })).total).toBe(0);

      await addSupplier(tx, f, `중국 ${code}`);

      const several = await list(tx, f);

      expect(several).toMatchObject({ total: 1, totals: { inQty: 4 } });
      expect(several.data[0]).toMatchObject({ supplierId: null, supplierName: null });
      expect((await list(tx, f, { supplierId })).total).toBe(0);

      await tx
        .update(wmsTables.stockEventDetails)
        .set({ supplierId })
        .where(eq(wmsTables.stockEventDetails.eventId, eventId));

      expect((await list(tx, f, { supplierId })).data[0]).toMatchObject({ supplierId });
    });
  });

  it('작업메모는 지금 메모와 완료한 메모로 처리여부가 갈린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId } = await wiring.command.adjustUp(adjustment(f, 3), tx);
      const setNote = (values: { memo: string | null; inProgress: boolean }) =>
        tx.update(wmsTables.stockEventDetails).set(values).where(eq(wmsTables.stockEventDetails.eventId, eventId));
      const noteOf = async () => {
        const { data } = await list(tx, f);

        return [data[0].noteStatus, data[0].hasNote, data[0].memo];
      };

      expect(await noteOf()).toEqual(['none', false, null]);

      await setNote({ memo: '확인할 것', inProgress: true });

      expect(await noteOf()).toEqual(['in_progress', true, '확인할 것']);

      await setNote({ memo: null, inProgress: false });
      await tx.insert(wmsTables.stockEventNotes).values({ eventId, memo: '확인할 것' });

      expect(await noteOf()).toEqual(['done', true, null]);
      expect((await list(tx, f, { noteStatus: 'done' })).total).toBe(1);
      expect((await list(tx, f, { noteStatus: 'none' })).total).toBe(0);

      await setNote({ memo: '다시', inProgress: false });

      expect(await noteOf()).toEqual(['none', true, '다시']);
    });
  });

  it('출고 창에서 뺀 기록은 출고로 나오고 출고로 걸러진다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      await wiring.command.adjustUp(adjustment(f, 10), tx);

      for (const reason of ['출고', '출고 · 파손', '실사 조정', undefined]) {
        await wiring.command.adjustDown({ ...adjustment(f, 1), reason }, tx);
      }

      const reasons = async (type: 'out' | 'adjust') =>
        (await list(tx, f, { type })).data
          .filter((row) => row.transitionType === 'ADJUST_DOWN')
          .map((row) => row.reason ?? '')
          .sort();

      expect(await reasons('out')).toEqual(['출고', '출고 · 파손']);
      expect(await reasons('adjust')).toEqual(['', '실사 조정']);
      expect((await list(tx, f)).data.filter((row) => row.type === 'out')).toHaveLength(2);
    });
  });

  it('입고 회차 기록은 회차·줄·메모를 싣고, 일반 취소는 거절한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const f = await seed(tx);
      const { eventId, lineId } = await receive(tx, f, 4);
      await tx
        .update(wmsTables.inboundReceiptLines)
        .set({ memo: '테스트' })
        .where(eq(wmsTables.inboundReceiptLines.id, lineId));

      const { data } = await list(tx, f);

      expect(data).toEqual([expect.objectContaining({ id: eventId, lineId, memo: '테스트', hasNote: true })]);
      expect(data[0].receiptId).not.toBeNull();
      await expect(manager.cancelEvent(eventId, { reason: 'test' }, undefined, tx)).rejects.toBeInstanceOf(
        ConflictError,
      );
    });
  });
});
