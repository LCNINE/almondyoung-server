import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { like } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { analyticsSchema, factCustomerOrders, factOrderEvents, factOrderItems, factWalletRefunds } from '../../../schema';
import { OWN_MALL_CHANNEL } from './customer-flow.query';
import { RevenueAxisQuery } from './revenue-axis.query';

/**
 * 순매출에 이미 반영된 결제 환불. 2032년 날짜로 시드해 로컬 실데이터와 겹치지 않게 한다.
 *
 *   A 03-01 전량 취소(상품 100,000) + 결제 환불 103,000(배송비 3,000 포함) → 103,000
 *   B 03-02 환불 이벤트 20,000 + 결제 환불 20,000 → 20,000
 *   C 03-03 결제 환불 15,000, 주문 이벤트 없음(집계에 안 들어옴) → 0
 *   D 03-04 환불 이벤트 50,000 → 취소 + 결제 환불 50,000 → 50,000
 *   E 03-05 환불 이벤트 10,000 + 결제 환불 6,000·8,000 → 6,000 + 4,000
 *   F 03-06 취소 뒤에 온 환불 이벤트 30,000(집계가 건너뜀), 취소는 옛 내부 id 로만 → 전량 취소라 30,000
 *
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --testPathPattern="revenue-axis.query.integration" --runInBand
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('RevenueAxisQuery.getReflectedOrderRefunds (실 Postgres)', () => {
  jest.setTimeout(120_000);

  const prefix = `itg-${randomUUID().slice(0, 8)}`;
  const id = () => `IT${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00+09:00`);

  let sql: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof analyticsSchema>>;
  let query: RevenueAxisQuery;

  const order = (name: string, day: string, price: number) => {
    const externalOrderId = `${prefix}-ext-${name}`;
    const orderId = `${prefix}-int-${name}`;
    const intentId = `${prefix}-intent-${name}`;
    return {
      externalOrderId,
      orderId,
      intentId,
      customer: {
        salesChannel: OWN_MALL_CHANNEL,
        externalOrderId,
        orderId,
        customerId: `${prefix}-c`,
        walletIntentId: intentId,
        originalAmount: price,
        orderedAt: at(day, 9),
      },
      item: {
        messageId: id(),
        orderKey: externalOrderId,
        orderId,
        orderItemId: `${externalOrderId}-a`,
        salesChannel: OWN_MALL_CHANNEL,
        customerId: `${prefix}-c`,
        masterId: `${prefix}-m`,
        quantity: 1,
        totalPrice: price,
        occurredAt: at(day, 9),
      },
    };
  };
  const event = (type: 'OrderCancelled' | 'OrderRefundCreated', ref: string, createdAt: Date, amount?: number) => ({
    messageId: id(),
    messageType: type,
    messageKind: 'event',
    correlationId: id(),
    orderId: ref,
    occurredAt: createdAt,
    createdAt,
    payload: amount === undefined ? { orderId: ref } : { orderId: ref, amount },
  });
  const walletRefund = (intentId: string, amount: number, occurredAt: Date) => ({
    refundId: `${prefix}-r-${randomUUID().slice(0, 8)}`,
    intentId,
    amount,
    occurredAt,
  });

  beforeAll(async () => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: analyticsSchema });
    const dbService = { db } as unknown as DbService<typeof analyticsSchema>;
    query = new RevenueAxisQuery(dbService);

    const a = order('a', '2032-03-01', 100_000);
    const b = order('b', '2032-03-02', 40_000);
    const c = order('c', '2032-03-03', 30_000);
    const d = order('d', '2032-03-04', 50_000);
    const e = order('e', '2032-03-05', 60_000);
    const f = order('f', '2032-03-06', 30_000);
    const g = order('g', '2032-03-07', 50_000);
    const all = [a, b, c, d, e, f, g];

    await db.insert(factCustomerOrders).values(all.map((o) => o.customer));
    await db.insert(factOrderItems).values(all.map((o) => o.item));
    await db.insert(factOrderEvents).values([
      event('OrderCancelled', a.externalOrderId, at('2032-03-01', 10)),
      event('OrderRefundCreated', b.orderId, at('2032-03-02', 10), 20_000),
      event('OrderRefundCreated', d.orderId, at('2032-03-04', 10), 50_000),
      event('OrderCancelled', d.externalOrderId, at('2032-03-04', 11)),
      event('OrderRefundCreated', e.orderId, at('2032-03-04', 12), 10_000),
      event('OrderCancelled', f.orderId, at('2032-03-06', 10)),
      event('OrderRefundCreated', f.orderId, at('2032-03-06', 11), 30_000),
      {
        ...event('OrderCancelled', g.externalOrderId, at('2032-03-07', 10)),
        payload: { orderId: g.externalOrderId, stockRestorationResults: [{ orderItemId: `${g.externalOrderId}-a`, restoredQty: 1 }] },
      },
    ]);
    await db.insert(factWalletRefunds).values([
      walletRefund(a.intentId, 103_000, at('2032-03-01', 10)),
      walletRefund(b.intentId, 20_000, at('2032-03-02', 10)),
      walletRefund(c.intentId, 15_000, at('2032-03-03', 10)),
      walletRefund(d.intentId, 50_000, at('2032-03-04', 10)),
      walletRefund(e.intentId, 6_000, at('2032-03-04', 12)),
      walletRefund(e.intentId, 8_000, at('2032-03-05', 12)),
      walletRefund(f.intentId, 30_000, at('2032-03-06', 11)),
      walletRefund(g.intentId, 20_000, at('2032-03-07', 10)),
    ]);
  });

  afterAll(async () => {
    if (db) {
      await db.delete(factWalletRefunds).where(like(factWalletRefunds.refundId, `${prefix}-%`));
      await db.delete(factOrderEvents).where(like(factOrderEvents.orderId, `${prefix}-%`));
      await db.delete(factOrderItems).where(like(factOrderItems.orderKey, `${prefix}-%`));
      await db.delete(factCustomerOrders).where(like(factCustomerOrders.externalOrderId, `${prefix}-%`));
    }
    await sql?.end();
  });

  it('취소·환불로 이미 빠진 몫만 돌려주고, 전량 취소 주문은 배송비까지 반영된 것으로 본다', async () => {
    const rows = await query.getReflectedOrderRefunds('2032-03-01', '2032-03-07');

    expect(rows).toEqual([
      { day: '2032-03-01', amount: 103_000 },
      { day: '2032-03-02', amount: 20_000 },
      { day: '2032-03-04', amount: 56_000 },
      { day: '2032-03-05', amount: 4_000 },
      { day: '2032-03-06', amount: 30_000 },
    ]);
  });

  it('기간 앞의 환불도 순서 계산에는 쓰고, 결과에는 기간 안의 날만 낸다', async () => {
    const rows = await query.getReflectedOrderRefunds('2032-03-05', '2032-03-05');

    expect(rows).toEqual([{ day: '2032-03-05', amount: 4_000 }]);
  });
});
