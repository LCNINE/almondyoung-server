import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PermissionCheckpoints } from '@app/authorization';
import { DbService, InjectDb } from '@app/db';
import { OutboundTenant } from '@app/tenancy';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { type MergedSchema } from '../../../platform/database/merged-schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { CreateCsIntakeDto, CsIntakeCommandDto } from '../dto/cs-intake.dto';
import { csCases, csIntakes } from '../schema/customer-service.schema';
import { isCsOrderPairConflict } from './cs-order-link-conflict';

type Intake = typeof csIntakes.$inferSelect;
type Actor = { id: string; roles: readonly string[] };
type Outcome = { state: Intake['status']; intakeId: string; caseId: string | null; businessLinkId: string | null };

const LINK_RELATION = 'opened_for_sales_order';

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function requestHash(input: CsIntakeCommandDto): string {
  const details = input.case;
  return createHash('sha256')
    .update(
      canonical({
        intakeId: input.intakeId,
        salesOrderId: input.salesOrderId,
        kind: input.kind,
        case: details
          ? {
              subject: details.subject,
              description: details.description ?? null,
              priority: details.priority ?? 'normal',
              sourceChannel: details.sourceChannel ?? 'kakao',
              externalThreadRef: details.externalThreadRef ?? null,
            }
          : null,
        existingCaseId: input.existingCaseId ?? null,
      }),
    )
    .digest('hex');
}

function customerFingerprint(
  tenantId: string,
  salesOrderId: string,
  intakeId: string,
  customerId: string | null,
  customerName: string | null,
): string {
  return createHash('sha256')
    .update(canonical({ version: 1, tenantId, salesOrderId, intakeId, customerId, customerName }))
    .digest('hex');
}

/** 접수 표식은 독립 커밋하고, 사례·링크·감사·완료는 두 번째 단일 트랜잭션에 묶는다. */
@Injectable()
export class CsIntakesService {
  constructor(
    @InjectDb() private readonly dbService: DbService<MergedSchema>,
    private readonly tenant: OutboundTenant,
    private readonly checkpoints: PermissionCheckpoints,
    private readonly audit: AuditService,
  ) {}

  async create(input: CreateCsIntakeDto, actor: Actor): Promise<Outcome> {
    const tenantId = this.assertAccess(actor);
    this.assertShape(input);
    const key = input.idempotencyKey?.toLowerCase();
    if (!key) throw new BadRequestException('접수 키가 필요합니다.');
    const hash = requestHash(input);

    const claim = await this.dbService.run(async (tx) => {
      const [prior] = await tx
        .select()
        .from(csIntakes)
        .where(
          and(
            eq(csIntakes.tenantId, tenantId),
            or(eq(csIntakes.id, input.intakeId), eq(csIntakes.idempotencyKey, key)),
          ),
        )
        .limit(1);
      if (prior) {
        this.assertBound(prior, input, hash, tenantId, actor.id);
        return prior;
      }

      // 기존 키의 불일치는 주문 404보다 먼저 판정한다. 새 접수만 주문 존재를 확인한다.
      const [order] = await tx
        .select({
          id: wmsTables.salesOrders.id,
          customerId: wmsTables.salesOrders.customerId,
          customerName: wmsTables.salesOrders.customerName,
        })
        .from(wmsTables.salesOrders)
        .where(eq(wmsTables.salesOrders.id, input.salesOrderId))
        .limit(1)
        .for('share');
      if (!order) throw new NotFoundException('주문을 찾을 수 없습니다.');

      const [inserted] = await tx
        .insert(csIntakes)
        .values({
          id: input.intakeId,
          tenantId,
          idempotencyKey: key,
          salesOrderId: input.salesOrderId,
          actorId: actor.id,
          kind: input.kind,
          requestedCaseId: input.existingCaseId ?? null,
          requestHash: hash,
          customerFingerprint: customerFingerprint(
            tenantId,
            input.salesOrderId,
            input.intakeId,
            order.customerId,
            order.customerName,
          ),
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) return inserted;

      const [raced] = await tx
        .select()
        .from(csIntakes)
        .where(
          and(
            eq(csIntakes.tenantId, tenantId),
            or(eq(csIntakes.id, input.intakeId), eq(csIntakes.idempotencyKey, key)),
          ),
        )
        .limit(1);
      if (!raced) throw new ConflictException('미해결 접수가 있습니다. 기존 접수를 확인하세요.');
      this.assertBound(raced, input, hash, tenantId, actor.id);
      return raced;
    });

    if (claim.status !== 'pending') return this.read(claim.id, actor);
    return this.finish(input, actor, tenantId, hash);
  }

  async resume(intakeId: string, input: CsIntakeCommandDto, actor: Actor): Promise<Outcome> {
    const tenantId = this.assertAccess(actor);
    if (intakeId !== input.intakeId) throw new ConflictException('접수 ID가 다릅니다.');
    this.assertShape(input);
    const hash = requestHash(input);
    const prior = await this.load(intakeId, tenantId);
    this.assertRecipient(prior, actor.id);
    this.assertContent(prior, input, hash, tenantId);
    if (prior.status !== 'pending') return this.read(prior.id, actor);
    return this.finish(input, actor, tenantId, hash);
  }

  async read(intakeId: string, actor: Actor): Promise<Outcome> {
    const tenantId = this.assertAccess(actor);
    return this.dbService.run(async (tx) => {
      const [intake] = await tx
        .select()
        .from(csIntakes)
        .where(and(eq(csIntakes.id, intakeId), eq(csIntakes.tenantId, tenantId)))
        .limit(1);
      if (!intake) throw new NotFoundException('접수를 찾을 수 없습니다.');
      this.assertRecipient(intake, actor.id);
      await this.audit.logUserActionRequired(
        'cs_intake.outcome_read',
        'customer_service',
        'cs_intake.outcome_read',
        { userId: actor.id },
        { intakeId, state: intake.status },
        tx,
      );
      return this.outcome(intake);
    });
  }

  async recent(salesOrderId: string, actor: Actor): Promise<Array<Pick<Outcome, 'intakeId' | 'state'>>> {
    const tenantId = this.assertAccess(actor);
    return this.dbService.run(async (tx) => {
      const scope = and(
        eq(csIntakes.tenantId, tenantId),
        eq(csIntakes.salesOrderId, salesOrderId),
        eq(csIntakes.actorId, actor.id),
      );
      // 오래된 미해결 접수도 완료 기록 20건에 밀려 사라지면 키 분실 복구가 막힌다.
      const unresolved = await tx
        .select({ id: csIntakes.id, status: csIntakes.status })
        .from(csIntakes)
        .where(and(scope, inArray(csIntakes.status, ['pending', 'review_required'])))
        .orderBy(desc(csIntakes.createdAt));
      const completed = await tx
        .select({ id: csIntakes.id, status: csIntakes.status })
        .from(csIntakes)
        .where(and(scope, eq(csIntakes.status, 'completed')))
        .orderBy(desc(csIntakes.createdAt))
        .limit(Math.max(0, 20 - unresolved.length));
      const rows = [...unresolved, ...completed];
      await this.audit.logUserActionRequired(
        'cs_intake.recent_read',
        'customer_service',
        'cs_intake.recent_read',
        { userId: actor.id },
        { salesOrderId, count: rows.length },
        tx,
      );
      return rows.map((row) => ({ intakeId: row.id, state: row.status }));
    });
  }

  private async finish(input: CsIntakeCommandDto, actor: Actor, tenantId: string, hash: string): Promise<Outcome> {
    return this.dbService.run(async (tx) => {
      const [intake] = await tx
        .select()
        .from(csIntakes)
        .where(and(eq(csIntakes.id, input.intakeId), eq(csIntakes.tenantId, tenantId)))
        .limit(1)
        .for('update');
      if (!intake) throw new NotFoundException('접수를 찾을 수 없습니다.');
      this.assertRecipient(intake, actor.id);
      this.assertContent(intake, input, hash, tenantId);
      if (intake.status !== 'pending') return this.outcome(intake);

      const [order] = await tx
        .select({
          id: wmsTables.salesOrders.id,
          customerId: wmsTables.salesOrders.customerId,
          customerName: wmsTables.salesOrders.customerName,
        })
        .from(wmsTables.salesOrders)
        .where(eq(wmsTables.salesOrders.id, input.salesOrderId))
        .limit(1)
        .for('share');
      if (!order) throw new NotFoundException('주문을 찾을 수 없습니다.');
      if (
        intake.customerFingerprint !==
        customerFingerprint(tenantId, input.salesOrderId, input.intakeId, order.customerId, order.customerName)
      ) {
        const [reviewed] = await tx
          .update(csIntakes)
          .set({ status: 'review_required' })
          .where(eq(csIntakes.id, intake.id))
          .returning();
        await this.audit.logUserActionRequired(
          'cs_intake.customer_changed',
          'customer_service',
          'cs_intake.customer_changed',
          { userId: actor.id },
          { intakeId: intake.id, state: reviewed.status },
          tx,
        );
        return this.outcome(reviewed);
      }

      let caseId = input.existingCaseId ?? null;
      if (input.kind === 'create') {
        const details = input.case!;
        const [created] = await tx
          .insert(csCases)
          .values({
            subject: details.subject,
            description: details.description ?? null,
            priority: details.priority ?? 'normal',
            sourceChannel: details.sourceChannel ?? 'kakao',
            externalThreadRef: details.externalThreadRef ?? null,
            customerId: order.customerId,
            customerName: order.customerName,
            assignedTo: intake.actorId,
            metadata: {},
            createdBy: intake.actorId,
          })
          .returning({ id: csCases.id });
        caseId = created.id;
      }

      let linkId: string | null = null;
      let review = false;
      if (caseId) {
        const [csCase] = await tx.select().from(csCases).where(eq(csCases.id, caseId)).limit(1).for('update');
        if (!csCase || csCase.createdBy !== intake.actorId) {
          review = true;
        } else {
          const links = await tx
            .select({
              id: wmsTables.businessLinks.id,
              sourceType: wmsTables.businessLinks.sourceType,
              sourceId: wmsTables.businessLinks.sourceId,
              sourceExternalRef: wmsTables.businessLinks.sourceExternalRef,
              targetType: wmsTables.businessLinks.targetType,
              targetId: wmsTables.businessLinks.targetId,
              targetExternalRef: wmsTables.businessLinks.targetExternalRef,
              relationName: wmsTables.businessLinks.relationName,
            })
            .from(wmsTables.businessLinks)
            .where(
              or(
                and(
                  eq(wmsTables.businessLinks.sourceType, 'cs_case'),
                  eq(wmsTables.businessLinks.sourceId, caseId),
                  eq(wmsTables.businessLinks.targetType, 'sales_order'),
                ),
                and(
                  eq(wmsTables.businessLinks.targetType, 'cs_case'),
                  eq(wmsTables.businessLinks.targetId, caseId),
                  eq(wmsTables.businessLinks.sourceType, 'sales_order'),
                ),
              ),
            );
          const exact = links.filter(
            (link) =>
              link.sourceType === 'cs_case' &&
              link.sourceId === caseId &&
              link.targetType === 'sales_order' &&
              link.targetId === input.salesOrderId &&
              link.sourceExternalRef === null &&
              link.targetExternalRef === null &&
              link.relationName === LINK_RELATION,
          );
          review = links.length !== exact.length || exact.length > 1;
          if (!review && exact.length === 1) linkId = exact[0].id;
          if (!review && exact.length === 0) {
            // 이름·연락처는 비로그인 주문의 고객 동일성 근거가 아니다.
            if (
              input.kind === 'link_existing' &&
              (!order.customerId || !csCase.customerId || order.customerId !== csCase.customerId)
            ) {
              review = true;
            } else {
              try {
                // savepoint가 23505 뒤 바깥 트랜잭션을 살려 결과/필수 감사를 기록하게 한다.
                const created = await tx.transaction(async (savepoint) => {
                  const [row] = await savepoint
                    .insert(wmsTables.businessLinks)
                    .values({
                      sourceType: 'cs_case',
                      sourceId: caseId,
                      targetType: 'sales_order',
                      targetId: input.salesOrderId,
                      relationName: LINK_RELATION,
                      metadata: {},
                    })
                    .returning({ id: wmsTables.businessLinks.id });

                  return row;
                });
                linkId = created.id;
              } catch (error) {
                if (!isCsOrderPairConflict(error)) throw error;

                // 충돌 winner가 커밋된 뒤 새 문장으로 읽어 권한/방향/관계 계약을 다시 판정한다.
                const [winner] = await tx
                  .select({
                    id: wmsTables.businessLinks.id,
                    sourceType: wmsTables.businessLinks.sourceType,
                    sourceId: wmsTables.businessLinks.sourceId,
                    sourceExternalRef: wmsTables.businessLinks.sourceExternalRef,
                    targetType: wmsTables.businessLinks.targetType,
                    targetId: wmsTables.businessLinks.targetId,
                    targetExternalRef: wmsTables.businessLinks.targetExternalRef,
                    relationName: wmsTables.businessLinks.relationName,
                  })
                  .from(wmsTables.businessLinks)
                  .where(
                    or(
                      and(
                        eq(wmsTables.businessLinks.sourceType, 'cs_case'),
                        eq(wmsTables.businessLinks.sourceId, caseId),
                        eq(wmsTables.businessLinks.targetType, 'sales_order'),
                        eq(wmsTables.businessLinks.targetId, input.salesOrderId),
                      ),
                      and(
                        eq(wmsTables.businessLinks.sourceType, 'sales_order'),
                        eq(wmsTables.businessLinks.sourceId, input.salesOrderId),
                        eq(wmsTables.businessLinks.targetType, 'cs_case'),
                        eq(wmsTables.businessLinks.targetId, caseId),
                      ),
                    ),
                  )
                  .limit(1);
                if (
                  winner?.sourceType === 'cs_case' &&
                  winner.sourceId === caseId &&
                  winner.sourceExternalRef === null &&
                  winner.targetType === 'sales_order' &&
                  winner.targetId === input.salesOrderId &&
                  winner.targetExternalRef === null &&
                  winner.relationName === LINK_RELATION
                ) {
                  linkId = winner.id;
                } else {
                  review = true;
                }
              }
            }
          }
        }
      }

      const [updated] = await tx
        .update(csIntakes)
        .set({
          status: review ? 'review_required' : 'completed',
          csCaseId: review ? null : caseId,
          businessLinkId: review ? null : linkId,
          completedAt: review ? null : new Date(),
        })
        .where(eq(csIntakes.id, intake.id))
        .returning();
      await this.audit.logUserActionRequired(
        'cs_intake.finish',
        'customer_service',
        'cs_intake.finish',
        { userId: actor.id },
        {
          intakeId: intake.id,
          state: updated.status,
          caseId: updated.csCaseId,
          businessLinkId: updated.businessLinkId,
        },
        tx,
      );
      return this.outcome(updated);
    });
  }

  private assertAccess(actor: Actor): string {
    const tenantId = this.tenant.tenantId();
    if (!tenantId || this.dbService.currentDatabaseKey() !== tenantId) {
      throw new ForbiddenException('Tenant database is required');
    }
    if (
      !this.checkpoints.check('cs_intake.write', { roles: actor.roles }, ['cs.inquiry.write']) ||
      !this.checkpoints.check('cs_intake.order', { roles: actor.roles }, ['order.order.read'])
    ) {
      throw new ForbiddenException('CS and order permissions are required');
    }
    return tenantId;
  }

  private assertShape(input: CsIntakeCommandDto): void {
    if (
      (input.kind === 'create' && (!input.case || input.existingCaseId)) ||
      (input.kind === 'link_existing' && (!input.existingCaseId || input.case))
    ) {
      throw new BadRequestException('접수 내용이 맞지 않습니다.');
    }
    if (
      input.case &&
      ['customerId', 'customerName', 'assignedTo', 'metadata'].some((field) =>
        Object.prototype.hasOwnProperty.call(input.case, field),
      )
    ) {
      throw new BadRequestException('고객과 담당자는 주문·접수자 정보에서 정합니다.');
    }
  }

  private assertContent(intake: Intake, input: CsIntakeCommandDto, hash: string, tenantId: string): void {
    if (
      intake.tenantId !== tenantId ||
      intake.id !== input.intakeId ||
      intake.salesOrderId !== input.salesOrderId ||
      intake.kind !== input.kind ||
      intake.requestHash !== hash
    ) {
      throw new ConflictException('이미 다른 내용으로 사용한 접수입니다.');
    }
  }

  private assertBound(intake: Intake, input: CreateCsIntakeDto, hash: string, tenantId: string, actorId: string): void {
    this.assertContent(intake, input, hash, tenantId);
    if (intake.idempotencyKey !== input.idempotencyKey.toLowerCase() || intake.actorId !== actorId) {
      throw new ConflictException('이미 다른 요청에서 사용한 접수 키입니다.');
    }
  }

  private async load(intakeId: string, tenantId: string): Promise<Intake> {
    const [intake] = await this.dbService.db
      .select()
      .from(csIntakes)
      .where(and(eq(csIntakes.id, intakeId), eq(csIntakes.tenantId, tenantId)))
      .limit(1);
    if (!intake) throw new NotFoundException('접수를 찾을 수 없습니다.');
    return intake;
  }

  private assertRecipient(intake: Intake, actorId: string): void {
    if (intake.actorId !== actorId) throw new ForbiddenException('접수 접근 권한이 없습니다.');
  }

  private outcome(intake: Intake): Outcome {
    return {
      state: intake.status,
      intakeId: intake.id,
      caseId: intake.csCaseId,
      businessLinkId: intake.businessLinkId,
    };
  }
}
