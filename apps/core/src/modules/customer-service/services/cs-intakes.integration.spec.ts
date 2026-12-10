import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { and, eq } from 'drizzle-orm';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { mergedSchema, type MergedSchema } from '../../../platform/database/merged-schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { CsIntakeCommandDto, CreateCsIntakeDto } from '../dto/cs-intake.dto';
import { csCases, csIntakes } from '../schema/customer-service.schema';
import { CsIntakesService } from './cs-intakes.service';
import { CsCasesService } from './cs-cases.service';

async function expectConstraint(run: () => PromiseLike<unknown>, name: string): Promise<void> {
  try {
    await run();
  } catch (error) {
    let current: unknown = error;
    for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
      const candidate = current as { constraint_name?: string; cause?: unknown };
      if (candidate.constraint_name === name) return;

      current = candidate.cause;
    }
    throw error;
  }
  throw new Error(`Expected ${name}`);
}

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('CS 접수 독립 커밋과 복구 (격리 PostgreSQL)', () => {
  jest.setTimeout(60_000);
  const tenantId = 'cs-intake-test';
  const actor = { id: randomUUID(), roles: ['master'] };
  const otherActor = { id: randomUUID(), roles: ['master'] };
  const orderCustomerId = randomUUID();
  const orderCustomerName = '합성 주문자';
  const client = postgres(DATABASE_URL as string, { max: 4 });
  const db: PostgresJsDatabase<MergedSchema> = drizzle(client, { schema: mergedSchema });
  const dbService = {
    db,
    run: (fn: (tx: unknown) => Promise<unknown>, tx?: unknown) => (tx ? fn(tx) : db.transaction(fn as never)),
    currentDatabaseKey: () => tenantId,
  } as unknown as DbService<MergedSchema>;
  const tenant = { tenantId: () => tenantId };
  const checkpoints = { check: () => true };
  const audit = { logUserActionRequired: jest.fn(async () => undefined) };
  const service = new CsIntakesService(dbService, tenant as never, checkpoints as never, audit as never);
  const casesService = new CsCasesService(dbService, tenant as never);
  let salesOrderId: string;
  const createdCaseIds: string[] = [];

  beforeEach(async () => {
    audit.logUserActionRequired.mockReset().mockResolvedValue(undefined);
    const [order] = await db
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: `CS-${randomUUID()}`,
        salesChannel: 'medusa',
        status: 'pending',
        customerId: orderCustomerId,
        customerName: orderCustomerName,
        shippingAddress: {},
        orderDate: new Date('2026-12-10T00:00:00Z'),
      })
      .returning({ id: wmsTables.salesOrders.id });
    salesOrderId = order.id;
  });

  afterEach(async () => {
    const intakes = await db.select().from(csIntakes).where(eq(csIntakes.salesOrderId, salesOrderId));
    const caseIds = [...createdCaseIds, ...intakes.flatMap((row) => (row.csCaseId ? [row.csCaseId] : []))];
    for (const caseId of new Set(caseIds)) {
      await db.delete(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, caseId));
      await db.delete(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.targetId, caseId));
      await db.delete(csCases).where(eq(csCases.id, caseId));
    }
    createdCaseIds.length = 0;
    await db.delete(csIntakes).where(eq(csIntakes.salesOrderId, salesOrderId));
    await db.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, salesOrderId));
  });

  afterAll(async () => {
    await client.end();
  });

  const command = (): CreateCsIntakeDto => ({
    intakeId: randomUUID(),
    idempotencyKey: randomUUID(),
    salesOrderId,
    kind: 'create',
    case: { subject: '합성 문의' },
  });

  it('정·역향 같은 사례·주문 pair를 한 행으로 제한하고 외부참조 우회를 막는다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', customerId: orderCustomerId, createdBy: actor.id })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    const pair = {
      sourceType: 'cs_case',
      sourceId: csCase.id,
      targetType: 'sales_order',
      targetId: salesOrderId,
      relationName: 'opened_for_sales_order',
    };
    await db.insert(wmsTables.businessLinks).values(pair);

    await expectConstraint(
      () =>
        db.insert(wmsTables.businessLinks).values({
          sourceType: 'sales_order',
          sourceId: salesOrderId,
          targetType: 'cs_case',
          targetId: csCase.id,
          relationName: 'another_relation',
        }),
      'uq_business_links_cs_so_pair',
    );
    await expectConstraint(
      () => db.insert(wmsTables.businessLinks).values({ ...pair, sourceId: null, sourceExternalRef: 'synthetic' }),
      'business_links_cs_so_ids_only',
    );
    await expectConstraint(
      () => db.insert(wmsTables.businessLinks).values({ ...pair, sourceExternalRef: 'synthetic' }),
      'business_links_cs_so_ids_only',
    );
  });

  it('일반 CS 링크와 전용 접수가 경합해도 사례·주문 링크는 하나다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', customerId: orderCustomerId, createdBy: actor.id })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    const input: CreateCsIntakeDto = {
      intakeId: randomUUID(),
      idempotencyKey: randomUUID(),
      salesOrderId,
      kind: 'link_existing',
      existingCaseId: csCase.id,
    };
    const [generic, dedicated] = await Promise.allSettled([
      casesService.createBusinessLink(
        csCase.id,
        {
          target: { type: 'sales_order', id: salesOrderId },
          relationName: 'opened_for_sales_order',
        },
        undefined,
        actor.id,
      ),
      service.create(input, actor),
    ]);

    expect(dedicated.status).toBe('fulfilled');
    if (dedicated.status === 'fulfilled') expect(dedicated.value.state).toBe('completed');
    if (generic.status === 'rejected') expect(generic.reason).toBeInstanceOf(ConflictError);
    const links = await db
      .select({ id: wmsTables.businessLinks.id })
      .from(wmsTables.businessLinks)
      .where(and(eq(wmsTables.businessLinks.sourceId, csCase.id), eq(wmsTables.businessLinks.targetId, salesOrderId)));
    expect(links).toHaveLength(1);
  });

  it('감사 실패 때 선행 표식만 커밋하고, 키를 잃어도 같은 본문으로 재개한다', async () => {
    const input = command();
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));

    await expect(service.create(input, actor)).rejects.toThrow('injected audit failure');
    expect(
      await db.select({ status: csIntakes.status }).from(csIntakes).where(eq(csIntakes.id, input.intakeId)),
    ).toEqual([{ status: 'pending' }]);
    expect(await db.select({ id: csCases.id }).from(csCases).where(eq(csCases.createdBy, actor.id))).toEqual([]);
    expect(
      await db
        .select({ id: wmsTables.businessLinks.id })
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.targetId, salesOrderId)),
    ).toEqual([]);
    expect(await service.recent(salesOrderId, actor)).toContainEqual({ intakeId: input.intakeId, state: 'pending' });

    const { idempotencyKey: _lostKey, ...reentered } = input;
    const outcome = await service.resume(input.intakeId, reentered as CsIntakeCommandDto, actor);
    expect(outcome).toMatchObject({ state: 'completed', intakeId: input.intakeId, caseId: expect.any(String) });
    expect(await service.read(input.intakeId, actor)).toEqual(outcome);
    expect(await db.select().from(csCases).where(eq(csCases.id, outcome.caseId!))).toHaveLength(1);
  });

  it('선행 표식 뒤 주문 고객이 바뀌면 사례와 링크 없이 감사 후 수동 검토로 닫는다', async () => {
    const input = command();
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));
    await expect(service.create(input, actor)).rejects.toThrow('injected audit failure');

    const [intake] = await db.select().from(csIntakes).where(eq(csIntakes.id, input.intakeId));
    expect(intake).toMatchObject({ status: 'pending', customerFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(JSON.stringify(intake)).not.toContain(orderCustomerName);
    expect(JSON.stringify(intake)).not.toContain(orderCustomerId);

    await db
      .update(wmsTables.salesOrders)
      .set({ customerId: randomUUID(), customerName: '변경된 합성 주문자' })
      .where(eq(wmsTables.salesOrders.id, salesOrderId));

    const { idempotencyKey: _lostKey, ...reentered } = input;
    const outcome = await service.resume(input.intakeId, reentered as CsIntakeCommandDto, actor);
    expect(outcome).toEqual({ state: 'review_required', intakeId: input.intakeId, caseId: null, businessLinkId: null });
    expect(await db.select({ id: csCases.id }).from(csCases).where(eq(csCases.createdBy, actor.id))).toEqual([]);
    expect(
      await db
        .select({ id: wmsTables.businessLinks.id })
        .from(wmsTables.businessLinks)
        .where(eq(wmsTables.businessLinks.targetId, salesOrderId)),
    ).toEqual([]);
    expect(audit.logUserActionRequired).toHaveBeenCalledWith(
      'cs_intake.customer_changed',
      'customer_service',
      'cs_intake.customer_changed',
      { userId: actor.id },
      { intakeId: input.intakeId, state: 'review_required' },
      expect.anything(),
    );
    await expect(service.create({ ...command(), salesOrderId }, actor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('고객 이름의 null과 빈 문자열을 서로 다른 결속으로 취급한다', async () => {
    await db
      .update(wmsTables.salesOrders)
      .set({ customerName: null })
      .where(eq(wmsTables.salesOrders.id, salesOrderId));
    const input = command();
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));
    await expect(service.create(input, actor)).rejects.toThrow('injected audit failure');

    await db.update(wmsTables.salesOrders).set({ customerName: '' }).where(eq(wmsTables.salesOrders.id, salesOrderId));
    const { idempotencyKey: _lostKey, ...reentered } = input;
    await expect(service.resume(input.intakeId, reentered as CsIntakeCommandDto, actor)).resolves.toMatchObject({
      state: 'review_required',
      caseId: null,
      businessLinkId: null,
    });
  });

  it('고객 변경 감사가 실패하면 수동 검토 전환도 롤백하고 같은 접수를 다시 판정한다', async () => {
    const input = command();
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));
    await expect(service.create(input, actor)).rejects.toThrow('injected audit failure');
    await db
      .update(wmsTables.salesOrders)
      .set({ customerName: '변경된 합성 주문자' })
      .where(eq(wmsTables.salesOrders.id, salesOrderId));

    const { idempotencyKey: _lostKey, ...reentered } = input;
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected review audit failure'));
    await expect(service.resume(input.intakeId, reentered as CsIntakeCommandDto, actor)).rejects.toThrow(
      'injected review audit failure',
    );
    expect(
      await db.select({ status: csIntakes.status }).from(csIntakes).where(eq(csIntakes.id, input.intakeId)),
    ).toEqual([{ status: 'pending' }]);
    expect(await db.select({ id: csCases.id }).from(csCases).where(eq(csCases.createdBy, actor.id))).toEqual([]);

    await expect(service.resume(input.intakeId, reentered as CsIntakeCommandDto, actor)).resolves.toMatchObject({
      state: 'review_required',
      caseId: null,
      businessLinkId: null,
    });
  });

  it('같은 키의 다른 actor·본문·주문을 막고, 존재하지 않는 주문보다 결속 충돌을 먼저 돌려준다', async () => {
    const input = command();
    await service.create(input, actor);
    await expect(service.create(input, otherActor)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.create({ ...input, intakeId: randomUUID() }, actor)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.create({ ...input, salesOrderId: randomUUID() }, actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.create({ ...input, case: { subject: '다른 문의' } }, actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('새 접수의 없는 주문은 404이고 선행 표식도 만들지 않는다', async () => {
    const input = { ...command(), salesOrderId: randomUUID() };
    await expect(service.create(input, actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(await db.select().from(csIntakes).where(eq(csIntakes.id, input.intakeId))).toEqual([]);
  });

  it('사례 고객은 같은 tenant 주문에서 도출하고, 본문의 다른 고객·임의 담당자는 거절한다', async () => {
    const spoofed = command();
    const customerId = randomUUID();
    await expect(
      service.create({ ...spoofed, case: { subject: '합성 문의', customerId } }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create({ ...spoofed, case: { subject: '합성 문의', customerName: '다른 합성 고객' } }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create({ ...spoofed, case: { subject: '합성 문의', assignedTo: otherActor.id } }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await db.select().from(csIntakes).where(eq(csIntakes.id, spoofed.intakeId))).toEqual([]);

    const outcome = await service.create(command(), actor);
    const [csCase] = await db.select().from(csCases).where(eq(csCases.id, outcome.caseId!));
    expect(csCase).toMatchObject({
      customerId: orderCustomerId,
      customerName: orderCustomerName,
      assignedTo: actor.id,
      createdBy: actor.id,
    });
  });

  it('고객 ID 없는 채널 주문의 신규 사례는 같은 tx에서 도출한 고객으로 정방향 링크까지 완료한다', async () => {
    await db
      .update(wmsTables.salesOrders)
      .set({ customerId: null, customerName: '합성 비로그인 주문자' })
      .where(eq(wmsTables.salesOrders.id, salesOrderId));

    const outcome = await service.create(command(), actor);
    expect(outcome).toMatchObject({
      state: 'completed',
      caseId: expect.any(String),
      businessLinkId: expect.any(String),
    });
    expect(await db.select().from(csCases).where(eq(csCases.id, outcome.caseId!))).toEqual([
      expect.objectContaining({ customerId: null, customerName: '합성 비로그인 주문자', createdBy: actor.id }),
    ]);
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.id, outcome.businessLinkId!)),
    ).toEqual([
      expect.objectContaining({
        sourceType: 'cs_case',
        sourceId: outcome.caseId,
        targetType: 'sales_order',
        targetId: salesOrderId,
        relationName: 'opened_for_sales_order',
      }),
    ]);
  });

  it('tenant header와 현재 DB key가 다르면 같은 actor라도 조회를 거절한다', async () => {
    const input = command();
    await service.create(input, actor);
    const wrongDatabase = {
      ...dbService,
      currentDatabaseKey: () => 'another-tenant',
    } as unknown as DbService<MergedSchema>;
    const blocked = new CsIntakesService(wrongDatabase, tenant as never, checkpoints as never, audit as never);
    await expect(blocked.read(input.intakeId, actor)).rejects.toBeInstanceOf(ForbiddenException);

    const otherTenant = { tenantId: () => 'another-tenant' };
    const crossTenant = new CsIntakesService(dbService, otherTenant as never, checkpoints as never, audit as never);
    await expect(crossTenant.read(input.intakeId, actor)).rejects.toBeInstanceOf(ForbiddenException);

    const otherTenantDb = {
      ...dbService,
      currentDatabaseKey: () => 'another-tenant',
    } as unknown as DbService<MergedSchema>;
    const sameActorOtherTenant = new CsIntakesService(
      otherTenantDb,
      otherTenant as never,
      checkpoints as never,
      audit as never,
    );
    await expect(sameActorOtherTenant.read(input.intakeId, actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(await sameActorOtherTenant.recent(salesOrderId, actor)).toEqual([]);
  });

  it('미해결 같은 주문·종류의 다른 키는 막고, 완료 뒤 별도 접수는 허용한다', async () => {
    const first = command();
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));
    await expect(service.create(first, actor)).rejects.toThrow('injected audit failure');
    await expect(service.create(command(), actor)).rejects.toBeInstanceOf(ConflictException);

    const { idempotencyKey: _lostKey, ...reentered } = first;
    await service.resume(first.intakeId, reentered as CsIntakeCommandDto, actor);
    await expect(service.create(command(), actor)).resolves.toMatchObject({ state: 'completed' });
  });

  it('완료 기록이 20건을 넘어도 오래된 pending은 recent에서 찾는다', async () => {
    const pending = command();
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));
    await expect(service.create(pending, actor)).rejects.toThrow('injected audit failure');
    await db.insert(csIntakes).values(
      Array.from({ length: 21 }, () => ({
        id: randomUUID(),
        tenantId,
        idempotencyKey: randomUUID(),
        salesOrderId,
        actorId: actor.id,
        kind: 'create' as const,
        requestHash: '0'.repeat(64),
        customerFingerprint: '0'.repeat(64),
        status: 'completed' as const,
        completedAt: new Date(),
      })),
    );
    expect(await service.recent(salesOrderId, actor)).toContainEqual({ intakeId: pending.intakeId, state: 'pending' });
  });

  it('같은 접수를 동시에 재전송해도 사례와 정방향 링크는 한 건씩 남는다', async () => {
    const input = command();
    let releaseAudit!: () => void;
    let auditEntered!: () => void;
    const auditWait = new Promise<void>((resolve) => (releaseAudit = resolve));
    const firstAudit = new Promise<void>((resolve) => (auditEntered = resolve));
    audit.logUserActionRequired.mockImplementationOnce(async () => {
      auditEntered();
      await auditWait;
    });

    const first = service.create(input, actor);
    await firstAudit;
    const second = service.create(input, actor);
    releaseAudit();
    const results = await Promise.all([first, second]);
    expect(results[0]).toEqual(results[1]);

    const cases = await db.select().from(csCases).where(eq(csCases.createdBy, actor.id));
    expect(cases).toHaveLength(1);
    const links = await db
      .select()
      .from(wmsTables.businessLinks)
      .where(eq(wmsTables.businessLinks.sourceId, cases[0].id));
    expect(links).toHaveLength(1);
  });

  it('최초 actor 외에는 키 없는 결과 조회와 재개를 열지 않는다', async () => {
    const input = command();
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));
    await expect(service.create(input, actor)).rejects.toThrow('injected audit failure');

    await expect(service.read(input.intakeId, otherActor)).rejects.toThrow('접수 접근 권한');
    const { idempotencyKey: _lostKey, ...reentered } = input;
    await expect(service.resume(input.intakeId, reentered as CsIntakeCommandDto, otherActor)).rejects.toThrow(
      '접수 접근 권한',
    );
    expect(await service.recent(salesOrderId, otherActor)).toEqual([]);
    await expect(service.create(input, otherActor)).rejects.toBeInstanceOf(ConflictException);
  });

  it('기존 사례의 역방향 링크는 자동 보정하지 않고 수동 검토로 남긴다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', createdBy: actor.id, customerId: orderCustomerId })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    await db.insert(wmsTables.businessLinks).values({
      sourceType: 'sales_order',
      sourceId: salesOrderId,
      targetType: 'cs_case',
      targetId: csCase.id,
      relationName: 'opened_for_sales_order',
      metadata: {},
    });

    const input: CreateCsIntakeDto = {
      intakeId: randomUUID(),
      idempotencyKey: randomUUID(),
      salesOrderId,
      kind: 'link_existing',
      existingCaseId: csCase.id,
    };
    expect(await service.create(input, actor)).toEqual({
      state: 'review_required',
      intakeId: input.intakeId,
      caseId: null,
      businessLinkId: null,
    });
    const links = await db
      .select()
      .from(wmsTables.businessLinks)
      .where(and(eq(wmsTables.businessLinks.targetType, 'cs_case'), eq(wmsTables.businessLinks.targetId, csCase.id)));
    expect(links).toHaveLength(1);
  });

  it('같은 사례가 다른 주문에 붙어 있으면 새 주문 링크를 만들지 않는다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', createdBy: actor.id, customerId: orderCustomerId })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    await db.insert(wmsTables.businessLinks).values({
      sourceType: 'cs_case',
      sourceId: csCase.id,
      targetType: 'sales_order',
      targetId: randomUUID(),
      relationName: 'opened_for_sales_order',
      metadata: {},
    });

    const result = await service.create(
      {
        intakeId: randomUUID(),
        idempotencyKey: randomUUID(),
        salesOrderId,
        kind: 'link_existing',
        existingCaseId: csCase.id,
      },
      actor,
    );
    expect(result.state).toBe('review_required');
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, csCase.id)),
    ).toHaveLength(1);
  });

  it('작성자를 알 수 없는 기존 사례는 assignee와 무관하게 수동 검토한다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 과거 사례', createdBy: null, assignedTo: actor.id, customerId: orderCustomerId })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);

    const result = await service.create(
      {
        intakeId: randomUUID(),
        idempotencyKey: randomUUID(),
        salesOrderId,
        kind: 'link_existing',
        existingCaseId: csCase.id,
      },
      actor,
    );
    expect(result.state).toBe('review_required');
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, csCase.id)),
    ).toEqual([]);
  });

  it.each([
    ['다른 고객 ID', 'different', true],
    ['사례 고객 ID 없음', 'none', true],
    ['주문 고객 ID 없음', 'same', false],
    ['양쪽 고객 ID 없음', 'none', false],
  ] as const)('%s은 같은 이름이어도 신규 기존사례 연결을 막는다', async (_label, customer, orderHasId) => {
    if (!orderHasId) {
      await db
        .update(wmsTables.salesOrders)
        .set({ customerId: null })
        .where(eq(wmsTables.salesOrders.id, salesOrderId));
    }
    const caseCustomerId = customer === 'same' ? orderCustomerId : customer === 'different' ? randomUUID() : null;
    const [csCase] = await db
      .insert(csCases)
      .values({
        subject: '합성 기존 사례',
        createdBy: actor.id,
        customerId: caseCustomerId,
        customerName: orderCustomerName,
      })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    const input: CreateCsIntakeDto = {
      intakeId: randomUUID(),
      idempotencyKey: randomUUID(),
      salesOrderId,
      kind: 'link_existing',
      existingCaseId: csCase.id,
    };

    expect(await service.create(input, actor)).toMatchObject({ state: 'review_required', businessLinkId: null });
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, csCase.id)),
    ).toEqual([]);
    expect(
      await db
        .select({ requestedCaseId: csIntakes.requestedCaseId })
        .from(csIntakes)
        .where(eq(csIntakes.id, input.intakeId)),
    ).toEqual([{ requestedCaseId: csCase.id }]);
  });

  it('이미 존재하는 정확한 정방향 pair는 고객 ID가 비어도 기존 ID만 재조회한다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', createdBy: actor.id })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    const [link] = await db
      .insert(wmsTables.businessLinks)
      .values({
        sourceType: 'cs_case',
        sourceId: csCase.id,
        targetType: 'sales_order',
        targetId: salesOrderId,
        relationName: 'opened_for_sales_order',
        metadata: {},
      })
      .returning({ id: wmsTables.businessLinks.id });
    const input: CreateCsIntakeDto = {
      intakeId: randomUUID(),
      idempotencyKey: randomUUID(),
      salesOrderId,
      kind: 'link_existing',
      existingCaseId: csCase.id,
    };

    expect(await service.create(input, actor)).toEqual({
      state: 'completed',
      intakeId: input.intakeId,
      caseId: csCase.id,
      businessLinkId: link.id,
    });
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, csCase.id)),
    ).toHaveLength(1);
  });

  it('이미 같은 정방향 pair가 중복이면 임의 한 링크를 고르지 않는다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', createdBy: actor.id, customerId: orderCustomerId })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    const pair = {
      sourceType: 'cs_case',
      sourceId: csCase.id,
      targetType: 'sales_order',
      targetId: salesOrderId,
      relationName: 'opened_for_sales_order',
      metadata: {},
    };
    await db.insert(wmsTables.businessLinks).values([pair, pair]);

    const outcome = await service.create(
      {
        intakeId: randomUUID(),
        idempotencyKey: randomUUID(),
        salesOrderId,
        kind: 'link_existing',
        existingCaseId: csCase.id,
      },
      actor,
    );
    expect(outcome).toMatchObject({ state: 'review_required', businessLinkId: null });
  });

  it('주문과 무관한 사례 링크만 있으면 새 정방향 주문 링크를 허용한다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', createdBy: actor.id, customerId: orderCustomerId })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    await db.insert(wmsTables.businessLinks).values({
      sourceType: 'cs_case',
      sourceId: csCase.id,
      targetType: 'wallet_refund',
      targetId: randomUUID(),
      relationName: 'caused_refund',
      metadata: {},
    });

    const result = await service.create(
      {
        intakeId: randomUUID(),
        idempotencyKey: randomUUID(),
        salesOrderId,
        kind: 'link_existing',
        existingCaseId: csCase.id,
      },
      actor,
    );
    expect(result.state).toBe('completed');
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, csCase.id)),
    ).toHaveLength(2);
  });

  it('기존 사례 신규 연결 뒤 필수 감사가 실패하면 링크를 롤백하고 같은 접수로만 재개한다', async () => {
    const [csCase] = await db
      .insert(csCases)
      .values({ subject: '합성 기존 사례', createdBy: actor.id, customerId: orderCustomerId })
      .returning({ id: csCases.id });
    createdCaseIds.push(csCase.id);
    const input: CreateCsIntakeDto = {
      intakeId: randomUUID(),
      idempotencyKey: randomUUID(),
      salesOrderId,
      kind: 'link_existing',
      existingCaseId: csCase.id,
    };
    audit.logUserActionRequired.mockRejectedValueOnce(new Error('injected audit failure'));

    await expect(service.create(input, actor)).rejects.toThrow('injected audit failure');
    expect(
      await db.select({ status: csIntakes.status }).from(csIntakes).where(eq(csIntakes.id, input.intakeId)),
    ).toEqual([{ status: 'pending' }]);
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, csCase.id)),
    ).toEqual([]);

    const { idempotencyKey: _lostKey, ...reentered } = input;
    const outcome = await service.resume(input.intakeId, reentered as CsIntakeCommandDto, actor);
    expect(outcome.state).toBe('completed');
    expect(
      await db.select().from(wmsTables.businessLinks).where(eq(wmsTables.businessLinks.sourceId, csCase.id)),
    ).toHaveLength(1);
  });
});
