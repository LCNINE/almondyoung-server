import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { DbService, InjectDb, TxFor } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { OutboundTenant } from '@app/tenancy';
import { and, asc, desc, eq, inArray, or, type InferInsertModel } from 'drizzle-orm';
import { type MergedSchema } from '../../../platform/database/merged-schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { BusinessLinkReferenceDto, CreateBusinessLinkDto } from '../../sales-order/dto/create-business-link.dto';
import {
  csCaseCommentAttachments,
  csCaseCommentMentions,
  csCaseComments,
  csCaseEvents,
  csCaseLabels,
  csCases,
  type CsCase,
  type CsCaseEventType,
} from '../schema/customer-service.schema';
import { CreateCsCaseDto } from '../dto/create-cs-case.dto';

type CsTx = TxFor<MergedSchema>;
type BusinessLinkInsert = InferInsertModel<typeof wmsTables.businessLinks>;
type BusinessLinkRow = typeof wmsTables.businessLinks.$inferSelect;
type CsCaseCommentRow = typeof csCaseComments.$inferSelect;
type CsCaseCommentMentionRow = typeof csCaseCommentMentions.$inferSelect;
type CsCaseCommentAttachmentRow = typeof csCaseCommentAttachments.$inferSelect;
type CsCaseEventRow = typeof csCaseEvents.$inferSelect;
type BusinessLinkReference = {
  type: string;
  id: string | null;
  externalRef: string | null;
};

const CS_CASE_REF_TYPE = 'cs_case';

export type CsCaseListState = 'unresolved' | 'closed';

export interface CsCaseListFilter {
  limit?: number;
  state?: CsCaseListState;
}

export function csCaseStateWhere(state?: CsCaseListState) {
  if (state === 'unresolved') return inArray(csCases.status, ['open', 'pending']);
  if (state === 'closed') return eq(csCases.status, 'closed');
  return undefined;
}

@Injectable()
export class CsCasesService {
  constructor(
    @InjectDb() private readonly dbService: DbService<MergedSchema>,
    @Optional() private readonly tenant?: OutboundTenant,
  ) {}

  /** Append an immutable system event row. NOT a Kafka event. */
  private async recordEvent(
    tx: CsTx,
    csCaseId: string,
    type: CsCaseEventType,
    actorId: string | undefined,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.insert(csCaseEvents).values({
      csCaseId,
      type,
      actorId: actorId ?? null,
      payload,
    });
  }

  private async loadCaseOrThrow(id: string, tx: CsTx): Promise<CsCase> {
    const [csCase] = await tx.select().from(csCases).where(eq(csCases.id, id)).limit(1);
    if (!csCase) {
      throw new NotFoundError(`CS Case ${id} not found`);
    }
    return csCase;
  }

  async create(dto: CreateCsCaseDto, operatorId?: string, tx?: CsTx) {
    return this.dbService.run(async (trx) => {
      const [created] = await trx
        .insert(csCases)
        .values({
          subject: dto.subject,
          description: dto.description ?? null,
          priority: dto.priority ?? 'normal',
          sourceChannel: dto.sourceChannel ?? 'kakao',
          externalThreadRef: dto.externalThreadRef ?? null,
          customerId: dto.customerId ?? null,
          customerName: dto.customerName ?? null,
          assignedTo: dto.assignedTo ?? null,
          metadata: dto.metadata ?? {},
          createdBy: operatorId ?? null,
        })
        .returning();

      return this.toCaseSummaryResponse(created, []);
    }, tx);
  }

  async getOne(id: string, tx?: CsTx) {
    return this.dbService.run(async (trx) => {
      const csCase = await this.loadCaseOrThrow(id, trx);

      const comments = await trx.select().from(csCaseComments).where(eq(csCaseComments.csCaseId, id));
      const commentIds = comments.map((c) => c.id);
      const mentions = commentIds.length
        ? await trx.select().from(csCaseCommentMentions).where(inArray(csCaseCommentMentions.commentId, commentIds))
        : [];
      const attachments = commentIds.length
        ? await trx
            .select()
            .from(csCaseCommentAttachments)
            .where(inArray(csCaseCommentAttachments.commentId, commentIds))
        : [];
      const events = await trx.select().from(csCaseEvents).where(eq(csCaseEvents.csCaseId, id));
      const links = await trx
        .select()
        .from(wmsTables.businessLinks)
        .where(
          or(
            and(eq(wmsTables.businessLinks.sourceType, CS_CASE_REF_TYPE), eq(wmsTables.businessLinks.sourceId, id)),
            and(eq(wmsTables.businessLinks.targetType, CS_CASE_REF_TYPE), eq(wmsTables.businessLinks.targetId, id)),
          ),
        );
      const caseLabels = await trx.select().from(csCaseLabels).where(eq(csCaseLabels.csCaseId, id));

      const timeline = this.buildTimeline(id, comments, mentions, attachments, events, links);
      return this.toCaseResponse(
        csCase,
        caseLabels.map((l) => l.labelId),
        timeline,
      );
    }, tx);
  }

  async updateStatus(id: string, status: CsCase['status'], operatorId?: string, tx?: CsTx) {
    return this.dbService.run(async (trx) => {
      const current = await this.loadCaseOrThrow(id, trx);
      const previousStatus = current.status;
      const labelIds = await this.loadCaseLabelIds(id, trx);
      if (previousStatus === status) {
        return this.toCaseSummaryResponse(current, labelIds);
      }

      const [updated] = await trx
        .update(csCases)
        .set({
          status,
          closedAt: status === 'closed' ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(csCases.id, id))
        .returning();

      await this.recordEvent(trx, id, 'status_changed', operatorId, { from: previousStatus, to: status });
      return this.toCaseSummaryResponse(updated, labelIds);
    }, tx);
  }

  async assign(id: string, assigneeId: string | null, operatorId?: string, tx?: CsTx) {
    return this.dbService.run(async (trx) => {
      const current = await this.loadCaseOrThrow(id, trx);
      const previousAssignedTo = current.assignedTo ?? null;
      if (previousAssignedTo === (assigneeId ?? null)) {
        throw new BadRequestError(
          assigneeId ? `CS Case ${id} is already assigned to ${assigneeId}` : `CS Case ${id} is already unassigned`,
        );
      }
      const labelIds = await this.loadCaseLabelIds(id, trx);

      const [updated] = await trx
        .update(csCases)
        .set({ assignedTo: assigneeId, updatedAt: new Date() })
        .where(eq(csCases.id, id))
        .returning();

      if (assigneeId) {
        await this.recordEvent(trx, id, 'assigned', operatorId, { from: previousAssignedTo, to: assigneeId });
      } else {
        await this.recordEvent(trx, id, 'unassigned', operatorId, { from: previousAssignedTo });
      }
      return this.toCaseSummaryResponse(updated, labelIds);
    }, tx);
  }

  async createBusinessLink(id: string, dto: CreateBusinessLinkDto, tx?: CsTx, actorId?: string) {
    return this.dbService.run(async (trx) => {
      const sourceType = dto.source?.type ?? CS_CASE_REF_TYPE;
      const targetType = dto.target?.type;
      const csOrderPair =
        (sourceType === CS_CASE_REF_TYPE && targetType === 'sales_order') ||
        (sourceType === 'sales_order' && targetType === CS_CASE_REF_TYPE);
      if (csOrderPair) {
        const tenantId = this.tenant?.tenantId();
        if (!tenantId || this.dbService.currentDatabaseKey() !== tenantId) {
          throw new ForbiddenException('Tenant database is required');
        }
      }

      const [csCase] = await trx.select().from(csCases).where(eq(csCases.id, id)).limit(1).for('update');
      if (!csCase) throw new NotFoundError(`CS Case ${id} not found`);
      if (!dto.target) {
        throw new BadRequestError('Business link target is required');
      }

      if (csOrderPair && (!actorId || !csCase.createdBy || csCase.createdBy !== actorId)) {
        throw new ForbiddenException('CS case access is required');
      }

      const source = this.normalizeBusinessLinkRef(dto.source ?? { type: CS_CASE_REF_TYPE, id });
      const target = this.normalizeBusinessLinkRef(dto.target);

      if (!this.hasBusinessLinkRef(source)) {
        throw new BadRequestError('Business link source must include id or externalRef');
      }
      if (!this.hasBusinessLinkRef(target)) {
        throw new BadRequestError('Business link target must include id or externalRef');
      }
      if (!this.referencesCsCase(source, id) && !this.referencesCsCase(target, id)) {
        throw new BadRequestError('Business link must reference the requested CS Case as source or target');
      }

      if (csOrderPair) {
        if (!source.id || !target.id || source.externalRef || target.externalRef) {
          throw new BadRequestError('CS case and sales order links require IDs without external references');
        }

        const salesOrderId = source.type === 'sales_order' ? source.id : target.id;
        const [order] = await trx
          .select({ customerId: wmsTables.salesOrders.customerId })
          .from(wmsTables.salesOrders)
          .where(eq(wmsTables.salesOrders.id, salesOrderId))
          .limit(1)
          .for('share');
        if (!order) throw new NotFoundError('Sales order not found');
        if (!csCase.customerId || !order.customerId || csCase.customerId !== order.customerId) {
          throw new ConflictError('CS case and sales order require manual review');
        }
      }

      await this.assertSalesOrderReferenceExists(source, trx);
      await this.assertSalesOrderReferenceExists(target, trx);

      if (csOrderPair) {
        const possibleLinks = await trx
          .select()
          .from(wmsTables.businessLinks)
          .where(
            or(
              and(eq(wmsTables.businessLinks.sourceType, CS_CASE_REF_TYPE), eq(wmsTables.businessLinks.sourceId, id)),
              and(eq(wmsTables.businessLinks.targetType, CS_CASE_REF_TYPE), eq(wmsTables.businessLinks.targetId, id)),
            ),
          )
          .orderBy(asc(wmsTables.businessLinks.createdAt), asc(wmsTables.businessLinks.id));
        const samePair = possibleLinks.filter(
          (link) =>
            link.sourceType === source.type &&
            link.sourceId === source.id &&
            link.sourceExternalRef === source.externalRef &&
            link.targetType === target.type &&
            link.targetId === target.id &&
            link.targetExternalRef === target.externalRef,
        );
        const sameRelation = samePair.find((link) => link.relationName === dto.relationName);
        if (sameRelation) return this.toBusinessTimelineItem(id, sameRelation);
        if (samePair.length > 0) {
          throw new ConflictError('같은 업무 연결에 다른 관계가 이미 저장되어 있습니다.');
        }
      }

      const values: BusinessLinkInsert = {
        sourceType: source.type,
        sourceId: source.id,
        sourceExternalRef: source.externalRef,
        targetType: target.type,
        targetId: target.id,
        targetExternalRef: target.externalRef,
        relationName: dto.relationName,
        metadata: dto.metadata ?? {},
        occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : new Date(),
      };

      const [businessLink] = await trx.insert(wmsTables.businessLinks).values(values).returning();
      return this.toBusinessTimelineItem(id, businessLink);
    }, tx);
  }

  async list(filter: CsCaseListFilter = {}, tx?: CsTx) {
    return this.dbService.run(async (trx) => {
      const rows = await trx
        .select()
        .from(csCases)
        .where(csCaseStateWhere(filter.state))
        .orderBy(desc(csCases.createdAt))
        .limit(Math.min(100, Math.max(1, filter.limit ?? 20)));
      const caseIds = rows.map((row) => row.id);
      const caseLabels = caseIds.length
        ? await trx.select().from(csCaseLabels).where(inArray(csCaseLabels.csCaseId, caseIds))
        : [];
      const labelIdsByCaseId = new Map<string, string[]>();
      for (const caseLabel of caseLabels) {
        const labelIds = labelIdsByCaseId.get(caseLabel.csCaseId) ?? [];
        labelIds.push(caseLabel.labelId);
        labelIdsByCaseId.set(caseLabel.csCaseId, labelIds);
      }

      return rows.map((row) => this.toCaseSummaryResponse(row, labelIdsByCaseId.get(row.id) ?? []));
    }, tx);
  }

  private async loadCaseLabelIds(csCaseId: string, tx: CsTx): Promise<string[]> {
    const caseLabels = await tx.select().from(csCaseLabels).where(eq(csCaseLabels.csCaseId, csCaseId));
    return caseLabels.map((label) => label.labelId);
  }

  private async assertSalesOrderReferenceExists(ref: BusinessLinkReference, tx: CsTx): Promise<void> {
    if (ref.type !== 'sales_order' || !ref.id) {
      return;
    }
    const [order] = await tx
      .select({ id: wmsTables.salesOrders.id })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, ref.id))
      .limit(1);
    if (!order) {
      throw new NotFoundError(`Sales order ${ref.id} not found`);
    }
  }

  private normalizeBusinessLinkRef(ref: BusinessLinkReferenceDto): BusinessLinkReference {
    return {
      type: ref.type,
      id: ref.id ?? null,
      externalRef: ref.externalRef ?? null,
    };
  }

  private hasBusinessLinkRef(ref: BusinessLinkReference): boolean {
    return Boolean(ref.id || ref.externalRef);
  }

  private referencesCsCase(ref: BusinessLinkReference, csCaseId: string): boolean {
    return ref.type === CS_CASE_REF_TYPE && ref.id === csCaseId;
  }

  private buildTimeline(
    csCaseId: string,
    comments: CsCaseCommentRow[],
    mentions: CsCaseCommentMentionRow[],
    attachments: CsCaseCommentAttachmentRow[],
    events: CsCaseEventRow[],
    links: BusinessLinkRow[],
  ) {
    const commentItems = comments.map((c) => ({
      kind: 'comment' as const,
      id: c.id,
      occurredAt: c.createdAt,
      actorId: c.authorId ?? null,
      body: c.deletedAt ? null : c.body,
      deleted: Boolean(c.deletedAt),
      edited: Boolean(c.editedAt),
      mentions: mentions.filter((m) => m.commentId === c.id).map((m) => m.mentionedUserId),
      attachmentFileIds: attachments
        .filter((a) => a.commentId === c.id)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((a) => a.fileId),
    }));

    const eventItems = events.map((e) => ({
      kind: 'event' as const,
      id: e.id,
      occurredAt: e.occurredAt,
      actorId: e.actorId ?? null,
      eventType: e.type,
      payload: (e.payload ?? {}) as Record<string, unknown>,
    }));

    const linkItems = links.map((link) => {
      const outbound = link.sourceType === CS_CASE_REF_TYPE && link.sourceId === csCaseId;
      return {
        kind: 'business_link' as const,
        id: link.id,
        occurredAt: link.occurredAt,
        actorId: null,
        payload: {
          relationName: link.relationName,
          direction: outbound ? 'outbound' : 'inbound',
          linkedEntity: outbound
            ? { type: link.targetType, id: link.targetId, externalRef: link.targetExternalRef }
            : { type: link.sourceType, id: link.sourceId, externalRef: link.sourceExternalRef },
        } as Record<string, unknown>,
      };
    });

    return [...commentItems, ...eventItems, ...linkItems].sort(
      (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
    );
  }

  private toCaseResponse(csCase: CsCase, labelIds: string[], timeline: unknown[]) {
    return {
      ...this.toCaseSummaryResponse(csCase, labelIds),
      timeline,
    };
  }

  private toCaseSummaryResponse(csCase: CsCase, labelIds: string[]) {
    return {
      ...csCase,
      metadata: (csCase.metadata ?? {}) as Record<string, unknown>,
      labelIds,
    };
  }

  private toBusinessTimeline(csCaseId: string, links: BusinessLinkRow[]) {
    return links
      .map((link) => this.toBusinessTimelineItem(csCaseId, link))
      .sort((a, b) => {
        const occurred = a.occurredAt.getTime() - b.occurredAt.getTime();
        if (occurred !== 0) return occurred;
        return a.createdAt.getTime() - b.createdAt.getTime();
      });
  }

  private toBusinessTimelineItem(csCaseId: string, link: BusinessLinkRow) {
    const source = this.toBusinessLinkRef(link.sourceType, link.sourceId, link.sourceExternalRef);
    const target = this.toBusinessLinkRef(link.targetType, link.targetId, link.targetExternalRef);
    const direction = this.referencesCsCase(source, csCaseId) ? 'outbound' : 'inbound';

    return {
      id: link.id,
      relationName: link.relationName,
      direction,
      source,
      target,
      linkedEntity: direction === 'outbound' ? target : source,
      metadata: (link.metadata ?? {}) as Record<string, unknown>,
      occurredAt: link.occurredAt,
      createdAt: link.createdAt,
    };
  }

  private toBusinessLinkRef(type: string, id: string | null, externalRef: string | null): BusinessLinkReference {
    return { type, id, externalRef };
  }
}
