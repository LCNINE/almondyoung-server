import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../schema/inventory.schema';
import { labelQueueLines } from './label-queue.schema';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('label_queue_lines (PostgreSQL constraints, rollback-only)', () => {
  jest.setTimeout(120_000);

  let sql: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: wmsSchema });
  });

  afterAll(async () => {
    await sql.end();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      db.transaction(async (tx) => {
        await fn(tx as unknown as DbTx);
        throw new Rollback('intentional rollback');
      }),
    ).rejects.toThrow(Rollback);
  }

  async function skuFixture(tx: DbTx) {
    const suffix = randomUUID();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `label-queue-holder-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'label-queue-sku', code: `LABEL-QUEUE-${suffix}`, holderId: holder.id })
      .returning();
    return sku;
  }

  async function constraintEvidence(tx: DbTx, action: (savepoint: DbTx) => Promise<unknown>) {
    let caught: unknown;
    try {
      await tx.transaction((savepoint) => action(savepoint as unknown as DbTx));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();

    const evidence: string[] = [];
    let current = caught as (Error & { cause?: unknown; constraint_name?: string; code?: string }) | undefined;
    for (let depth = 0; current && depth < 5; depth += 1) {
      evidence.push(current.message, current.constraint_name ?? '', current.code ?? '');
      current = current.cause as typeof current;
    }
    return evidence.join(' ');
  }

  it('같은 sku 와 입고 여부로 두 줄을 넣으면 unique 위반이다', async () => {
    await inRollbackTx(async (tx) => {
      const sku = await skuFixture(tx);
      await tx.insert(labelQueueLines).values({ skuId: sku.id, received: false, copies: 1 });

      const evidence = await constraintEvidence(tx, (savepoint) =>
        savepoint.insert(labelQueueLines).values({ skuId: sku.id, received: false, copies: 2 }),
      );

      expect(evidence).toContain('uq_label_queue_lines_sku_received');
    });
  });

  it('매수 0 은 check 위반이다', async () => {
    await inRollbackTx(async (tx) => {
      const sku = await skuFixture(tx);

      const evidence = await constraintEvidence(tx, (savepoint) =>
        savepoint.insert(labelQueueLines).values({ skuId: sku.id, received: true, copies: 0 }),
      );

      expect(evidence).toContain('ck_label_queue_lines_copies_positive');
    });
  });

  it('같은 sku 의 입고 true 와 false 두 줄은 들어간다', async () => {
    await inRollbackTx(async (tx) => {
      const sku = await skuFixture(tx);

      const rows = await tx
        .insert(labelQueueLines)
        .values([
          { skuId: sku.id, received: true, copies: 3 },
          { skuId: sku.id, received: false, copies: 4 },
        ])
        .returning();

      expect(rows).toHaveLength(2);
    });
  });
});
