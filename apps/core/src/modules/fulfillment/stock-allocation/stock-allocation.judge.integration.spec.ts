import { eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { inRollbackTx, makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { addOrder, addSku, seedWorld, setDiscoveredAt } from './__support__/allocation-world';
import { StockAllocationJudge } from './stock-allocation.judge';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('재고 배정 판정자 (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let judge: StockAllocationJudge;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    judge = new StockAllocationJudge(dbService, { setStockAllocationDrift: jest.fn() } as unknown as MetricsService);
  });

  afterAll(async () => {
    await client.end();
  });

  it('기존 예약이 함수 결과와 같으면 차이가 0 이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-01T00:00:00Z' });
      await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-02T00:00:00Z' });

      expect(await judge.judgeIn(tx, [world])).toEqual({
        checkedKeys: 1,
        driftedKeys: 0,
        driftedLines: 0,
        shipmentsLosing: 0,
        shipmentsGaining: 0,
        maxShipmentsPerKey: 0,
        qtyLosing: 0,
        qtyGaining: 0,
        gainOnlyKeys: 0,
        strayReservations: 0,
        sample: [],
      });
    });
  });

  it('발견 순서가 예약 순서와 다르면 잃는 상자와 얻는 상자를 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      // 먼저 만든 A 가 3 을, 나중에 만든 B 가 남은 2 를 잡는다. 그런데 core 는 B 를 먼저 발견했다
      const a = await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      const b = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z' });
      // 만든 뒤 발견 시각을 앞당겨 저장된 배정과 함수 결과를 어긋나게 한다
      await setDiscoveredAt(tx, b.salesOrderId, '2026-01-01T00:00:00Z');

      const summary = await judge.judgeIn(tx, [world]);

      expect(summary).toMatchObject({
        checkedKeys: 1,
        driftedKeys: 1,
        driftedLines: 2,
        shipmentsLosing: 1,
        shipmentsGaining: 1,
        maxShipmentsPerKey: 2,
        qtyLosing: 2,
        qtyGaining: 2,
        gainOnlyKeys: 0,
      });
      expect(
        summary.sample
          .map(({ lineId, currentQty, targetQty }) => ({ lineId, currentQty, targetQty }))
          .sort((x, y) => x.currentQty - y.currentQty),
      ).toEqual([
        { lineId: b.lineId, currentQty: 2, targetQty: 4 },
        { lineId: a.lineId, currentQty: 3, targetQty: 1 },
      ]);
    });
  });

  it('수요 줄이 없는 키도 준 키는 잰다 — 0건으로 끝난다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);

      expect(await judge.judgeIn(tx, [world])).toMatchObject({ checkedKeys: 1, driftedLines: 0, sample: [] });
    });
  });

  it('취소된 상자에 남은 예약은 떠돌이로 센다 — 고치지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      const box = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'canceled' })
        .where(eq(wmsTables.shipments.id, box.shipmentId));

      expect(await judge.judgeIn(tx, [world])).toMatchObject({ checkedKeys: 1, driftedLines: 0, strayReservations: 1 });
    });
  });

  it('키를 주지 않으면 수요가 있는 모든 키를 잰다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const otherSkuId = await addSku(tx, world, 1);
      await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      await addOrder(tx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z', skuId: otherSkuId });

      const scoped = await judge.judgeIn(tx, [world]);
      const all = await judge.judgeIn(tx);

      expect(scoped.checkedKeys).toBe(1);
      expect(all.checkedKeys).toBeGreaterThanOrEqual(2);
    });
  });

  it('judge() 는 읽기 전용 스냅샷 트랜잭션을 스스로 열어 DB 전체를 잰다', async () => {
    const summary = await judge.judge();

    expect(summary.checkedKeys).toBeGreaterThanOrEqual(0);
    expect(summary.driftedLines).toBe(summary.sample.length < 20 ? summary.sample.length : summary.driftedLines);
  });

  it('아무것도 쓰지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 5);
      await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z' });
      await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-01T00:00:00Z' });
      const snapshot = () =>
        tx
          .select({
            id: wmsTables.stockReservations.id,
            quantity: wmsTables.stockReservations.quantity,
            status: wmsTables.stockReservations.status,
            updatedAt: wmsTables.stockReservations.updatedAt,
          })
          .from(wmsTables.stockReservations)
          .orderBy(wmsTables.stockReservations.id);
      const before = await snapshot();

      await judge.judgeIn(tx, [world]);

      expect(await snapshot()).toEqual(before);
    });
  });
});
