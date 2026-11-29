import { sql, SQL } from 'drizzle-orm';
import { sellmateLineSql } from '../services/sellmate-handed-over-shipments';

/**
 * 목록을 «재고를 받는 순서»로 보여 주기 위한 ORDER BY 조각. **배정을 정하지 않는다** — 배정은 `allocate` 뿐이다.
 * 별칭: line(shipment_lines) · item(fulfillment_order_items) · fo(fulfillment_orders).
 *
 * 순서는 `allocate` 와 같다(설계 §2): ⓪ 셀메이트에 넘긴 주문의 줄 ① 순위(우선 → 보통 → 후순위) ② 발견 시각
 * ③ 출고주문 항목 id ④ 채우는 순서(`fill_order`) ⑤ 줄 id. 보류 줄은 받지 않지만 목록에는 보여야 하므로 맨 뒤(순위 다음 칸)에 둔다.
 * 발견 시각은 입력 읽기(`allocation-inputs.reader.ts`)와 같은 COALESCE 이고, 밀리초로 자른다 — 배정 함수는 시각을
 * JS Date(밀리초)로 받으므로 그보다 잘게 보면 함수가 동률로 보는 두 줄을 SQL 이 갈라 순서가 어긋난다.
 * 이 정렬과 배정 함수의 순서 정의는 `allocation-order.sql.integration.spec.ts` 가 견준다.
 *
 * 배정 경로(입력 읽기·`allocate`·맞추기)는 이 파일을 import 하지 않는다(`allocation-purity.guard.spec.ts`).
 */
export function allocationOrderSql(aliases: { line: SQL; item: SQL; fo: SQL }): SQL {
  const { line, item, fo } = aliases;
  const rank = sql`CASE
    WHEN ${sellmateLineSql({ item, fo })} THEN 0
    WHEN ${item}.allocation_tier = 'priority' THEN 1
    WHEN ${item}.allocation_tier = 'normal' THEN 2
    WHEN ${item}.allocation_tier = 'low' THEN 3
    ELSE 4
  END`;
  const discoveredAt = sql`date_trunc('milliseconds', COALESCE(
    (SELECT sales_order.created_at FROM sales_orders sales_order WHERE sales_order.id = ${fo}.sales_order_id),
    ${fo}.created_at
  ))`;
  return sql`${rank}, ${discoveredAt}, ${item}.id, ${line}.fill_order, ${line}.id`;
}
