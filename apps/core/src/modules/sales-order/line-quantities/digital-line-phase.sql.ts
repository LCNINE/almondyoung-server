import { sql, type SQL } from 'drizzle-orm';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { digitalAssetOwnerships, productVariantDigitalAssetLinks } from '../../library/schema/library.schema';

/** 디지털 판매 줄의 다운로드 단계 */
export type DigitalLinePhase = 'download_waiting' | 'download_ready' | 'downloaded' | 'cancelled';

/**
 * 디지털 판매 줄마다 다운로드 단계를 낸다. 행 = (sales_order_line_id, sales_order_id, digital_phase).
 * 줄의 variant 에 걸린 에셋에 대해 이 주문이 준 권한을 본다.
 *   살아 있는 권한이 없음 — 회수된 권한이 있으면 cancelled, 아예 없으면 download_waiting
 *   살아 있는 권한을 고객이 전부 받음(exercised) → downloaded
 *   그 밖 → download_ready
 * `salesOrderScope` 는 판매주문 id 한 열을 내는 SELECT.
 */
export function digitalLinePhasesSql(salesOrderScope: SQL): SQL {
  return sql`
    select digital_line.id as sales_order_line_id,
           digital_line.sales_order_id,
           case
             when count(grant_row.id) filter (where grant_row.revoked_at is null) = 0 then
               case when count(grant_row.id) > 0 then 'cancelled' else 'download_waiting' end
             when bool_and(grant_row.exercised_at is not null) filter (where grant_row.revoked_at is null)
               then 'downloaded'
             else 'download_ready'
           end as digital_phase
      from ${wmsTables.salesOrderLines} as digital_line
      left join ${productVariantDigitalAssetLinks} as asset_link on asset_link.variant_id = digital_line.variant_id
      left join ${digitalAssetOwnerships} as grant_row
        on grant_row.sales_order_id = digital_line.sales_order_id
       and grant_row.asset_id = asset_link.asset_id
     where digital_line.sales_order_id in (${salesOrderScope})
       and digital_line.fulfillment_kind = 'digital'
     group by digital_line.id, digital_line.sales_order_id
  `;
}
