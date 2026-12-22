import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { DbService } from '@app/db';
import { BadRequestError } from '@app/shared';
import { eq } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { mergedSchema, type MergedSchema } from '../../../platform/database/merged-schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { CreateCsIntakeDto } from '../dto/create-cs-intake.dto';
import { csCaseEvents, csCases } from '../schema/customer-service.schema';
import { CsCasesService } from './cs-cases.service';
import { CsIntakesManager } from './cs-intakes.manager';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('주문 CS 접수 원자 저장', () => {
  jest.setTimeout(30_000);
  const tenantId = 'r36-intake-test';
  const actorId = randomUUID();
  const customerId = randomUUID();
  const client = postgres(DATABASE_URL as string, { max: 4 });
  const db: PostgresJsDatabase<MergedSchema> = drizzle(client, { schema: mergedSchema });
  const dbService = {
    db,
    run: (fn: (tx: unknown) => Promise<unknown>, tx?: unknown) => (tx ? fn(tx) : db.transaction(fn as never)),
    currentDatabaseKey: () => tenantId,
  } as unknown as DbService<MergedSchema>;
  const audit = new AuditService(dbService as never);
  const service = new CsIntakesManager(dbService, { tenantId: () => tenantId } as never, audit);
  const casesService = new CsCasesService(dbService);
  let orderId: string;
  let dto: CreateCsIntakeDto;

  beforeEach(async () => {
    const [order] = await db
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `R36-${randomUUID()}`,
        salesChannel: 'medusa',
        status: 'pending',
        customerId,
        shippingAddress: {},
        orderDate: new Date('2026-12-15T00:00:00Z'),
      })
      .returning({ id: wmsTables.salesOrders.id });
    orderId = order.id;
    dto = {
      intakeId: randomUUID(),
      salesOrderId: orderId,
      initialStatus: 'open',
      subject: `R36-${randomUUID()}`,
      description: '처리 내용',
    };
  });

  afterEach(async () => {
    await db.delete(wmsTables.auditLogs).where(eq(wmsTables.auditLogs.userId, actorId));
    await db.delete(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, dto.intakeId));
    await db.delete(csCaseEvents).where(eq(csCaseEvents.csCaseId, dto.intakeId));
    await db.delete(csCases).where(eq(csCases.id, dto.intakeId));
    await db.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, orderId));
  });

  afterAll(async () => {
    await client.end();
  });

  async function counts() {
    const [cases, links, audits] = await Promise.all([
      db.select().from(csCases).where(eq(csCases.id, dto.intakeId)),
      db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, dto.intakeId)),
      db.select().from(wmsTables.auditLogs).where(eq(wmsTables.auditLogs.userId, actorId)),
    ]);
    return [cases.length, links.length, audits.length];
  }

  it('returns the same case and link after a lost response', async () => {
    const first = await service.create(dto, actorId);
    const replayed = await service.create(dto, actorId);

    expect(first).toMatchObject({ caseId: dto.intakeId, result: 'created' });
    expect(replayed).toMatchObject({ caseId: first.caseId, linkId: first.linkId, result: 'already_saved' });
    expect(Object.keys(replayed).sort()).toEqual(['caseId', 'intakeId', 'linkId', 'result']);
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('stores a selected reason and rejects a changed or missing reason under the same intake ID', async () => {
    dto.contactReason = 'order_change';
    const first = await service.create(dto, actorId);
    const [row] = await db.select().from(csCases).where(eq(csCases.id, dto.intakeId));

    expect(row.contactReason).toBe('order_change');
    await expect(service.create(dto, actorId)).resolves.toMatchObject({
      caseId: first.caseId,
      result: 'already_saved',
    });
    await expect(service.create({ ...dto, contactReason: 'shipping' }, actorId)).rejects.toMatchObject({
      response: { code: 'CS_INTAKE_BODY_MISMATCH' },
    });
    await expect(service.create({ ...dto, contactReason: undefined }, actorId)).rejects.toMatchObject({
      response: { code: 'CS_INTAKE_BODY_MISMATCH' },
    });
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('replays an older intake without a reason and keeps its reason null', async () => {
    const first = await service.create(dto, actorId);
    const [row] = await db.select().from(csCases).where(eq(csCases.id, dto.intakeId));
    const replayed = await service.create({ ...dto, contactReason: undefined }, actorId);

    expect(row.contactReason).toBeNull();
    expect(replayed).toMatchObject({ caseId: first.caseId, result: 'already_saved' });
  });

  it('returns the original intake result after another case link is added', async () => {
    const first = await service.create(dto, actorId);
    await db.insert(wmsTables.businessLinks).values({
      sourceType: 'cs_case',
      sourceId: dto.intakeId,
      targetType: 'wallet_refund',
      targetExternalRef: 'synthetic-followup',
      relationName: 'related',
    });

    const replayed = await service.create(dto, actorId);
    expect(replayed).toMatchObject({ caseId: first.caseId, linkId: first.linkId, result: 'already_saved' });
  });

  it('keeps one case, link and audit for two concurrent requests', async () => {
    const results = await Promise.all([service.create(dto, actorId), service.create(dto, actorId)]);

    expect(results.map((row) => row.linkId)).toEqual([results[0].linkId, results[0].linkId]);
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('rolls back case and link when required audit fails', async () => {
    const failure = jest
      .spyOn(audit, 'logUserActionRequired')
      .mockRejectedValueOnce(new Error('synthetic audit failure'));
    try {
      await expect(service.create(dto, actorId)).rejects.toThrow('synthetic audit failure');
      expect(await counts()).toEqual([0, 0, 0]);
    } finally {
      failure.mockRestore();
    }
  });

  it('rolls back when link insertion fails', async () => {
    const rejectingDbService = {
      ...dbService,
      currentDatabaseKey: () => tenantId,
      run: (fn: (tx: unknown) => Promise<unknown>) =>
        db.transaction((tx) =>
          fn(
            new Proxy(tx, {
              get(target, property) {
                if (property === 'insert') {
                  return (table: unknown) => {
                    if (table === wmsTables.businessLinks) throw new Error('synthetic link failure');
                    return target.insert(table as never);
                  };
                }
                return Reflect.get(target, property) as unknown;
              },
            }),
          ),
        ),
    } as unknown as DbService<MergedSchema>;
    const rejecting = new CsIntakesManager(rejectingDbService, { tenantId: () => tenantId } as never, audit);

    await expect(rejecting.create(dto, actorId)).rejects.toThrow('synthetic link failure');
    expect(await counts()).toEqual([0, 0, 0]);
  });

  it('rejects changed body, order and actor under the same intake ID', async () => {
    await service.create(dto, actorId);
    await expect(service.create({ ...dto, description: '다른 내용' }, actorId)).rejects.toMatchObject({
      response: { code: 'CS_INTAKE_BODY_MISMATCH' },
    });
    await expect(service.create({ ...dto, salesOrderId: randomUUID() }, actorId)).rejects.toMatchObject({
      response: { code: 'CS_INTAKE_ORDER_MISMATCH' },
    });
    await expect(service.create(dto, randomUUID())).rejects.toMatchObject({
      response: { code: 'CS_INTAKE_ACTOR_MISMATCH' },
    });
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('rejects a blank subject and replays a trimmed subject consistently', async () => {
    await expect(service.create({ ...dto, subject: '   ' }, actorId)).rejects.toBeInstanceOf(BadRequestError);
    const first = await service.create({ ...dto, subject: ` ${dto.subject} ` }, actorId);
    const replayed = await service.create(dto, actorId);

    expect(replayed.linkId).toBe(first.linkId);
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('stores a closed intake and its closing time in the initial transaction', async () => {
    await service.create({ ...dto, initialStatus: 'closed' }, actorId);

    const [row] = await db.select().from(csCases).where(eq(csCases.id, dto.intakeId));
    const [auditRow] = await db.select().from(wmsTables.auditLogs).where(eq(wmsTables.auditLogs.userId, actorId));
    expect(row.status).toBe('closed');
    expect(row.closedAt).toBeInstanceOf(Date);
    expect(row.metadata).toMatchObject({ initialStatus: 'closed' });
    expect(auditRow.metadata).toMatchObject({ initialStatus: 'closed' });
  });

  it('replays the original open intake after a normal status change', async () => {
    const first = await service.create(dto, actorId);
    await casesService.updateStatus(dto.intakeId, 'closed', actorId);

    const replayed = await service.create(dto, actorId);
    expect(replayed).toMatchObject({ linkId: first.linkId, result: 'already_saved' });
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('rejects a changed or missing initial status under the same intake ID', async () => {
    await service.create(dto, actorId);
    await expect(service.create({ ...dto, initialStatus: 'closed' }, actorId)).rejects.toMatchObject({
      response: { code: 'CS_INTAKE_BODY_MISMATCH' },
    });
    await expect(service.create({ ...dto, initialStatus: undefined } as never, actorId)).rejects.toBeInstanceOf(
      BadRequestError,
    );
    expect(await counts()).toEqual([1, 1, 1]);
  });

  it('does not expose an intake through another tenant database key', async () => {
    await service.create(dto, actorId);
    const other = new CsIntakesManager(dbService, { tenantId: () => 'another-tenant' } as never, audit);
    await expect(other.create(dto, actorId)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await counts()).toEqual([1, 1, 1]);
  });
});
