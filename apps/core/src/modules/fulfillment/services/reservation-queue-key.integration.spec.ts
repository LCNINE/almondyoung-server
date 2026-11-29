import { createCheckpointsForTesting } from '@app/authorization';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { and, eq, sql } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import {
  inRollbackTx,
  makeDb,
  makeDbService,
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  seedWarehouseWithZone,
  wireLogistics,
  Wired,
} from './__support__';
import { assembleBoxWithdrawal } from './__support__/box-withdrawal-wiring';
import { FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { reservationQueueKeySql } from './reservation-queue-key';
import { ShipmentPlanningService } from './shipment-planning.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const COMPLETE_RECIPIENT = {
  recipientName: 'Integration Tester',
  phone: '010-0000-0000',
  postalCode: '01234',
  roadAddress: 'Seoul test road 1',
  detailAddress: '101',
};

describeIfDb('재고 대기 순번 (reservation queue key, DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;
  let planning: ShipmentPlanningService;
  const actor = { id: randomUUID(), roles: ['master'] };

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wired = wireLogistics(dbService, 'v2');
    planning = new ShipmentPlanningService(
      dbService,
      new FulfillmentCommandService(dbService),
      wired.shipmentReservations,
      new FulfillmentInvariantService(),
      new AuditService(dbService),
      new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' })),
      assembleBoxWithdrawal(dbService),
      createCheckpointsForTesting(),
      wired.allocationSettler,
    );
  });

  afterAll(async () => {
    await client.end();
  });

  /** 한 SKU·창고에 재고 `onHand` 와 주문 하나(수량 `quantity`)를 심는다. 예약은 생성 시점에 재고만큼 잡힌다. */
  async function seedWorld(tx: DbTx, quantity: number, onHand: number) {
    const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
    const { holderId } = await seedHolder(tx);
    const { skuId } = await seedSku(tx, holderId);
    const world = { warehouseId, locationId, skuId };
    if (onHand > 0) await addStock(tx, world, onHand);
    const order = await addOrder(tx, world, quantity);
    return { ...world, ...order };
  }

  /** 같은 SKU·창고에 주문 하나를 더한다 — 재고 경쟁 상대. */
  async function addOrder(tx: DbTx, where: { warehouseId: string; skuId: string }, quantity: number) {
    const variantId = randomUUID();
    const { salesOrderId, lineIds } = await seedSalesOrder(tx, { lines: [{ variantId, quantity }] });
    await tx
      .update(wmsTables.salesOrders)
      .set({ shippingAddress: COMPLETE_RECIPIENT })
      .where(eq(wmsTables.salesOrders.id, salesOrderId));
    await tx
      .update(wmsTables.salesOrderLines)
      .set({ channelOrderItemId: `item-${randomUUID()}`, channelProductId: `product-${randomUUID()}` })
      .where(eq(wmsTables.salesOrderLines.id, lineIds[0]));
    await seedMatching(tx, { variantId, skuId: where.skuId });
    await wired.fulfillments.create({ salesOrderId, warehouseId: where.warehouseId }, tx);
    const [item] = await tx
      .select({ id: wmsTables.fulfillmentOrderItems.id })
      .from(wmsTables.fulfillmentOrderItems)
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
    const [line] = await tx
      .select()
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.fulfillmentOrderItemId, item.id));
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, line.shipmentId));
    return { line, shipment };
  }

  /**
   * 라인의 대기 순번(created_at)과 그 주문의 발견 시각(`sales_orders.created_at`)을 함께 `at` 으로 맞춘다.
   * 상자를 열 때도 배정을 맞추는데, 한 트랜잭션 안에서는 발견 시각이 모두 같아 그 순서가 난수로 갈린다.
   */
  async function setCreatedAt(tx: DbTx, lineId: string, at: Date) {
    const [line] = await tx
      .update(wmsTables.shipmentLines)
      .set({ createdAt: at })
      .where(eq(wmsTables.shipmentLines.id, lineId))
      .returning({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId });
    const [item] = await tx
      .select({ salesOrderId: wmsTables.fulfillmentOrderItems.salesOrderId })
      .from(wmsTables.fulfillmentOrderItems)
      .where(eq(wmsTables.fulfillmentOrderItems.id, line.itemId));
    if (item.salesOrderId) {
      await tx
        .update(wmsTables.salesOrders)
        .set({ createdAt: at })
        .where(eq(wmsTables.salesOrders.id, item.salesOrderId));
    }
  }

  /** 재고를 `qty` 만큼 더한다 — (sku, 창고, 위치, 상태) 한 행이라 있으면 올리고 없으면 만든다. */
  async function addStock(tx: DbTx, world: { skuId: string; warehouseId: string; locationId: string }, qty: number) {
    const key = and(
      eq(wmsTables.stockLedgers.skuId, world.skuId),
      eq(wmsTables.stockLedgers.warehouseId, world.warehouseId),
      eq(wmsTables.stockLedgers.locationId, world.locationId),
      eq(wmsTables.stockLedgers.stockState, 'ON_HAND'),
    );
    const [existing] = await tx.select().from(wmsTables.stockLedgers).where(key);
    if (existing) {
      await tx
        .update(wmsTables.stockLedgers)
        .set({ qty: existing.qty + qty })
        .where(key);
      return;
    }
    await tx.insert(wmsTables.stockLedgers).values({
      skuId: world.skuId,
      warehouseId: world.warehouseId,
      locationId: world.locationId,
      stockState: 'ON_HAND',
      qty,
    });
  }

  /** 줄들을 대기 순번 순으로 */
  async function queueOrder(tx: DbTx, lineIds: string[]): Promise<string[]> {
    const rows = await tx.execute(sql`
      SELECT sl.id FROM shipment_lines sl
       WHERE sl.id IN (${sql.join(
         lineIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
       ORDER BY ${reservationQueueKeySql(sql`sl`)}, sl.id
    `);
    // execute() 원시 결과 타이핑 — reservation-queue-key.ts 와 같은 문서화된 캐스트.
    return (rows as unknown as Array<{ id: string }>).map((row) => row.id);
  }

  // 분할이 원래 줄의 순번을 새 줄에 물려주던 두 케이스는 지웠다 — 분할은 이제 순번(demand_requested_at)을 쓰지 않고
  // 채우는 순서(fill_order)만 정하며, 순서는 배정 함수가 정한다(shipment-planning.integration.spec «분할 뒤 배정 맞추기»).

  it('라인 통째 이동은 칼럼을 쓰지 않는다 — 라인 id 가 그대로라 순번도 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 4, 0);
      // 원본 상자에 남는 라인이 있어야 통째 이동이 허용된다.
      const other = await addOrder(tx, world, 2);
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: world.shipment.id })
        .where(eq(wmsTables.shipmentLines.id, other.line.id));
      const split = await planning.split(
        world.shipment.id,
        {
          expectedManifestVersion: world.shipment.manifestVersion,
          reason: '통째 이동',
          moves: [{ shipmentLineId: world.line.id, expectedLineVersion: world.line.lineVersion, qty: 4 }],
        },
        `split-${randomUUID()}`,
        actor,
        tx,
      );

      const [movedLine] = await tx
        .select()
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, world.line.id));
      expect(movedLine.shipmentId).toBe(split.target.shipmentId);
      expect(movedLine.demandRequestedAt).toBeNull();
    });
  });

  it('demand_requested_at 이 NULL 인 옛 라인은 created_at 순 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1, 0);
      const second = await addOrder(tx, world, 1);
      // 일부러 생성 순서와 반대로 심는다 — 정렬이 id 나 삽입 순이 아니라 created_at 이라는 증거.
      await setCreatedAt(tx, world.line.id, new Date('2026-10-05T00:00:00Z'));
      await setCreatedAt(tx, second.line.id, new Date('2026-10-01T00:00:00Z'));

      expect(await queueOrder(tx, [world.line.id, second.line.id])).toEqual([second.line.id, world.line.id]);
    });
  });
});
