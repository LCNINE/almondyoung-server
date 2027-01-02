import type postgres from 'postgres';

const CHUNK = 1000;

export type LedgerOrderRef = { channel: string; orderNo: string };

/**
 * 과거 줄의 «주문 전체 금액» 과 «그 주문에서 그 상품의 첫 줄» 을 다시 적는다.
 * 뷰가 조회 때마다 창 함수로 계산하지 않게, 싣는 쪽이 줄을 넣은 뒤 그 주문들에 대해 부른다.
 * 첫 줄 = 그 주문·그 상품 이름에서 금액이 가장 큰 줄(같으면 줄 번호가 작은 줄).
 */
export async function recomputeOrderFacts(sql: postgres.Sql, orders: LedgerOrderRef[]): Promise<void> {
  const unique = [...new Map(orders.map((order) => [`${order.channel}\u0000${order.orderNo}`, order])).values()];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const part = unique.slice(i, i + CHUNK);
    await sql`
      with target as (
        select * from unnest(${part.map((o) => o.channel)}::text[], ${part.map((o) => o.orderNo)}::text[]) as t(channel, order_no)
      ),
      facts as (
        select l.source_line_no,
               sum(l.amount) over (partition by l.channel, l.order_no) as order_amount,
               row_number() over (partition by l.channel, l.order_no, l.product_name order by l.amount desc, l.source_line_no) = 1 as first
        from ledger_import_lines l
        join target t on t.channel = l.channel and t.order_no = l.order_no
      )
      update ledger_import_lines l
      set order_amount = f.order_amount, first_in_order_product = f.first
      from facts f
      where f.source_line_no = l.source_line_no
        and (l.order_amount is distinct from f.order_amount or l.first_in_order_product is distinct from f.first)`;
  }
}
