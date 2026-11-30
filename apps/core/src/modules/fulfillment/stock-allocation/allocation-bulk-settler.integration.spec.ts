import { randomUUID } from 'crypto';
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

    expect(result).toEqual({
      keys: 2,
      changedLines: 0,
      releasedStrays: 0,
      failedKeys: [],
      aborted: false,
      notAttempted: 0,
    });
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
        if (settleKeys[0].skuId === busyKey.skuId) return Promise.reject(new StockAllocationBusyError('deadlock'));
        return realSettle(settleKeys, cause, tx, options);
      });

    const result = await bulk.settleAll('spec-busy', { apply: true, keys });

    expect(settle.mock.calls.map(([settleKeys]) => settleKeys[0].skuId)).toEqual([busyKey.skuId, okKey.skuId]);
    expect(result.failedKeys).toEqual([{ ...busyKey, error: 'STOCK_ALLOCATION_BUSY' }]);
    expect(result).toMatchObject({ keys: 2, changedLines: 2 });
    expect(await judgeKeys([busyKey])).toMatchObject({ driftedLines: 2 });
    expect(await judgeKeys([okKey])).toMatchObject({ driftedLines: 0 });
  });

  it('키 없이 부른 dry-run 은 DB 전체에서 키 목록을 읽되 한 행도 쓰지 않는다', async () => {
    const { lineIds } = await driftedWorld();
    const before = await Promise.all(lineIds.map(confirmedOf));
    const rowsBefore = await reservationRowCount();
    const settle = jest.spyOn(wired.allocationSettler, 'settle');

    const result = await bulk.settleAll('spec-dry-all', { apply: false });

    expect(result.keys).toBeGreaterThanOrEqual(2);
    expect(settle).not.toHaveBeenCalled();
    expect(await Promise.all(lineIds.map(confirmedOf))).toEqual(before);
    expect(await reservationRowCount()).toBe(rowsBefore);
  });

  it('연달아 실패가 한도에 닿으면 멈추고 시도하지 않은 키 수를 낸다', async () => {
    const keys = Array.from({ length: 30 }, () => ({ warehouseId: randomUUID(), skuId: randomUUID() }));
    const settle = jest
      .spyOn(wired.allocationSettler, 'settle')
      .mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.1:5432'));

    const result = await bulk.settleAll('spec-abort', { apply: true, keys });

    expect(settle).toHaveBeenCalledTimes(20);
    expect(result).toMatchObject({ keys: 30, aborted: true, notAttempted: 10 });
    expect(result.failedKeys).toHaveLength(20);
    expect(result.failedKeys.every((failed) => failed.error === 'Error')).toBe(true);
  });

  it('실패 19번 뒤 성공 한 번이면 멈추지 않는다', async () => {
    const keys = Array.from({ length: 40 }, () => ({ warehouseId: randomUUID(), skuId: randomUUID() }));
    let call = 0;
    const realSettle = wired.allocationSettler.settle.bind(wired.allocationSettler);
    jest.spyOn(wired.allocationSettler, 'settle').mockImplementation((settleKeys, cause, tx, options) => {
      call++;
      if (call === 20 || call > 39) return realSettle(settleKeys, cause, tx, options);
      return Promise.reject(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }));
    });

    const result = await bulk.settleAll('spec-reset', { apply: true, keys });

    // 19번 실패 → 성공 → 19번 실패 → 성공: 한도(20)에 닿지 않는다
    expect(result).toMatchObject({ aborted: false, notAttempted: 0 });
    expect(result.failedKeys).toHaveLength(38);
    expect(result.failedKeys[0].error).toBe('ECONNREFUSED');
  });

  it('onKey 콜백이 던져도 그 키를 실패로 적지 않는다', async () => {
    const { keys } = await driftedWorld();

    const result = await bulk
      .settleAll('spec-callback', {
        apply: true,
        keys,
        onKey: () => {
          throw new Error('callback');
        },
      })
      .catch((error: unknown) => error);

    expect(result).toBeInstanceOf(Error);
    expect(await judgeKeys([keys[0]])).toMatchObject({ driftedLines: 0 });
  });
});
