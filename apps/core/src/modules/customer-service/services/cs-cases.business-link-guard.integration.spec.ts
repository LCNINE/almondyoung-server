import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { eq } from 'drizzle-orm';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { mergedSchema, type MergedSchema } from '../../../platform/database/merged-schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { csCases } from '../schema/customer-service.schema';
import { CsCasesService } from './cs-cases.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('일반 CS 주문 연결의 검사·삽입 경쟁 (격리 PostgreSQL)', () => {
  jest.setTimeout(30_000);
  const tenantId = 'cs-link-guard-test';
  const actorId = randomUUID();
  const customerId = randomUUID();
  const otherId = randomUUID();
  const client = postgres(DATABASE_URL as string, { max: 3 });
  const db: PostgresJsDatabase<MergedSchema> = drizzle(client, { schema: mergedSchema });
  const dbService = {
    db,
    run: (fn: (tx: unknown) => Promise<unknown>, tx?: unknown) => (tx ? fn(tx) : db.transaction(fn as never)),
    currentDatabaseKey: () => tenantId,
  } as unknown as DbService<MergedSchema>;
  const service = new CsCasesService(dbService, { tenantId: () => tenantId } as never);
  let caseId: string;
  let orderId: string;

  beforeEach(async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 사례', customerId, createdBy: actorId })
      .returning({ id: csCases.id });
    caseId = csCase.id;
    const [order] = await db
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `CS-GUARD-${randomUUID()}`,
        salesChannel: 'medusa',
        status: 'pending',
        customerId,
        shippingAddress: {},
        orderDate: new Date('2026-12-10T00:00:00Z'),
      })
      .returning({ id: wmsTables.salesOrders.id });
    orderId = order.id;
  });

  afterEach(async () => {
    await db.delete(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, caseId));
    await db.delete(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.targetId, caseId));
    await db.delete(csCases).where(eq(csCases.id, caseId));
    await db.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, orderId));
  });

  afterAll(async () => {
    await client.end();
  });

  it('returns one existing link for two concurrent calls on the same pair', async () => {
    const dto = { target: { type: 'sales_order', id: orderId }, relationName: 'opened_for_sales_order' };
    const results = await Promise.all([
      service.createBusinessLink(caseId, dto, undefined, actorId),
      service.createBusinessLink(caseId, dto, undefined, actorId),
    ]);
    const links = await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, caseId));

    expect(results[0].id).toBe(results[1].id);
    expect(links).toHaveLength(1);
  });

  it('rejects a different relation for the same pair without inserting another link', async () => {
    const target = { type: 'sales_order', id: orderId };
    await service.createBusinessLink(caseId, { target, relationName: 'opened_for_sales_order' }, undefined, actorId);

    await expect(
      service.createBusinessLink(caseId, { target, relationName: 'other_relation' }, undefined, actorId),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, caseId)),
    ).toHaveLength(1);
  });

  it('replays each historical relation when a case and order already have two', async () => {
    const target = { type: 'sales_order', id: orderId };
    const first = await service.createBusinessLink(
      caseId,
      { target, relationName: 'opened_for_sales_order' },
      undefined,
      actorId,
    );
    const [second] = await db
      .insert(wmsTables.businessLinks)
      .values({
        sourceType: 'cs_case',
        sourceId: caseId,
        targetType: 'sales_order',
        targetId: orderId,
        relationName: 'follow_up',
      })
      .returning({ id: wmsTables.businessLinks.id });

    const firstReplay = await service.createBusinessLink(
      caseId,
      { target, relationName: 'opened_for_sales_order' },
      undefined,
      actorId,
    );
    const secondReplay = await service.createBusinessLink(
      caseId,
      { target, relationName: 'follow_up' },
      undefined,
      actorId,
    );

    expect(firstReplay.id).toBe(first.id);
    expect(secondReplay.id).toBe(second.id);
  });

  it('keeps different relations to a non-order target as separate links', async () => {
    const target = { type: 'wallet_refund', externalRef: 'synthetic-refund' };
    const first = await service.createBusinessLink(caseId, { target, relationName: 'related' });
    const second = await service.createBusinessLink(caseId, { target, relationName: 'follow_up' });

    expect(first.id).not.toBe(second.id);
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, caseId)),
    ).toHaveLength(2);
  });

  it('keeps repeated non-order links with the same relation as separate records', async () => {
    const target = { type: 'wallet_refund', externalRef: 'synthetic-refund' };
    const first = await service.createBusinessLink(caseId, {
      target,
      relationName: 'related',
      metadata: { note: 'first' },
    });
    const second = await service.createBusinessLink(caseId, {
      target,
      relationName: 'related',
      metadata: { note: 'second' },
    });

    expect(first.id).not.toBe(second.id);
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, caseId)),
    ).toHaveLength(2);
  });

  it.each(['order_customer', 'case_creator'] as const)(
    'does not insert a link when %s changes before the locked read',
    async (changed) => {
      let signalLocked!: () => void;
      let releaseChange!: () => void;
      const locked = new Promise<void>((resolve) => {
        signalLocked = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        releaseChange = resolve;
      });
      const change = db.transaction(async (tx) => {
        if (changed === 'order_customer') {
          await tx
            .update(wmsTables.salesOrders)
            .set({ customerId: otherId })
            .where(eq(wmsTables.salesOrders.id, orderId));
        } else {
          await tx.update(csCases).set({ createdBy: otherId }).where(eq(csCases.id, caseId));
        }
        signalLocked();
        await hold;
      });
      await locked;

      const link = service
        .createBusinessLink(
          caseId,
          { target: { type: 'sales_order', id: orderId }, relationName: 'opened_for_sales_order' },
          undefined,
          actorId,
        )
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      try {
        await new Promise((resolve) => setTimeout(resolve, 100));
      } finally {
        releaseChange();
      }
      await change;
      const result = await link;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBeInstanceOf(changed === 'order_customer' ? ConflictError : ForbiddenException);
      }
      expect(
        await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, caseId)),
      ).toEqual([]);
    },
  );
});
