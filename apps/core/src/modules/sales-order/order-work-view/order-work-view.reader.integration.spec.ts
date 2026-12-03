import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { salesOrderContacts } from '../../customer-service/schema/customer-service.schema';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  inRollbackTx,
  makeDb,
  seedHolder,
  seedSku,
  seedWarehouseWithZone,
} from '../../fulfillment/services/__support__';
import { ambientDbService } from '../../fulfillment/services/__support__/simple-outbound-wiring';
import { OrderWorkViewReader } from './order-work-view.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

async function seedOrder(tx: DbTx): Promise<string> {
  const [order] = await tx
    .insert(wmsTables.salesOrders)
    .values({
      channelOrderId: `WV-${randomUUID()}`,
      salesChannel: 'medusa',
      status: 'confirmed',
      shippingAddress: {},
      orderDate: new Date(),
    })
    .returning();

  return order.id;
}

async function seedLine(tx: DbTx, salesOrderId: string, at: number) {
  const [line] = await tx
    .insert(wmsTables.salesOrderLines)
    .values({
      salesOrderId,
      variantId: randomUUID(),
      productName: 'WV product',
      quantity: 2,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, at)),
    })
    .returning();

  return line;
}

async function seedFulfillment(tx: DbTx, salesOrderId: string, warehouseId: string | null): Promise<string> {
  const [fo] = await tx.insert(wmsTables.fulfillmentOrders).values({ salesOrderId, warehouseId }).returning();

  return fo.id;
}

async function seedItem(
  tx: DbTx,
  args: { foId: string; salesOrderId: string; lineId: string; skuId: string; tier?: 'priority' | 'hold' },
): Promise<string> {
  const [item] = await tx
    .insert(wmsTables.fulfillmentOrderItems)
    .values({
      fulfillmentOrderId: args.foId,
      salesOrderId: args.salesOrderId,
      salesOrderLineId: args.lineId,
      skuId: args.skuId,
      qty: 4,
      allocationTier: args.tier ?? 'normal',
    })
    .returning();

  return item.id;
}

async function seedBox(tx: DbTx, warehouseId: string, status: 'draft' | 'planned' | 'shipped' | 'canceled') {
  const [box] = await tx.insert(wmsTables.shipments).values({ warehouseId, status }).returning();

  return box.id;
}

async function seedBoxLine(tx: DbTx, shipmentId: string, fulfillmentOrderItemId: string, skuId: string, qty: number) {
  const [line] = await tx
    .insert(wmsTables.shipmentLines)
    .values({ shipmentId, fulfillmentOrderItemId, skuId, qty })
    .returning();

  return line.id;
}

describeIfDb('OrderWorkViewReader (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL ?? '');

  afterAll(async () => {
    await client.end();
  });

  it('나눠진 상자·합포장·굳힌 구성·미매칭·발송 시도를 주문별로 모은다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const matchedSku = await seedSku(tx, holderId);
      const frozenSku = await seedSku(tx, holderId);

      await tx.insert(wmsTables.stockLedgers).values([
        { skuId: matchedSku.skuId, warehouseId, locationId, stockState: 'ON_HAND', qty: 7 },
        { skuId: matchedSku.skuId, warehouseId, locationId, stockState: 'DEFECTIVE', qty: 5 },
      ]);

      const orderId = await seedOrder(tx);
      const frozenLine = await seedLine(tx, orderId, 1);
      const unmatchedLine = await seedLine(tx, orderId, 2);
      const matchedLine = await seedLine(tx, orderId, 3);

      for (const line of [frozenLine, matchedLine]) {
        const [matching] = await tx
          .insert(wmsTables.productMatchings)
          .values({ variantId: line.variantId, status: 'matched', strategy: 'variant', isResolved: true })
          .returning();

        await tx
          .insert(wmsTables.productVariantSkuLinks)
          .values({ productMatchingId: matching.id, skuId: matchedSku.skuId, quantity: 3 });
      }

      await tx
        .insert(wmsTables.salesOrderLineCompositions)
        .values({ salesOrderLineId: frozenLine.id, skuId: frozenSku.skuId, qtyPerUnit: 2 });
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ compositionSource: 'operator' })
        .where(eq(wmsTables.salesOrderLines.id, frozenLine.id));

      const [cancellation] = await tx
        .insert(wmsTables.salesOrderCancellations)
        .values({ salesOrderId: orderId, cancellationScope: 'partial' })
        .returning();

      await tx.insert(wmsTables.salesOrderCancellationLines).values({
        cancellationId: cancellation.id,
        salesOrderId: orderId,
        salesOrderLineId: unmatchedLine.id,
        quantity: 2,
        shipmentPhase: 'before_shipment',
      });

      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const item = { foId, salesOrderId: orderId, lineId: frozenLine.id };
      const itemId = await seedItem(tx, { ...item, skuId: frozenSku.skuId, tier: 'priority' });
      const heldItemId = await seedItem(tx, { ...item, skuId: matchedSku.skuId, tier: 'hold' });

      const otherOrderId = await seedOrder(tx);
      const otherLine = await seedLine(tx, otherOrderId, 1);
      const otherFoId = await seedFulfillment(tx, otherOrderId, warehouseId);
      const otherItemId = await seedItem(tx, {
        foId: otherFoId,
        salesOrderId: otherOrderId,
        lineId: otherLine.id,
        skuId: frozenSku.skuId,
      });

      const sharedBox = await seedBox(tx, warehouseId, 'planned');
      const ownBox = await seedBox(tx, warehouseId, 'draft');
      const canceledBox = await seedBox(tx, warehouseId, 'canceled');

      await seedBoxLine(tx, sharedBox, itemId, frozenSku.skuId, 1);
      await seedBoxLine(tx, sharedBox, otherItemId, frozenSku.skuId, 4);
      await seedBoxLine(tx, ownBox, itemId, frozenSku.skuId, 3);
      await seedBoxLine(tx, ownBox, heldItemId, matchedSku.skuId, 2);
      await seedBoxLine(tx, canceledBox, itemId, frozenSku.skuId, 1);
      await tx.insert(wmsTables.waybills).values([
        {
          shipmentId: ownBox,
          source: 'manual',
          carrier: 'HANJIN',
          status: 'registered',
          trackingNo: `WV-${randomUUID()}`,
          manifestVersion: 1,
          recipientHash: 'x'.repeat(64),
        },
        {
          shipmentId: sharedBox,
          source: 'manual',
          carrier: 'HANJIN',
          status: 'voided',
          trackingNo: `WV-${randomUUID()}`,
          manifestVersion: 1,
          recipientHash: 'x'.repeat(64),
        },
      ]);

      const [order] = await reader.forOrders([orderId, orderId, randomUUID()], tx);

      expect(order).toMatchObject({ salesOrderId: orderId, fulfillmentOrderId: foId, warehouseId });
      expect(order.warehouseName).toEqual(expect.any(String));
      expect(order.lines.map((line) => line.salesOrderLineId)).toEqual([
        frozenLine.id,
        unmatchedLine.id,
        matchedLine.id,
      ]);

      const [frozen, unmatched, matched] = order.lines;

      expect(order.lines.map((line) => line.canceledQty)).toEqual([0, 2, 0]);

      expect(frozen).toMatchObject({
        compositionSource: 'operator',
        composition: [{ skuId: frozenSku.skuId, skuCode: frozenSku.skuCode, qtyPerUnit: 2 }],
        matchedSkus: [{ skuId: matchedSku.skuId, skuCode: matchedSku.skuCode, quantity: 3 }],
        items: [{ skuId: frozenSku.skuId, qtyPerUnit: 2, stockQty: 0 }],
        allocationTier: 'mixed',
      });
      expect(unmatched).toMatchObject({
        matchingId: null,
        matchingStatus: null,
        matchingStrategy: null,
        matchedSkus: [],
        composition: [],
        items: [],
        allocationTier: null,
      });
      expect(matched).toMatchObject({
        matchingStatus: 'matched',
        matchingStrategy: 'variant',
        compositionSource: null,
        composition: [],
        items: [{ skuId: matchedSku.skuId, qtyPerUnit: 3, stockQty: 7 }],
      });

      const boxes = new Map(order.boxes.map((box) => [box.shipmentId, box]));

      expect([...boxes.keys()].sort()).toEqual([sharedBox, ownBox].sort());
      expect(boxes.get(sharedBox)).toMatchObject({
        otherOrders: true,
        totalQty: 5,
        inBatch: false,
        supplierBox: false,
        waybill: null,
        dispatchAttemptId: null,
        lines: [{ salesOrderLineId: frozenLine.id, qty: 1, allocationTier: 'priority' }],
      });
      expect(boxes.get(ownBox)).toMatchObject({
        otherOrders: false,
        totalQty: 5,
        waybill: { carrier: 'HANJIN', status: 'registered' },
      });
      expect(boxes.get(ownBox)?.lines).toHaveLength(2);
      expect([...(boxes.get(sharedBox)?.orderIds ?? [])].sort()).toEqual([orderId, otherOrderId].sort());
      expect(boxes.get(ownBox)?.orderIds).toEqual([orderId]);
    });
  });

  it('출고주문의 창고가 없으면 재고는 null 이다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);

      await tx
        .insert(wmsTables.salesOrderLineCompositions)
        .values({ salesOrderLineId: line.id, skuId: sku.skuId, qtyPerUnit: 1 });
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ compositionSource: 'matching' })
        .where(eq(wmsTables.salesOrderLines.id, line.id));
      await seedFulfillment(tx, orderId, null);

      const [order] = await reader.forOrders([orderId], tx);

      expect(order).toMatchObject({ warehouseId: null, warehouseName: null, boxes: [] });
      expect(order.lines[0].items).toEqual([expect.objectContaining({ skuId: sku.skuId, stockQty: null })]);
    });
  });

  it('되돌릴 수 있는 출고 시도만 낸다. 배송이 시작되면 null', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const itemId = await seedItem(tx, { foId, salesOrderId: orderId, lineId: line.id, skuId: sku.skuId });
      const box = await seedBox(tx, warehouseId, 'shipped');

      await seedBoxLine(tx, box, itemId, sku.skuId, 1);

      const [waybill] = await tx
        .insert(wmsTables.waybills)
        .values({
          shipmentId: box,
          source: 'carrier',
          carrier: 'HANJIN',
          status: 'used',
          trackingNo: `WV-${randomUUID()}`,
          manifestVersion: 1,
          recipientHash: 'x'.repeat(64),
        })
        .returning();
      const [journal] = await tx.insert(wmsTables.stockJournals).values({}).returning();
      const [attempt] = await tx
        .insert(wmsTables.dispatchAttempts)
        .values({
          shipmentId: box,
          attemptNo: 1,
          status: 'dispatched',
          idempotencyKey: randomUUID(),
          waybillId: waybill.id,
          stockJournalId: journal.id,
          dispatchedAt: new Date(),
        })
        .returning();

      const [before] = await reader.forOrders([orderId], tx);

      expect(before.boxes[0].dispatchAttemptId).toBe(attempt.id);

      await tx
        .insert(wmsTables.shipmentTracking)
        .values({ shipmentId: box, dispatchAttemptId: attempt.id, status: 'in_transit', timestamp: new Date() });

      const [after] = await reader.forOrders([orderId], tx);

      expect(after.boxes[0].dispatchAttemptId).toBeNull();
    });
  });

  it('C/S 기록을 종류·처리 여부·걸린 줄로 낸다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const authorId = randomUUID();

      await tx.insert(salesOrderContacts).values([
        {
          id: randomUUID(),
          salesOrderId: orderId,
          outcome: 'reached',
          body: '옛 상담',
          followUpOn: '2026-01-02',
          authorId,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        },
        {
          id: randomUUID(),
          salesOrderId: orderId,
          outcome: 'no_answer',
          body: '다시 연락',
          followUpOn: '2026-01-04',
          authorId,
          createdAt: new Date('2026-01-03T00:00:00Z'),
        },
      ]);
      await tx.insert(wmsTables.salesOrderAmendments).values({
        salesOrderId: orderId,
        amendmentKind: 'commercial',
        origin: 'operator',
        status: 'applied',
        deltas: [
          { type: 'quantity_correction', salesOrderLineId: line.id },
          { type: 'quantity_correction', salesOrderLineId: line.id },
          { type: 'cancel_line', salesOrderLineId: line.id },
        ],
        occurredAt: new Date('2026-01-04T00:00:00Z'),
      });

      const [cancellation] = await tx
        .insert(wmsTables.salesOrderCancellations)
        .values({
          salesOrderId: orderId,
          cancellationScope: 'partial',
          reasonCode: 'OUT_OF_STOCK',
          occurredAt: new Date('2026-01-05T00:00:00Z'),
        })
        .returning();

      await tx.insert(wmsTables.salesOrderCancellationLines).values({
        cancellationId: cancellation.id,
        salesOrderId: orderId,
        salesOrderLineId: line.id,
        quantity: 1,
        shipmentPhase: 'before_shipment',
      });

      const [order] = await reader.forOrders([orderId]);

      expect(order.csRecords.map((r) => [r.type, r.done, r.salesOrderLineId])).toEqual([
        ['consult', true, null],
        ['consult', false, null],
        ['order_edit', true, line.id],
        ['soldout', true, line.id],
      ]);
      expect(order.csRecords[0].actorId).toBe(authorId);
      expect(JSON.stringify(order.csRecords)).not.toContain('상담');
    });
  });

  it('한 변경 안에서 적용된 것과 기다리는 것을 나누고, 대체된 변경은 적용된 것만 남긴다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const deltas = [
        { type: 'shipping_address_change', outcome: 'applied' },
        { type: 'replace_product', outcome: 'pending', salesOrderLineId: line.id },
      ];

      await tx.insert(wmsTables.salesOrderAmendments).values(
        (['superseded', 'pending'] as const).map((status, i) => ({
          salesOrderId: orderId,
          amendmentKind: 'commercial' as const,
          origin: 'channel' as const,
          status,
          deltas,
          occurredAt: new Date(Date.UTC(2026, 0, i + 1)),
        })),
      );

      const [order] = await reader.forOrders([orderId]);

      expect(order.csRecords.map((r) => [r.type, r.done, r.salesOrderLineId])).toEqual([
        ['address', true, null],
        ['address', true, null],
        ['product_change', false, line.id],
      ]);
    });
  });

  it('수령인을 고친 기록은 고친 상자와 거기서 나뉘거나 합쳐진 상자에 걸리고, 먼저 떼어 낸 상자에는 안 걸린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const other = await seedLine(tx, orderId, 2);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const itemId = await seedItem(tx, { foId, salesOrderId: orderId, lineId: line.id, skuId: sku.skuId });
      await seedItem(tx, { foId, salesOrderId: orderId, lineId: other.id, skuId: sku.skuId });
      const [early, revised, late, merged] = await Promise.all(
        [1, 2, 3, 4].map(() => seedBox(tx, warehouseId, 'draft')),
      );
      const lines = { lines: [{ fulfillmentOrderItemId: itemId }] };
      const base = Date.now();

      const operate = async (
        type: 'split' | 'consolidate' | 'recipient_revision',
        minute: number,
        members: { shipmentId: string; role: 'source' | 'target' }[],
      ) => {
        const [operation] = await tx
          .insert(wmsTables.shipmentOperations)
          .values({
            type,
            status: 'completed',
            completedAt: new Date(),
            operatorId: randomUUID(),
            reason: 'test',
            idempotencyKey: randomUUID(),
            requestHash: 'x'.repeat(64),
            createdAt: new Date(base + minute * 60_000),
          })
          .returning();

        await tx.insert(wmsTables.shipmentOperationMembers).values(
          members.map((member) => ({
            ...member,
            operationId: operation.id,
            beforeManifestVersion: 1,
            afterManifestVersion: 2,
            beforeManifestSnapshot: member.role === 'target' && type !== 'recipient_revision' ? null : lines,
            afterManifestSnapshot: lines,
          })),
        );
      };

      await operate('split', 1, [
        { shipmentId: revised, role: 'source' },
        { shipmentId: early, role: 'target' },
      ]);
      await operate('recipient_revision', 2, [{ shipmentId: revised, role: 'target' }]);
      await operate('split', 3, [
        { shipmentId: revised, role: 'source' },
        { shipmentId: late, role: 'target' },
      ]);
      await operate('consolidate', 4, [
        { shipmentId: late, role: 'source' },
        { shipmentId: merged, role: 'target' },
      ]);

      const [order] = await reader.forOrders([orderId]);

      expect(order.csRecords).toHaveLength(1);
      expect(order.csRecords[0]).toMatchObject({ type: 'address', done: true, salesOrderLineId: line.id });
      expect([...(order.csRecords[0].shipmentIds ?? [])].sort()).toEqual([revised, late, merged].sort());
    });
  });
});
