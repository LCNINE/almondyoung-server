import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import {
  seedChannelOrder,
  wireCancelRequestWithDb,
} from '../../sales-order/channel-cancel-request/__support__/cancel-request.fixtures';
import { StoreSalesOrdersService } from '../../sales-order/services/store-sales-orders.service';
import { WalletRefundClient } from '../../sales-order/services/wallet-refund.client';
import { makeDb, makeDbService } from '../services/__support__';
import { loadHeldShipmentIds } from '../stock-hold/held-shipments';
import {
  LATE_REFUND_WATCH_MS,
  NOT_SENT_AFTER_MS,
  REFUND_HOLD_REASON,
  RELEASE_GRACE_MS,
  RefundWaitManager,
} from './refund-wait.manager';
import { RefundWaitRepository } from './refund-wait.repository';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const ACTOR = randomUUID();
const FO = wmsTables.fulfillmentOrders;
const WAIT = wmsTables.salesOrderRefundWaits;

describeIfDb('전액 환불이 끝나기를 기다리는 주문 (격리 DB)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let manager: RefundWaitManager;
  let wiring: ReturnType<typeof wireCancelRequestWithDb>;
  const refundWaitState = jest.fn();
  const audit = jest.fn();

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    const dbService = makeDbService(db);
    wiring = wireCancelRequestWithDb(dbService);
    const store = new StoreSalesOrdersService(
      dbService,
      {} as WalletRefundClient,
      {} as never,
      {} as never,
      wiring.cancellation,
      wiring.refunds,
    );
    manager = new RefundWaitManager(
      dbService,
      new RefundWaitRepository(),
      { refundWaitState } as unknown as WalletRefundClient,
      store,
      { logUserActionRequired: audit } as unknown as AuditService,
    );
  });

  beforeEach(() => {
    refundWaitState.mockReset().mockResolvedValue('pending');
    audit.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await client.end();
  });

  async function paidOrder(opts: { withFo?: boolean; salesChannel?: 'medusa' | 'naver' } = {}) {
    const intentId = randomUUID();
    const seed = await db.transaction(async (tx) => {
      const seeded = await seedChannelOrder(tx as DbTx, wiring, {
        withFo: opts.withFo ?? true,
        salesChannel: opts.salesChannel,
      });
      await tx
        .update(wmsTables.salesOrders)
        .set({ walletIntentId: intentId })
        .where(eq(wmsTables.salesOrders.id, seeded.salesOrderId));
      return seeded;
    });
    return { ...seed, intentId };
  }

  /** 마지막 환불 요청이 유예 시간을 넘긴 것으로 만든다 */
  const passGrace = (salesOrderId: string) =>
    db
      .update(WAIT)
      .set({ lastRequestedAt: new Date(Date.now() - RELEASE_GRACE_MS - 1000) })
      .where(eq(WAIT.salesOrderId, salesOrderId));

  const boxesOf = async (salesOrderId: string) =>
    (
      await db
        .selectDistinct({ id: wmsTables.shipmentLines.shipmentId })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(eq(wmsTables.fulfillmentOrderItems.salesOrderId, salesOrderId))
    ).map((row) => row.id);
  const heldBoxes = async (ids: string[]) =>
    db.transaction(async (tx) => (await loadHeldShipmentIds(tx as DbTx, ids)).size);
  const holdsOf = (salesOrderId: string) =>
    db
      .select({ id: FO.id, until: FO.shipHoldUntil, reason: FO.shipHoldReason })
      .from(FO)
      .where(eq(FO.salesOrderId, salesOrderId));
  const orderStatus = async (id: string) =>
    (await db.select().from(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, id)))[0].status;
  const waitsOf = (salesOrderId: string) => db.select().from(WAIT).where(eq(WAIT.salesOrderId, salesOrderId));

  it('처리 중에는 배치에 넣지 못하고, 환불이 끝나면 주문을 취소한다', async () => {
    const order = await paidOrder();
    const boxes = await boxesOf(order.salesOrderId);
    expect(boxes.length).toBeGreaterThan(0);
    expect(await heldBoxes(boxes)).toBe(0);

    expect(await manager.start(order.intentId, ACTOR)).toMatchObject({ outcome: null, held: true, runningBatches: [] });
    expect(await heldBoxes(boxes)).toBe(boxes.length);

    expect(await manager.check(order.intentId)).toMatchObject({ refundState: 'pending', outcome: null, held: true });
    expect(await orderStatus(order.salesOrderId)).toBe('confirmed');

    refundWaitState.mockResolvedValue('completed');
    await manager.settleDue(new Date(Date.now() + 1000));
    expect(await orderStatus(order.salesOrderId)).toBe('cancelled');
    expect(await manager.view(order.intentId)).toMatchObject({ outcome: 'cancelled', held: false });
    // 다시 확인해도 취소 요청은 하나다
    await manager.check(order.intentId);
    const requests = await db
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, order.salesOrderId));
    expect(requests).toHaveLength(1);
  });

  it('두 번 시작해도 기록은 하나고, 화면과 크론이 동시에 끝내도 취소는 한 번이다', async () => {
    const order = await paidOrder();
    await Promise.all([manager.start(order.intentId, ACTOR), manager.start(order.intentId, ACTOR)]);
    expect(await waitsOf(order.salesOrderId)).toHaveLength(1);

    refundWaitState.mockResolvedValue('completed');
    await Promise.all([manager.check(order.intentId), manager.settleDue(new Date(Date.now() + 1000))]);
    await manager.check(order.intentId);
    expect(await orderStatus(order.salesOrderId)).toBe('cancelled');
    expect(await waitsOf(order.salesOrderId)).toMatchObject([{ outcome: 'cancelled' }]);
    const requests = await db
      .select()
      .from(wmsTables.salesOrderAmendments)
      .where(eq(wmsTables.salesOrderAmendments.salesOrderId, order.salesOrderId));
    expect(requests).toHaveLength(1);
  });

  it('실패하면 보류를 남기고, 사람이 그만두면 풀린다', async () => {
    const order = await paidOrder();
    await manager.start(order.intentId, ACTOR);
    refundWaitState.mockResolvedValue('failed');
    expect(await manager.check(order.intentId)).toMatchObject({ refundState: 'failed', outcome: null, held: true });

    await passGrace(order.salesOrderId);
    expect(await manager.release(order.intentId, ACTOR)).toMatchObject({ outcome: 'released', held: false });
    expect(await holdsOf(order.salesOrderId)).toMatchObject([{ until: null, reason: null }]);
    expect(await orderStatus(order.salesOrderId)).toBe('confirmed');
  });

  it.each(['pending', 'unknown', 'completed'])('환불이 %s 면 그만둘 수 없다', async (state) => {
    const order = await paidOrder();
    await manager.start(order.intentId, ACTOR);
    refundWaitState.mockResolvedValue(state);
    await expect(manager.release(order.intentId, ACTOR)).rejects.toThrow();
    expect(await holdsOf(order.salesOrderId)).toMatchObject([{ reason: REFUND_HOLD_REASON }]);
  });

  it('보낸 환불이 없으면 잠시 뒤 보류를 풀고, 상태를 모르면 풀지 않는다', async () => {
    const order = await paidOrder();
    await manager.start(order.intentId, ACTOR);
    refundWaitState.mockResolvedValue('not_sent');
    expect(await manager.check(order.intentId)).toMatchObject({ outcome: null, held: true });

    await db
      .update(WAIT)
      .set({ lastRequestedAt: new Date(Date.now() - NOT_SENT_AFTER_MS - 1000) })
      .where(eq(WAIT.salesOrderId, order.salesOrderId));
    refundWaitState.mockResolvedValue('unknown');
    expect(await manager.check(order.intentId)).toMatchObject({ outcome: null, held: true });
    refundWaitState.mockResolvedValue('not_sent');
    expect(await manager.check(order.intentId)).toMatchObject({ outcome: 'not_sent', held: false });
  });

  it('사람이 먼저 건 보류는 그대로 두고, 사람이 푼 보류는 다시 걸지 않는다', async () => {
    const byPerson = await paidOrder();
    await db
      .update(FO)
      .set({ shipHoldUntil: new Date('2999-01-01T00:00:00Z'), shipHoldReason: '고객 요청', shipHoldSetAt: new Date() })
      .where(eq(FO.salesOrderId, byPerson.salesOrderId));
    await manager.start(byPerson.intentId, ACTOR);
    refundWaitState.mockResolvedValue('failed');
    await passGrace(byPerson.salesOrderId);
    await manager.release(byPerson.intentId, ACTOR);
    expect(await holdsOf(byPerson.salesOrderId)).toMatchObject([{ reason: '고객 요청' }]);

    const lifted = await paidOrder();
    refundWaitState.mockResolvedValue('pending');
    await manager.start(lifted.intentId, ACTOR);
    await db
      .update(FO)
      .set({ shipHoldUntil: null, shipHoldReason: null, shipHoldSetAt: null })
      .where(eq(FO.salesOrderId, lifted.salesOrderId));
    await manager.check(lifted.intentId);
    expect(await holdsOf(lifted.salesOrderId)).toMatchObject([{ until: null }]);
  });

  it('배치에 든 상자는 못 멈췄다고 알리고, 보류는 걸어 두어 빠진 뒤 다시 들어가지 못한다', async () => {
    const order = await paidOrder();
    const [box] = await boxesOf(order.salesOrderId);
    const [batch] = await db
      .insert(wmsTables.outboundBatches)
      .values({ batchNumber: `wait-${randomUUID()}`, warehouseId: order.warehouseId, pickingMethod: 'individual' })
      .returning();
    await db.insert(wmsTables.outboundBatchWorkItems).values({ batchId: batch.id, shipmentId: box });

    expect(await manager.start(order.intentId, ACTOR)).toMatchObject({
      held: true,
      runningBatches: [{ id: batch.id, batchNumber: batch.batchNumber }],
    });
    expect(await heldBoxes([box])).toBe(1);
  });

  it('방금 누른 환불이 아직 안 보이면 다른 사람이 보류를 풀지 못한다', async () => {
    const order = await paidOrder();
    await manager.start(order.intentId, ACTOR);
    for (const state of ['not_sent', 'failed']) {
      refundWaitState.mockResolvedValue(state);
      await expect(manager.release(order.intentId, ACTOR)).rejects.toThrow('2분 뒤');
    }

    await passGrace(order.salesOrderId);
    expect(await manager.release(order.intentId, ACTOR)).toMatchObject({ outcome: 'released', held: false });
  });

  it('보류를 푼 뒤 환불이 늦게 나가면 다시 멈추고, 끝나면 취소한다', async () => {
    const order = await paidOrder();
    await manager.start(order.intentId, ACTOR);
    refundWaitState.mockResolvedValue('failed');
    await passGrace(order.salesOrderId);
    await manager.release(order.intentId, ACTOR);
    expect(await manager.check(order.intentId)).toMatchObject({ outcome: 'released', held: false });

    refundWaitState.mockResolvedValue('pending');
    await manager.settleDue(new Date(Date.now() + 10 * 60_000));
    expect(await manager.view(order.intentId)).toMatchObject({ outcome: null, refundState: 'pending', held: true });

    refundWaitState.mockResolvedValue('completed');
    expect(await manager.check(order.intentId)).toMatchObject({ outcome: 'cancelled' });
    expect(await orderStatus(order.salesOrderId)).toBe('cancelled');
    expect(await waitsOf(order.salesOrderId)).toMatchObject([{ nextCheckAt: null }]);
  });

  it('보류를 푼 지 하루가 지나면 더 보지 않고, 새 기다림이 열려 있으면 옛 기록을 다시 열지 않는다', async () => {
    const old = await paidOrder();
    await manager.start(old.intentId, ACTOR);
    refundWaitState.mockResolvedValue('failed');
    await passGrace(old.salesOrderId);
    await manager.release(old.intentId, ACTOR);
    await db
      .update(WAIT)
      .set({ closedAt: new Date(Date.now() - LATE_REFUND_WATCH_MS - 1000) })
      .where(eq(WAIT.salesOrderId, old.salesOrderId));
    await manager.check(old.intentId);
    expect(await waitsOf(old.salesOrderId)).toMatchObject([{ outcome: 'released', nextCheckAt: null }]);

    const again = await paidOrder();
    await manager.start(again.intentId, ACTOR);
    await passGrace(again.salesOrderId);
    await manager.release(again.intentId, ACTOR);
    await manager.start(again.intentId, ACTOR);
    refundWaitState.mockResolvedValue('pending');
    await manager.settleDue(new Date(Date.now() + 10 * 60_000));
    const rows = await waitsOf(again.salesOrderId);
    expect(rows.filter((row) => row.outcome === null)).toHaveLength(1);
    expect(rows.filter((row) => row.outcome === 'released')).toMatchObject([{ nextCheckAt: null }]);
  });

  it('기다리는 동안에는 출고주문을 새로 만들지 않는다고 답한다', async () => {
    const order = await paidOrder({ withFo: false });
    const waiting = () =>
      db.transaction((tx) => wiring.logistics.backlog.isWaitingForFullRefund(order.salesOrderId, tx as DbTx));
    expect(await waiting()).toBe(false);
    await manager.start(order.intentId, ACTOR);
    expect(await waiting()).toBe(true);
    refundWaitState.mockResolvedValue('failed');
    await passGrace(order.salesOrderId);
    await manager.release(order.intentId, ACTOR);
    expect(await waiting()).toBe(false);
  });

  it('출고주문이 나중에 생겨도 다음 확인에서 멈춘다', async () => {
    const order = await paidOrder({ withFo: false });
    expect(await manager.start(order.intentId, ACTOR)).toMatchObject({ held: false });
    await db.transaction(async (tx) => {
      await wiring.logistics.fulfillments.create(
        { salesOrderId: order.salesOrderId, warehouseId: order.warehouseId },
        tx as DbTx,
      );
    });
    expect(await manager.check(order.intentId)).toMatchObject({ held: true });
  });

  it('주문 취소가 거절되면 보류와 까닭을 남기고 다시 시도한다', async () => {
    const order = await paidOrder();
    await manager.start(order.intentId, ACTOR);
    await db
      .update(wmsTables.salesOrders)
      .set({ status: 'timeout' })
      .where(eq(wmsTables.salesOrders.id, order.salesOrderId));
    refundWaitState.mockResolvedValue('completed');
    const failed = await manager.check(order.intentId);
    expect(failed).toMatchObject({ outcome: null, held: true, refundState: 'completed' });
    expect(failed?.lastError).toContain('타임아웃');

    await db
      .update(wmsTables.salesOrders)
      .set({ status: 'confirmed' })
      .where(eq(wmsTables.salesOrders.id, order.salesOrderId));
    expect(await manager.check(order.intentId)).toMatchObject({ outcome: 'cancelled' });
  });

  it('주문이 없거나 이미 나갔거나 환불로 취소하지 않는 채널이면 기다리지 않는다', async () => {
    expect(await manager.start(randomUUID(), ACTOR)).toBeNull();
    const shipped = await paidOrder();
    await db
      .update(wmsTables.salesOrders)
      .set({ status: 'shipped' })
      .where(eq(wmsTables.salesOrders.id, shipped.salesOrderId));
    expect(await manager.start(shipped.intentId, ACTOR)).toBeNull();
    const market = await paidOrder({ salesChannel: 'naver' });
    expect(await manager.start(market.intentId, ACTOR)).toBeNull();
    expect(await holdsOf(market.salesOrderId)).toMatchObject([{ until: null }]);
  });
});
