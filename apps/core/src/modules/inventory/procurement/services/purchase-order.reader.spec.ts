import { drizzle } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { wmsSchema, type DbTx } from '../../schema/inventory.schema';
import { inspectedSkusQuery } from './purchase-order.reader';

describe('검수가 받은 품목 조회', () => {
  const client = postgres('postgres://unused:unused@127.0.0.1:1/unused', { max: 1 });

  afterAll(() => client.end());

  it('줄이 새 회차로 옮겨도 원래 입고 기록의 저널로 검수와 잇는다', () => {
    const tx = drizzle(client, { schema: wmsSchema }) as unknown as DbTx;
    const { sql } = inspectedSkusQuery(tx, ['po']).toSQL();

    expect(sql).toContain('"inbound_receipts"."id" = "purchase_order_inspections"."receipt_id"');
    expect(sql).toContain('"purchase_order_receipt_lines"."po_id" = "purchase_order_inspections"."po_id"');
    expect(sql).toContain('"stock_events"."id" = "inbound_receipt_lines"."event_id"');
    expect(sql).toContain(
      '("inbound_receipt_lines"."receipt_id" = "purchase_order_inspections"."receipt_id" or "stock_events"."journal_id" = "inbound_receipts"."journal_id")',
    );
  });
});
