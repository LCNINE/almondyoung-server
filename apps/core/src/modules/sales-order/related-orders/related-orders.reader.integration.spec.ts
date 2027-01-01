import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { eq, sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { NotFoundError } from '@app/shared';
import { wmsSchema, wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import { makeDbService } from '../../fulfillment/services/__support__';
import { seedOrder } from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { RelatedOrdersReader } from './related-orders.reader';
import { relatedOrdersSql } from './related-orders.sql';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
class Rollback extends Error {}

describeIfDb('같은 고객의 다른 주문 (PostgreSQL integration)', () => {
  jest.setTimeout(60_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let reader: RelatedOrdersReader;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 2 });
    db = drizzle(client, { schema: wmsSchema });
    reader = new RelatedOrdersReader(makeDbService(db));
  });
  afterAll(async () => {
    await client.end();
  });

  const rollback = (run: (tx: DbTx) => Promise<void>) =>
    expect(
      db.transaction(async (rawTx) => {
        await run(rawTx as unknown as DbTx);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

  const order = async (tx: DbTx, patch: Partial<typeof wmsTables.salesOrders.$inferInsert>) => {
    const { salesOrderId } = await seedOrder(tx);
    await tx.update(wmsTables.salesOrders).set(patch).where(eq(wmsTables.salesOrders.id, salesOrderId));
    return salesOrderId;
  };

  it('자사몰 회원에서 채널 비회원으로, 채널에서 자사몰로 모두 찾는다', async () => {
    await rollback(async (tx) => {
      const phone = `010${String(Date.now()).slice(-8)}`;
      const customerId = randomUUID();
      const member = await order(tx, { customerId, customerPhone: phone });
      const sameMember = await order(tx, { customerId, customerPhone: phone });
      const channel = await order(tx, { customerId: null, customerPhone: phone });

      const memberPage = await reader.page(member, undefined, tx);
      expect(memberPage.items.some((item) => item.salesOrderId === member)).toBe(false);
      expect(memberPage.items).toEqual(
        expect.arrayContaining([expect.objectContaining({ salesOrderId: channel, matchedBy: 'phone' })]),
      );
      expect(memberPage.items.filter((item) => item.salesOrderId === sameMember)).toEqual([
        expect.objectContaining({ matchedBy: 'customer' }),
      ]);
      expect((await reader.page(channel, undefined, tx)).items).toEqual(
        expect.arrayContaining([expect.objectContaining({ salesOrderId: member, matchedBy: 'phone' })]),
      );
    });
  });

  it('없는 원 주문은 404로 거절한다', async () => {
    await rollback(async (tx) => {
      await expect(reader.page(randomUUID(), undefined, tx)).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  it('안심번호라도 회원 주문은 보이고, 전화로 찾지 못한 까닭을 함께 낸다', async () => {
    await rollback(async (tx) => {
      const customerId = randomUUID();
      const base = await order(tx, { customerId, customerPhone: '050-1234-5678' });
      const member = await order(tx, { customerId });
      await order(tx, { customerPhone: '050-1234-5678' });

      const page = await reader.page(base, undefined, tx);
      expect(page.phoneMatchUnavailable).toBe('masked');
      expect(page.items.map((item) => item.salesOrderId)).toEqual([member]);
      expect(page.items[0].matchedBy).toBe('customer');
    });
  });

  it('부분 가림 연락처가 같은 주문은 묶지 않고 가려짐으로 알린다', async () => {
    await rollback(async (tx) => {
      const phone = '010-12**-5678';
      const base = await order(tx, { customerPhone: phone });
      await order(tx, { customerPhone: phone });

      const page = await reader.page(base, undefined, tx);
      expect(page.items).toEqual([]);
      expect(page.phoneMatchUnavailable).toBe('masked');
    });
  });

  it('같은 시각 여러 건과 같은 밀리초 안의 다른 마이크로초를 커서로 빠짐없이 잇는다', async () => {
    await rollback(async (tx) => {
      const customerId = randomUUID();
      const base = await order(tx, { customerId });
      const ids: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const id = await order(tx, { customerId });
        ids.push(id);
        await tx.execute(sql`
          UPDATE ${wmsTables.salesOrders}
             SET order_date = ${i === 11 ? '2026-12-29T02:43:21.123455Z' : '2026-12-29T02:43:21.123456Z'}::timestamptz
           WHERE id = ${id}::uuid
        `);
      }

      const first = await reader.page(base, undefined, tx);
      expect(first.items).toHaveLength(10);
      expect(first.nextCursor).not.toBeNull();
      const second = await reader.page(base, first.nextCursor ?? undefined, tx);
      expect(second.items).toHaveLength(2);
      expect(second.nextCursor).toBeNull();
      expect([...first.items, ...second.items].map((item) => item.salesOrderId).sort()).toEqual(ids.sort());
    });
  });

  it('회원 갈래와 정규화 전화 갈래가 각각 색인을 탈 수 있다', async () => {
    await rollback(async (tx) => {
      const id = await order(tx, { customerId: randomUUID(), customerPhone: '010-1234-5678' });
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);

      const plan = (await tx.execute(sql`EXPLAIN (FORMAT TEXT) ${relatedOrdersSql(id, 11)}`)) as unknown as {
        'QUERY PLAN': string;
      }[];
      const text = plan.map((row) => row['QUERY PLAN']).join('\n');

      expect(text).toContain('idx_sales_orders_related_customer');
      expect(text).toContain('idx_sales_orders_related_phone');
    });
  });
});
