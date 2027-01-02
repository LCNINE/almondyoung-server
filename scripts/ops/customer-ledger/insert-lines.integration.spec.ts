import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { insertFreshLines } from './insert-lines';
import type { LedgerLine } from './ledger-line-rules';

/** 실행: DATABASE_URL=<스크래치 analytics DB> npx jest --runInBand --testPathPattern="insert-lines.integration" */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('insertFreshLines (실 Postgres)', () => {
  jest.setTimeout(60_000);
  const tag = randomUUID().slice(0, 8);
  const line = (n: number, amount: number): LedgerLine => ({
    sourceLineNo: `${tag}-${n}`,
    customerCode: 'C-AAAAAAAAAAAA',
    orderNo: `o-${tag}`,
    channel: 'market',
    orderedOn: '2024-03-05',
    productName: `상품 ${n}`,
    qty: 1,
    amount,
  });
  let sql: postgres.Sql;
  const read = () => sql<{ order_amount: string }[]>`
    select order_amount::text from ledger_import_lines where order_no = ${`o-${tag}`} order by source_line_no`;

  beforeAll(() => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
  });
  afterAll(async () => {
    await sql`delete from ledger_import_lines where source_line_no like ${`${tag}-%`}`;
    await sql.end();
  });

  it('주문 금액을 적다가 끊기면 줄도 남지 않는다 — 남으면 다시 올려도 «이미 있음» 이라 금액이 영영 비어 있다', async () => {
    const cut = () => Promise.reject(new Error('연결이 끊겼다'));
    await expect(insertFreshLines(sql, [line(1, 3000), line(2, 500)], cut)).rejects.toThrow('연결이 끊겼다');
    expect(await read()).toHaveLength(0);
  });

  it('줄과 주문 금액을 함께 싣고 센다', async () => {
    expect(await insertFreshLines(sql, [line(1, 3000), line(2, 500)])).toEqual({ inserted: 2, orders: 1 });
    expect(await read()).toEqual([{ order_amount: '3500' }, { order_amount: '3500' }]);
  });

  it('이미 있는 줄은 세지 않는다', async () => {
    expect(await insertFreshLines(sql, [line(1, 3000)])).toEqual({ inserted: 0, orders: 1 });
  });
});
