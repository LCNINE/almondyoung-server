import { createHash, randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { seedDirectSupplier } from '../order-progress/__support__/order-progress.fixtures';
import { makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { addOrder, putInBatch, seedWorld } from '../stock-allocation/__support__/allocation-world';
import { lockStockHoldScope } from './stock-hold-scope';

const DATABASE_URL = process.env.STOCK_HOLD_TEST_DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

/** 별도 폐기형 DB 전용. 경쟁 연결이 시드 행을 볼 수 있도록 준비 트랜잭션은 커밋한다. */
describeIfDb('배정 제외 범위 잠금 (격리 DB)', () => {
  jest.setTimeout(60_000);
  let client: postgres.Sql;
  let contender: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    contender = postgres(DATABASE_URL as string, { max: 1 });
    wired = wireLogistics(makeDbService(db), 'v2');
  });

  afterAll(async () => {
    await Promise.all([client.end(), contender.end()]);
  });

  async function shipment() {
    return db.transaction(async (tx) => {
      const world = await seedWorld(tx as DbTx, 2);
      const box = await addOrder(tx as DbTx, wired, world, {
        qty: 1,
        discoveredAt: '2026-01-01T00:00:00Z',
      });
      return { world, box };
    });
  }

  async function blockedByLock(query: (tx: postgres.Sql) => Promise<unknown>): Promise<void> {
    await expect(
      contender.begin(async (tx) => {
        const tagged = tx as unknown as postgres.Sql;
        await tagged`SET LOCAL lock_timeout = '300ms'`;
        return query(tagged);
      }),
    ).rejects.toMatchObject({ code: '55P03' });
  }

  it('진행 상태와 직배송 전환이 상자 행 잠금 뒤에서 기다린다', async () => {
    const { box } = await shipment();
    const supplierId = await db.transaction((tx) => seedDirectSupplier(tx as DbTx));

    await db.transaction(async (tx) => {
      const scope = await lockStockHoldScope(tx as DbTx, box.shipmentId);
      expect(scope.blocked).toBeNull();
      expect(scope.boxIds).toContain(box.shipmentId);

      await blockedByLock(async (other) => {
        await other`UPDATE shipments SET status = 'planned' WHERE id = ${box.shipmentId}`;
      });
      await blockedByLock(async (other) => {
        await other`UPDATE shipments
          SET warehouse_id = NULL, supplier_id = ${supplierId}
          WHERE id = ${box.shipmentId}`;
      });
    });
  });

  it('배치 등록과 작업 항목 전환이 커밋 전 범위 잠금을 넘지 못한다', async () => {
    const { world, box } = await shipment();
    const { batchId, nextBatchId } = await db.transaction(async (tx) => {
      await putInBatch(tx as DbTx, world, box.shipmentId);
      const [work] = await tx
        .select({ batchId: wmsTables.outboundBatchWorkItems.batchId })
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, box.shipmentId));
      const [nextBatch] = await tx
        .insert(wmsTables.outboundBatches)
        .values({
          batchNumber: `stock-hold-${box.shipmentId}`,
          warehouseId: world.warehouseId,
          pickingMethod: 'individual',
        })
        .returning({ id: wmsTables.outboundBatches.id });
      return { batchId: work.batchId, nextBatchId: nextBatch.id };
    });

    await expect(db.transaction((tx) => lockStockHoldScope(tx as DbTx, box.shipmentId))).rejects.toMatchObject({
      response: expect.objectContaining({ reason: 'IN_PROGRESS' }),
    });

    // 제외된 기존 작업 항목도 잠근다. 재시도/재등록 중 상태가 바뀌어도 틈이 없다.
    await db.transaction(async (tx) => {
      await tx
        .update(wmsTables.outboundBatchWorkItems)
        .set({ status: 'excluded', exclusionReason: '테스트' })
        .where(eq(wmsTables.outboundBatchWorkItems.batchId, batchId));
    });
    await db.transaction(async (tx) => {
      const scope = await lockStockHoldScope(tx as DbTx, box.shipmentId);
      expect(scope.blocked).toBeNull();

      await blockedByLock(async (other) => {
        await other`UPDATE outbound_batch_work_items SET status = 'queued' WHERE batch_id = ${batchId}`;
      });
      await blockedByLock(async (other) => {
        await other`INSERT INTO outbound_batch_work_items (batch_id, shipment_id)
          VALUES (${nextBatchId}, ${box.shipmentId})`;
      });
    });
  });

  it('셀메이트 인계 집합의 동시 삽입은 판매주문 FK 잠금 뒤에서 기다린다', async () => {
    const { box } = await shipment();
    const [run] = await db
      .insert(wmsTables.sellmateReconcileRuns)
      .values({
        kind: 'test',
        status: 'closed',
        inputSha256: createHash('sha256').update(randomUUID()).digest('hex'),
        inputSnapshotAt: new Date(),
      })
      .returning({ id: wmsTables.sellmateReconcileRuns.id });

    await db.transaction(async (tx) => {
      const scope = await lockStockHoldScope(tx as DbTx, box.shipmentId);
      expect(scope.blocked).toBeNull();
      await blockedByLock(async (other) => {
        await other`INSERT INTO sellmate_handed_over_orders
          (sales_order_id, display_id, medusa_order_id, run_id)
          VALUES (${box.salesOrderId}, 1, 'local-test', ${run.id})`;
      });
    });

    await contender`INSERT INTO sellmate_handed_over_orders
      (sales_order_id, display_id, medusa_order_id, run_id)
      VALUES (${box.salesOrderId}, 1, 'local-test', ${run.id})`;
    await expect(db.transaction((tx) => lockStockHoldScope(tx as DbTx, box.shipmentId))).rejects.toMatchObject({
      response: expect.objectContaining({ reason: 'SELLMATE_BOX' }),
    });
  });
});
