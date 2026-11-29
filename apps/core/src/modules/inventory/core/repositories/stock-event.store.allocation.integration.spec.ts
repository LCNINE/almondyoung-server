import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import {
  inRollbackTx,
  makeDb,
  makeDbService,
  receiveStock,
  wireLogistics,
  Wired,
} from '../../../fulfillment/services/__support__';
import {
  addOrder,
  addSku,
  addStock,
  seedWorld,
  World,
} from '../../../fulfillment/stock-allocation/__support__/allocation-world';

/**
 * 원장이 바뀌면 그 (창고, SKU)의 배정을 같은 트랜잭션에서 맞춘다 (설계 §5).
 * `StockEventStore` 가 이벤트를 적용한 뒤·판매 가능 수량을 다시 계산하기 앞에서 `settleAfterLedger` 를 부른다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/** 그 키의 줄마다 확정 예약 합. 확정 예약이 없는 줄은 빠진다. */
async function confirmedByLine(tx: DbTx, world: World, skuId = world.skuId): Promise<Record<string, number>> {
  const rows = await tx
    .select({ lineId: wmsTables.stockReservations.shipmentLineId, quantity: wmsTables.stockReservations.quantity })
    .from(wmsTables.stockReservations)
    .where(
      and(
        eq(wmsTables.stockReservations.skuId, skuId),
        eq(wmsTables.stockReservations.warehouseId, world.warehouseId),
        eq(wmsTables.stockReservations.status, 'confirmed'),
      ),
    );
  const result: Record<string, number> = {};
  for (const row of rows) result[row.lineId] = (result[row.lineId] ?? 0) + row.quantity;
  return result;
}

async function reservedQtyOf(tx: DbTx, lineId: string): Promise<number> {
  const [line] = await tx
    .select({ reservedQty: wmsTables.shipmentLines.reservedQty })
    .from(wmsTables.shipmentLines)
    .where(eq(wmsTables.shipmentLines.id, lineId));
  return line.reservedQty;
}

/** 모든 예약 행(상태·수량·고친 시각)과 모든 상자의 예약 버전 — 이 트랜잭션에서 보이는 전부 */
async function reservationSnapshot(tx: DbTx) {
  const reservations = await tx
    .select({
      id: wmsTables.stockReservations.id,
      status: wmsTables.stockReservations.status,
      quantity: wmsTables.stockReservations.quantity,
      updatedAt: wmsTables.stockReservations.updatedAt,
    })
    .from(wmsTables.stockReservations);
  const boxes = await tx
    .select({ id: wmsTables.shipments.id, version: wmsTables.shipments.reservationVersion })
    .from(wmsTables.shipments);
  const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { reservations: byId(reservations), boxes: byId(boxes) };
}

async function addLocation(tx: DbTx, world: World): Promise<string> {
  const [location] = await tx
    .insert(wmsTables.locations)
    .values({ warehouseId: world.warehouseId, code: `IT-Z-${randomUUID().slice(0, 8)}`, locationType: 'zone' })
    .returning();
  return location.id;
}

describeIfDb('원장이 바뀌면 배정을 맞춘다 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    wired = wireLogistics(makeDbService(db), 'v2');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await client.end();
  });

  const receive = (tx: DbTx, world: World, quantity: number, skuId = world.skuId) =>
    receiveStock(wired.command, tx, { skuId, warehouseId: world.warehouseId, locationId: world.locationId, quantity });

  it('입고하면 기다리던 줄이 같은 트랜잭션에서 재고를 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 0);
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      expect(await confirmedByLine(tx, world)).toEqual({});
      const retryOne = jest.spyOn(wired.retryWorker, 'retryOne');
      const retryAll = jest.spyOn(wired.retryWorker, 'retryUnfulfillable');

      await receive(tx, world, 2);

      expect(await confirmedByLine(tx, world)).toEqual({ [a.lineId]: 2 });
      expect(await reservedQtyOf(tx, a.lineId)).toBe(2);
      expect(retryOne.mock.calls.length + retryAll.mock.calls.length).toBe(0);
    });
  });

  it('먼저 발견한 주문부터 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      // A 를 먼저 만들었지만 B 를 먼저 발견했다
      const world = await seedWorld(tx, 0);
      const a = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });

      await receive(tx, world, 3);

      expect(await confirmedByLine(tx, world)).toEqual({ [b.lineId]: 2, [a.lineId]: 1 });
    });
  });

  it('수요 줄이 없는 SKU 의 입고는 예약 행도 상자도 건드리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      // 다른 SKU 에는 받은 줄과 못 받은 줄이 있다
      const world = await seedWorld(tx, 2);
      await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
      const lonely = await addSku(tx, world, 0);
      const before = await reservationSnapshot(tx);
      const settle = jest.spyOn(wired.allocationSettler, 'settleAfterLedger');

      await receive(tx, world, 5, lonely);

      expect(await reservationSnapshot(tx)).toEqual(before);
      // 맞추기는 불렸다 — 할 일이 없었을 뿐이다
      expect(settle.mock.calls.map(([keys]) => keys)).toEqual([[{ warehouseId: world.warehouseId, skuId: lonely }]]);
    });
  });

  it('같은 창고 안 이동(MOVE)은 맞추기를 부르지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 3);
      await addOrder(tx, wired, world, { qty: 5, discoveredAt: '2026-01-01T00:00:00Z' });
      const shelf = await addLocation(tx, world);
      const settle = jest.spyOn(wired.allocationSettler, 'settleAfterLedger');

      await wired.command.moveInternal(
        {
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          fromLocationId: world.locationId,
          toLocationId: shelf,
          quantity: 1,
          idempotencyKey: `move-${randomUUID()}`,
        },
        tx,
      );

      expect(settle.mock.calls.length).toBe(0);
      // 대조 — 같은 spy 가 ON_HAND 합이 바뀌는 이벤트에서는 불린다
      await receive(tx, world, 1);
      expect(settle.mock.calls.length).toBe(1);
    });
  });

  it('역분개도 반대 이벤트로 맞춘다 — 차감을 되돌리면 기다리던 줄이 받는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 0);
      await addStock(tx, world, 1);
      const { eventId } = await wired.command.adjustDown(
        {
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          locationId: world.locationId,
          quantity: 1,
          reason: 'IT',
          idempotencyKey: `down-${randomUUID()}`,
        },
        tx,
      );
      const a = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      expect(await confirmedByLine(tx, world)).toEqual({});

      await wired.eventStore.reverseEvent(eventId, 'IT', tx);

      expect(await confirmedByLine(tx, world)).toEqual({ [a.lineId]: 1 });
    });
  });
});
