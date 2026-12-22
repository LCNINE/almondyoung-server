import type postgres from 'postgres';
import type { LedgerLine } from './ledger-line-rules';
import { recomputeOrderFacts } from './order-facts';

const CHUNK = 1000;

/**
 * 새 줄을 넣고, 그 줄이 속한 주문의 «주문 전체 금액»·«첫 줄 표시» 를 다시 적는다 — 한 트랜잭션이다.
 * 나뉘면 줄만 들어간 채 끊겼을 때 다시 올려도 «이미 있음» 이라 금액이 영영 비어 있다.
 */
export async function insertFreshLines(
  sql: postgres.Sql,
  fresh: LedgerLine[],
  recompute: typeof recomputeOrderFacts = recomputeOrderFacts,
): Promise<{ inserted: number; orders: number }> {
  const orders = new Map(fresh.map((line) => [`${line.channel}\u0000${line.orderNo}`, { channel: line.channel, orderNo: line.orderNo }]));
  return sql.begin(async (transaction) => {
    // as: postgres.js 의 TransactionSql 은 타입 선언(Omit)에서 호출 모양을 잃는다. 실행하면 Sql 과 똑같이 부른다.
    const tx = transaction as unknown as postgres.Sql;
    let inserted = 0;
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const rows = fresh.slice(i, i + CHUNK).map((line) => ({
        source_line_no: line.sourceLineNo,
        customer_code: line.customerCode,
        order_no: line.orderNo,
        channel: line.channel,
        ordered_on: line.orderedOn,
        product_name: line.productName,
        qty: line.qty,
        amount: line.amount,
      }));
      const result = await tx`insert into ledger_import_lines ${tx(rows)} on conflict (source_line_no) do nothing`;
      inserted += result.count;
    }
    // 같은 주문에 줄이 더해졌을 수 있다.
    await recompute(tx, [...orders.values()]);
    return { inserted, orders: orders.size };
  });
}
