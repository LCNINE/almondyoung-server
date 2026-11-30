import { eq, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import { makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { addOrder, addSku, seedWorld, setDiscoveredAt, World } from './__support__/allocation-world';
import { removeWorld } from './__support__/remove-world';
import { StockAllocationBulkSettler } from './allocation-bulk-settler';
import { StockKey } from './allocation-inputs.reader';
import { StockAllocationBusyError } from './allocation-locks';
import { StockAllocationJudge } from './stock-allocation.judge';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/**
 * 일괄 맞추기 — 키마다 자기 트랜잭션을 열고 커밋하므로 롤백 트랜잭션을 쓸 수 없다. 스펙마다 새 창고·SKU 를 만들고
 * `afterAll` 에서 지운다. 스크래치 DB 에 남의 데이터가 있을 수 있어 `keys` 로 이 스펙의 세계만 맞추고 잰다.
 */
describeIfDb('재고 배정 일괄 맞추기 (DB integration)', () => {
  jest.setTimeout(120_000);
  let observer: ReturnType<typeof makeDb>;
  let wired: Wired;
  let judge: StockAllocationJudge;
  let bulk: StockAllocationBulkSettler;
  const worlds: World[] = [];

  beforeAll(() => {
    observer = makeDb(DATABASE_URL as string);
    const dbService = makeDbService(observer.db);
    wired = wireLogistics(dbService, 'v2');
    judge = new StockAllocationJudge(dbService, { setStockAllocationDrift: jest.fn() } as unknown as MetricsService);
    bulk = new StockAllocationBulkSettler(dbService, wired.allocationSettler);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      await observer.db.transaction(async (tx) => {
        for (const world of worlds) await removeWorld(tx as unknown as DbTx, world);
      });
    } finally {
      await observer.sql.end();
    }
  });

  /** 커밋되는 세계 — 키 둘, 키마다 «발견 순서가 예약 순서와 다른» 두 상자(저장된 배정이 함수 결과와 다르다). */
  async function driftedWorld(): Promise<{ keys: StockKey[]; lineIds: string[] }> {
    return observer.db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DbTx;
      const world = await seedWorld(tx, 5);
      worlds.push(world);
      const otherSkuId = await addSku(tx, world, 5);
      const lineIds: string[] = [];
      for (const skuId of [world.skuId, otherSkuId]) {
        await addOrder(tx, wired, world, { qty: 3, discoveredAt: '2026-01-02T00:00:00Z', skuId });
        const later = await addOrder(tx, wired, world, { qty: 4, discoveredAt: '2026-01-03T00:00:00Z', skuId });
        await setDiscoveredAt(tx, later.salesOrderId, '2026-01-01T00:00:00Z');
        lineIds.push(later.lineId);
      }
      return {
        keys: [
          { warehouseId: world.warehouseId, skuId: world.skuId },
          { warehouseId: world.warehouseId, skuId: otherSkuId },
        ],
        lineIds,
      };
    });
  }

  async function judgeKeys(keys: readonly StockKey[]) {
    return observer.db.transaction((tx) => judge.judgeIn(tx as unknown as DbTx, keys));
  }

  async function reservationRowCount(): Promise<number> {
    const [row] = await observer.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM stock_reservations WHERE warehouse_id = ${worlds[worlds.length - 1].warehouseId}::uuid`,
    );
    return row.n;
  }

  async function confirmedOf(lineId: string): Promise<number> {
    const rows = await observer.db
      .select({ quantity: wmsTables.stockReservations.quantity })
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.shipmentLineId, lineId));
    return rows.reduce((sum, row) => sum + row.quantity, 0);
  }

  it('dry-run 은 한 행도 안 바꾸고 판정 요약을 낸다', async () => {
    const { keys, lineIds } = await driftedWorld();
    const before = await Promise.all(lineIds.map(confirmedOf));
    const settle = jest.spyOn(wired.allocationSettler, 'settle');

    const result = await bulk.settleAll('spec-dry', { apply: false, keys });
    const summary = await judgeKeys(keys);

    expect(result).toEqual({ keys: 2, changedLines: 0, releasedStrays: 0, failedKeys: [] });
    expect(settle).not.toHaveBeenCalled();
    expect(await Promise.all(lineIds.map(confirmedOf))).toEqual(before);
    expect(summary).toMatchObject({ checkedKeys: 2, driftedKeys: 2, driftedLines: 4 });
    expect(await reservationRowCount()).toBeGreaterThan(0);
  });

  it('--apply 뒤 판정 차이가 0 이다', async () => {
    const { keys } = await driftedWorld();
    const seen: StockKey[] = [];

    const result = await bulk.settleAll('spec-apply', { apply: true, keys, onKey: (key) => seen.push(key) });

    expect(result).toMatchObject({ keys: 2, changedLines: 4, releasedStrays: 0, failedKeys: [] });
    expect(seen).toEqual(keys);
    expect(await judgeKeys(keys)).toMatchObject({ checkedKeys: 2, driftedKeys: 0, driftedLines: 0 });
    // 다시 돌려도 움직일 것이 없다
    expect(await bulk.settleAll('spec-apply-2', { apply: true, keys })).toMatchObject({ changedLines: 0 });
  });

  it('한 키가 STOCK_ALLOCATION_BUSY 로 실패해도 나머지 키를 계속하고 실패한 키를 끝에 낸다', async () => {
    const { keys } = await driftedWorld();
    const [busyKey, okKey] = keys;
    const realSettle = wired.allocationSettler.settle.bind(wired.allocationSettler);
    const settle = jest
      .spyOn(wired.allocationSettler, 'settle')
      .mockImplementation((settleKeys, cause, tx, options) => {
        if (settleKeys[0].skuId === busyKey.skuId) return Promise.reject(new StockAllocationBusyError());
        return realSettle(settleKeys, cause, tx, options);
      });

    const result = await bulk.settleAll('spec-busy', { apply: true, keys });

    expect(settle.mock.calls.map(([settleKeys]) => settleKeys[0].skuId)).toEqual([busyKey.skuId, okKey.skuId]);
    expect(result.failedKeys).toEqual([{ ...busyKey, error: '잠시 뒤 다시 시도해 주세요' }]);
    expect(result).toMatchObject({ keys: 2, changedLines: 2 });
    expect(await judgeKeys([busyKey])).toMatchObject({ driftedLines: 2 });
    expect(await judgeKeys([okKey])).toMatchObject({ driftedLines: 0 });
  });
});
