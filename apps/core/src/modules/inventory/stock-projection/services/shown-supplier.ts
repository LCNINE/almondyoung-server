import { sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { original } from '../../core/services/stock-event-edits';
import { wmsTables } from '../../schema/inventory.schema';

const { inboundReceiptLines, purchaseOrderReceiptLines, purchaseOrders, skuSuppliers } = wmsTables;

/** 화면에 보이는 공급처 id: 저장된 값, 없으면 발주 공급처, 없으면 상품의 하나뿐인 공급처. 원래 기록 alias `e` 를 전제로 한다 */
export const shownSupplierId = (stored: AnyPgColumn): SQL<string | null> => sql<string | null>`coalesce(${stored}, (
  select ${purchaseOrders.supplierId} from ${purchaseOrderReceiptLines}
  inner join ${purchaseOrders} on ${purchaseOrders.id} = ${purchaseOrderReceiptLines.poId}
  inner join ${inboundReceiptLines} on ${inboundReceiptLines.id} = ${purchaseOrderReceiptLines.receiptLineId}
  where ${inboundReceiptLines.eventId} = ${original.id}
  order by ${inboundReceiptLines.createdAt}, ${inboundReceiptLines.id} limit 1
), (
  select min(${skuSuppliers.supplierId}::text)::uuid from ${skuSuppliers}
  where ${skuSuppliers.skuId} = ${original.skuId} having count(*) = 1
))`;
