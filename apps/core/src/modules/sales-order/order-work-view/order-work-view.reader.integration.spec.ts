import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { salesOrderContacts } from '../../customer-service/schema/customer-service.schema';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { LINE_COMPOSITION_MATCHING_REASON } from '../../fulfillment/line-composition-edit/line-composition-edit.manager';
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

  it('출고한 상자의 발송 시각을 목록용 상자 정보에 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const { skuId } = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const itemId = await seedItem(tx, { foId, salesOrderId: orderId, lineId: line.id, skuId });
      const boxId = await seedBox(tx, warehouseId, 'shipped');
      const shippedAt = new Date('2026-12-28T03:00:00.000Z');

      await seedBoxLine(tx, boxId, itemId, skuId, 1);
      await tx.update(wmsTables.shipments).set({ shippedAt }).where(eq(wmsTables.shipments.id, boxId));

      const [work] = await reader.forOrders([orderId], tx);

      expect(work.boxes).toEqual([expect.objectContaining({ shippedAt: shippedAt.toISOString() })]);
    });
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
        supplierName: null,
        shipHoldUntil: null,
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

  it('입점사 상자는 입점사 이름을 싣고, 줄이 여럿이어도 수량을 한 번씩만 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const first = await seedLine(tx, orderId, 1);
      const second = await seedLine(tx, orderId, 2);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const firstItem = await seedItem(tx, { foId, salesOrderId: orderId, lineId: first.id, skuId: sku.skuId });
      const secondItem = await seedItem(tx, { foId, salesOrderId: orderId, lineId: second.id, skuId: sku.skuId });
      const [supplier] = await tx.insert(wmsTables.suppliers).values({ name: 'WV 입점사' }).returning();
      const [box] = await tx
        .insert(wmsTables.shipments)
        .values({ status: 'draft', supplierId: supplier.id })
        .returning();
      await seedBoxLine(tx, box.id, firstItem, sku.skuId, 1);
      await seedBoxLine(tx, box.id, secondItem, sku.skuId, 3);

      const [order] = await reader.forOrders([orderId], tx);

      expect(order.boxes).toEqual([
        expect.objectContaining({ supplierBox: true, supplierName: 'WV 입점사', totalQty: 4 }),
      ]);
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
          { type: 'recipient', shipmentIds: [], fields: ['recipientName'] },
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

  it('출고주문 전후 상품 바꾸기를 해당 줄에 한 번씩만 기록하고 매칭 일괄 적용은 제외한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const orderId = await seedOrder(tx);
      const changed = await seedLine(tx, orderId, 1);
      const other = await seedLine(tx, orderId, 2);
      const at = new Date('2026-01-04T00:00:00Z');

      await tx.insert(wmsTables.salesOrderAmendments).values({
        salesOrderId: orderId,
        amendmentKind: 'fulfillment_only',
        status: 'applied',
        deltas: [{ type: 'line_composition', salesOrderLineId: changed.id }],
        occurredAt: at,
      });

      const [before] = await reader.forOrders([orderId], tx);
      expect(before.csRecords).toEqual([
        expect.objectContaining({ type: 'product_change', done: true, salesOrderLineId: changed.id }),
      ]);

      await seedFulfillment(tx, orderId, null);
      await tx.insert(wmsTables.salesOrderAmendments).values([
        {
          salesOrderId: orderId,
          amendmentKind: 'fulfillment_only',
          status: 'applied',
          deltas: [
            { type: 'line_composition', salesOrderLineId: changed.id },
            { type: 'line_composition', salesOrderLineId: changed.id },
          ],
          occurredAt: new Date('2026-01-05T00:00:00Z'),
        },
        {
          salesOrderId: orderId,
          amendmentKind: 'fulfillment_only',
          status: 'applied',
          reasonCode: LINE_COMPOSITION_MATCHING_REASON,
          deltas: [{ type: 'line_composition', salesOrderLineId: other.id }],
          occurredAt: new Date('2026-01-06T00:00:00Z'),
        },
      ]);

      const [after] = await reader.forOrders([orderId], tx);
      expect(after.csRecords.map(({ type, salesOrderLineId }) => [type, salesOrderLineId])).toEqual([
        ['product_change', changed.id],
        ['product_change', changed.id],
      ]);
      expect(after.csRecords.filter((record) => record.salesOrderLineId === other.id)).toEqual([]);
    });
  });

  it('더 보내기는 재발송의 원래 줄과 샘플·서비스의 새 줄에만 적용 기록을 싣는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const orderId = await seedOrder(tx);
      const original = await seedLine(tx, orderId, 1);
      const resend = await seedLine(tx, orderId, 2);
      const sample = await seedLine(tx, orderId, 3);
      const service = await seedLine(tx, orderId, 4);
      const lines = [
        { salesOrderLineId: resend.id, resendOfLineId: original.id, quantity: 1 },
        { salesOrderLineId: sample.id, resendOfLineId: null, quantity: 2 },
      ];

      await tx.insert(wmsTables.salesOrderAmendments).values([
        {
          salesOrderId: orderId,
          amendmentKind: 'fulfillment_only',
          status: 'applied',
          note: 'HIDDEN_FREE_TEXT',
          deltas: [{ type: 'extra_send', reason: 'missing', lines: [lines[0]] }],
          occurredAt: new Date('2026-01-01T00:00:00Z'),
        },
        {
          salesOrderId: orderId,
          amendmentKind: 'fulfillment_only',
          status: 'applied',
          deltas: [{ type: 'extra_send', reason: 'sample', lines: [lines[1]] }],
          occurredAt: new Date('2026-01-02T00:00:00Z'),
        },
        {
          salesOrderId: orderId,
          amendmentKind: 'fulfillment_only',
          status: 'applied',
          deltas: [{ type: 'extra_send', reason: 'service', lines: [{ salesOrderLineId: service.id, quantity: 3 }] }],
          occurredAt: new Date('2026-01-03T00:00:00Z'),
        },
        ...(['pending', 'settling', 'rejected'] as const).map((status, index) => ({
          salesOrderId: orderId,
          amendmentKind: 'fulfillment_only' as const,
          status,
          deltas: [{ type: 'extra_send', reason: 'damaged', lines: [lines[0]] }],
          occurredAt: new Date(Date.UTC(2026, 0, index + 4)),
        })),
      ]);

      const [order] = await reader.forOrders([orderId], tx);
      expect(order.csRecords.map(({ salesOrderLineId, note, done }) => [salesOrderLineId, note, done])).toEqual([
        [original.id, '누락 재발송 1개', true],
        [sample.id, '샘플 더 보내기 2개', true],
        [service.id, '서비스 더 보내기 3개', true],
      ]);
      expect(order.csRecords.some((record) => record.salesOrderLineId === resend.id)).toBe(false);
      expect(JSON.stringify(order.csRecords)).not.toContain('HIDDEN_FREE_TEXT');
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

  it('상자 작업으로 무효된 송장은 다음 송장 번호와 함께 송장변경으로 남고, 취소로 무효된 송장은 남지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const itemId = await seedItem(tx, { foId, salesOrderId: orderId, lineId: line.id, skuId: sku.skuId });
      const cancelledOrderId = await seedOrder(tx);
      const cancelledLine = await seedLine(tx, cancelledOrderId, 1);
      const cancelledFoId = await seedFulfillment(tx, cancelledOrderId, warehouseId);
      const cancelledItemId = await seedItem(tx, {
        foId: cancelledFoId,
        salesOrderId: cancelledOrderId,
        lineId: cancelledLine.id,
        skuId: sku.skuId,
      });
      const [packed, merged, cancelledBox] = await Promise.all([
        seedBox(tx, warehouseId, 'canceled'),
        seedBox(tx, warehouseId, 'planned'),
        seedBox(tx, warehouseId, 'canceled'),
      ]);
      await seedBoxLine(tx, merged, itemId, sku.skuId, 4);
      await seedBoxLine(tx, cancelledBox, cancelledItemId, sku.skuId, 4);
      const operatorId = randomUUID();
      const base = Date.now();
      const at = (minute: number) => new Date(base + minute * 60_000);
      const [operation] = await tx
        .insert(wmsTables.shipmentOperations)
        .values({
          type: 'consolidate',
          status: 'completed',
          completedAt: at(1),
          operatorId,
          reason: 'test',
          idempotencyKey: randomUUID(),
          requestHash: 'x'.repeat(64),
          createdAt: at(1),
        })
        .returning();
      const lines = { lines: [{ fulfillmentOrderItemId: itemId }] };
      await tx.insert(wmsTables.shipmentOperationMembers).values([
        {
          operationId: operation.id,
          shipmentId: packed,
          role: 'source',
          beforeManifestVersion: 1,
          afterManifestVersion: 2,
          beforeManifestSnapshot: lines,
          afterManifestSnapshot: { lines: [] },
        },
        {
          operationId: operation.id,
          shipmentId: merged,
          role: 'target',
          beforeManifestVersion: 1,
          afterManifestVersion: 2,
          beforeManifestSnapshot: null,
          afterManifestSnapshot: lines,
        },
      ]);
      const waybill = (shipmentId: string, trackingNo: string, issuedMinute: number, voidedMinute?: number) => ({
        shipmentId,
        source: 'manual' as const,
        carrier: 'HANJIN' as const,
        status: voidedMinute === undefined ? ('registered' as const) : ('voided' as const),
        trackingNo,
        manifestVersion: 1,
        recipientHash: 'x'.repeat(64),
        issuedAt: at(issuedMinute),
        voidedAt: voidedMinute === undefined ? null : at(voidedMinute),
      });
      const oldNo = `WV-OLD-${randomUUID()}`;
      const newNo = `WV-NEW-${randomUUID()}`;
      await tx
        .insert(wmsTables.waybills)
        .values([
          waybill(packed, oldNo, 0, 2),
          waybill(merged, newNo, 3),
          waybill(cancelledBox, `WV-CANCEL-${randomUUID()}`, 0, 2),
        ]);

      const [order, cancelled] = await reader.forOrders([orderId, cancelledOrderId]);

      expect(order.csRecords).toEqual([
        expect.objectContaining({
          type: 'waybill_change',
          done: true,
          salesOrderLineId: null,
          shipmentIds: null,
          at: at(2).toISOString(),
          actorId: operatorId,
          note: `${oldNo} → ${newNo} (묶음)`,
        }),
      ]);
      expect(cancelled.csRecords).toEqual([]);
    });
  });

  it('두 상자를 합치면 두 송장 모두 합친 상자의 송장으로 바뀌고, 합친 상자 송장을 취소로 무효하면 남지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const itemId = await seedItem(tx, { foId, salesOrderId: orderId, lineId: line.id, skuId: sku.skuId });
      const [first, second, merged] = await Promise.all([
        seedBox(tx, warehouseId, 'canceled'),
        seedBox(tx, warehouseId, 'canceled'),
        seedBox(tx, warehouseId, 'canceled'),
      ]);
      await seedBoxLine(tx, merged, itemId, sku.skuId, 4);
      const base = Date.now();
      const at = (minute: number) => new Date(base + minute * 60_000);
      const [operation] = await tx
        .insert(wmsTables.shipmentOperations)
        .values({
          type: 'consolidate',
          status: 'completed',
          completedAt: at(2),
          operatorId: randomUUID(),
          reason: 'test',
          idempotencyKey: randomUUID(),
          requestHash: 'x'.repeat(64),
          createdAt: at(2),
        })
        .returning();
      const lines = { lines: [{ fulfillmentOrderItemId: itemId }] };
      await tx.insert(wmsTables.shipmentOperationMembers).values(
        [first, second, merged].map((shipmentId) => ({
          operationId: operation.id,
          shipmentId,
          role: shipmentId === merged ? ('target' as const) : ('source' as const),
          beforeManifestVersion: 1,
          afterManifestVersion: 2,
          beforeManifestSnapshot: shipmentId === merged ? null : lines,
          afterManifestSnapshot: shipmentId === merged ? lines : { lines: [] },
        })),
      );
      const waybill = (shipmentId: string, trackingNo: string, issuedMinute: number, voidedMinute: number) => ({
        shipmentId,
        source: 'manual' as const,
        carrier: 'HANJIN' as const,
        status: 'voided' as const,
        trackingNo,
        manifestVersion: 1,
        recipientHash: 'x'.repeat(64),
        issuedAt: at(issuedMinute),
        voidedAt: at(voidedMinute),
      });
      const [a, b, c] = ['A', 'B', 'C'].map((name) => `WV-${name}-${randomUUID()}`);
      await tx
        .insert(wmsTables.waybills)
        .values([waybill(first, a, 0, 3), waybill(second, b, 1, 3), waybill(merged, c, 4, 6)]);

      const [order] = await reader.forOrders([orderId]);

      expect(order.csRecords.map((record) => record.note).sort()).toEqual([`${a} → ${c} (묶음)`, `${b} → ${c} (묶음)`]);
    });
  });

  it('송장을 먼저 무효하고 상자를 나눠도 나누기로 남고, 발급에 실패한 송장은 새 번호로 치지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const itemId = await seedItem(tx, { foId, salesOrderId: orderId, lineId: line.id, skuId: sku.skuId });
      const box = await seedBox(tx, warehouseId, 'planned');
      await seedBoxLine(tx, box, itemId, sku.skuId, 4);
      const base = Date.now();
      const at = (minute: number) => new Date(base + minute * 60_000);
      const operatorId = randomUUID();
      const [operation] = await tx
        .insert(wmsTables.shipmentOperations)
        .values({
          type: 'split',
          status: 'completed',
          completedAt: at(2),
          operatorId,
          reason: 'test',
          idempotencyKey: randomUUID(),
          requestHash: 'x'.repeat(64),
          createdAt: at(2),
        })
        .returning();
      const lines = { lines: [{ fulfillmentOrderItemId: itemId }] };
      await tx.insert(wmsTables.shipmentOperationMembers).values({
        operationId: operation.id,
        shipmentId: box,
        role: 'source',
        beforeManifestVersion: 1,
        afterManifestVersion: 2,
        beforeManifestSnapshot: lines,
        afterManifestSnapshot: lines,
      });
      const waybill = (
        trackingNo: string,
        status: 'voided' | 'failed' | 'registered',
        issuedMinute: number,
        voidedMinute: number | null,
      ) => ({
        shipmentId: box,
        source: 'carrier' as const,
        carrier: 'HANJIN' as const,
        status,
        trackingNo,
        manifestVersion: 1,
        recipientHash: 'x'.repeat(64),
        issuedAt: at(issuedMinute),
        voidedAt: voidedMinute === null ? null : at(voidedMinute),
      });
      const [oldNo, failedNo, newNo] = ['OLD', 'FAILED', 'NEW'].map((name) => `WV-${name}-${randomUUID()}`);
      await tx
        .insert(wmsTables.waybills)
        .values([
          waybill(oldNo, 'voided', 0, 1),
          waybill(failedNo, 'failed', 3, null),
          waybill(newNo, 'registered', 4, null),
        ]);

      const [order] = await reader.forOrders([orderId]);

      expect(order.csRecords).toEqual([
        expect.objectContaining({ actorId: operatorId, note: `${oldNo} → ${newNo} (상자 나누기)` }),
      ]);
    });
  });

  it('무효된 뒤 새 송장이 아직 없으면 새 송장 대기로 남는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const reader = new OrderWorkViewReader(ambientDbService(tx));
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const sku = await seedSku(tx, holderId);
      const orderId = await seedOrder(tx);
      const line = await seedLine(tx, orderId, 1);
      const foId = await seedFulfillment(tx, orderId, warehouseId);
      const itemId = await seedItem(tx, { foId, salesOrderId: orderId, lineId: line.id, skuId: sku.skuId });
      const box = await seedBox(tx, warehouseId, 'draft');
      await seedBoxLine(tx, box, itemId, sku.skuId, 4);
      const base = Date.now();
      const [operation] = await tx
        .insert(wmsTables.shipmentOperations)
        .values({
          type: 'recipient_revision',
          status: 'completed',
          completedAt: new Date(base),
          operatorId: randomUUID(),
          reason: 'test',
          idempotencyKey: randomUUID(),
          requestHash: 'x'.repeat(64),
          createdAt: new Date(base),
        })
        .returning();
      const lines = { lines: [{ fulfillmentOrderItemId: itemId }] };
      await tx.insert(wmsTables.shipmentOperationMembers).values({
        operationId: operation.id,
        shipmentId: box,
        role: 'target',
        beforeManifestVersion: 1,
        afterManifestVersion: 2,
        beforeManifestSnapshot: lines,
        afterManifestSnapshot: lines,
      });
      const oldNo = `WV-OLD-${randomUUID()}`;
      await tx.insert(wmsTables.waybills).values({
        shipmentId: box,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'voided',
        trackingNo: oldNo,
        manifestVersion: 1,
        recipientHash: 'x'.repeat(64),
        issuedAt: new Date(base - 60_000),
        voidedAt: new Date(base + 60_000),
      });

      const [order] = await reader.forOrders([orderId]);
      const change = order.csRecords.find((record) => record.type === 'waybill_change');

      expect(change?.note).toBe(`${oldNo} → 새 송장 대기 (배송지 수정)`);
    });
  });
});
