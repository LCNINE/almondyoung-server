import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  seedBox,
  seedConfirmedReservation,
  seedFo,
  seedOrder,
  seedWorld,
  type World,
} from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { readUnheldDemandBySku } from './unheld-demand.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

type Order = Awaited<ReturnType<typeof seedOrder>>;

/** 주문 줄의 품목을 SKU 에 잇는다 — FO 가 없는 주문은 이 링크로 수량을 센다 */
async function matchLine(tx: DbTx, w: World, order: Order, quantity: number) {
  const [line] = await tx
    .select({ variantId: wmsTables.salesOrderLines.variantId })
    .from(wmsTables.salesOrderLines)
    .where(eq(wmsTables.salesOrderLines.id, order.lineId));
  const [matching] = await tx
    .insert(wmsTables.productMatchings)
    .values({ variantId: line.variantId ?? '', status: 'matched', strategy: 'variant', isResolved: true })
    .returning();
  await tx
    .insert(wmsTables.productVariantSkuLinks)
    .values({ productMatchingId: matching.id, skuId: w.skuId, quantity });
}

/** FO·상자가 있고 `reserved` 만큼 예약된 주문 */
async function boxedOrder(tx: DbTx, w: World, args: { quantity: number; reserved: number }) {
  const order = await seedOrder(tx, { quantity: args.quantity });
  const { foId, foItemId } = await seedFo(tx, w, order, { qty: args.quantity });
  const box = await seedBox(tx, w, [foItemId], { status: 'draft', qty: [args.quantity] });
  if (args.reserved > 0) {
    await seedConfirmedReservation(tx, w, {
      foId,
      foItemId,
      shipmentLineId: box.lineIds[0],
      quantity: args.reserved,
    });
  }
  return order;
}

describeIfDb('예약되지 않은 판매 수량 (실 Postgres)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  it('FO 없는 주문은 매칭 링크 수량을 곱해 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      await matchLine(tx, w, await seedOrder(tx, { quantity: 3 }), 2);

      expect(await readUnheldDemandBySku(tx, [w.skuId])).toEqual(new Map([[w.skuId, 6]]));
    });
  });

  it('일부만 예약되면 나머지만 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      await boxedOrder(tx, w, { quantity: 3, reserved: 1 });

      expect((await readUnheldDemandBySku(tx, [w.skuId])).get(w.skuId)).toBe(2);
    });
  });

  it('전부 예약된 주문은 세지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      await boxedOrder(tx, w, { quantity: 3, reserved: 3 });

      expect((await readUnheldDemandBySku(tx, [w.skuId])).has(w.skuId)).toBe(false);
    });
  });

  it('출고 전에 취소한 수량은 뺀다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx, { quantity: 3 });
      await matchLine(tx, w, order, 1);
      const [cancellation] = await tx
        .insert(wmsTables.salesOrderCancellations)
        .values({ salesOrderId: order.salesOrderId })
        .returning();
      await tx.insert(wmsTables.salesOrderCancellationLines).values({
        cancellationId: cancellation.id,
        salesOrderId: order.salesOrderId,
        salesOrderLineId: order.lineId,
        quantity: 1,
        shipmentPhase: 'before_shipment',
      });

      expect((await readUnheldDemandBySku(tx, [w.skuId])).get(w.skuId)).toBe(2);
    });
  });

  it.each(['cancelled', 'shipped'] as const)('%s 주문은 세지 않는다', async (status) => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      await matchLine(tx, w, await seedOrder(tx, { quantity: 3, status }), 1);

      expect((await readUnheldDemandBySku(tx, [w.skuId])).has(w.skuId)).toBe(false);
    });
  });

  it('초과 예약된 주문이 다른 주문의 수량을 깎지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      await boxedOrder(tx, w, { quantity: 1, reserved: 2 });
      await boxedOrder(tx, w, { quantity: 3, reserved: 0 });

      expect((await readUnheldDemandBySku(tx, [w.skuId])).get(w.skuId)).toBe(3);
    });
  });

  it('운영자가 구성을 먼저 정한 줄은 매칭이 아니라 그 구성으로 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx, { quantity: 2 });
      await matchLine(tx, w, order, 1);
      await tx
        .insert(wmsTables.salesOrderLineCompositions)
        .values({ salesOrderLineId: order.lineId, skuId: w.skuId, qtyPerUnit: 4 });

      expect((await readUnheldDemandBySku(tx, [w.skuId])).get(w.skuId)).toBe(8);
    });
  });

  it.each([
    ['디지털 줄', { fulfillmentKind: 'digital' }],
    ['배송이 필요 없는 줄', { requiresShipping: false }],
    ['외주 인쇄 줄', { printFileId: randomUUID() }],
  ])('창고에서 나가지 않는 %s은 세지 않는다', async (_name, values) => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx, { quantity: 3 });
      await matchLine(tx, w, order, 1);
      await tx.update(wmsTables.salesOrderLines).set(values).where(eq(wmsTables.salesOrderLines.id, order.lineId));

      expect((await readUnheldDemandBySku(tx, [w.skuId])).has(w.skuId)).toBe(false);
    });
  });

  it('일부만 나간 주문은 아직 안 나간 수량만 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx, { quantity: 3 });
      const { foItemId } = await seedFo(tx, w, order, { qty: 3, status: 'processing' });
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ shippedQty: 2 })
        .where(eq(wmsTables.fulfillmentOrderItems.id, foItemId));

      expect((await readUnheldDemandBySku(tx, [w.skuId])).get(w.skuId)).toBe(1);
    });
  });

  it('다 나간 주문에 뒤늦게 더해져 아직 출고 항목이 없는 줄을 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx, { quantity: 1 });
      const { foItemId } = await seedFo(tx, w, order, { qty: 1, status: 'completed' });
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ shippedQty: 1 })
        .where(eq(wmsTables.fulfillmentOrderItems.id, foItemId));
      const [added] = await tx
        .insert(wmsTables.salesOrderLines)
        .values({
          salesOrderId: order.salesOrderId,
          variantId: randomUUID(),
          productName: 'added',
          quantity: 2,
          unitPrice: 0,
          extraSendReason: 'sample',
          compositionSource: 'operator',
          compositionSetAt: new Date(),
        })
        .returning();
      await tx
        .insert(wmsTables.salesOrderLineCompositions)
        .values({ salesOrderLineId: added.id, skuId: w.skuId, qtyPerUnit: 1 });

      expect((await readUnheldDemandBySku(tx, [w.skuId])).get(w.skuId)).toBe(2);
    });
  });

  it('출고 항목이 취소로 줄었으면 주문 수량이 아니라 항목의 남은 수량을 센다', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = await seedWorld(tx);
      const order = await seedOrder(tx, { quantity: 2 });
      const { foItemId } = await seedFo(tx, w, order, { qty: 2 });
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ canceledQty: 2 })
        .where(eq(wmsTables.fulfillmentOrderItems.id, foItemId));

      expect((await readUnheldDemandBySku(tx, [w.skuId])).has(w.skuId)).toBe(false);
    });
  });
});
