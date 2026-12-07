import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { makeDb, inRollbackTx } from '../../fulfillment/services/__support__';
import { ChannelCancelRequestReader } from '../channel-cancel-request/channel-cancel-request.reader';
import { CHANNEL_CANCEL_REQUEST_REASON } from '../channel-cancel-request/channel-cancel-request.types';
import { SalesOrderDetailExtrasReader } from './sales-order-detail-extras.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

async function insertOrder(tx: DbTx): Promise<string> {
  const [so] = await tx
    .insert(wmsTables.salesOrders)
    .values({
      channelOrderId: `IT-${randomUUID().slice(0, 12)}`,
      salesChannel: 'medusa',
      status: 'confirmed',
      shippingAddress: { recipientName: 'RCPT', phone: '01000000000' },
      orderDate: new Date(),
    })
    .returning();

  return so.id;
}

async function insertCancelRequest(tx: DbTx, salesOrderId: string, createdAt: Date): Promise<string> {
  const [row] = await tx
    .insert(wmsTables.salesOrderAmendments)
    .values({
      salesOrderId,
      amendmentKind: 'commercial',
      reasonCode: CHANNEL_CANCEL_REQUEST_REASON,
      deltas: [],
      origin: 'channel',
      createdAt,
    })
    .returning();

  return row.id;
}

async function insertLink(tx: DbTx, salesOrderId: string, relationName: string, createdAt: Date): Promise<string> {
  const [row] = await tx
    .insert(wmsTables.businessLinks)
    .values({
      sourceType: 'sales_order',
      sourceId: salesOrderId,
      targetType: 'wallet_refund',
      targetId: randomUUID(),
      relationName,
      metadata: { refundStatus: 'requested' },
      occurredAt: createdAt,
      createdAt,
    })
    .returning();

  return row.id;
}

describeIfDb('SalesOrderDetailExtrasReader (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  const reader = new SalesOrderDetailExtrasReader();

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
  });
  afterAll(async () => {
    await client.end();
  });

  it('주문마다 가장 최근 채널 취소 요청 하나를 준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const a = await insertOrder(tx);
      const b = await insertOrder(tx);
      await insertCancelRequest(tx, a, new Date('2026-12-01T00:00:00Z'));
      const latest = await insertCancelRequest(tx, a, new Date('2026-12-02T00:00:00Z'));

      const byOrder = await reader.cancelRequests([a, b], tx);
      const single = await new ChannelCancelRequestReader().latestFor(a, tx);

      expect(byOrder.get(a)?.id).toBe(latest);
      expect(single?.id).toBe(latest);
      expect(byOrder.has(b)).toBe(false);
    });
  });

  it('주문마다 환불 링크만 모은다', async () => {
    await inRollbackTx(db, async (tx) => {
      const a = await insertOrder(tx);
      const b = await insertOrder(tx);
      await insertLink(tx, a, 'cancellation_linked_wallet_refund', new Date('2026-12-01T00:00:00Z'));
      await insertLink(tx, a, 'cancellation_linked_wallet_refund', new Date('2026-12-02T00:00:00Z'));
      await insertLink(tx, a, 'order_lifecycle_refund_collected', new Date('2026-12-02T00:00:00Z'));

      const byOrder = await reader.refundLinks([a, b], tx);

      expect(byOrder.get(a)).toHaveLength(2);
      expect(byOrder.get(a)?.[0]).toEqual(
        expect.objectContaining({
          relationName: 'cancellation_linked_wallet_refund',
          metadata: { refundStatus: 'requested' },
        }),
      );
      expect(byOrder.get(b) ?? []).toHaveLength(0);
    });
  });

  it('현장에서 빠지기를 기다리는 상자가 없으면 비어 있다', async () => {
    await inRollbackTx(db, async (tx) => {
      const a = await insertOrder(tx);

      expect((await reader.warehouseCancelPending([a], tx)).size).toBe(0);
    });
  });

  it('주문이 없으면 쿼리 없이 비어 있다', async () => {
    await inRollbackTx(db, async (tx) => {
      expect((await reader.cancelRequests([], tx)).size).toBe(0);
      expect((await reader.refundLinks([], tx)).size).toBe(0);
      expect((await reader.warehouseCancelPending([], tx)).size).toBe(0);
    });
  });
});
