import { sql, type SQL } from 'drizzle-orm';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { orderFulfillmentPhaseSql, type OrderShipmentPhase } from '../line-quantities/order-fulfillment-phase.sql';
import type { RelatedCursor } from './related-orders.cursor';
import { ownPhoneSql } from './own-phone.sql';

/** DB timestamp 의 마이크로초를 커서까지 보존한다. */
export const relatedOrderTimeSql = (expr: SQL) =>
  sql`to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export type RelatedOrderRow = {
  id: string;
  display_order_no: string | null;
  channel_order_id: string;
  sales_channel: string;
  ordered_at: string;
  total_amount: number | null;
  same_address: boolean;
  same_customer: boolean;
  admin_phase: OrderShipmentPhase;
};

/** 두 갈래를 따로 읽고 합친다. 같은 회원+전화 주문은 회원 갈래에만 넣는다. */
export function relatedOrdersSql(salesOrderId: string, limit: number, cursor?: RelatedCursor): SQL {
  const after = cursor ? sql`AND (o.order_date, o.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``;

  return sql`
    WITH me AS (
      SELECT so.id, so.customer_id, so.shipping_address_hash, ${ownPhoneSql(sql`so.customer_phone`)} AS phone
        FROM ${wmsTables.salesOrders} so WHERE so.id = ${salesOrderId}::uuid
    ), matches AS (
      SELECT o.id, o.display_order_no, o.channel_order_id, o.sales_channel, o.order_date, o.total_amount,
             coalesce(o.shipping_address_hash = me.shipping_address_hash, false) AS same_address,
             true AS same_customer
        FROM ${wmsTables.salesOrders} o CROSS JOIN me
       WHERE me.customer_id IS NOT NULL AND o.customer_id = me.customer_id AND o.id <> me.id ${after}
      UNION ALL
      SELECT o.id, o.display_order_no, o.channel_order_id, o.sales_channel, o.order_date, o.total_amount,
             coalesce(o.shipping_address_hash = me.shipping_address_hash, false) AS same_address,
             false AS same_customer
        FROM ${wmsTables.salesOrders} o CROSS JOIN me
       WHERE me.phone IS NOT NULL AND ${ownPhoneSql(sql`o.customer_phone`)} = me.phone
         AND (me.customer_id IS NULL OR o.customer_id IS DISTINCT FROM me.customer_id)
         AND o.id <> me.id ${after}
    ), hit AS (
      SELECT * FROM matches ORDER BY order_date DESC, id DESC LIMIT ${limit}
    )
    SELECT hit.id, hit.display_order_no, hit.channel_order_id, hit.sales_channel::text AS sales_channel,
           ${relatedOrderTimeSql(sql`hit.order_date`)} AS ordered_at,
           hit.total_amount, hit.same_address, hit.same_customer, phase.admin_phase
      FROM hit
      JOIN (${orderFulfillmentPhaseSql(sql`SELECT id FROM hit`)}) phase ON phase.sales_order_id = hit.id
     ORDER BY hit.order_date DESC, hit.id DESC
  `;
}
