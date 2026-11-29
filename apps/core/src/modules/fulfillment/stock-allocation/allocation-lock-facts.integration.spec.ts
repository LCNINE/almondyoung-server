import { randomUUID } from 'crypto';
import { sql } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema } from '../../inventory/schema/inventory.schema';
import { acquireStockAvailabilityLock } from '../../inventory/shared/locks/stock-availability-lock';
import { makeDb } from '../services/__support__';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/**
 * 재고 배정 «맞추기»의 잠금 절차(설계 §10)가 기대는 Postgres 사실.
 *
 * 절차: savepoint 를 열고 → 바뀔 상자들을 잠그고 → (SKU, 창고) 잠금을 잡고 → 다시 계산한다. 잠근 상자 밖의 상자가 바뀌어야 하면
 * savepoint 를 되돌려 «그 안에서 잡은 잠금을 놓고» 더 넓게 다시 잠근다. 이 스펙은 그 «놓인다»를 이 저장소의 드라이버와
 * 트랜잭션 방식(drizzle `tx.transaction` = savepoint)에서 확인한다. 깨지면 테스트를 고치지 말고 설계 §10 을 다시 정한다.
 *
 * 다른 연결이 봐야 하므로 행 하나를 커밋해서 쓰고 끝에 지운다(유일한 이름).
 */
describeIfDb('재고 배정 잠금 절차가 기대는 사실 (DB integration)', () => {
  jest.setTimeout(60_000);
  let clientA: postgres.Sql;
  let clientB: postgres.Sql;
  let dbA: PostgresJsDatabase<typeof wmsSchema>;
  let dbB: PostgresJsDatabase<typeof wmsSchema>;
  const rowName = `allocation-lock-facts-${randomUUID()}`;

  class GiveUp extends Error {}
  class EndOuter extends Error {}

  beforeAll(async () => {
    ({ sql: clientA, db: dbA } = makeDb(DATABASE_URL as string));
    ({ sql: clientB, db: dbB } = makeDb(DATABASE_URL as string));
    await clientB`INSERT INTO cron_runs (name, period_at, claimed_by) VALUES (${rowName}, '2026-01-01T00:00:00Z', 'spec')`;
  });

  afterAll(async () => {
    await clientB`DELETE FROM cron_runs WHERE name = ${rowName}`;
    await clientA.end();
    await clientB.end();
  });

  const lockRow = (tx: DbTx) => tx.execute(sql`SELECT name FROM cron_runs WHERE name = ${rowName} FOR UPDATE`);

  /** 다른 연결이 그 행을 기다리지 않고 잠글 수 있는가. */
  async function otherCanLockRow(): Promise<boolean> {
    try {
      await dbB.transaction((b) =>
        b.execute(sql`SELECT name FROM cron_runs WHERE name = ${rowName} FOR UPDATE NOWAIT`),
      );
      return true;
    } catch (error) {
      // 55P03 = lock_not_available. drizzle 이 드라이버 오류를 cause 로 감싼다
      const code =
        (error as { code?: string; cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
      if (code === '55P03') return false;
      throw error;
    }
  }

  /** 다른 연결이 그 (SKU, 창고) advisory 잠금을 잡을 수 있는가. */
  async function otherCanLockStock(skuId: string, warehouseId: string): Promise<boolean> {
    const rows = await dbB.transaction((b) =>
      b.execute(sql`SELECT pg_try_advisory_xact_lock(hashtext(${`${skuId}:${warehouseId}`})) AS ok`),
    );
    // execute() 원시 결과 타이핑 — warehouse-availability.ts 와 같은 문서화된 캐스트
    return (rows as unknown as Array<{ ok: boolean }>)[0].ok;
  }

  /** 바깥 트랜잭션을 연 채로 `fn` 을 돌리고, 끝에 바깥 트랜잭션을 되돌린다. */
  async function inOuterTx(fn: (tx: DbTx) => Promise<void>): Promise<void> {
    await expect(
      dbA.transaction(async (tx) => {
        await fn(tx as unknown as DbTx);
        throw new EndOuter();
      }),
    ).rejects.toThrow(EndOuter);
  }

  it('savepoint 안에서 잡은 행 잠금은 그 savepoint 를 되돌리면 풀린다', async () => {
    await inOuterTx(async (tx) => {
      await expect(
        tx.transaction(async (savepoint) => {
          await lockRow(savepoint as unknown as DbTx);
          expect(await otherCanLockRow()).toBe(false);
          throw new GiveUp();
        }),
      ).rejects.toThrow(GiveUp);

      expect(await otherCanLockRow()).toBe(true);
    });
  });

  it('savepoint 안에서 잡은 advisory xact 잠금도 풀린다', async () => {
    const skuId = randomUUID();
    const warehouseId = randomUUID();
    await inOuterTx(async (tx) => {
      await expect(
        tx.transaction(async (savepoint) => {
          await acquireStockAvailabilityLock(savepoint as unknown as DbTx, skuId, warehouseId);
          expect(await otherCanLockStock(skuId, warehouseId)).toBe(false);
          throw new GiveUp();
        }),
      ).rejects.toThrow(GiveUp);

      expect(await otherCanLockStock(skuId, warehouseId)).toBe(true);
    });
  });

  it('savepoint 를 되돌리지 않으면 둘 다 바깥 트랜잭션이 끝날 때까지 잡혀 있다', async () => {
    const skuId = randomUUID();
    const warehouseId = randomUUID();
    await inOuterTx(async (tx) => {
      await tx.transaction(async (savepoint) => {
        await lockRow(savepoint as unknown as DbTx);
        await acquireStockAvailabilityLock(savepoint as unknown as DbTx, skuId, warehouseId);
      });

      expect(await otherCanLockRow()).toBe(false);
      expect(await otherCanLockStock(skuId, warehouseId)).toBe(false);
    });

    expect(await otherCanLockRow()).toBe(true);
    expect(await otherCanLockStock(skuId, warehouseId)).toBe(true);
  });
});
