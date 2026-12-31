import { inArray, notInArray, sql, type SQL } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { lineDemandSql, lineSkuQuantitiesSql } from './line-quantities.sql';

/** 더 나갈 물건이 없는 판매주문. `shipped`·`delivered` 는 core 밖에서 나간 주문이다(`orderStatusEnum` 주석). */
export const CLOSED_SALES_ORDER_STATUSES = ['cancelled', 'shipped', 'delivered', 'timeout'] as const;

type UnheldRow = { sku_id: string; quantity: number };

const IS_OPEN: SQL = notInArray(sql`so.status`, [...CLOSED_SALES_ORDER_STATUSES]);

/** 창고에서 나가는 줄 — `lineRouteOf`(product-matching/line-composition)와 같은 규칙이다. 디지털·외주 인쇄 줄은 출고주문이 없다. */
const WAREHOUSE_LINE: SQL = sql`
  sol.fulfillment_kind is distinct from 'digital' and sol.requires_shipping is distinct from false
  and sol.almond_design_id is null and sol.print_file_id is null`;

/**
 * 이미 팔렸지만 아직 재고를 잡지 못한 수량 — SKU 별 합 (#1246). 0 인 SKU 는 담지 않는다.
 * 판매가능수량은 «실재고 − 확정 예약»이라 출고주문을 만들기 전·매칭 대기·보류 주문의 수량이 남아 있다.
 * 마켓에 수량을 보낼 때 이만큼 빼지 않으면 팔린 물건이 다시 팔린다.
 *
 * 채널을 가리지 않고 끝나지 않은 주문을 모두 본다. 줄 × SKU 마다 0 에서 자른 뒤 합한다 — 초과 예약된 줄이 다른
 * 주문의 수량을 깎지 않게.
 *   출고 항목이 있는 (줄, SKU): 미출고 − 예약 − 넘김
 *   없는 줄: demand × 굳은 구성, 구성도 없으면 지금 매칭의 링크 수량. 다 나간 주문에 뒤늦게 더한 줄(교환·추가 발송)도 여기다
 *
 * core 가 출고한 주문은 `sales_orders.status` 가 바뀌지 않아 «끝나지 않은 주문»이 계속 쌓인다(ADR-0017). 부르는 쪽이 매분
 * 읽으므로 옛 주문을 훑지 않게 좁힌다: 미출고 항목이 남은 주문의 id 를 먼저 뽑아 그 주문만 `lineSkuQuantitiesSql` 에 넣고,
 * 출고 항목이 없는 줄은 출고주문이 없는 주문의 줄과 교환·추가 발송 줄에서만 찾는다. 출고주문이 생긴 뒤 줄을 더하는 길은 그 둘뿐이다.
 */
export async function readUnheldDemandBySku(trx: DbTx, skuIds: readonly string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (skuIds.length === 0) return result;
  for (const rows of [await boxedRows(trx, skuIds), await unboxedRows(trx, skuIds)]) {
    for (const row of rows) result.set(row.sku_id, (result.get(row.sku_id) ?? 0) + row.quantity);
  }
  return result;
}

/** 출고 항목이 있는 (줄, SKU) */
async function boxedRows(trx: DbTx, skuIds: readonly string[]): Promise<UnheldRow[]> {
  const t = wmsTables;
  const orders = await trx.execute<{ id: string }>(sql`
    select distinct fo.sales_order_id as id
      from ${t.fulfillmentOrderItems} as foi
      join ${t.fulfillmentOrders} as fo on fo.id = foi.fulfillment_order_id
      join ${t.salesOrders} as so on so.id = fo.sales_order_id
     where foi.qty - foi.shipped_qty - foi.canceled_qty > 0 and ${IS_OPEN}`);
  if (orders.length === 0) return [];
  const orderIds = sql.param(`{${orders.map((order) => order.id).join(',')}}`);

  return trx.execute<UnheldRow>(sql`
    select line_sku.sku_id, sum(line_sku.outstanding - line_sku.reserved - line_sku.forwarded)::int as quantity
      from (${lineSkuQuantitiesSql(sql`select unnest(${orderIds}::uuid[])`)}) as line_sku
     where line_sku.outstanding - line_sku.reserved - line_sku.forwarded > 0
       and ${inArray(sql`line_sku.sku_id`, [...skuIds])}
     group by line_sku.sku_id
  `);
}

/** 출고 항목이 없는 줄 */
async function unboxedRows(trx: DbTx, skuIds: readonly string[]): Promise<UnheldRow[]> {
  const t = wmsTables;
  const line = sql`sol.id, sol.sales_order_id, sol.variant_id, sol.quantity`;
  const demand = lineDemandSql(sql`line.quantity`, sql`line.id`);
  // 출고 항목의 sales_order_line_id 는 varchar 에 인덱스가 없다 — 그 주문의 출고주문으로 좁힌 뒤 비교한다
  const itemOf = (skuFilter: SQL) => sql`
    select 1
      from ${t.fulfillmentOrders} as fo
      join ${t.fulfillmentOrderItems} as foi on foi.fulfillment_order_id = fo.id
     where fo.sales_order_id = line.sales_order_id and foi.sales_order_line_id = line.id::text ${skuFilter}`;

  return trx.execute<UnheldRow>(sql`
    with line as materialized (
      select ${line}
        from ${t.salesOrders} as so
        join ${t.salesOrderLines} as sol on sol.sales_order_id = so.id
       where ${IS_OPEN} and ${WAREHOUSE_LINE}
         and not exists (select 1 from ${t.fulfillmentOrders} as fo where fo.sales_order_id = so.id)
      union all
      select ${line}
        from ${t.salesOrderLines} as sol
        join ${t.salesOrders} as so on so.id = sol.sales_order_id
       where (sol.exchange_return_line_id is not null or sol.extra_send_reason is not null)
         and ${IS_OPEN} and ${WAREHOUSE_LINE}
         and exists (select 1 from ${t.fulfillmentOrders} as fo where fo.sales_order_id = so.id)
    )
    select unheld.sku_id, sum(unheld.quantity)::int as quantity
      from (
        select composition.sku_id, ${demand} * composition.qty_per_unit as quantity
          from line
          join ${t.salesOrderLineCompositions} as composition on composition.sales_order_line_id = line.id
         where not exists (${itemOf(sql`and foi.sku_id = composition.sku_id`)})
        union all
        select link.sku_id, ${demand} * link.quantity
          from line
          join ${t.productMatchings} as matching
            on matching.variant_id = line.variant_id and matching.status = 'matched' and matching.strategy = 'variant'
          join ${t.productVariantSkuLinks} as link on link.product_matching_id = matching.id
         where not exists (
             select 1 from ${t.salesOrderLineCompositions} as decided where decided.sales_order_line_id = line.id
           )
           and not exists (${itemOf(sql``)})
      ) as unheld
     where unheld.quantity > 0 and ${inArray(sql`unheld.sku_id`, [...skuIds])}
     group by unheld.sku_id
  `);
}
