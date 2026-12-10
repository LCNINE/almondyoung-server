import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, inArray } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { analyticsSchema, factCustomerOrders, factOrderEvents, factWalletRefunds } from '../../schema';
import { CustomerPurchaseFactsService } from './customer-purchase-facts.service';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --testPathPattern="customer-purchase-facts.service.integration"
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('CustomerPurchaseFactsService (실 Postgres)', () => {
  jest.setTimeout(60_000);

  const channel = `itest-${randomUUID().slice(0, 8)}`;
  const user = `itest-user-${randomUUID().slice(0, 8)}`;
  const refundIds: string[] = [];
  const otherChannel = `${channel}-b`;
  const eventIds: string[] = [];

  let sql: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof analyticsSchema>>;
  let service: CustomerPurchaseFactsService;

  const order = (externalOrderId: string, orderId = `wms-${externalOrderId}`) => ({
    salesChannel: channel,
    externalOrderId,
    orderId,
    customerId: user,
    walletIntentId: `intent-${externalOrderId}`,
    originalAmount: 10000,
    orderedAt: new Date('2030-01-01T01:00:00Z'),
  });
  const refund = (status: string) => {
    const refundId = `itest-refund-${randomUUID().slice(0, 8)}`;
    refundIds.push(refundId);
    return { refundId, intentId: 'intent-x', userId: user, amount: 3000, status, occurredAt: new Date('2030-01-02T01:00:00Z') };
  };

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: analyticsSchema });
    const dbService = {
      db,
      run: <T>(fn: (t: unknown) => Promise<T>, tx?: unknown): Promise<T> =>
        tx ? fn(tx) : (db.transaction((t) => fn(t)) as Promise<T>),
    } as unknown as DbService<typeof analyticsSchema>;
    service = new CustomerPurchaseFactsService(dbService);
  });

  afterAll(async () => {
    await db.delete(factCustomerOrders).where(eq(factCustomerOrders.salesChannel, channel));
    await db.delete(factCustomerOrders).where(eq(factCustomerOrders.salesChannel, otherChannel));
    if (refundIds.length > 0) await db.delete(factWalletRefunds).where(inArray(factWalletRefunds.refundId, refundIds));
    if (eventIds.length > 0) await db.delete(factOrderEvents).where(inArray(factOrderEvents.messageId, eventIds));
    await sql.end();
  });

  const ordersOf = () => db.select().from(factCustomerOrders).where(eq(factCustomerOrders.salesChannel, channel));

  /** 주문보다 먼저 소비돼 이벤트 표에만 남은 취소 — 취소 이벤트는 채널·주문번호를 payload 에만 싣는다. */
  const storeCancellation = async (orderId: string, payload: Record<string, unknown>) => {
    const messageId = randomUUID().replace(/-/g, '').slice(0, 26);
    eventIds.push(messageId);
    await db.insert(factOrderEvents).values({
      messageId,
      messageType: 'OrderCancelled',
      messageKind: 'event',
      correlationId: messageId,
      orderId,
      occurredAt: new Date('2030-01-05T00:00:00Z'),
      payload: { orderId, ...payload },
    });
  };

  it('records an order once even when OrderCreated is redelivered', async () => {
    await service.recordOrder(order('o-dup'));
    await service.recordOrder({ ...order('o-dup'), originalAmount: 99999 });
    const rows = (await ordersOf()).filter((row) => row.externalOrderId === 'o-dup');
    expect(rows).toHaveLength(1);
    expect(rows[0].originalAmount).toBe(10000);
  });

  it('marks the order cancelled by channel key', async () => {
    await service.recordOrder(order('o-cancel-key'));
    await service.markCancelled({
      salesChannel: channel,
      externalOrderId: 'o-cancel-key',
      orderId: 'other',
      cancelledAt: new Date('2030-01-03T00:00:00Z'),
    });
    const row = (await ordersOf()).find((r) => r.externalOrderId === 'o-cancel-key');
    expect(row?.cancelledAt).toEqual(new Date('2030-01-03T00:00:00Z'));
  });

  it('marks the order cancelled by order id when an old message has no channel key', async () => {
    await service.recordOrder(order('o-cancel-old', 'wms-old'));
    await service.markCancelled({ salesChannel: null, externalOrderId: null, orderId: 'wms-old', cancelledAt: new Date('2030-01-03T00:00:00Z') });
    const row = (await ordersOf()).find((r) => r.externalOrderId === 'o-cancel-old');
    expect(row?.cancelledAt).not.toBeNull();
  });

  it('does not cancel another channel order that shares the external order id', async () => {
    await service.recordOrder(order('o-shared', 'wms-shared-a'));
    await service.recordOrder({ ...order('o-shared', 'wms-shared-b'), salesChannel: otherChannel });
    await service.markCancelled({
      salesChannel: channel,
      externalOrderId: 'o-shared',
      orderId: 'wms-shared-a',
      cancelledAt: new Date('2030-01-03T00:00:00Z'),
    });
    const other = await db.select().from(factCustomerOrders).where(eq(factCustomerOrders.salesChannel, otherChannel));
    expect(other[0].cancelledAt).toBeNull();
    expect((await ordersOf()).find((r) => r.externalOrderId === 'o-shared')?.cancelledAt).not.toBeNull();
  });

  it('applies a full cancellation that was consumed before the order', async () => {
    await storeCancellation('wms-early', { salesChannel: channel, externalOrderId: 'o-early', cancelledAt: '2030-01-04T00:00:00.000Z' });
    await service.recordOrder(order('o-early', 'wms-early'));
    const row = (await ordersOf()).find((r) => r.externalOrderId === 'o-early');
    expect(row?.cancelledAt).toEqual(new Date('2030-01-04T00:00:00Z'));
  });

  it('keeps the order when the early cancellation was partial', async () => {
    await storeCancellation('wms-early-part', {
      salesChannel: channel,
      externalOrderId: 'o-early-part',
      cancelledAt: '2030-01-04T00:00:00.000Z',
      cancelledLines: [{ channelOrderItemId: 'line-1', quantity: 1 }],
    });
    await service.recordOrder(order('o-early-part', 'wms-early-part'));
    expect((await ordersOf()).find((r) => r.externalOrderId === 'o-early-part')?.cancelledAt).toBeNull();
  });

  it('ignores an early cancellation from another channel', async () => {
    await storeCancellation('wms-x', { salesChannel: otherChannel, externalOrderId: 'o-early-other', cancelledAt: '2030-01-04T00:00:00.000Z' });
    await service.recordOrder(order('o-early-other', 'wms-early-other'));
    expect((await ordersOf()).find((r) => r.externalOrderId === 'o-early-other')?.cancelledAt).toBeNull();
  });

  it('matches an old cancellation without a channel by order id only', async () => {
    await service.recordOrder(order('o-old-shared', 'wms-old-a'));
    await service.recordOrder({ ...order('o-old-shared', 'wms-old-b'), salesChannel: otherChannel });
    await service.markCancelled({ salesChannel: null, externalOrderId: 'o-old-shared', orderId: 'wms-old-b', cancelledAt: new Date('2030-01-03T00:00:00Z') });
    expect((await ordersOf()).find((r) => r.externalOrderId === 'o-old-shared')?.cancelledAt).toBeNull();
    const other = await db.select().from(factCustomerOrders).where(eq(factCustomerOrders.externalOrderId, 'o-old-shared'));
    expect(other.find((r) => r.salesChannel === otherChannel)?.cancelledAt).not.toBeNull();
  });

  it('does not apply an early cancellation of another channel order that shares the order id', async () => {
    await storeCancellation('wms-same-id', { salesChannel: otherChannel, externalOrderId: 'o-other-ext', cancelledAt: '2030-01-04T00:00:00.000Z' });
    await service.recordOrder(order('o-same-id', 'wms-same-id'));
    expect((await ordersOf()).find((r) => r.externalOrderId === 'o-same-id')?.cancelledAt).toBeNull();
  });

  it('applies an early cancellation without a channel by order id', async () => {
    await storeCancellation('wms-early-old', { cancelledAt: '2030-01-04T00:00:00.000Z' });
    await service.recordOrder(order('o-early-old', 'wms-early-old'));
    expect((await ordersOf()).find((r) => r.externalOrderId === 'o-early-old')?.cancelledAt).toEqual(new Date('2030-01-04T00:00:00Z'));
  });

  it('ignores a refund event whose status is not SUCCEEDED', async () => {
    const failed = refund('FAILED');
    await service.recordRefund(failed);
    const rows = await db.select().from(factWalletRefunds).where(eq(factWalletRefunds.refundId, failed.refundId));
    expect(rows).toHaveLength(0);
  });

  it('records a refund once on redelivery', async () => {
    const succeeded = refund('SUCCEEDED');
    await service.recordRefund(succeeded);
    await service.recordRefund(succeeded);
    const rows = await db.select().from(factWalletRefunds).where(eq(factWalletRefunds.refundId, succeeded.refundId));
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(3000);
  });

  it('forgets the customer on permanent deletion but keeps amounts', async () => {
    await service.recordOrder(order('o-forget'));
    await service.forgetCustomer(user);
    const row = (await ordersOf()).find((r) => r.externalOrderId === 'o-forget');
    expect(row?.customerId).toBeNull();
    expect(row?.originalAmount).toBe(10000);
    const refunds = await db.select().from(factWalletRefunds).where(inArray(factWalletRefunds.refundId, refundIds));
    expect(refunds.every((r) => r.userId === null)).toBe(true);
  });
});
