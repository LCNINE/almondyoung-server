import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { DbService, InjectDb, TxFor } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { OutboundTenant } from '@app/tenancy';
import { and, asc, eq } from 'drizzle-orm';
import { type MergedSchema } from '../../../platform/database/merged-schema';
import { wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { CreateCsIntakeDto } from '../dto/create-cs-intake.dto';
import { csCases, type CsCase } from '../schema/customer-service.schema';

type CsTx = TxFor<MergedSchema>;

@Injectable()
export class CsIntakesManager {
  constructor(
    @InjectDb() private readonly dbService: DbService<MergedSchema>,
    private readonly tenant: OutboundTenant,
    private readonly audit: AuditService,
  ) {}

  async create(dto: CreateCsIntakeDto, actorId: string) {
    if (!dto.subject.trim()) throw new BadRequestError('상담 제목을 입력해 주세요.');
    if (dto.initialStatus !== 'open' && dto.initialStatus !== 'closed') {
      throw new BadRequestError('접수 상태를 선택해 주세요.');
    }

    const tenantId = this.tenant.tenantId();
    if (!tenantId || this.dbService.currentDatabaseKey() !== tenantId) {
      throw new ForbiddenException('Tenant database is required');
    }

    return this.dbService.run(async (tx) => {
      const [existing] = await tx.select().from(csCases).where(eq(csCases.id, dto.intakeId)).limit(1);
      if (existing) return this.replay(tx, dto, actorId, existing);

      const [order] = await tx
        .select({ customerId: wmsTables.salesOrders.customerId })
        .from(wmsTables.salesOrders)
        .where(eq(wmsTables.salesOrders.id, dto.salesOrderId))
        .limit(1);
      if (!order) throw new NotFoundError('Sales order not found');

      const [created] = await tx
        .insert(csCases)
        .values({
          id: dto.intakeId,
          subject: dto.subject.trim(),
          status: dto.initialStatus,
          closedAt: dto.initialStatus === 'closed' ? new Date() : null,
          description: dto.description ?? null,
          contactReason: dto.contactReason ?? null,
          priority: dto.priority ?? 'normal',
          sourceChannel: dto.sourceChannel ?? 'manual',
          externalThreadRef: dto.externalThreadRef ?? null,
          customerId: order.customerId ?? null,
          createdBy: actorId,
          metadata: { intakeKind: 'order_cs', initialStatus: dto.initialStatus },
        })
        .onConflictDoNothing()
        .returning();

      if (!created) return this.replay(tx, dto, actorId);

      const [link] = await tx
        .insert(wmsTables.businessLinks)
        .values({
          sourceType: 'cs_case',
          sourceId: dto.intakeId,
          targetType: 'sales_order',
          targetId: dto.salesOrderId,
          relationName: 'opened_for_sales_order',
        })
        .returning({ id: wmsTables.businessLinks.id });

      await this.audit.logUserActionRequired(
        'cs_intake_created',
        'customer_service',
        'Order CS intake created',
        { userId: actorId },
        {
          tenantId,
          caseId: dto.intakeId,
          salesOrderId: dto.salesOrderId,
          linkId: link.id,
          initialStatus: dto.initialStatus,
        },
        // This merged-schema transaction includes the WMS audit table.
        tx as DbTx,
      );

      return { intakeId: dto.intakeId, caseId: dto.intakeId, linkId: link.id, result: 'created' as const };
    });
  }

  private async replay(tx: CsTx, dto: CreateCsIntakeDto, actorId: string, existing?: CsCase) {
    const row = existing ?? (await tx.select().from(csCases).where(eq(csCases.id, dto.intakeId)).limit(1))[0];
    if (!row) throw new Error('CS intake disappeared after ID conflict');
    if (row.createdBy !== actorId) this.conflict('CS_INTAKE_ACTOR_MISMATCH');
    const metadata = this.intakeMetadata(row);
    if (!metadata || metadata.intakeKind !== 'order_cs' || !this.sameBody(row, dto, metadata.initialStatus)) {
      this.conflict('CS_INTAKE_BODY_MISMATCH');
    }

    const [link] = await tx
      .select({ id: wmsTables.businessLinks.id, targetId: wmsTables.businessLinks.targetId })
      .from(wmsTables.businessLinks)
      .where(
        and(
          eq(wmsTables.businessLinks.sourceType, 'cs_case'),
          eq(wmsTables.businessLinks.sourceId, dto.intakeId),
          eq(wmsTables.businessLinks.targetType, 'sales_order'),
          eq(wmsTables.businessLinks.relationName, 'opened_for_sales_order'),
        ),
      )
      .orderBy(asc(wmsTables.businessLinks.createdAt), asc(wmsTables.businessLinks.id))
      .limit(1);
    if (!link || link.targetId !== dto.salesOrderId) this.conflict('CS_INTAKE_ORDER_MISMATCH');

    return { intakeId: dto.intakeId, caseId: dto.intakeId, linkId: link.id, result: 'already_saved' as const };
  }

  private intakeMetadata(row: CsCase): { intakeKind: unknown; initialStatus: unknown } | null {
    const metadata: unknown = row.metadata;
    if (
      typeof metadata !== 'object' ||
      metadata === null ||
      !('intakeKind' in metadata) ||
      !('initialStatus' in metadata)
    ) {
      return null;
    }

    return { intakeKind: metadata.intakeKind, initialStatus: metadata.initialStatus };
  }

  private sameBody(row: CsCase, dto: CreateCsIntakeDto, initialStatus: unknown): boolean {
    // If case editing later changes these creation fields, preserve the original intake body separately.
    return (
      row.subject === dto.subject.trim() &&
      initialStatus === dto.initialStatus &&
      row.description === (dto.description ?? null) &&
      row.contactReason === (dto.contactReason ?? null) &&
      row.priority === (dto.priority ?? 'normal') &&
      row.sourceChannel === (dto.sourceChannel ?? 'manual') &&
      row.externalThreadRef === (dto.externalThreadRef ?? null)
    );
  }

  private conflict(code: string): never {
    const message =
      code === 'CS_INTAKE_ACTOR_MISMATCH'
        ? '다른 담당자가 저장한 접수입니다. 주문의 상담 기록을 확인해 주세요.'
        : code === 'CS_INTAKE_ORDER_MISMATCH'
          ? '다른 주문에 저장된 접수 ID입니다. 주문의 상담 기록을 확인해 주세요.'
          : '이미 다른 내용으로 저장된 접수입니다. 주문의 상담 기록을 확인해 주세요.';
    throw new ConflictException({
      code,
      message,
    });
  }
}
