import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { eq, inArray } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentReconciliationService } from './fulfillment-reconciliation.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
class Rollback extends Error {}

/**
 * postgres.js 업스트림 타입 결함 우회.
 *
 * `TransactionSql` 이 `Omit<Sql<TTypes>, …>` 로 정의돼 있는데, Omit 은 인터페이스의
 * **호출 시그니처를 지운다**. 그래서 `begin()` 콜백이 넘겨주는 핸들은 타입상
 * 태그드 템플릿(`tx\`SELECT …\``)으로 쓸 수 없다 — 런타임에는 멀쩡히 동작한다.
 *
 * 이 파일은 레포에서 유일하게 `begin()` 안에서 태그드 템플릿을 쓰는 곳이라
 * 여기서 한 번만 좁힌다. 업스트림이 고쳐지면 이 헬퍼를 지우면 된다.
 */
const taggable = (tx: postgres.TransactionSql): postgres.Sql => tx as unknown as postgres.Sql;

describeIfDb('fulfillment-invariant (PostgreSQL locks and read-only reconciliation)', () => {
  jest.setTimeout(120_000);

  let sqlClient: postgres.Sql;
  let contenderClient: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  const invariant = new FulfillmentInvariantService();

  beforeAll(() => {
    sqlClient = postgres(DATABASE_URL as string, { max: 2 });
    contenderClient = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sqlClient, { schema: wmsSchema });
  });

  afterAll(async () => {
    await sqlClient.end();
    await contenderClient.end();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      db.transaction(async (tx) => {
        await fn(tx as unknown as DbTx);
        throw new Rollback('intentional rollback');
      }),
    ).rejects.toThrow(Rollback);
  }

  async function fixture(tx: DbTx) {
    const suffix = randomUUID();
    const [warehouse] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `invariant-wh-${suffix}` })
      .returning();
    const [holder] = await tx
      .insert(wmsTables.holders)
      .values({ name: `invariant-holder-${suffix}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'invariant-sku', code: `INVARIANT-${suffix}`, holderId: holder.id })
      .returning();
    const [salesOrder] = await tx
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `invariant-order-${suffix}`,
        salesChannel: 'medusa',
        shippingAddress: {},
        orderDate: new Date(),
      })
      .returning();
    const [fulfillmentOrder] = await tx
      .insert(wmsTables.fulfillmentOrders)
      .values({ salesOrderId: salesOrder.id, warehouseId: warehouse.id })
      .returning();
    const [item] = await tx
      .insert(wmsTables.fulfillmentOrderItems)
      .values({ fulfillmentOrderId: fulfillmentOrder.id, skuId: sku.id, qty: 10 })
      .returning();
    const [shipment] = await tx
      .insert(wmsTables.shipments)
      .values({ warehouseId: warehouse.id, status: 'draft', openedForFulfillmentOrderId: fulfillmentOrder.id })
      .returning();
    const [line] = await tx
      .insert(wmsTables.shipmentLines)
      .values({ shipmentId: shipment.id, fulfillmentOrderItemId: item.id, skuId: sku.id, qty: 10 })
      .returning();
    return { warehouse, holder, sku, salesOrder, fulfillmentOrder, item, shipment, line };
  }

  it('accepts a conserved Draft and rejects active-line drift in the same transaction', async () => {
    await inRollbackTx(async (tx) => {
      const f = await fixture(tx);
      await expect(invariant.assertFulfillmentOrders([f.fulfillmentOrder.id], tx)).resolves.toBeUndefined();

      await tx.update(wmsTables.shipmentLines).set({ qty: 9 }).where(eq(wmsTables.shipmentLines.id, f.line.id));
      let invariantError: unknown;
      try {
        await invariant.assertFulfillmentOrders([f.fulfillmentOrder.id], tx);
      } catch (error) {
        invariantError = error;
      }
      expect(invariantError).toBeInstanceOf(ConflictException);
      expect((invariantError as ConflictException).getResponse()).toMatchObject({
        code: 'FULFILLMENT_INVARIANT_VIOLATION',
      });
    });
  });

  it('상자 줄이 없는 출고주문을 검사해도 예약 읽기에서 실패하지 않는다', async () => {
    await inRollbackTx(async (tx) => {
      const f = await fixture(tx);
      // 주문당 출고주문은 하나다(uq_fulfillment_orders_sales_order) — 상자 없는 출고주문은 다른 주문에 둔다
      const [otherOrder] = await tx
        .insert(wmsTables.salesOrders)
        .values({
          channelOrderId: `invariant-unboxed-${randomUUID()}`,
          salesChannel: 'medusa',
          shippingAddress: {},
          orderDate: new Date(),
        })
        .returning();
      const [unboxedFo] = await tx
        .insert(wmsTables.fulfillmentOrders)
        .values({ salesOrderId: otherOrder.id, warehouseId: f.warehouse.id })
        .returning();
      // 상자 줄이 없으니 항목 수량은 취소로 끝나 있어야 보존식이 맞는다
      await tx
        .insert(wmsTables.fulfillmentOrderItems)
        .values({ fulfillmentOrderId: unboxedFo.id, skuId: f.sku.id, qty: 3, canceledQty: 3 });

      await expect(invariant.assertFulfillmentOrders([unboxedFo.id], tx)).resolves.toBeUndefined();
    });
  });

  it('holds an exact FOI FOR UPDATE lock until the mutation transaction ends', async () => {
    const f = await db.transaction((tx) => fixture(tx as unknown as DbTx));
    let releaseOwner!: () => void;
    const ownerReleased = new Promise<void>((resolve) => {
      releaseOwner = resolve;
    });
    let ownerLocked!: () => void;
    let ownerFailed!: (error: unknown) => void;
    const locked = new Promise<void>((resolve, reject) => {
      ownerLocked = resolve;
      ownerFailed = reject;
    });
    const owner = db
      .transaction(async (tx) => {
        await invariant.assertFulfillmentOrders([f.fulfillmentOrder.id], tx as unknown as DbTx);
        ownerLocked();
        await ownerReleased;
      })
      .then(
        () => undefined,
        (error: unknown) => {
          ownerFailed(error);
          return error;
        },
      );

    try {
      await locked;
      let lockError: unknown;
      try {
        await contenderClient.begin(async (tx) => {
      const contender = taggable(tx);
          await contender`SET LOCAL lock_timeout = '100ms'`;
          await contender`UPDATE fulfillment_order_items SET updated_at = now() WHERE id = ${f.item.id}`;
        });
      } catch (error) {
        lockError = error;
      }
      expect(lockError).toMatchObject({ code: '55P03' });
    } finally {
      releaseOwner();
      const ownerError = await owner;
      await db.transaction(async (tx) => {
        await tx.delete(wmsTables.shipments).where(eq(wmsTables.shipments.id, f.shipment.id));
        await tx.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, f.salesOrder.id));
        await tx.delete(wmsTables.skus).where(eq(wmsTables.skus.id, f.sku.id));
        await tx.delete(wmsTables.holders).where(eq(wmsTables.holders.id, f.holder.id));
        await tx.delete(wmsTables.warehouses).where(eq(wmsTables.warehouses.id, f.warehouse.id));
      });
      if (ownerError) {
        throw ownerError;
      }
    }
  });

  it('reconciliation reports the violating ID and never auto-corrects it', async () => {
    await inRollbackTx(async (tx) => {
      const f = await fixture(tx);
      await tx.update(wmsTables.shipmentLines).set({ qty: 9 }).where(eq(wmsTables.shipmentLines.id, f.line.id));
      const dbService = { run: (fn: (trx: DbTx) => Promise<unknown>) => fn(tx) };
      const reconciliation = new FulfillmentReconciliationService(dbService as never, {} as never);

      const report = await reconciliation.reconcile(tx);
      expect(report.resourceIds.ACTIVE_LINE_QUANTITY).toContain(f.item.id);

      const [unchanged] = await tx
        .select({ qty: wmsTables.shipmentLines.qty })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, f.line.id));
      expect(unchanged.qty).toBe(9);
    });
  });

  it('returns retry conflict when line shipment membership changes while locks are acquired', async () => {
    const f = await db.transaction((tx) => fixture(tx as unknown as DbTx));
    const [targetShipment] = await db
      .insert(wmsTables.shipments)
      .values({ warehouseId: f.warehouse.id, status: 'draft' })
      .returning();
    let allowMove!: () => void;
    const moveAllowed = new Promise<void>((resolve) => {
      allowMove = resolve;
    });
    let lineLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      lineLocked = resolve;
    });

    const mover = contenderClient.begin(async (tx) => {
      const contender = taggable(tx);
      await contender`SELECT id FROM shipment_lines WHERE id = ${f.line.id} FOR UPDATE`;
      lineLocked();
      await moveAllowed;
      await contender`UPDATE shipment_lines SET shipment_id = ${targetShipment.id} WHERE id = ${f.line.id}`;
    });

    try {
      await locked;
      const checked = db
        .transaction((tx) => invariant.assertFulfillmentOrders([f.fulfillmentOrder.id], tx as unknown as DbTx))
        .then(() => undefined)
        .catch((error: unknown) => error);

      let checkerWaitedOnLock = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const [row] = await sqlClient<{ waiting: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
             WHERE datname = current_database()
               AND wait_event_type = 'Lock'
               AND query ILIKE '%shipment_lines%'
          ) AS waiting
        `;
        if (row.waiting) {
          checkerWaitedOnLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      allowMove();
      await mover;
      const error = await checked;
      expect(checkerWaitedOnLock).toBe(true);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'FULFILLMENT_INVARIANT_COMPONENT_CHANGED_RETRY',
      });
    } finally {
      allowMove();
      await mover.catch(() => undefined);
      await db.transaction(async (tx) => {
        await tx.delete(wmsTables.shipments).where(inArray(wmsTables.shipments.id, [f.shipment.id, targetShipment.id]));
        await tx.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, f.salesOrder.id));
        await tx.delete(wmsTables.skus).where(eq(wmsTables.skus.id, f.sku.id));
        await tx.delete(wmsTables.holders).where(eq(wmsTables.holders.id, f.holder.id));
        await tx.delete(wmsTables.warehouses).where(eq(wmsTables.warehouses.id, f.warehouse.id));
      });
    }
  });
});
