import { sql } from 'drizzle-orm';
import { makeDb } from '../../../fulfillment/services/__support__';
import { DbTx } from '../../schema/inventory.schema';
import {
  acquireStockAvailabilityLocks,
  assertStockAvailabilityLocksHeld,
  StockPair,
} from './stock-availability-lock';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/** 키 문자열은 «<sku>:<창고>» — 잠금 쪽과 같은 식이다. */
const keyOf = (pair: StockPair) => `${pair.skuId}:${pair.warehouseId}`;

describeIfDb('assertStockAvailabilityLocksHeld (DB integration)', () => {
  jest.setTimeout(60_000);
  let client: ReturnType<typeof makeDb>;
  let negative: StockPair;
  let positive: StockPair;
  let other: StockPair;

  const inTx = <T>(fn: (tx: DbTx) => Promise<T>) => client.db.transaction((tx) => fn(tx as unknown as DbTx));

  beforeAll(async () => {
    client = makeDb(DATABASE_URL as string);
    // hashtext 가 음수인 키(위 32비트가 0xffffffff)와 양수인 키를 찾는다 — 값은 DB 가 정한다
    const rows = await client.sql<{ sku: string; h: number }[]>`
      SELECT 'lock-guard-' || i AS sku, hashtext('lock-guard-' || i || ':w') AS h FROM generate_series(1, 60) AS i ORDER BY i`;
    const neg = rows.find((row) => row.h < 0);
    const pos = rows.filter((row) => row.h > 0);
    if (!neg || pos.length < 2) throw new Error('hashtext 부호가 섞인 키를 못 찾았다');
    negative = { skuId: neg.sku, warehouseId: 'w' };
    positive = { skuId: pos[0].sku, warehouseId: 'w' };
    other = { skuId: pos[1].sku, warehouseId: 'w' };
  });

  afterAll(async () => {
    await client.sql.end();
  });

  it('잠금을 쥐면 통과하고, 안 쥐었거나 다른 키를 쥐었으면 그 키 이름으로 던진다', async () => {
    await inTx(async (tx) => {
      await acquireStockAvailabilityLocks(tx, [negative, positive]);
      await expect(assertStockAvailabilityLocksHeld(tx, [negative])).resolves.toBeUndefined();
      await expect(assertStockAvailabilityLocksHeld(tx, [positive])).resolves.toBeUndefined();
      await expect(assertStockAvailabilityLocksHeld(tx, [negative, positive])).resolves.toBeUndefined();
      await expect(assertStockAvailabilityLocksHeld(tx, [negative, positive, other])).rejects.toThrow(
        `stock availability lock not held: ${keyOf(other)}`,
      );
    });
  });

  it('아무 잠금도 없으면 던진다 — 키가 비면 통과한다', async () => {
    await inTx(async (tx) => {
      await expect(assertStockAvailabilityLocksHeld(tx, [])).resolves.toBeUndefined();
      await expect(assertStockAvailabilityLocksHeld(tx, [negative])).rejects.toThrow(keyOf(negative));
    });
  });

  it('트랜잭션이 끝나면 잠금이 풀려 다음 트랜잭션은 던진다', async () => {
    await inTx((tx) => acquireStockAvailabilityLocks(tx, [positive]));
    await inTx(async (tx) => {
      await expect(assertStockAvailabilityLocksHeld(tx, [positive])).rejects.toThrow(keyOf(positive));
    });
  });

  it('pg_locks 의 실제 행이 위·아래 32비트 해석과 맞는다(음수 키는 위 32비트가 0xffffffff)', async () => {
    await inTx(async (tx) => {
      await acquireStockAvailabilityLocks(tx, [negative, positive]);
      const rows = (await tx.execute(sql`
        SELECT classid::bigint AS classid, objid::bigint AS objid, objsubid FROM pg_locks
         WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
      `)) as unknown as Array<{ classid: string; objid: string; objsubid: number }>;
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => Number(row.objsubid) === 1)).toBe(true);
      const [hashes] = (await tx.execute(sql`
        SELECT hashtext(${keyOf(negative)}) AS neg, hashtext(${keyOf(positive)}) AS pos
      `)) as unknown as Array<{ neg: number; pos: number }>;
      expect(hashes.neg).toBeLessThan(0);
      expect(rows.map((row) => Number(row.classid)).sort((a, b) => a - b)).toEqual([0, 0xffffffff]);
      expect(rows.map((row) => Number(row.objid)).sort((a, b) => a - b)).toEqual(
        [hashes.pos, hashes.neg + 2 ** 32].sort((a, b) => a - b),
      );
    });
  });
});
