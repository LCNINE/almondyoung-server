import { inArray, notInArray, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { lineDemandSql, lineSkuQuantitiesSql } from './line-quantities.sql';

/** 더 나갈 물건이 없는 판매주문. `shipped`·`delivered` 는 core 밖에서 나간 주문이다(`orderStatusEnum` 주석). */
export const CLOSED_SALES_ORDER_STATUSES = ['cancelled', 'shipped', 'delivered', 'timeout'] as const;

type UnheldRow = { sku_id: string; quantity: number };

/**
 * 이미 팔렸지만 아직 재고를 잡지 못한 수량 — SKU 별 합 (#1246). 0 인 SKU 는 담지 않는다.
 * 판매가능수량은 «실재고 − 확정 예약»이라 출고주문을 만들기 전·매칭 대기·보류 주문의 수량이 남아 있다.
 * 마켓에 수량을 보낼 때 이만큼 빼지 않으면 팔린 물건이 다시 팔린다.
 *
 * 채널을 가리지 않고 끝나지 않은 주문을 모두 본다. 줄 × SKU 마다 0 에서 자른 뒤 합한다 — 초과 예약된 줄이 다른
 * 주문의 수량을 깎지 않게.
 *   FO 있음: demand × 1개당 수량 − (예약 + 출고 + 넘김). 구성 밖 SKU 는 미출고 − 예약 − 넘김
 *   FO 없음: demand × 운영자가 정한 구성, 없으면 지금 매칭의 링크 수량
 */
export async function readUnheldDemandBySku(trx: DbTx, skuIds: readonly string[]): Promise<Map<string, number>> {
  if (skuIds.length === 0) return new Map();
  const t = wmsTables;
  const openOrders = sql`
    select open_so.id
      from ${t.salesOrders} as open_so
     where ${notInArray(sql`open_so.status`, [...CLOSED_SALES_ORDER_STATUSES])}`;
  const hasFo = sql`exists (select 1 from ${t.fulfillmentOrders} as any_fo where any_fo.sales_order_id = sol.sales_order_id)`;
  const demand = lineDemandSql(sql`sol.quantity`, sql`sol.id`);

  const rows = await trx.execute<UnheldRow>(sql`
    select unheld.sku_id, sum(unheld.quantity)::int as quantity
      from (
        select line_sku.sku_id,
               greatest(
                 case when line_sku.qty_per_unit is null
                      then line_sku.outstanding - line_sku.reserved - line_sku.forwarded
                      else ${demand} * line_sku.qty_per_unit
                           - line_sku.reserved - line_sku.shipped - line_sku.forwarded
                 end, 0) as quantity
          from (${lineSkuQuantitiesSql(openOrders)}) as line_sku
          join ${t.salesOrderLines} as sol on sol.id = line_sku.sales_order_line_id
        union all
        select composition.sku_id, greatest(${demand}, 0) * composition.qty_per_unit
          from ${t.salesOrderLines} as sol
          join ${t.salesOrderLineCompositions} as composition on composition.sales_order_line_id = sol.id
         where sol.sales_order_id in (${openOrders}) and not ${hasFo}
        union all
        select link.sku_id, greatest(${demand}, 0) * link.quantity
          from ${t.salesOrderLines} as sol
          join ${t.productMatchings} as matching
            on matching.variant_id = sol.variant_id and matching.status = 'matched' and matching.strategy = 'variant'
          join ${t.productVariantSkuLinks} as link on link.product_matching_id = matching.id
         where sol.sales_order_id in (${openOrders}) and not ${hasFo}
           and not exists (
             select 1 from ${t.salesOrderLineCompositions} as decided where decided.sales_order_line_id = sol.id
           )
      ) as unheld
     where unheld.quantity > 0 and ${inArray(sql`unheld.sku_id`, [...skuIds])}
     group by unheld.sku_id
  `);
  return new Map(rows.map((row) => [row.sku_id, row.quantity]));
}
