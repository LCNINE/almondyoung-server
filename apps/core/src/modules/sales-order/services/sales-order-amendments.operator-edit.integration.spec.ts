import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { ambientDbService, inRollbackTx, makeDb, seedSalesOrder } from '../../fulfillment/services/__support__';
import { SalesOrderAmendmentsService } from './sales-order-amendments.service';
import type { OperatorEditDelta } from '../amendments/operator-edit-delta';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('recordOperatorEdit', () => {
  jest.setTimeout(60_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  const split = (operationId: string, skuId: string): OperatorEditDelta => ({
    type: 'shipment_split_unreserved',
    sourceShipmentId: randomUUID(),
    targetShipmentId: randomUUID(),
    operationId,
    moved: [{ skuId, qty: 2 }],
  });

  it('writes one applied operator row and its opened_amendment link', async () => {
    await inRollbackTx(db, async (tx) => {
      const service = new SalesOrderAmendmentsService(ambientDbService(tx));
      const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId: randomUUID(), quantity: 1 }] });
      const actorId = randomUUID();
      const deltas = [split(randomUUID(), randomUUID())];
      const id = await service.recordOperatorEdit(
        { salesOrderId, deltas, reasonCode: 'cs_partial_first', note: null, actorId },
        tx,
      );
      const rows = await tx
        .select()
        .from(wmsTables.salesOrderAmendments)
        .where(eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id,
        origin: 'operator',
        status: 'applied',
        amendmentKind: 'fulfillment_only',
        reasonCode: 'cs_partial_first',
        createdBy: actorId,
        metadata: {},
      });
      expect(rows[0].deltas).toEqual(deltas);
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(and(eq(wmsTables.businessLinks.sourceId, salesOrderId), eq(wmsTables.businessLinks.targetId, id)));
      expect(links).toHaveLength(1);
      expect(links[0].relationName).toBe('opened_amendment');
      expect(links[0].metadata).toMatchObject({ deltaTypes: ['shipment_split_unreserved'] });
    });
  });

  it('adds one business link per extra link', async () => {
    await inRollbackTx(db, async (tx) => {
      const service = new SalesOrderAmendmentsService(ambientDbService(tx));
      const { salesOrderId } = await seedSalesOrder(tx, { lines: [{ variantId: randomUUID(), quantity: 1 }] });
      const op = randomUUID();
      const id = await service.recordOperatorEdit(
        {
          salesOrderId,
          deltas: [split(op, randomUUID())],
          reasonCode: 'cs_partial_first',
          note: null,
          actorId: randomUUID(),
          links: [{ targetType: 'shipment_operation', targetId: op, relationName: 'applied_by' }],
        },
        tx,
      );
      const links = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(
          and(eq(wmsTables.businessLinks.sourceType, 'sales_order_amendment'), eq(wmsTables.businessLinks.sourceId, id)),
        );
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({ targetType: 'shipment_operation', targetId: op, relationName: 'applied_by' });
    });
  });

  it('keeps the line composition row shape', async () => {
    await inRollbackTx(db, async (tx) => {
      const service = new SalesOrderAmendmentsService(ambientDbService(tx));
      const { salesOrderId, lineIds } = await seedSalesOrder(tx, { lines: [{ variantId: randomUUID(), quantity: 1 }] });
      const id = await service.recordLineCompositionChange(
        {
          salesOrderId,
          salesOrderLineId: lineIds[0],
          before: [],
          after: [{ skuId: randomUUID(), qtyPerUnit: 1 }],
          shipmentIds: [],
          reasonCode: 'cs_fix',
          note: 'n',
          actorId: randomUUID(),
        },
        tx,
      );
      const [row] = await tx
        .select()
        .from(wmsTables.salesOrderAmendments)
        .where(eq(wmsTables.salesOrderAmendments.id, id));
      expect((row.deltas as { type: string }[])[0].type).toBe('line_composition');
      expect(row).toMatchObject({ origin: 'operator', status: 'applied', amendmentKind: 'fulfillment_only', note: 'n' });
      const [link] = await tx
        .select()
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.targetId, id));
      expect(link.metadata).toMatchObject({
        amendmentKind: 'fulfillment_only',
        origin: 'operator',
        status: 'applied',
        deltaTypes: ['line_composition'],
      });
    });
  });
});
