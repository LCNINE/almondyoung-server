import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { and, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { StockHoldReasonDto } from '../dto/stock-hold-reason.dto';

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

@Injectable()
export class StockHoldReasonReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly audit: AuditService,
  ) {}

  load(shipmentId: string, fulfillmentOrderId: string, actorId: string, tx?: DbTx): Promise<StockHoldReasonDto> {
    return this.dbService.run(async (trx) => {
      const line = wmsTables.shipmentLines;
      const item = wmsTables.fulfillmentOrderItems;
      const withinOrder = and(eq(line.shipmentId, shipmentId), eq(item.fulfillmentOrderId, fulfillmentOrderId));
      const order = wmsTables.fulfillmentOrders;
      const rows = await trx
        .selectDistinct({
          id: item.id,
          previousTier: item.allocationExcludePreviousTier,
          reason: item.allocationExcludeReason,
          at: item.allocationExcludedAt,
          activeUntil: sql<
            Date | string | null
          >`CASE WHEN ${order.shipHoldUntil} > now() THEN ${order.shipHoldUntil} END`,
          activeReason: sql<string | null>`CASE WHEN ${order.shipHoldUntil} > now() THEN ${order.shipHoldReason} END`,
          activeSetAt: sql<
            Date | string | null
          >`CASE WHEN ${order.shipHoldUntil} > now() THEN ${order.shipHoldSetAt} END`,
        })
        .from(line)
        .innerJoin(item, eq(item.id, line.fulfillmentOrderItemId))
        .innerJoin(order, eq(order.id, item.fulfillmentOrderId))
        .where(withinOrder)
        .orderBy(item.id);
      if (rows.length === 0) throw new NotFoundError('Stock hold reasons not found');

      const response: StockHoldReasonDto = {
        shipmentId,
        fulfillmentOrderId,
        items: rows.map((row) => ({
          id: row.id,
          excludedReason: row.previousTier ? row.reason : null,
          excludedAt: row.previousTier ? toIso(row.at) : null,
        })),
        order: {
          holdReason: rows[0].activeReason,
          holdUntil: toIso(rows[0].activeUntil),
          holdSetAt: toIso(rows[0].activeSetAt),
        },
      };

      try {
        await this.audit.logUserActionRequired(
          'stock_hold.reason_read',
          'fulfillment',
          'stock_hold.reason_read',
          { userId: actorId },
          { shipmentId, fulfillmentOrderId },
          trx,
        );
      } catch (_) {
        throw new ServiceUnavailableException('Reason access audit unavailable');
      }

      return response;
    }, tx);
  }
}
