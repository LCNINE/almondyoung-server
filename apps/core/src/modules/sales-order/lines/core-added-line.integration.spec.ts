import { randomUUID } from 'crypto';
import { sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { seedOrder } from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { coreAddedLineSql } from './core-added-line';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

async function insertLine(
  tx: DbTx,
  salesOrderId: string,
  marks: { extraSendReason?: string; resendOfLineId?: string | null } = {},
): Promise<string> {
  const [row] = await tx
    .insert(wmsTables.salesOrderLines)
    .values({
      salesOrderId,
      variantId: randomUUID(),
      productName: 'X',
      quantity: 1,
      unitPrice: 0,
      // 일부러 타입 밖 값도 넣어 CHECK 를 본다
      extraSendReason: marks.extraSendReason as never,
      resendOfLineId: marks.resendOfLineId ?? null,
    })
    .returning({ id: wmsTables.salesOrderLines.id });
  return row.id;
}

describeIfDb('core-added-line (DB)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await client.end();
  });

  /** CHECK 위반은 트랜잭션을 망가뜨리므로 한 문장씩 따로 연다 */
  async function expectCheckViolation(fn: (tx: DbTx) => Promise<unknown>): Promise<void> {
    let message = '';
    try {
      await db.transaction(async (tx) => {
        await fn(tx as unknown as DbTx);
      });
    } catch (e) {
      const err = e as { message?: string; cause?: { message?: string; constraint_name?: string } };
      message = `${err.message ?? ''} ${err.cause?.message ?? ''} ${err.cause?.constraint_name ?? ''}`;
    }
    expect(message).toContain('ck_sales_order_lines_extra_send');
  }

  it('selects only core-added lines with the SQL predicate', async () => {
    await inRollbackTx(db, async (tx) => {
      const order = await seedOrder(tx);
      const original = await insertLine(tx, order.salesOrderId);
      const sample = await insertLine(tx, order.salesOrderId, { extraSendReason: 'sample' });
      const resend = await insertLine(tx, order.salesOrderId, { extraSendReason: 'missing', resendOfLineId: original });

      const rows = await tx.execute(
        sql`SELECT l.id FROM sales_order_lines l WHERE l.sales_order_id = ${order.salesOrderId} AND ${coreAddedLineSql(sql`l`)}`,
      );
      const ids = (rows as unknown as { id: string }[]).map((r) => r.id).sort();
      expect(ids).toEqual([sample, resend].sort());
    });
  });

  it('rejects a resend without the original line', async () => {
    await expectCheckViolation(async (tx) => {
      const order = await seedOrder(tx);
      await insertLine(tx, order.salesOrderId, { extraSendReason: 'missing', resendOfLineId: null });
    });
  });

  it('rejects a sample that points to an original line', async () => {
    await expectCheckViolation(async (tx) => {
      const order = await seedOrder(tx);
      await insertLine(tx, order.salesOrderId, { extraSendReason: 'sample', resendOfLineId: order.lineId });
    });
  });

  it('rejects an unknown reason', async () => {
    await expectCheckViolation(async (tx) => {
      const order = await seedOrder(tx);
      await insertLine(tx, order.salesOrderId, { extraSendReason: 'gift' });
    });
  });
});
