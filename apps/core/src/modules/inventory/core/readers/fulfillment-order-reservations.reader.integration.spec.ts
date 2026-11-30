import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { eq } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { addOrder, addSku, seedWorld } from '../../../fulfillment/stock-allocation/__support__/allocation-world';
import { seedWarehouseWithZone, wireLogistics } from '../../../fulfillment/services/__support__';
import { readWarehouseAvailability } from '../../shared/availability/warehouse-availability';
import { FulfillmentOrderReservationsQueryDto } from '../dto/reservation/fulfillment-order-reservations-query.dto';
import { FulfillmentOrderReservationsReader } from './fulfillment-order-reservations.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const OTHER_DATABASE_URL = process.env.OTHER_DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

if (process.env.REQUIRE_FO_RESERVATIONS_DB === '1' && (!DATABASE_URL || !OTHER_DATABASE_URL)) {
  throw new Error('REQUIRE_FO_RESERVATIONS_DB=1 requires DATABASE_URL and OTHER_DATABASE_URL');
}

class Rollback extends Error {}

describeIfDb('FO reservations read (DB integration)', () => {
  jest.setTimeout(60_000);
  let dbService: DbService<typeof wmsSchema>;
  let otherDbService: DbService<typeof wmsSchema> | undefined;
  let reader: FulfillmentOrderReservationsReader;

  beforeAll(() => {
    if (!DATABASE_URL) return;

    dbService = new DbService({ connectionString: DATABASE_URL }, wmsSchema);
    reader = new FulfillmentOrderReservationsReader(dbService);

    if (OTHER_DATABASE_URL) otherDbService = new DbService({ connectionString: OTHER_DATABASE_URL }, wmsSchema);
  });

  afterAll(async () => {
    await dbService?.onApplicationShutdown();
    await otherDbService?.onApplicationShutdown();
  });

  function query(limit = 20, offset = 0): FulfillmentOrderReservationsQueryDto {
    return Object.assign(new FulfillmentOrderReservationsQueryDto(), { limit, offset });
  }

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      dbService.run(async (tx) => {
        await fn(tx);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  it('합포장 타 FO를 빼고 여러 상자와 FO-target을 한 번씩 세며 이상 confirmed도 남긴다', async () => {
    await inRollbackTx(async (tx) => {
      const world = await seedWorld(tx, 20);
      const mismatchedSkuId = await addSku(tx, world, 0);
      const { warehouseId: mismatchedWarehouseId } = await seedWarehouseWithZone(tx);
      const wired = wireLogistics(dbService, 'v2');
      const first = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-01T00:00:00Z' });
      const second = await addOrder(tx, wired, world, { qty: 2, discoveredAt: '2026-01-02T00:00:00Z' });
      const [firstLine] = await tx
        .select({ itemId: wmsTables.shipmentLines.fulfillmentOrderItemId })
        .from(wmsTables.shipmentLines)
        .where(eq(wmsTables.shipmentLines.id, first.lineId));

      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: first.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, second.lineId));
      await tx.delete(wmsTables.stockReservations).where(eq(wmsTables.stockReservations.shipmentLineId, first.lineId));
      await tx.delete(wmsTables.stockReservations).where(eq(wmsTables.stockReservations.shipmentLineId, second.lineId));

      const [otherBox] = await tx
        .insert(wmsTables.shipments)
        .values({ warehouseId: world.warehouseId, status: 'draft' })
        .returning({ id: wmsTables.shipments.id });
      const [otherLine] = await tx
        .insert(wmsTables.shipmentLines)
        .values({ shipmentId: otherBox.id, fulfillmentOrderItemId: firstLine.itemId, skuId: world.skuId, qty: 1 })
        .returning({ id: wmsTables.shipmentLines.id });
      const [v2, legacy, anomaly, otherFo] = await tx
        .insert(wmsTables.stockReservations)
        .values([
          {
            targetType: 'SHIPMENT_LINE',
            targetId: first.lineId,
            shipmentLineId: first.lineId,
            skuId: world.skuId,
            warehouseId: world.warehouseId,
            quantity: 2,
            status: 'confirmed',
          },
          {
            targetType: 'FULFILLMENT_ORDER',
            targetId: first.fulfillmentOrderId,
            shipmentLineId: first.lineId,
            skuId: world.skuId,
            warehouseId: world.warehouseId,
            quantity: 1,
            status: 'confirmed',
          },
          {
            targetType: 'SHIPMENT_LINE',
            targetId: randomUUID(),
            shipmentLineId: otherLine.id,
            skuId: mismatchedSkuId,
            warehouseId: mismatchedWarehouseId,
            quantity: 1,
            status: 'confirmed',
            invalidatedAt: new Date(),
            stateReason: 'review',
          },
          {
            targetType: 'SHIPMENT_LINE',
            targetId: second.lineId,
            shipmentLineId: second.lineId,
            skuId: world.skuId,
            warehouseId: world.warehouseId,
            quantity: 2,
            status: 'confirmed',
          },
        ])
        .returning({ id: wmsTables.stockReservations.id });
      await tx.insert(wmsTables.stockReservations).values({
        targetType: 'SHIPMENT_LINE',
        targetId: first.lineId,
        shipmentLineId: first.lineId,
        skuId: world.skuId,
        warehouseId: world.warehouseId,
        quantity: 1,
        status: 'released',
      });
      await tx.insert(wmsTables.stockReservations).values([
        {
          targetType: 'SHIPMENT_LINE',
          targetId: first.lineId,
          shipmentLineId: first.lineId,
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          quantity: 1,
          status: 'pending',
        },
        {
          targetType: 'SHIPMENT_LINE',
          targetId: first.lineId,
          shipmentLineId: first.lineId,
          skuId: world.skuId,
          warehouseId: world.warehouseId,
          quantity: 1,
          status: 'active',
        },
      ]);

      const initial = await reader.list(first.fulfillmentOrderId, query(), tx);
      expect(initial.total).toBe(3);
      expect(initial.items.map((item) => item.reservationId)).toEqual(
        expect.arrayContaining([v2.id, legacy.id, anomaly.id]),
      );
      expect(initial.items.map((item) => item.reservationId)).not.toContain(otherFo.id);
      expect(new Set(initial.items.map((item) => item.boxId))).toEqual(new Set([first.shipmentId, otherBox.id]));
      expect(initial.items.reduce((sum, item) => sum + item.quantity, 0)).toBe(4);
      expect(initial.items.find((item) => item.reservationId === anomaly.id)?.attentionReasons).toEqual(
        expect.arrayContaining(['invalidated_confirmed', 'target_mismatch', 'sku_mismatch', 'warehouse_mismatch']),
      );
      expect((await readWarehouseAvailability(tx, world.skuId, world.warehouseId)).reserved).toBe(5);
      expect((await readWarehouseAvailability(tx, mismatchedSkuId, mismatchedWarehouseId)).reserved).toBe(1);

      const firstPage = await reader.list(first.fulfillmentOrderId, query(1, 0), tx);
      const secondPage = await reader.list(first.fulfillmentOrderId, query(1, 1), tx);
      const thirdPage = await reader.list(first.fulfillmentOrderId, query(1, 2), tx);
      const emptyPage = await reader.list(first.fulfillmentOrderId, query(1, 3), tx);
      expect([firstPage, secondPage, thirdPage].map((page) => page.total)).toEqual([3, 3, 3]);
      expect(
        new Set([firstPage, secondPage, thirdPage].flatMap((page) => page.items.map((item) => item.reservationId))),
      ).toEqual(new Set([v2.id, legacy.id, anomaly.id]));
      expect([firstPage, secondPage, thirdPage].flatMap((page) => page.items)).toEqual(initial.items);
      expect(emptyPage).toMatchObject({ total: 3, items: [] });

      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ status: 'completed' })
        .where(eq(wmsTables.fulfillmentOrders.id, first.fulfillmentOrderId));
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'superseded', supersededAt: new Date() })
        .where(eq(wmsTables.shipments.id, first.shipmentId));
      const terminal = await reader.list(first.fulfillmentOrderId, query(), tx);
      expect(terminal.total).toBe(3);
      expect(terminal.items.every((item) => item.countsTowardAvailability)).toBe(true);
      expect(terminal.items.find((item) => item.reservationId === v2.id)?.attentionReasons).toEqual(
        expect.arrayContaining(['fulfillment_order_terminal', 'box_terminal']),
      );
      expect(JSON.stringify(terminal)).not.toMatch(/recipient|customer|address|reason|timeoutAt|totalAmount/);
    });
  });

  it('없는 FO는 404, 존재하지만 예약 없는 FO는 빈 페이지를 반환한다', async () => {
    await inRollbackTx(async (tx) => {
      await expect(reader.list(randomUUID(), query(), tx)).rejects.toMatchObject({ status: 404 });

      const [fo] = await tx.insert(wmsTables.fulfillmentOrders).values({ status: 'created' }).returning();
      await expect(reader.list(fo.id, query(), tx)).resolves.toMatchObject({
        fulfillmentOrderId: fo.id,
        total: 0,
        items: [],
      });
    });
  });

  const itWithSecondDb = OTHER_DATABASE_URL ? it : it.skip;

  itWithSecondDb('다른 테넌트 DB의 FO ID는 404다', async () => {
    if (!otherDbService) throw new Error('OTHER_DATABASE_URL is required');

    const [fo] = await otherDbService.db.insert(wmsTables.fulfillmentOrders).values({ status: 'created' }).returning();
    try {
      await expect(reader.list(fo.id, query())).rejects.toMatchObject({ status: 404 });
      await expect(new FulfillmentOrderReservationsReader(otherDbService).list(fo.id, query())).resolves.toMatchObject({
        fulfillmentOrderId: fo.id,
        total: 0,
      });
    } finally {
      await otherDbService.db.delete(wmsTables.fulfillmentOrders).where(eq(wmsTables.fulfillmentOrders.id, fo.id));
    }
  });
});
