import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, inArray } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { analyticsSchema, factCustomerOrders, factWalletRefunds } from '../../../schema';
import { CustomerPurchaseReader } from './customer-purchase.reader';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --testPathPattern="customer-purchase.reader.integration"
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('CustomerPurchaseReader (실 Postgres)', () => {
  jest.setTimeout(60_000);

  const channel = `itest-${randomUUID().slice(0, 8)}`;
  const user = `itest-user-${randomUUID().slice(0, 8)}`;
  const other = `itest-user-${randomUUID().slice(0, 8)}`;
  const tag = randomUUID().slice(0, 8);
  const refundIds = [`r1-${tag}`, `r2-${tag}`, `r3-${tag}`, `r4-${tag}`];

  let sql: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof analyticsSchema>>;
  let reader: CustomerPurchaseReader;

  beforeAll(async () => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: analyticsSchema });
    const dbService = {
      db,
      run: <T>(fn: (t: unknown) => Promise<T>, tx?: unknown): Promise<T> =>
        tx ? fn(tx) : (db.transaction((t) => fn(t)) as Promise<T>),
    } as unknown as DbService<typeof analyticsSchema>;
    reader = new CustomerPurchaseReader(dbService);

    // 환불이 주문보다 먼저 들어온 상태를 흉내낸다 — 환불 행을 먼저 넣는다.
    await db.insert(factWalletRefunds).values([
      { refundId: refundIds[0], intentId: `intent-a-${tag}`, userId: user, amount: 2000, occurredAt: new Date('2030-01-02T00:00:00Z') },
      { refundId: refundIds[1], intentId: `intent-a-${tag}`, userId: user, amount: 1000, occurredAt: new Date('2030-01-03T00:00:00Z') },
      { refundId: refundIds[2], intentId: `membership-${tag}`, userId: user, amount: 9900, occurredAt: new Date('2030-01-03T00:00:00Z') },
      { refundId: refundIds[3], intentId: `intent-c-${tag}`, userId: user, amount: 5000, occurredAt: new Date('2030-01-03T00:00:00Z') },
    ]);
    const base = { salesChannel: channel, customerId: user, originalAmount: 10000 };
    await db.insert(factCustomerOrders).values([
      // 2030-01-01 15:30 UTC = 2030-01-02 00:30 KST
      { ...base, externalOrderId: `a-${tag}`, orderId: `a-${tag}`, walletIntentId: `intent-a-${tag}`, orderedAt: new Date('2030-01-01T15:30:00Z') },
      { ...base, externalOrderId: `b-${tag}`, orderId: `b-${tag}`, walletIntentId: null, orderedAt: new Date('2030-01-05T01:00:00Z') },
      { ...base, externalOrderId: `c-${tag}`, orderId: `c-${tag}`, walletIntentId: `intent-c-${tag}`, orderedAt: new Date('2030-01-06T01:00:00Z'), cancelledAt: new Date('2030-01-06T02:00:00Z') },
      { ...base, customerId: other, externalOrderId: `d-${tag}`, orderId: `d-${tag}`, walletIntentId: null, orderedAt: new Date('2030-01-07T01:00:00Z') },
      { ...base, customerId: null, externalOrderId: `e-${tag}`, orderId: `e-${tag}`, walletIntentId: null, orderedAt: new Date('2030-01-07T01:00:00Z') },
    ]);
  });

  afterAll(async () => {
    await db.delete(factCustomerOrders).where(eq(factCustomerOrders.salesChannel, channel));
    await db.delete(factWalletRefunds).where(inArray(factWalletRefunds.refundId, refundIds));
    await sql.end();
  });

  it('attaches refunds that arrived before the order, ignores unrelated intents and cancelled orders', async () => {
    const rows = await reader.loadOrderRowsFor(user);

    expect(rows.sort((x, y) => x.orderedOnKst.localeCompare(y.orderedOnKst))).toEqual([
      { customerId: user, orderedOnKst: '2030-01-02', originalAmount: 10000, refundedAmount: 3000 },
      { customerId: user, orderedOnKst: '2030-01-05', originalAmount: 10000, refundedAmount: 0 },
    ]);
  });

  it('loads every customer but leaves out orders without a customer', async () => {
    const rows = (await reader.loadOrderRows()).filter((row) => row.customerId === user || row.customerId === other);

    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.customerId !== null)).toBe(true);
  });
});
