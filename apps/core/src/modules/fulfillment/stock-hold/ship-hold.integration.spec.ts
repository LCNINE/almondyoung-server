import { createHash, randomUUID } from 'crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { seedDirectSupplier } from '../order-progress/__support__/order-progress.fixtures';
import { makeDb, makeDbService, wireLogistics, Wired } from '../services/__support__';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { addOrder, seedWorld } from '../stock-allocation/__support__/allocation-world';
import { ShipHoldManager } from './ship-hold.manager';

const DATABASE_URL = process.env.STOCK_HOLD_TEST_DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const actor = { id: randomUUID(), roles: ['master'] };

function kstDateAfter(days: number): string {
  const day = new Date(Date.now() + 9 * 60 * 60 * 1000);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

describeIfDb('날짜 발송 보류 명령 (격리 DB)', () => {
  jest.setTimeout(60_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let manager: ShipHoldManager;
  let audit: jest.Mock;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    audit = jest.fn().mockResolvedValue(undefined);
    manager = new ShipHoldManager(
      new FulfillmentCommandService(dbService),
      { logUserActionRequired: audit } as unknown as AuditService,
      wired.workflowGate,
    );
  });

  afterAll(async () => {
    await client.end();
  });

  async function oneBox() {
    return db.transaction(async (tx) => {
      const world = await seedWorld(tx as DbTx, 2);
      const box = await addOrder(tx as DbTx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      return { world, box };
    });
  }

  async function ordersFor(shipmentId: string) {
    return db
      .select({
        id: wmsTables.fulfillmentOrders.id,
        until: wmsTables.fulfillmentOrders.shipHoldUntil,
        reason: wmsTables.fulfillmentOrders.shipHoldReason,
      })
      .from(wmsTables.fulfillmentOrders)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, wmsTables.fulfillmentOrders.id),
      )
      .innerJoin(
        wmsTables.shipmentLines,
        eq(wmsTables.shipmentLines.fulfillmentOrderItemId, wmsTables.fulfillmentOrderItems.id),
      )
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(wmsTables.fulfillmentOrders.id);
  }

  it('DB now()의 문자열을 파싱해 KST 오늘은 거절, 내일 0시는 설정한다', async () => {
    const { box } = await oneBox();
    const [clock] = (await db.execute(sql`SELECT now() AS now`)) as unknown as [{ now: string }];
    expect(typeof clock.now).toBe('string');
    expect(new Date(clock.now).getTime()).not.toBeNaN();

    await expect(
      manager.hold(box.shipmentId, { reason: '격리 테스트', until: kstDateAfter(0) }, `today-${randomUUID()}`, actor),
    ).rejects.toMatchObject({ status: 400 });
    const tomorrow = kstDateAfter(1);
    const result = await manager.hold(
      box.shipmentId,
      { reason: '격리 테스트', until: tomorrow },
      `tomorrow-${randomUUID()}`,
      actor,
    );
    expect(result.changedOrders).toBe(1);
    expect(result.holdUntil).toBe(new Date(`${tomorrow}T00:00:00+09:00`).toISOString());
    const cancelKey = `cancel-${randomUUID()}`;
    const canceled = await manager.cancel(box.shipmentId, { reason: '격리 해제' }, cancelKey, actor);
    expect(canceled.holdUntil).toBeNull();
    expect(await manager.cancel(box.shipmentId, { reason: '격리 해제' }, cancelKey, actor)).toEqual(canceled);
  });

  it('날짜 없이 걸면 무기한(9999-12-31)으로 보류한다', async () => {
    const { box } = await oneBox();
    const result = await manager.hold(box.shipmentId, { reason: '무기한' }, `forever-${randomUUID()}`, actor);
    expect(result.holdUntil).toBe(new Date('9999-12-31T00:00:00+09:00').toISOString());
  });

  it('만료된 표시를 재설정하고, 여러 출고주문은 실패 시 함께 롤백한 뒤 같은 키로 재시도한다', async () => {
    const { first, second } = await db.transaction(async (tx) => {
      const world = await seedWorld(tx as DbTx, 2);
      const first = await addOrder(tx as DbTx, wired, world, { qty: 1, discoveredAt: '2026-01-01T00:00:00Z' });
      const second = await addOrder(tx as DbTx, wired, world, { qty: 1, discoveredAt: '2026-01-02T00:00:00Z' });
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: first.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, second.lineId));
      return { first, second };
    });
    const ids = [first.fulfillmentOrderId, second.fulfillmentOrderId];
    await db
      .update(wmsTables.fulfillmentOrders)
      .set({ shipHoldUntil: new Date('2026-01-01T00:00:00Z'), shipHoldReason: '만료', shipHoldSetAt: new Date() })
      .where(inArray(wmsTables.fulfillmentOrders.id, ids));
    const key = `multi-${randomUUID()}`;
    const tomorrow = kstDateAfter(1);
    audit.mockRejectedValueOnce(new Error('audit failed'));

    await expect(
      manager.hold(first.shipmentId, { reason: '격리 재설정', until: tomorrow }, key, actor),
    ).rejects.toThrow('audit failed');
    expect((await ordersFor(first.shipmentId)).map((row) => row.reason)).toEqual(['만료', '만료']);

    const result = await manager.hold(first.shipmentId, { reason: '격리 재설정', until: tomorrow }, key, actor);
    expect(result.changedOrders).toBe(2);
    const after = await ordersFor(first.shipmentId);
    expect(after.map((row) => row.reason)).toEqual(['격리 재설정', '격리 재설정']);
    expect(new Set(after.map((row) => row.until?.toISOString()))).toEqual(new Set([result.holdUntil]));
    expect(await manager.hold(first.shipmentId, { reason: '격리 재설정', until: tomorrow }, key, actor)).toEqual(
      result,
    );
    expect(
      await db
        .select({ id: wmsTables.fulfillmentCommandRequests.id })
        .from(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key)),
    ).toHaveLength(1);
  });

  it.each(['planned', 'supplier', 'sellmate'] as const)('해제는 %s 상자에서도 보류 표시만 지운다', async (kind) => {
    const { box } = await oneBox();
    await manager.hold(
      box.shipmentId,
      { reason: '격리 테스트', until: kstDateAfter(1) },
      `hold-${randomUUID()}`,
      actor,
    );
    if (kind === 'planned') {
      await db.update(wmsTables.shipments).set({ status: 'planned' }).where(eq(wmsTables.shipments.id, box.shipmentId));
    } else if (kind === 'supplier') {
      const supplierId = await db.transaction((tx) => seedDirectSupplier(tx as DbTx));
      await db
        .update(wmsTables.shipments)
        .set({ supplierId, warehouseId: null })
        .where(eq(wmsTables.shipments.id, box.shipmentId));
    } else {
      const [run] = await db
        .insert(wmsTables.sellmateReconcileRuns)
        .values({
          kind: 'test',
          status: 'closed',
          inputSha256: createHash('sha256').update(randomUUID()).digest('hex'),
          inputSnapshotAt: new Date(),
        })
        .returning({ id: wmsTables.sellmateReconcileRuns.id });
      await db.insert(wmsTables.sellmateHandedOverOrders).values({
        salesOrderId: box.salesOrderId,
        displayId: 1,
        medusaOrderId: 'local-test',
        runId: run.id,
      });
    }

    const result = await manager.cancel(box.shipmentId, { reason: '격리 해제' }, `cancel-${randomUUID()}`, actor);
    expect(result).toEqual({ shipmentId: box.shipmentId, changedOrders: 1, holdUntil: null });
    expect((await ordersFor(box.shipmentId))[0]).toMatchObject({ until: null, reason: null });
  });
});
