import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { overlap } from '../../fulfillment/services/__support__/committed-overlap';
import { SELLMATE_WAYBILL_APPLY_LOCK } from '../../fulfillment/services/sellmate-handed-over-shipments';
import { seedChannelOrder, wireCancelRequest } from '../channel-cancel-request/__support__/cancel-request.fixtures';
import type { CancellationRequest } from './order-cancellation.types';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

type Line = { salesOrderLineId: string; quantity: number };

function operator(salesOrderId: string, sourceKey: string, lines?: Line[]): CancellationRequest {
  return {
    requester: { kind: 'operator', actorId: randomUUID() },
    actorRoles: ['master'],
    salesOrderId,
    sourceKey,
    reasonCode: 'ADMIN_CANCEL',
    ...(lines ? { lines } : {}),
  };
}

async function uploadWaybill(tx: DbTx, salesOrderId: string, items: Line[]): Promise<string> {
  const [waybill] = await tx
    .insert(wmsTables.sellmateWaybills)
    .values({ salesOrderId, carrier: 'HANJIN', trackingNo: `it-${randomUUID()}` })
    .returning({ id: wmsTables.sellmateWaybills.id });
  if (items.length > 0) {
    await tx.insert(wmsTables.sellmateWaybillItems).values(items.map((item) => ({ waybillId: waybill.id, ...item })));
  }
  return waybill.id;
}

async function cancelledLinesOf(tx: DbTx, salesOrderId: string): Promise<Line[]> {
  return tx
    .select({
      salesOrderLineId: wmsTables.salesOrderCancellationLines.salesOrderLineId,
      quantity: wmsTables.salesOrderCancellationLines.quantity,
    })
    .from(wmsTables.salesOrderCancellationLines)
    .innerJoin(
      wmsTables.salesOrderCancellations,
      eq(wmsTables.salesOrderCancellations.id, wmsTables.salesOrderCancellationLines.cancellationId),
    )
    .where(eq(wmsTables.salesOrderCancellations.salesOrderId, salesOrderId));
}

const SHIPPED = /셀메이트로 이미 나간 상품/;

// 기본 주문: 줄 A 2개, 줄 B 1개
describeIfDb('셀메이트 송장에 담긴 상품의 운영자 취소 (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  it.each(['medusa', '3pl'] as const)(
    'refuses a full cancel on a %s order and cancels nothing',
    async (salesChannel) => {
      await inRollbackTx(db, async (tx) => {
        const w = wireCancelRequest(tx);
        const seed = await seedChannelOrder(tx, w, { withFo: false, salesChannel });
        const [a, b] = seed.lineIds;
        await uploadWaybill(tx, seed.salesOrderId, [{ salesOrderLineId: a, quantity: 2 }]);

        await expect(w.cancellation.request(operator(seed.salesOrderId, 'full'))).rejects.toThrow(SHIPPED);
        expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual([]);

        await w.cancellation.request(operator(seed.salesOrderId, 'rest', [{ salesOrderLineId: b, quantity: 1 }]));
        expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual([{ salesOrderLineId: b, quantity: 1 }]);
      });
    },
  );

  it('cancels only up to the quantity that is not in a waybill', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const [a] = seed.lineIds;
      await uploadWaybill(tx, seed.salesOrderId, [{ salesOrderLineId: a, quantity: 1 }]);

      await expect(
        w.cancellation.request(operator(seed.salesOrderId, 'two', [{ salesOrderLineId: a, quantity: 2 }])),
      ).rejects.toThrow(SHIPPED);
      const one = operator(seed.salesOrderId, 'one', [{ salesOrderLineId: a, quantity: 1 }]);
      await w.cancellation.request(one);
      // 같은 키 재전송은 첫 결과를 돌려주고, 새 요청은 남은 한 개가 송장에 담겨 있어 거절한다
      await expect(w.cancellation.request(one)).resolves.toBeDefined();
      await expect(
        w.cancellation.request(operator(seed.salesOrderId, 'again', [{ salesOrderLineId: a, quantity: 1 }])),
      ).rejects.toThrow(SHIPPED);
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual([{ salesOrderLineId: a, quantity: 1 }]);
    });
  });

  // 첫 요청이 도는 중에 온 재전송: 처음 조회에서는 첫 결과가 안 보이고, 끝난 뒤 송장이 올라왔다
  it.each(['medusa', '3pl'] as const)(
    'returns the first result to a %s retry that raced the first request and a later upload',
    async (salesChannel) => {
      await inRollbackTx(db, async (tx) => {
        const w = wireCancelRequest(tx);
        const seed = await seedChannelOrder(tx, w, { withFo: false, salesChannel });
        const [a] = seed.lineIds;
        const request = operator(seed.salesOrderId, 'raced', [{ salesOrderLineId: a, quantity: 1 }]);
        await w.cancellation.request(request);
        await uploadWaybill(tx, seed.salesOrderId, [{ salesOrderLineId: a, quantity: 1 }]);

        if (salesChannel === 'medusa') jest.spyOn(w.reader, 'findBySourceKey').mockResolvedValueOnce(null);
        else jest.spyOn(w.salesOrders, 'validateCancellationReplay').mockResolvedValueOnce(false);

        await expect(w.cancellation.request(request)).resolves.toBeDefined();
        expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual([{ salesOrderLineId: a, quantity: 1 }]);
      });
    },
  );

  it('allows the cancel after the waybill is voided', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      const waybillId = await uploadWaybill(tx, seed.salesOrderId, [
        { salesOrderLineId: seed.lineIds[0], quantity: 2 },
      ]);
      await tx
        .update(wmsTables.sellmateWaybills)
        .set({ voidedAt: new Date(), voidedBy: randomUUID() })
        .where(eq(wmsTables.sellmateWaybills.id, waybillId));

      await w.cancellation.request(operator(seed.salesOrderId, 'voided'));
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toHaveLength(2);
    });
  });

  it('does not block when the waybill has no known items', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      await uploadWaybill(tx, seed.salesOrderId, []);

      await w.cancellation.request(operator(seed.salesOrderId, 'unknown'));
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toHaveLength(2);
    });
  });

  it('still closes the order when the refund was already approved', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx);
      const seed = await seedChannelOrder(tx, w, { withFo: false });
      await uploadWaybill(tx, seed.salesOrderId, [{ salesOrderLineId: seed.lineIds[0], quantity: 2 }]);

      await w.cancellation.noticeWalletRefundApproval({
        salesOrderId: seed.salesOrderId,
        intentId: `intent-${randomUUID()}`,
        reasonCode: 'CUSTOMER_REFUND_REQUEST',
      });
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toHaveLength(2);
    });
  });

  // 있던 송장에 상품만 채우는 업로드는 판매주문 행을 건드리지 않는다 — 적용 잠금만이 줄을 세운다
  it.each([
    ['a new waybill', false],
    ['items for a waybill that had none', true],
  ])('waits for an open upload that adds %s, then refuses', async (_label, waybillExists) => {
    const [order] = await db
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `it-${randomUUID()}`,
        salesChannel: 'medusa',
        status: 'confirmed',
        shippingAddress: { recipientName: 'IT', phone: '000', postalCode: '00000', roadAddress: 'IT' },
        orderDate: new Date(),
      })
      .returning({ id: wmsTables.salesOrders.id });
    try {
      const [line] = await db
        .insert(wmsTables.salesOrderLines)
        .values({
          salesOrderId: order.id,
          variantId: randomUUID(),
          productName: 'IT',
          quantity: 2,
          unitPrice: 1000,
          channelOrderItemId: `it-${randomUUID()}`,
        })
        .returning({ id: wmsTables.salesOrderLines.id });

      const existingId = waybillExists ? await db.transaction((tx) => uploadWaybill(tx, order.id, [])) : null;
      const item = { salesOrderLineId: line.id, quantity: 2 };

      const { second } = await overlap(
        { sql: client, db },
        async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${SELLMATE_WAYBILL_APPLY_LOCK}))`);
          if (existingId) {
            await tx.insert(wmsTables.sellmateWaybillItems).values({ waybillId: existingId, ...item });
          } else {
            await uploadWaybill(tx, order.id, [item]);
          }
        },
        (tx) => wireCancelRequest(tx).cancellation.request(operator(order.id, `overlap-${randomUUID()}`)),
      );

      expect(second.ok ? 'cancelled' : String(second.error)).toMatch(SHIPPED);
      expect(await db.transaction((tx) => cancelledLinesOf(tx, order.id))).toEqual([]);
    } finally {
      await db.delete(wmsTables.sellmateWaybills).where(eq(wmsTables.sellmateWaybills.salesOrderId, order.id));
      await db.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, order.id));
    }
  });
});
