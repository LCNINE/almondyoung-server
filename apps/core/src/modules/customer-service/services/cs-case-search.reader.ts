import { Injectable } from '@nestjs/common';
import { DbService, InjectDb, type TxFor } from '@app/db';
import { and, count, desc, eq, getTableColumns, inArray, or } from 'drizzle-orm';
import { type MergedSchema } from '../../../platform/database/merged-schema';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { type SearchCsCasesQueryDto } from '../dto/search-cs-cases.dto';
import { csCaseLabels, csCases, type CsCase } from '../schema/customer-service.schema';
import {
  csCaseCursorWhere,
  csCaseCursorTime,
  csCaseCreatorWhere,
  csCaseSearchWhere,
  decodeCsCaseCursor,
  encodeCsCaseCursor,
} from './cs-case-search';

type CsTx = TxFor<MergedSchema>;

/** 목록, 총건수, 선택 기간의 기록자와 연결 주문을 같은 테넌트 DB에서 읽는다. */
@Injectable()
export class CsCaseSearchReader {
  constructor(@InjectDb() private readonly dbService: DbService<MergedSchema>) {}

  search(query: SearchCsCasesQueryDto, orderLinksAvailable: boolean) {
    return this.dbService.run((trx) => this.read(trx, query, orderLinksAvailable));
  }

  private async read(trx: CsTx, query: SearchCsCasesQueryDto, orderLinksAvailable: boolean) {
    const now = new Date();
    const where = csCaseSearchWhere(query, now);
    const cursor = query.cursor ? decodeCsCaseCursor(query.cursor) : undefined;
    const limit = Math.min(50, Math.max(1, query.limit ?? 50));

    const [totalRow] = await trx.select({ value: count() }).from(csCases).where(where);
    const rows = await trx
      .select({
        ...getTableColumns(csCases),
        cursorTime: csCaseCursorTime(),
      })
      .from(csCases)
      .where(and(where, cursor ? csCaseCursorWhere(cursor) : undefined))
      .orderBy(desc(csCases.createdAt), desc(csCases.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const ids = page.map((row) => row.id);
    const labels = ids.length ? await trx.select().from(csCaseLabels).where(inArray(csCaseLabels.csCaseId, ids)) : [];
    const labelIdsByCase = new Map<string, string[]>();
    for (const label of labels) {
      const idsForCase = labelIdsByCase.get(label.csCaseId) ?? [];
      idsForCase.push(label.labelId);
      labelIdsByCase.set(label.csCaseId, idsForCase);
    }

    const creatorRows = await trx
      .selectDistinct({ createdBy: csCases.createdBy })
      .from(csCases)
      .where(csCaseCreatorWhere(query, now));
    const createdByOptions = creatorRows.flatMap((row) => (row.createdBy ? [row.createdBy] : []));

    const linkedOrdersByCase = new Map<string, Array<{ id: string; orderNo: string }>>();
    if (orderLinksAvailable && ids.length) {
      const links = await trx
        .select({
          sourceType: wmsTables.businessLinks.sourceType,
          sourceId: wmsTables.businessLinks.sourceId,
          targetType: wmsTables.businessLinks.targetType,
          targetId: wmsTables.businessLinks.targetId,
        })
        .from(wmsTables.businessLinks)
        .where(
          or(
            and(
              eq(wmsTables.businessLinks.sourceType, 'cs_case'),
              inArray(wmsTables.businessLinks.sourceId, ids),
              eq(wmsTables.businessLinks.targetType, 'sales_order'),
            ),
            and(
              eq(wmsTables.businessLinks.targetType, 'cs_case'),
              inArray(wmsTables.businessLinks.targetId, ids),
              eq(wmsTables.businessLinks.sourceType, 'sales_order'),
            ),
          ),
        );
      const orderIds = [
        ...new Set(
          links.flatMap((link) => {
            const id = link.sourceType === 'sales_order' ? link.sourceId : link.targetId;
            return id ? [id] : [];
          }),
        ),
      ];
      const orders = orderIds.length
        ? await trx
            .select({
              id: wmsTables.salesOrders.id,
              displayOrderNo: wmsTables.salesOrders.displayOrderNo,
              channelOrderId: wmsTables.salesOrders.channelOrderId,
            })
            .from(wmsTables.salesOrders)
            .where(inArray(wmsTables.salesOrders.id, orderIds))
        : [];
      const orderById = new Map(orders.map((order) => [order.id, order]));

      for (const link of links) {
        const caseId = link.sourceType === 'cs_case' ? link.sourceId : link.targetId;
        const orderId = link.sourceType === 'sales_order' ? link.sourceId : link.targetId;
        if (!caseId || !orderId) continue;
        const order = orderById.get(orderId);
        if (!order) continue;
        const linked = linkedOrdersByCase.get(caseId) ?? [];
        if (!linked.some((item) => item.id === orderId)) {
          linked.push({ id: orderId, orderNo: order.displayOrderNo ?? order.channelOrderId });
        }
        linkedOrdersByCase.set(caseId, linked);
      }
    }

    const last = page.at(-1);
    return {
      data: page.map((row) => ({
        ...this.toSummary(row, labelIdsByCase.get(row.id) ?? []),
        linkedOrders: linkedOrdersByCase.get(row.id) ?? [],
      })),
      total: totalRow?.value ?? 0,
      nextCursor: rows.length > limit && last ? encodeCsCaseCursor({ createdAt: last.cursorTime, id: last.id }) : null,
      createdByOptions,
      orderLinksAvailable,
    };
  }

  private toSummary(row: CsCase, labelIds: string[]) {
    return {
      id: row.id,
      status: row.status,
      priority: row.priority,
      subject: row.subject,
      description: row.description,
      contactReason: row.contactReason,
      sourceChannel: row.sourceChannel,
      externalThreadRef: row.externalThreadRef,
      customerId: row.customerId,
      customerName: row.customerName,
      assignedTo: row.assignedTo,
      metadata: (row.metadata ?? {}) as Record<string, unknown>,
      createdBy: row.createdBy,
      closedAt: row.closedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      labelIds,
    };
  }
}
