import { drizzle } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import { wmsSchema, type DbTx } from '../../schema/inventory.schema';
import type { StockEventListQueryDto } from '../dto/stock-event-list.dto';
import { stockEventEditListQuery, toStockEventEditRow } from './stock-event-edit-list.reader';
import { stockEventListQueries } from './stock-event-list.reader';

const WAREHOUSE = '019d0001-0001-7000-a000-00000000000a';
const period = { from: '2026-12-21', to: '2026-12-21' };

describe('입출고 목록이 만드는 SQL', () => {
  const client = postgres('postgres://unused:unused@127.0.0.1:1/unused', { max: 1 });
  const db = drizzle(client, { schema: wmsSchema });
  const tx = db as unknown as DbTx;

  afterAll(() => client.end());

  const build = (query: Partial<StockEventListQueryDto>) => {
    const { rows, totals } = stockEventListQueries(tx, { searchBy: 'all', page: 1, limit: 20, ...query });

    return { rows: rows.toSQL(), totals: totals.toSQL() };
  };

  it('목록과 합계가 같은 조건을 쓰고, 역분개·정정·다 취소한 기록을 뺀다', () => {
    const { rows, totals } = build(period);
    const pageOrder = ' order by "matched"."occurred_at" desc';
    const conditionOf = (sql: string) =>
      sql.slice(sql.indexOf('from (select')).split(pageOrder)[0].replace(/\$\d+/g, '$');

    expect(rows.sql).toContain(pageOrder);
    expect(conditionOf(rows.sql)).toBe(conditionOf(totals.sql));
    expect(rows.sql).toContain('"e"."reversal_of_event_id" is null');
    expect(rows.sql).toContain('"e"."corrects_event_id" is null');
    expect(rows.sql).toMatch(/where "remaining" > \$\d+/);
  });

  it('기간은 고른 것만 한국 날짜로 건다', () => {
    const occurred = build(period).totals;
    const recorded = build({ recordedFrom: '2026-12-20', recordedTo: '2026-12-21' }).totals;

    expect(occurred.sql).toContain('"e"."occurred_at" >= ');
    expect(occurred.sql).not.toContain('"e"."recorded_at" >= ');
    expect(occurred.params).toEqual(expect.arrayContaining(['2026-12-20T15:00:00.000Z', '2026-12-21T15:00:00.000Z']));
    expect(recorded.sql).toContain('"e"."recorded_at" >= ');
    expect(recorded.sql).not.toContain('"e"."occurred_at" >= ');
    expect(recorded.params).toEqual(expect.arrayContaining(['2026-12-19T15:00:00.000Z', '2026-12-21T15:00:00.000Z']));
  });

  it('창고 조건은 회차 줄이 있으면 회차의 창고로만 본다', () => {
    expect(build({ ...period, warehouseId: WAREHOUSE }).totals.sql).toMatch(
      /\("inbound_receipts"\."warehouse_id" = \$\d+ or \("irl"\."id" is null and \("e"\."from_warehouse_id" = \$\d+ or "e"\."to_warehouse_id" = \$\d+\)\)\)/,
    );
  });

  it('방향은 창고를 고르면 그 창고 기준, 안 고르면 들어온 쪽과 나간 쪽이 있는지로 가르고, 줄과 합계가 함께 쓴다', () => {
    const asked = build({ ...period, warehouseId: WAREHOUSE });
    const all = build(period);

    for (const { sql } of [asked.rows, asked.totals]) {
      expect(sql).toMatch(
        /case when \("e"\."from_warehouse_id" = \$\d+ and "e"\."to_warehouse_id" = \$\d+\) then 'move' when "e"\."from_warehouse_id" = \$\d+ then 'out' else 'in' end as "direction"/,
      );
    }
    for (const { sql } of [all.rows, all.totals]) {
      expect(sql).toContain(
        `case when ("e"."from_warehouse_id" is not null and "e"."to_warehouse_id" is not null) then 'move' when "e"."to_warehouse_id" is null then 'out' else 'in' end as "direction"`,
      );
    }
    expect(all.totals.sql).toMatch(/filter \(where "direction" = \$\d+\)/);
  });

  it('기준을 고르면 그 칸에서만 찾는다', () => {
    const columns = {
      supplier: '"suppliers"."name" ilike',
      product: 'coalesce("sku_groups"."name", "skus"."name") ilike',
      option: '"skus"."name" ilike',
      barcode: '"sku_barcodes"."barcode" ilike',
    };

    for (const searchBy of ['supplier', 'product', 'option', 'barcode'] as const) {
      const { sql, params } = build({ ...period, searchBy, search: ' 50% ' }).totals;
      const used = Object.values(columns).filter((column) => sql.includes(column));

      expect(used).toEqual([columns[searchBy]]);
      expect(params).toContain(String.raw`%50\%%`);
    }

    const all = build({ ...period, search: '글루' }).totals.sql;

    expect(Object.values(columns).filter((column) => all.includes(column))).toEqual(Object.values(columns));
    expect(build({ ...period, search: '  ' }).totals.sql).not.toContain('ilike');
  });

  it('줄마다 마지막 수정 내역의 id 를 같은 조회에서 읽는다', () => {
    expect(build(period).rows.sql).toMatch(
      /\(\s*select "last_edit"\."id" from "stock_event_edits" "last_edit"\s+where "last_edit"\."event_id" = "e"\."id"\s+order by "last_edit"\."created_at" desc, "last_edit"\."id" desc limit 1\s*\) as "last_edit_id"/,
    );
  });

  it('처리여부는 처리중을 완료보다 먼저 본다', () => {
    expect(build(period).rows.sql).toMatch(
      /case\s+when [^\n]*"in_progress" then 'in_progress'\s+when [^]*?then 'done'/,
    );
  });

  it('수정·삭제 목록은 종류로 고르고, 기간이 없으면 날짜를 걸지 않는다', () => {
    const { rows } = stockEventEditListQuery(tx, { kind: 'delete', page: 2, limit: 20 });
    const { sql, params } = rows.toSQL();

    expect(sql).toContain('"stock_event_edits"."kind" = ');
    expect(sql).not.toContain('"stock_event_edits"."created_at" >= ');
    expect(params).toContain('delete');
  });

  it('수정·삭제 목록의 공급처는 저장된 값만 보고 지금의 상품·발주 공급처로 메우지 않는다', () => {
    const { rows, total } = stockEventEditListQuery(tx, { kind: 'edit', page: 1, limit: 20, search: '한국' });

    for (const { sql } of [rows.toSQL(), total.toSQL()]) {
      expect(sql).toContain('"supplier_before"."id" = "stock_event_edits"."supplier_id_before"');
      expect(sql).toContain('"supplier_after"."id" = "stock_event_edits"."supplier_id_after"');
      expect(sql).not.toContain('sku_suppliers');
      expect(sql).not.toContain('purchase_orders');
    }
  });
});

describe('toStockEventEditRow', () => {
  const row: Parameters<typeof toStockEventEditRow>[0] = {
    id: 'x1',
    eventId: 'e1',
    work: '입고 취소',
    actorId: null,
    createdAt: new Date('2026-12-28T01:42:00.000Z'),
    occurredAt: new Date('2026-12-28T01:02:00.000Z'),
    transitionType: 'RECEIVE',
    reason: null,
    groupName: '일회용 브러시',
    skuName: '50개입 핑크',
    warehouseIdBefore: 'w1',
    warehouseIdAfter: 'w2',
    warehouseNameBefore: '창고 A',
    warehouseNameAfter: '창고 B',
    supplierIdBefore: null,
    supplierIdAfter: 'p1',
    supplierNameBefore: null,
    supplierNameAfter: '한국',
    quantityBefore: 10,
    quantityAfter: 7,
    stockQtyBefore: null,
    stockQtyAfter: 37,
    unitCostBefore: 1200,
    unitCostAfter: null,
  };
  const before = {
    warehouseId: 'w1',
    warehouseName: '창고 A',
    supplierId: null,
    supplierName: null,
    quantity: 10,
    stockQty: null,
  };
  const after = {
    warehouseId: 'w2',
    warehouseName: '창고 B',
    supplierId: 'p1',
    supplierName: '한국',
    quantity: 7,
    stockQty: 37,
  };

  it('앞뒤 값을 나눠 담고, 원가 권한이 없으면 원가 키를 뺀다', () => {
    const shown = toStockEventEditRow(row, true);
    const hidden = toStockEventEditRow(row, false);

    expect(shown).toMatchObject({ type: 'in', createdAt: '2026-12-28T01:42:00.000Z' });
    expect([shown.before, shown.after]).toStrictEqual([
      { ...before, unitCost: 1200 },
      { ...after, unitCost: null },
    ]);
    expect([hidden.before, hidden.after]).toStrictEqual([before, after]);
  });
});
