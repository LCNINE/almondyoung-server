import { randomBytes, randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { selectForgetRows } from './forget-codes';

/** 실행: DATABASE_URL=<스크래치 analytics DB> npx jest --runInBand scripts/ops/customer-ledger/forget-codes.integration */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** 이 스펙만의 고객 코드 — 실려 있는 줄의 코드와 겹치지 않게 무작위로 짓는다. */
const randomCode = (): string => `C-${[...randomBytes(12)].map((byte) => BASE32[byte % 32]).join('')}`;

describeIfDb('selectForgetRows (실 Postgres)', () => {
  jest.setTimeout(60_000);
  const tag = randomUUID().slice(0, 8);
  const today = '2026-12-21';
  const code = {
    fiveYears: randomCode(),
    exactlyFiveYears: randomCode(),
    oldButLinked: randomCode(),
    deleted: randomCode(),
    deletedThenOrdered: randomCode(),
    deletedButLinked: randomCode(),
  };
  const codes = Object.values(code);
  const userId = `u-${tag}`;
  const rejoinedUserId = `u-${tag}-rejoined`;
  let sql: postgres.Sql;
  let lineNo = 0;
  const line = (customerCode: string, orderedOn: string) => {
    lineNo += 1;
    return {
      source_line_no: `${tag}-${lineNo}`,
      customer_code: customerCode,
      order_no: `o-${tag}-${lineNo}`,
      channel: 'market',
      ordered_on: orderedOn,
      product_name: `상품 ${lineNo}`,
      qty: 1,
      amount: 1000,
    };
  };

  beforeAll(async () => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    const lines = [
      line(code.fiveYears, '2019-05-01'),
      line(code.fiveYears, '2021-12-20'),
      line(code.exactlyFiveYears, '2021-12-21'),
      line(code.oldButLinked, '2020-01-01'),
      line(code.deleted, '2026-10-10'),
      line(code.deleted, '2026-12-01'),
      line(code.deletedThenOrdered, '2026-12-01'),
      line(code.deletedThenOrdered, '2026-12-02'),
    ];
    await sql`insert into ledger_import_lines ${sql(lines)}`;
    await sql`insert into ledger_customer_links (user_id, customer_code) values (${userId}, ${code.oldButLinked})`;
    // 영구 삭제된 뒤 같은 번호로 다시 가입한 회원 — 지울 코드에 적혀 있어도 지금 짝이 있다.
    await sql`insert into ledger_customer_links (user_id, customer_code) values (${rejoinedUserId}, ${code.deletedButLinked})`;
    // 한국 시각 12-01 01:00 — UTC 날짜(11-30)로 읽으면 12-01 줄이 «지운 뒤 주문» 으로 잘못 걸린다.
    const forgotten = [code.deleted, code.deletedThenOrdered, code.deletedButLinked].map((customerCode) => ({
      customer_code: customerCode,
      forgotten_at: '2026-11-30T16:00:00',
    }));
    await sql`insert into ledger_forgotten_codes ${sql(forgotten)}`;
  });
  afterAll(async () => {
    await sql`delete from ledger_import_lines where source_line_no like ${`${tag}-%`}`;
    await sql`delete from ledger_customer_links where user_id in ${sql([userId, rejoinedUserId])}`;
    await sql`delete from ledger_forgotten_codes where customer_code in ${sql(codes)}`;
    await sql.end();
  });

  it('5년 지난 코드와 영구 삭제된 회원의 코드만 낸다 — 짝이 있거나 지운 뒤 주문한 코드는 뺀다', async () => {
    const rows = (await selectForgetRows(sql, today)).filter((row) => codes.includes(row.customerCode));
    const expected = [
      { customerCode: code.fiveYears, forgetOn: '2021-12-20', reason: 'five-years' },
      { customerCode: code.deleted, forgetOn: '2026-12-01', reason: 'member-deleted' },
    ].sort((a, b) => (a.customerCode < b.customerCode ? -1 : 1));
    expect(rows).toEqual(expected);
  });

  it('지울 코드에 적혀 있어도 지금 짝이 있는 코드는 내지 않는다 — 다시 가입한 회원의 연락처를 지킨다', async () => {
    const rows = await selectForgetRows(sql, today);
    expect(rows.filter((row) => row.customerCode === code.deletedButLinked)).toEqual([]);
  });
});
