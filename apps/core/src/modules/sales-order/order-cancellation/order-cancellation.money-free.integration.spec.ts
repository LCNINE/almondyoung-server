import { and, eq, sql as drizzleSql } from 'drizzle-orm';
import { BadRequestError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { ExchangeShipmentOpener } from '../../fulfillment/exchange-shipment/exchange-shipment-opener';
import type { WalletRefundClient } from '../services/wallet-refund.client';
import { CHANNEL_CANCEL_REQUEST_REASON } from '../channel-cancel-request/channel-cancel-request.types';
import {
  seedChannelOrder,
  wireCancelRequest,
  type CancelWiring,
  type SeededOrder,
} from '../channel-cancel-request/__support__/cancel-request.fixtures';
import { REFUND_NOT_REQUIRED, type CancellationRequest } from './order-cancellation.types';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const ADMIN_ID = '7d0a3c6e-0000-4000-8000-000000000001';
const INTENT_ID = 'intent-money-free-it';
const TOTAL = 3000;

/**
 * 같은 조건(상자 후, 더한 줄 하나 전량)의 수기(3pl) 부분 취소가 내는 outbox 이벤트 종류 — 돈 없는 취소 갈래를 넣기 전에 잰 값.
 * 자사몰·마켓의 돈 없는 취소도 정확히 이 집합이어야 한다(채널을 향한 명령·이벤트가 더 없다)
 */
const MANUAL_PARTIAL_CANCEL_EVENT_TYPES = ['SalesOrderCancelled'];

/**
 * Wallet 은 목이다 — 돈 없는 취소는 부르지 않아야 한다.
 * as 근거: 매니저가 부르는 건 `refundByIntent` 하나다. 클래스의 private 필드 때문에 구조 대입이 안 된다
 */
function walletMock() {
  const refundByIntent = jest.fn();
  return { refundByIntent, client: { refundByIntent } as unknown as WalletRefundClient };
}

/** 결제 intent 와 총액이 있는 주문 — 실제 자사몰·수기 주문처럼 돈이 걸려 있다 */
async function seedPaidOrder(tx: DbTx, w: CancelWiring, salesChannel: 'medusa' | 'naver' | '3pl') {
  const seed = await seedChannelOrder(tx, w, { withFo: true, salesChannel });
  await tx
    .update(wmsTables.salesOrders)
    .set({ walletIntentId: INTENT_ID, totalAmount: TOTAL })
    .where(eq(wmsTables.salesOrders.id, seed.salesOrderId));
  return seed;
}

/**
 * core 가 더한 0원 줄(보낼 것 더하기 «샘플») — 원래 줄의 굳은 구성을 복사하고 opener 로 FO 항목·작성 중 상자를 연다.
 * 생성기(Task 6) 전이라 스펙이 직접 만든다
 */
async function addCoreAddedLine(tx: DbTx, w: CancelWiring, seed: SeededOrder, quantity: number): Promise<string> {
  const [source] = await tx
    .select({ variantId: wmsTables.salesOrderLines.variantId })
    .from(wmsTables.salesOrderLines)
    .where(eq(wmsTables.salesOrderLines.id, seed.lineIds[0]));
  const [line] = await tx
    .insert(wmsTables.salesOrderLines)
    .values({
      salesOrderId: seed.salesOrderId,
      variantId: source.variantId,
      productName: 'sample',
      quantity,
      unitPrice: 0,
      totalPrice: 0,
      channelOrderItemId: null,
      extraSendReason: 'sample',
    })
    .returning({ id: wmsTables.salesOrderLines.id });
  await w.logistics.lineCompositionManager.copyFrozen({ sourceLineId: seed.lineIds[0], targetLineId: line.id }, tx);
  const composition = await tx
    .select({
      skuId: wmsTables.salesOrderLineCompositions.skuId,
      qtyPerUnit: wmsTables.salesOrderLineCompositions.qtyPerUnit,
    })
    .from(wmsTables.salesOrderLineCompositions)
    .where(eq(wmsTables.salesOrderLineCompositions.salesOrderLineId, line.id));
  const opener = new ExchangeShipmentOpener(w.logistics.shipmentReservations, w.logistics.allocationSettler);
  await opener.open(tx, {
    salesOrderId: seed.salesOrderId,
    lines: [{ salesOrderLineId: line.id, variantId: source.variantId, quantity, composition }],
    recipientSnapshot: { name: 'IT', address1: 'x' },
    entrancePassword: null,
  });
  return line.id;
}

function operator(
  salesOrderId: string,
  sourceKey: string,
  lines?: Array<{ salesOrderLineId: string; quantity: number }>,
  alreadyRefundedAmount?: number,
): CancellationRequest {
  return {
    requester: { kind: 'operator', actorId: ADMIN_ID },
    actorRoles: ['admin'],
    salesOrderId,
    sourceKey,
    reasonCode: 'ADMIN_CANCEL',
    ...(lines ? { lines } : {}),
    ...(alreadyRefundedAmount !== undefined ? { alreadyRefundedAmount } : {}),
  };
}

async function channelRequestsOf(tx: DbTx, salesOrderId: string) {
  return tx
    .select({ id: wmsTables.salesOrderAmendments.id })
    .from(wmsTables.salesOrderAmendments)
    .where(
      and(
        eq(wmsTables.salesOrderAmendments.salesOrderId, salesOrderId),
        eq(wmsTables.salesOrderAmendments.reasonCode, CHANNEL_CANCEL_REQUEST_REASON),
      ),
    );
}

async function refundLinksOf(tx: DbTx, salesOrderId: string) {
  return tx
    .select({ id: wmsTables.businessLinks.id })
    .from(wmsTables.businessLinks)
    .where(
      and(
        eq(wmsTables.businessLinks.sourceId, salesOrderId),
        eq(wmsTables.businessLinks.relationName, 'cancellation_linked_wallet_refund'),
      ),
    );
}

async function cancellationsOf(tx: DbTx, salesOrderId: string) {
  return tx
    .select({ id: wmsTables.salesOrderCancellations.id })
    .from(wmsTables.salesOrderCancellations)
    .where(eq(wmsTables.salesOrderCancellations.salesOrderId, salesOrderId));
}

async function cancelledLinesOf(tx: DbTx, salesOrderId: string) {
  return tx
    .select({
      salesOrderLineId: wmsTables.salesOrderCancellationLines.salesOrderLineId,
      quantity: wmsTables.salesOrderCancellationLines.quantity,
    })
    .from(wmsTables.salesOrderCancellationLines)
    .where(eq(wmsTables.salesOrderCancellationLines.salesOrderId, salesOrderId));
}

async function itemsOf(tx: DbTx, salesOrderLineId: string) {
  return tx
    .select({ qty: wmsTables.fulfillmentOrderItems.qty, canceledQty: wmsTables.fulfillmentOrderItems.canceledQty })
    .from(wmsTables.fulfillmentOrderItems)
    .where(eq(wmsTables.fulfillmentOrderItems.salesOrderLineId, salesOrderLineId));
}

async function statusOf(tx: DbTx, salesOrderId: string) {
  const [so] = await tx
    .select({ status: wmsTables.salesOrders.status })
    .from(wmsTables.salesOrders)
    .where(eq(wmsTables.salesOrders.id, salesOrderId));
  return so.status;
}

async function outboxIds(tx: DbTx): Promise<Set<string>> {
  const rows = await tx.execute<{ id: string }>(drizzleSql`SELECT id::text AS id FROM event.outbox_events`);
  return new Set(Array.from(rows, (row) => row.id));
}

/** `before` 뒤에 생긴 outbox 이벤트 종류(중복 없이 정렬) */
async function newEventTypes(tx: DbTx, before: Set<string>): Promise<string[]> {
  const rows = await tx.execute<{ id: string; event_type: string }>(
    drizzleSql`SELECT id::text AS id, event_type FROM event.outbox_events`,
  );
  return [
    ...new Set(
      Array.from(rows)
        .filter((row) => !before.has(row.id))
        .map((row) => row.event_type),
    ),
  ].sort();
}

describeIfDb('더한 줄만 고른 운영자 취소 — 돈 없는 취소 (K7, CS 허브 PR2c, DB integration, rollback-only)', () => {
  jest.setTimeout(180_000);
  const { sql, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it('cancels only core-added lines without money on a medusa order', async () => {
    await inRollbackTx(db, async (tx) => {
      const wallet = walletMock();
      const w = wireCancelRequest(tx, { walletRefundClient: wallet.client });
      const seed = await seedPaidOrder(tx, w, 'medusa');
      const added = await addCoreAddedLine(tx, w, seed, 2);
      const before = await outboxIds(tx);

      const outcome = await w.cancellation.request(
        operator(seed.salesOrderId, 'k-money-free-medusa', [{ salesOrderLineId: added, quantity: 2 }]),
      );

      expect(outcome).toEqual({ kind: 'applied', scope: 'partial', refund: { refundStatus: REFUND_NOT_REQUIRED } });
      expect(await channelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await refundLinksOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual([{ salesOrderLineId: added, quantity: 2 }]);
      expect(await itemsOf(tx, added)).toEqual([{ qty: 2, canceledQty: 2 }]);
      expect(await statusOf(tx, seed.salesOrderId)).toBe('confirmed');
      expect(await newEventTypes(tx, before)).toEqual(MANUAL_PARTIAL_CANCEL_EVENT_TYPES);
      expect(wallet.refundByIntent).not.toHaveBeenCalled();
    });
  });

  it('cancels only core-added lines without money on a manual order', async () => {
    await inRollbackTx(db, async (tx) => {
      const wallet = walletMock();
      const w = wireCancelRequest(tx, { walletRefundClient: wallet.client });
      const seed = await seedPaidOrder(tx, w, '3pl');
      const added = await addCoreAddedLine(tx, w, seed, 2);
      const before = await outboxIds(tx);

      const outcome = await w.cancellation.request(
        operator(seed.salesOrderId, 'k-money-free-manual', [{ salesOrderLineId: added, quantity: 2 }]),
      );

      expect(outcome).toEqual({ kind: 'applied', scope: 'partial', refund: { refundStatus: REFUND_NOT_REQUIRED } });
      expect(await refundLinksOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual([{ salesOrderLineId: added, quantity: 2 }]);
      expect(await itemsOf(tx, added)).toEqual([{ qty: 2, canceledQty: 2 }]);
      expect(await statusOf(tx, seed.salesOrderId)).toBe('confirmed');
      expect(await newEventTypes(tx, before)).toEqual(MANUAL_PARTIAL_CANCEL_EVENT_TYPES);
      expect(wallet.refundByIntent).not.toHaveBeenCalled();
    });
  });

  it('cancels a core-added line of a marketplace order', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx, { walletRefundClient: walletMock().client });
      const seed = await seedChannelOrder(tx, w, { withFo: true, salesChannel: 'naver' });
      const added = await addCoreAddedLine(tx, w, seed, 1);
      const before = await outboxIds(tx);

      const outcome = await w.cancellation.request(
        operator(seed.salesOrderId, 'k-money-free-naver', [{ salesOrderLineId: added, quantity: 1 }]),
      );

      expect(outcome).toEqual({ kind: 'applied', scope: 'partial', refund: { refundStatus: REFUND_NOT_REQUIRED } });
      expect(await channelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await refundLinksOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual([{ salesOrderLineId: added, quantity: 1 }]);
      expect(await itemsOf(tx, added)).toEqual([{ qty: 1, canceledQty: 1 }]);
      expect(await newEventTypes(tx, before)).toEqual(MANUAL_PARTIAL_CANCEL_EVENT_TYPES);
    });
  });

  it('keeps the channel path for a mix of bought and core-added lines', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx, { walletRefundClient: walletMock().client });
      const seed = await seedPaidOrder(tx, w, 'medusa');
      const added = await addCoreAddedLine(tx, w, seed, 1);
      const before = await outboxIds(tx);

      const request = w.cancellation.request(
        operator(seed.salesOrderId, 'k-mixed', [
          { salesOrderLineId: seed.lineIds[0], quantity: 1 },
          { salesOrderLineId: added, quantity: 1 },
        ]),
      );

      await expect(request).rejects.toBeInstanceOf(BadRequestError);
      await expect(request).rejects.toThrow('채널 줄 번호가 없는 줄은 채널에 취소를 요청할 수 없습니다');
      expect(await channelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await refundLinksOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await itemsOf(tx, added)).toEqual([{ qty: 1, canceledQty: 0 }]);
      expect(await newEventTypes(tx, before)).toEqual([]);
    });
  });

  it('keeps the channel path for a core-added line that carries a price', async () => {
    await inRollbackTx(db, async (tx) => {
      const wallet = walletMock();
      const w = wireCancelRequest(tx, { walletRefundClient: wallet.client });
      const seed = await seedPaidOrder(tx, w, 'medusa');
      const added = await addCoreAddedLine(tx, w, seed, 1);
      // 0원 불변식을 생성기 밖에서 깬 줄 — 값이 붙은 더한 줄은 환불을 건너뛰는 돈 없는 취소로 가면 안 된다
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ totalPrice: 1000 })
        .where(eq(wmsTables.salesOrderLines.id, added));
      const before = await outboxIds(tx);

      const request = w.cancellation.request(
        operator(seed.salesOrderId, 'k-priced-added', [{ salesOrderLineId: added, quantity: 1 }]),
      );

      await expect(request).rejects.toBeInstanceOf(BadRequestError);
      await expect(request).rejects.toThrow('채널 줄 번호가 없는 줄은 채널에 취소를 요청할 수 없습니다');
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await itemsOf(tx, added)).toEqual([{ qty: 1, canceledQty: 0 }]);
      expect(await newEventTypes(tx, before)).toEqual([]);
      expect(wallet.refundByIntent).not.toHaveBeenCalled();
    });
  });

  it('takes core-added lines along in a full cancel', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx, { walletRefundClient: walletMock().client });
      const seed = await seedPaidOrder(tx, w, '3pl');
      const added = await addCoreAddedLine(tx, w, seed, 2);

      const outcome = await w.cancellation.request(operator(seed.salesOrderId, 'k-full-with-added'));

      // 전체 취소는 지금 경로 그대로 — 돈이 걸린 취소라 환불 결정 대기가 남는다
      expect(outcome).toEqual({ kind: 'applied', scope: 'full', refund: { refundStatus: 'manual_pending' } });
      expect(await statusOf(tx, seed.salesOrderId)).toBe('cancelled');
      expect(await itemsOf(tx, added)).toEqual([{ qty: 2, canceledQty: 2 }]);
      expect(await cancelledLinesOf(tx, seed.salesOrderId)).toEqual(
        expect.arrayContaining([{ salesOrderLineId: added, quantity: 2 }]),
      );
      // 더한 줄을 담은 작성 중 상자는 남은 몫이 없다
      const openBoxLines = await tx
        .select({ qty: wmsTables.shipmentLines.qty })
        .from(wmsTables.shipmentLines)
        .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(
          and(eq(wmsTables.fulfillmentOrderItems.salesOrderLineId, added), eq(wmsTables.shipments.status, 'draft')),
        );
      expect(openBoxLines.filter((line) => line.qty > 0)).toEqual([]);
    });
  });

  it('refuses an already refunded amount on a money-free cancel', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx, { walletRefundClient: walletMock().client });
      const seed = await seedPaidOrder(tx, w, 'medusa');
      const added = await addCoreAddedLine(tx, w, seed, 1);

      await expect(
        w.cancellation.request(
          operator(seed.salesOrderId, 'k-money-free-offset', [{ salesOrderLineId: added, quantity: 1 }], 500),
        ),
      ).rejects.toThrow(new BadRequestError('더한 줄의 취소엔 이미 돌려준 금액을 적지 않습니다'));
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(0);
      expect(await channelRequestsOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });

  it('replays a money-free cancel', async () => {
    await inRollbackTx(db, async (tx) => {
      const w = wireCancelRequest(tx, { walletRefundClient: walletMock().client });
      const seed = await seedPaidOrder(tx, w, 'medusa');
      const added = await addCoreAddedLine(tx, w, seed, 1);
      const intent = operator(seed.salesOrderId, 'k-money-free-twice', [{ salesOrderLineId: added, quantity: 1 }]);

      await w.cancellation.request(intent);
      const second = await w.cancellation.request(intent);

      expect(second).toEqual({ kind: 'replayed' });
      expect(await cancellationsOf(tx, seed.salesOrderId)).toHaveLength(1);
      expect(await refundLinksOf(tx, seed.salesOrderId)).toHaveLength(0);
    });
  });
});
