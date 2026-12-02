import { Injectable } from '@nestjs/common';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import { and, asc, count, eq, isNotNull, or } from 'drizzle-orm';
import { extractDisplayOrderNo } from '../../../sales-order/utils/display-order-no.util';
import { DbTx, salesChannelEnum, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { ReservationOrderCandidatesQueryDto } from '../dto/reservation/order-candidates-query.dto';
import { ReservationOrderCandidatesResponseDto } from '../dto/reservation/order-candidates-response.dto';

@Injectable()
export class ReservationOrderCandidatesReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async list(query: ReservationOrderCandidatesQueryDto, tx?: DbTx): Promise<ReservationOrderCandidatesResponseDto> {
    const salesOrder = wmsTables.salesOrders;
    const fulfillmentOrder = wmsTables.fulfillmentOrders;
    const displayNo = extractDisplayOrderNo(query.orderNo);
    const channelMatches = salesChannelEnum.enumValues.map((channel) =>
      and(eq(salesOrder.salesChannel, channel), eq(salesOrder.channelOrderId, query.orderNo)),
    );
    const where = or(
      displayNo ? eq(salesOrder.displayOrderNo, displayNo) : undefined,
      and(isNotNull(salesOrder.manualVendorId), eq(salesOrder.displayOrderNo, query.orderNo)),
      ...channelMatches,
    );
    const db = tx ?? this.dbService.db;

    const [totalRow] = await db.select({ value: count() }).from(salesOrder).where(where);
    const rows = await db
      .select({
        salesOrderId: salesOrder.id,
        displayOrderNo: salesOrder.displayOrderNo,
        channelOrderId: salesOrder.channelOrderId,
        salesChannel: salesOrder.salesChannel,
        fulfillmentOrderId: fulfillmentOrder.id,
        fulfillmentStatus: fulfillmentOrder.status,
      })
      .from(salesOrder)
      .leftJoin(fulfillmentOrder, eq(fulfillmentOrder.salesOrderId, salesOrder.id))
      .where(where)
      .orderBy(asc(salesOrder.displayOrderNo), asc(salesOrder.id))
      .limit(query.limit)
      .offset(query.offset);

    return { items: rows, total: totalRow?.value ?? 0, limit: query.limit, offset: query.offset };
  }
}
