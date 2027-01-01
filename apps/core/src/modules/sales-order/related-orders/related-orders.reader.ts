import { Injectable } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import { DbService, InjectTypedDb } from '@app/db';
import { sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { decodeRelatedCursor, encodeRelatedCursor } from './related-orders.cursor';
import { relatedOrdersSql, type RelatedOrderRow } from './related-orders.sql';
import { ownPhoneSql } from './own-phone.sql';

const PAGE_SIZE = 10;

export type RelatedOrder = {
  salesOrderId: string;
  displayOrderNo: string | null;
  channelOrderId: string;
  salesChannel: string;
  orderedAt: string;
  totalAmount: number | null;
  phase: RelatedOrderRow['admin_phase'];
  sameAddress: boolean;
  matchedBy: 'customer' | 'phone';
};

export type RelatedOrdersPage = {
  items: RelatedOrder[];
  nextCursor: string | null;
  phoneMatchUnavailable: 'masked' | 'unavailable' | null;
};

type SourceRow = { id: string; phone_reason: 'masked' | 'unavailable' | null };

@Injectable()
export class RelatedOrdersReader {
  constructor(@InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>) {}

  async page(salesOrderId: string, cursor?: string, tx?: DbTx): Promise<RelatedOrdersPage> {
    const position = cursor ? decodeRelatedCursor(cursor) : undefined;

    return this.dbService.run(async (trx) => {
      const [source] = (await trx.execute(sql`
        SELECT so.id,
               CASE WHEN coalesce(so.customer_phone, '') LIKE '%*%'
                         OR regexp_replace(coalesce(so.customer_phone, ''), '\\D', '', 'g') LIKE '050%'
                    THEN 'masked'
                    WHEN ${ownPhoneSql(sql`so.customer_phone`)} IS NULL THEN 'unavailable'
                    ELSE NULL END AS phone_reason
          FROM ${wmsTables.salesOrders} so WHERE so.id = ${salesOrderId}::uuid
      `)) as unknown as SourceRow[];
      if (!source) throw new NotFoundError(`Sales order not found: ${salesOrderId}`);

      const rows = (await trx.execute(
        relatedOrdersSql(salesOrderId, PAGE_SIZE + 1, position),
      )) as unknown as RelatedOrderRow[];
      const visible = rows.slice(0, PAGE_SIZE);
      const last = visible.at(-1);

      return {
        items: visible.map((row) => ({
          salesOrderId: row.id,
          displayOrderNo: row.display_order_no,
          channelOrderId: row.channel_order_id,
          salesChannel: row.sales_channel,
          orderedAt: row.ordered_at,
          totalAmount: row.total_amount,
          phase: row.admin_phase,
          sameAddress: row.same_address,
          matchedBy: row.same_customer ? 'customer' : 'phone',
        })),
        nextCursor: rows.length > PAGE_SIZE && last ? encodeRelatedCursor(last.ordered_at, last.id) : null,
        phoneMatchUnavailable: source.phone_reason,
      };
    }, tx);
  }
}
