import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { recomputeOrderFacts } from './order-facts';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --testPathPattern="order-facts.integration"
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('recomputeOrderFacts (실 Postgres)', () => {
  jest.setTimeout(60_000);
  const tag = randomUUID().slice(0, 8);
  const order = { channel: 'market', orderNo: `o1-${tag}` };
  let sql: postgres.Sql;

  const insert = (n: number, productName: string, amount: number) => sql`
    insert into ledger_import_lines (source_line_no, customer_code, order_no, channel, ordered_on, product_name, qty, amount)
    values (${`${tag}-${n}`}, 'C-AAAAAAAAAAAA', ${order.orderNo}, ${order.channel}, '2024-03-05', ${productName}, 1, ${amount})`;
  const read = () => sql<{ n: string; order_amount: string; first: boolean }[]>`
    select split_part(source_line_no, '-', 2) as n, order_amount::text, first_in_order_product as first
    from ledger_import_lines where order_no = ${order.orderNo} order by source_line_no`;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
  });
  afterAll(async () => {
    await sql`delete from ledger_import_lines where source_line_no like ${`${tag}-%`}`;
    await sql.end();
  });

  it('주문 전체 금액과 상품별 첫 줄을 적는다', async () => {
    await insert(1, '상품 A', 3000);
    await insert(2, '상품 A', 2000);
    await insert(3, '상품 B', 500);
    await recomputeOrderFacts(sql, [order]);
    expect(await read()).toEqual([
      { n: '1', order_amount: '5500', first: true },
      { n: '2', order_amount: '5500', first: false },
      { n: '3', order_amount: '5500', first: true },
    ]);
  });

  it('같은 주문에 줄이 더해지면 다시 계산한다', async () => {
    await insert(4, '상품 A', 9000);
    await recomputeOrderFacts(sql, [order]);
    expect(await read()).toEqual([
      { n: '1', order_amount: '14500', first: false },
      { n: '2', order_amount: '14500', first: false },
      { n: '3', order_amount: '14500', first: true },
      { n: '4', order_amount: '14500', first: true },
    ]);
  });

  it('금액이 같으면 줄 번호가 작은 줄이 첫 줄이다', async () => {
    const tie = { channel: 'market', orderNo: `o2-${tag}` };
    await sql`insert into ledger_import_lines (source_line_no, customer_code, order_no, channel, ordered_on, product_name, qty, amount)
      values (${`${tag}-8`}, 'C-AAAAAAAAAAAA', ${tie.orderNo}, 'market', '2024-03-05', '상품 A', 1, 100),
             (${`${tag}-9`}, 'C-AAAAAAAAAAAA', ${tie.orderNo}, 'market', '2024-03-05', '상품 A', 1, 100)`;
    await recomputeOrderFacts(sql, [tie]);
    const rows = await sql<{ source_line_no: string; first: boolean }[]>`
      select source_line_no, first_in_order_product as first from ledger_import_lines where order_no = ${tie.orderNo} order by 1`;
    expect(rows.map((r) => r.first)).toEqual([true, false]);
  });
});
