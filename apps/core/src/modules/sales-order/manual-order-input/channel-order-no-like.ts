import { sql, type SQL } from 'drizzle-orm';
import { wmsTables } from '../../inventory/schema/inventory.schema';

const SO = wmsTables.salesOrders;

// 판매처 주문의 channel_order_id 앞에는 판매처 id 가 붙어 있어, 그대로 찾으면 번호 일부가 그 id 에 걸린다
export function channelOrderNoLike(pattern: string): SQL {
  return sql`CASE WHEN ${SO.manualVendorId} IS NULL THEN ${SO.channelOrderId} ELSE ${SO.displayOrderNo} END ILIKE ${pattern}`;
}
