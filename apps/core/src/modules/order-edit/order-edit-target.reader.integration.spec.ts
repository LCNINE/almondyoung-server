import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../inventory/schema/inventory.schema';
import { canonicalFulfillmentRequestHash } from '../fulfillment/services/fulfillment-command.service';
import { inRollbackTx, makeDb, makeDbService, wireLogistics } from '../fulfillment/services/__support__';
import { addOrder, putInBatch, seedWorld } from '../fulfillment/stock-allocation/__support__/allocation-world';
import { OrderEditTargetReader } from './order-edit-target.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('OrderEditTargetReader', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const reader = new OrderEditTargetReader();
  const wired = () => wireLogistics(makeDbService(db), 'v2');
  const AT = '2026-01-01T00:00:00Z';

  /** `shipment-planning.integration.spec.ts` 의 `seedWaybill` 과 같은 insert */
  async function seedWaybill(tx: DbTx, shipmentId: string) {
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, shipmentId));
    await tx.insert(wmsTables.waybills).values({
      shipmentId,
      source: 'manual',
      carrier: 'HANJIN',
      status: 'registered',
      trackingNo: `reader-tracking-${shipmentId}`,
      manifestVersion: shipment.manifestVersion,
      recipientHash: canonicalFulfillmentRequestHash(shipment.recipientSnapshot),
    });
  }

  it('passes a plain draft box', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired(), world, { qty: 1, discoveredAt: AT });
      expect(await reader.boxWorkRefusal(tx, box.shipmentId)).toBeNull();
    });
  });

  it('refuses a box with an active waybill', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired(), world, { qty: 1, discoveredAt: AT });
      await seedWaybill(tx, box.shipmentId);
      const refusal = await reader.boxWorkRefusal(tx, box.shipmentId);
      expect(refusal).toMatchObject({ code: 'ORDER_EDIT_BOX_IN_WORK' });
      expect(refusal?.message).toContain('송장');
    });
  });

  it('refuses a box in an active batch work item', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired(), world, { qty: 1, discoveredAt: AT });
      await putInBatch(tx, world, box.shipmentId);
      const refusal = await reader.boxWorkRefusal(tx, box.shipmentId);
      expect(refusal).toMatchObject({ code: 'ORDER_EDIT_BOX_IN_WORK' });
      expect(refusal?.message).toContain('배치');
    });
  });

  it('refuses a box with picked quantity', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 1);
      const box = await addOrder(tx, wired(), world, { qty: 1, discoveredAt: AT });
      await tx
        .update(wmsTables.shipmentLines)
        .set({ inspectedQty: 1 })
        .where(eq(wmsTables.shipmentLines.id, box.lineId));
      const refusal = await reader.boxWorkRefusal(tx, box.shipmentId);
      expect(refusal).toMatchObject({ code: 'ORDER_EDIT_BOX_IN_WORK' });
      expect(refusal?.message).toContain('집품');
    });
  });

  it('lists the orders of a box', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 2);
      const first = await addOrder(tx, wired(), world, { qty: 1, discoveredAt: AT });
      const second = await addOrder(tx, wired(), world, { qty: 1, discoveredAt: AT });
      await tx
        .update(wmsTables.shipmentLines)
        .set({ shipmentId: first.shipmentId })
        .where(eq(wmsTables.shipmentLines.id, second.lineId));

      const orders = await reader.ordersOfShipments(tx, [first.shipmentId]);
      expect(orders).toEqual([first.salesOrderId, second.salesOrderId].sort());
      expect(await reader.ordersOfShipments(tx, [])).toEqual([]);

      const lines = await reader.linesOfShipment(tx, first.shipmentId);
      expect(lines.map((line) => line.id).sort()).toEqual([first.lineId, second.lineId].sort());
      expect(lines.map((line) => line.salesOrderId).sort()).toEqual([first.salesOrderId, second.salesOrderId].sort());
      expect(lines[0]).toMatchObject({ skuId: world.skuId, qty: 1 });
    });
  });

  it('lists only live boxes of an order', async () => {
    await inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx, 2);
      const box = await addOrder(tx, wired(), world, { qty: 2, discoveredAt: AT });
      expect(await reader.liveShipmentsOfOrder(tx, box.salesOrderId)).toEqual([
        { id: box.shipmentId, status: 'draft', supplierHandoffId: null },
      ]);
      await tx
        .update(wmsTables.shipments)
        .set({ status: 'superseded', supersededAt: new Date() })
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      expect(await reader.liveShipmentsOfOrder(tx, box.salesOrderId)).toEqual([]);
    });
  });
});
