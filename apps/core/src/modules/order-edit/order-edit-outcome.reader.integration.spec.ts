import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { ForbiddenException } from '@nestjs/common';
import { DbTx, wmsTables } from '../inventory/schema/inventory.schema';
import { makeDb, makeDbService, seedSalesOrder } from '../fulfillment/services/__support__';
import { OrderEditOutcomeReader } from './order-edit-outcome.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('OrderEditOutcomeReader committed result', () => {
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  const actorId = randomUUID();
  const key = randomUUID();
  const audit = { logUserActionRequired: jest.fn(async () => undefined) };
  const tenant = { tenantId: () => 'tenant-test' };
  const checkpoints = { check: () => true };
  const dbService = Object.assign(makeDbService(db), { currentDatabaseKey: () => 'tenant-test' });
  const reader = new OrderEditOutcomeReader(
    dbService,
    tenant as never,
    checkpoints as never,
    audit as never,
    [
      { kind: 'recipient', permission: 'fulfillment.shipment.override_recipient' },
      { kind: 'cancel', permission: 'order.order.cancel' },
    ] as never,
  );

  afterAll(async () => {
    await client.end();
  });

  it('커밋된 명령을 별도 조회에서 읽고 다른 actor·주문·종류에는 숨긴다', async () => {
    let salesOrderId: string | null = null;

    try {
      const createdSalesOrderId = await db.transaction(async (tx) => {
        const trx = tx as unknown as DbTx;
        const seed = await seedSalesOrder(trx, { lines: [] });
        salesOrderId = seed.salesOrderId;

        const [amendment] = await trx
          .insert(wmsTables.salesOrderAmendments)
          .values({
            salesOrderId: seed.salesOrderId,
            amendmentKind: 'fulfillment_only',
            deltas: [],
            status: 'applied',
            createdBy: actorId,
          })
          .returning({ id: wmsTables.salesOrderAmendments.id });

        await trx.insert(wmsTables.fulfillmentCommandRequests).values({
          commandType: 'order_edit.apply',
          idempotencyKey: key,
          requestHash: 'a'.repeat(64),
          status: 'completed',
          resourceType: 'sales_order_amendment',
          resourceId: amendment.id,
          responseSnapshot: { kind: 'recipient', amendmentId: amendment.id },
          completedAt: new Date(),
        });
        return seed.salesOrderId;
      });

      const input = { salesOrderId: createdSalesOrderId, kind: 'recipient' as const, idempotencyKey: key };
      expect(await reader.read(input, { id: actorId, roles: ['master'] })).toEqual({
        state: 'applied',
        amendmentId: expect.any(String),
      });
      expect(await reader.read(input, { id: randomUUID(), roles: ['master'] })).toEqual({
        state: 'unknown',
        amendmentId: null,
      });
      expect(await reader.read({ ...input, salesOrderId: randomUUID() }, { id: actorId, roles: ['master'] })).toEqual({
        state: 'unknown',
        amendmentId: null,
      });
      expect(await reader.read({ ...input, kind: 'cancel' }, { id: actorId, roles: ['master'] })).toEqual({
        state: 'unknown',
        amendmentId: null,
      });

      const wrongDatabase = Object.assign(makeDbService(db), { currentDatabaseKey: () => 'another-tenant' });
      const blocked = new OrderEditOutcomeReader(
        wrongDatabase,
        tenant as never,
        checkpoints as never,
        audit as never,
        [{ kind: 'recipient', permission: 'fulfillment.shipment.override_recipient' }] as never,
      );
      await expect(blocked.read(input, { id: actorId, roles: ['master'] })).rejects.toBeInstanceOf(ForbiddenException);

      // 관문 명령이 롤백되고 커널 쪽 기록만 남은 경우의 축소 재현: 행 없음은 미실행이나 성공이 아니다.
      await db
        .delete(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key));
      expect(await reader.read(input, { id: actorId, roles: ['master'] })).toEqual({
        state: 'unknown',
        amendmentId: null,
      });
    } finally {
      await db
        .delete(wmsTables.fulfillmentCommandRequests)
        .where(eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, key));
      if (salesOrderId) {
        await db.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, salesOrderId));
      }
    }
  });
});
