import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, inArray, like } from 'drizzle-orm';
import {
  analyticsSchema,
  factCustomerOrders,
  factOrderItems,
  ledgerCustomerLinks,
  ledgerImportLines,
  ledgerLinesView,
} from '../../schema';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/analytics \
 *   npx jest --testPathPattern="ledger-lines-view.integration"
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('ledger_lines_v (실 Postgres)', () => {
  jest.setTimeout(60_000);

  const tag = randomUUID().slice(0, 8);
  const code = `C-${tag.toUpperCase().replace(/[^A-Z2-7]/g, 'A').padEnd(12, 'A')}`;
  const u1 = `itest-u1-${tag}`;
  const u2 = `itest-u2-${tag}`;
  const u3 = `itest-u3-${tag}`;
  const mall = 'medusa';
  const [m1, m2, m3, m4, m5, n1] = [`m1-${tag}`, `m2-${tag}`, `m3-${tag}`, `m4-${tag}`, `m5-${tag}`, `n1-${tag}`];
  const tape = `테이프 A ${tag}`;

  let sql: postgres.Sql;
  let db: ReturnType<typeof drizzle<typeof analyticsSchema>>;

  const item = (orderKey: string, customerId: string, n: number, price: Partial<typeof factOrderItems.$inferInsert>) => ({
    messageId: `${tag}${orderKey.slice(0, 2)}${n}`.padEnd(26, '0'),
    orderKey,
    salesChannel: mall,
    customerId,
    orderItemId: `${orderKey}-${n}`,
    masterId: `master-${tag}`,
    productName: tape,
    quantity: 1,
    ...price,
  });

  beforeAll(async () => {
    sql = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(sql, { schema: analyticsSchema });

    await db.insert(ledgerImportLines).values([
      { sourceLineNo: `${tag}-1`, customerCode: code, orderNo: `o1-${tag}`, channel: 'market', orderedOn: '2024-03-05', productName: tape, qty: 1, amount: 10000, orderAmount: 15000, firstInOrderProduct: true },
      { sourceLineNo: `${tag}-2`, customerCode: code, orderNo: `o1-${tag}`, channel: 'market', orderedOn: '2024-03-05', productName: `글루 B ${tag}`, qty: 1, amount: 5000, orderAmount: 15000, firstInOrderProduct: false },
    ]);
    await db.insert(ledgerCustomerLinks).values([
      { customerCode: code, userId: u1 },
      // 한 번호를 여러 계정이 쓰면 그 계정들이 같은 코드를 가리킨다.
      { customerCode: code, userId: u3 },
    ]);
    await db.insert(factCustomerOrders).values([
      { salesChannel: mall, externalOrderId: m1, orderId: m1, customerId: u1, originalAmount: 8000, orderedAt: new Date('2026-05-01T16:00:00Z') },
      { salesChannel: mall, externalOrderId: m2, orderId: m2, customerId: u1, originalAmount: 4000, orderedAt: new Date('2026-05-03T01:00:00Z'), cancelledAt: new Date('2026-05-03T02:00:00Z') },
      { salesChannel: mall, externalOrderId: m3, orderId: m3, customerId: u2, originalAmount: 2100, orderedAt: new Date('2026-05-04T01:00:00Z') },
      { salesChannel: mall, externalOrderId: m4, orderId: m4, customerId: u2, originalAmount: 1, orderedAt: new Date('2026-05-05T01:00:00Z') },
      { salesChannel: mall, externalOrderId: m5, orderId: m5, customerId: u3, originalAmount: 1200, orderedAt: new Date('2026-05-07T01:00:00Z') },
      // 마켓 주문에 회원 id 가 실려 와도 자사몰 갈래로 읽히면 안 된다 — 마켓은 실은 줄(보충분)로만 들어온다.
      { salesChannel: 'naver', externalOrderId: n1, orderId: n1, customerId: u2, originalAmount: 9000, orderedAt: new Date('2026-05-06T01:00:00Z') },
    ]);
    await db.insert(factOrderItems).values([
      item(m1, u1, 1, { totalPrice: 3000 }),
      item(m1, u1, 2, { totalPrice: 2000 }),
      item(m2, u1, 1, { totalPrice: 4000 }),
      item(m3, u2, 1, { totalPrice: null, unitPrice: 700, quantity: 3 }),
      item(m4, u2, 1, { totalPrice: null, unitPrice: 1_500_000_000, quantity: 2 }),
      item(m5, u3, 1, { totalPrice: 1200 }),
      { ...item(n1, u2, 1, { totalPrice: 9000 }), salesChannel: 'naver' },
    ]);
  });

  afterAll(async () => {
    await db.delete(ledgerImportLines).where(like(ledgerImportLines.sourceLineNo, `${tag}-%`));
    await db.delete(ledgerCustomerLinks).where(eq(ledgerCustomerLinks.customerCode, code));
    await db.delete(factOrderItems).where(inArray(factOrderItems.orderKey, [m1, m2, m3, m4, m5, n1]));
    await db.delete(factCustomerOrders).where(inArray(factCustomerOrders.externalOrderId, [m1, m2, m3, m4, m5, n1]));
    await sql.end();
  });

  const linesOf = (customerKey: string) => db.select().from(ledgerLinesView).where(eq(ledgerLinesView.customerKey, customerKey));
  const linesOfOrder = (orderKey: string) => db.select().from(ledgerLinesView).where(eq(ledgerLinesView.orderKey, orderKey));

  it('과거 주문과 짝지어진 회원의 자사몰 주문이 같은 고객 키로 나온다', async () => {
    const rows = await linesOf(code);
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.channel).sort()).toEqual(['mall', 'mall', 'mall', 'market', 'market']);
  });

  it('한 코드를 가리키는 회원이 둘이면 두 회원의 자사몰 주문이 그 코드 한 고객으로 읽힌다', async () => {
    const rows = await db.select().from(ledgerLinesView).where(eq(ledgerLinesView.orderKey, `mall:${m5}`));
    expect(rows.map((row) => row.customerKey)).toEqual([code]);
  });

  it('자사몰 날짜는 한국 날짜다', async () => {
    const rows = await linesOfOrder(`mall:${m1}`);
    expect(rows.map((r) => r.orderedOn)).toEqual(['2026-05-02', '2026-05-02']);
  });

  it('전체 취소된 주문은 나오지 않는다', async () => {
    expect(await linesOfOrder(`mall:${m2}`)).toHaveLength(0);
  });

  it('짝 없는 회원은 u: 를 붙인 회원 id 가 고객 키다', async () => {
    const rows = await linesOfOrder(`mall:${m3}`);
    expect(rows.map((r) => r.customerKey)).toEqual([`u:${u2}`]);
    expect(Number(rows[0].amount)).toBe(2100);
  });

  it('단가×수량이 int 범위를 넘어도 뷰가 깨지지 않는다', async () => {
    const rows = await linesOfOrder(`mall:${m4}`);
    expect(Number(rows[0].amount)).toBe(3_000_000_000);
  });

  it('자사몰이 아닌 채널의 주문 사실은 읽지 않는다', async () => {
    expect(await linesOfOrder(`mall:${n1}`)).toHaveLength(0);
    expect((await linesOf(`u:${u2}`)).map((r) => r.orderKey).sort()).toEqual([`mall:${m3}`, `mall:${m4}`]);
  });

  it('주문 전체 금액은 그 주문 줄 금액의 합이다', async () => {
    const rows = await linesOfOrder(`market:o1-${tag}`);
    expect(rows.map((r) => Number(r.orderAmount))).toEqual([15000, 15000]);
  });

  it('과거 줄의 두 값은 표에 적힌 대로 나온다', async () => {
    const rows = await linesOfOrder(`market:o1-${tag}`);
    // 창 함수로 다시 계산했다면 둘 다 참이다(서로 다른 상품) — 표의 값을 그대로 읽는지 본다.
    expect(rows.map((r) => r.firstInOrderProduct).sort()).toEqual([false, true]);
  });

  it('같은 주문의 같은 상품은 첫 줄만 표시된다', async () => {
    const rows = await linesOfOrder(`mall:${m1}`);
    expect(rows.filter((r) => r.firstInOrderProduct)).toHaveLength(1);
  });
});
