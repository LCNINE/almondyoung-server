import { Injectable, Optional } from '@nestjs/common';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { salesOrderListOrder, salesOrderListWhere } from '../services/sales-order-list-filter';
import { hasPreparationFilter, PreparationOrderIdsReader } from '../services/preparation-order-ids.reader';
import { SalesOrderExportCreatedDto } from './sales-order-export.dto';
import {
  SALES_ORDER_EXPORT_MAX_ORDERS,
  SALES_ORDER_EXPORT_PAGE_SIZE,
  SALES_ORDER_EXPORT_RETENTION_DAYS,
  SalesOrderExportRequest,
  storedExportFilter,
} from './sales-order-export.types';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class SalesOrderExportManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    @Optional() private readonly preparationOrderIds?: PreparationOrderIdsReader,
  ) {}

  async create(
    request: SalesOrderExportRequest,
    requestedBy: string,
    tx?: DbTx,
    personalKeywords: 'include' | 'exclude' = 'exclude',
  ): Promise<SalesOrderExportCreatedDto> {
    return this.dbService.run(async (trx) => {
      const E = wmsTables.salesOrderExports;
      const salesOrderIds = await this.targetIds(trx, request, personalKeywords);

      if (salesOrderIds.length === 0) {
        throw new BadRequestError('내려받을 주문이 없습니다.');
      }

      if (salesOrderIds.length > SALES_ORDER_EXPORT_MAX_ORDERS) {
        throw new BadRequestError('한 번에 20,000건까지 내려받을 수 있습니다. 기간을 줄여 주세요.');
      }

      const expiredBefore = new Date(Date.now() - SALES_ORDER_EXPORT_RETENTION_DAYS * DAY_MS);

      await trx.delete(E).where(lt(E.createdAt, expiredBefore));

      const [row] = await trx
        .insert(E)
        .values({
          requestedBy,
          scope: request.scope,
          filter: request.scope === 'filter' ? storedExportFilter(request.filter) : {},
          salesOrderIds,
          salesOrderLineIds: request.scope === 'selected' ? request.salesOrderLineIds : undefined,
          orderCount: salesOrderIds.length,
        })
        .returning({ id: E.id, orderCount: E.orderCount });

      return { ...row, pageSize: SALES_ORDER_EXPORT_PAGE_SIZE };
    }, tx);
  }

  async markDownloaded(id: string, requestedBy: string, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      const E = wmsTables.salesOrderExports;
      const updated = await trx
        .update(E)
        .set({ status: 'downloaded', downloadedAt: new Date() })
        .where(and(eq(E.id, id), eq(E.requestedBy, requestedBy)))
        .returning({ id: E.id });

      if (updated.length === 0) {
        throw new NotFoundError(`Sales order export not found: ${id}`);
      }
    }, tx);
  }

  private async targetIds(
    tx: DbTx,
    request: SalesOrderExportRequest,
    personalKeywords: 'include' | 'exclude',
  ): Promise<string[]> {
    const SO = wmsTables.salesOrders;
    const preparationOrderIds =
      request.scope === 'filter' && hasPreparationFilter(request.filter)
        ? await this.preparationOrderIds?.resolve(request.filter, tx)
        : undefined;
    const where =
      request.scope === 'selected'
        ? inArray(SO.id, request.salesOrderIds)
        : salesOrderListWhere(tx, request.filter, preparationOrderIds, personalKeywords);
    const rows = await tx
      .select({ id: SO.id })
      .from(SO)
      .where(where)
      .orderBy(
        ...salesOrderListOrder(request.scope === 'filter' ? request.filter.sort : undefined, preparationOrderIds),
      )
      .limit(SALES_ORDER_EXPORT_MAX_ORDERS + 1);

    return rows.map((row) => row.id);
  }
}
