import { getTableName, sql, type SQL, type Table } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { ConflictError } from '@app/shared';
import { wmsTables, type DbTx } from '../../schema/inventory.schema';
import {
  readStockEventSnapshots,
  remainingQuantitySql,
  shownSupplierId,
  withStockEventEdits,
  type StockEventWork,
} from './stock-event-edits';

const EVENT = '10000000-0000-4000-8000-00000000000a';
const OTHER = '10000000-0000-4000-8000-00000000000b';
const SKU = '10000000-0000-4000-8000-000000000001';
const OLD_WAREHOUSE = '10000000-0000-4000-8000-000000000002';
const NEW_WAREHOUSE = '10000000-0000-4000-8000-000000000003';
const ACTOR = '10000000-0000-4000-8000-000000000004';

const received = {
  eventId: EVENT,
  skuId: SKU,
  warehouseId: OLD_WAREHOUSE,
  storedSupplierId: null,
  supplierId: null,
  quantity: 20,
  unitCost: 1200,
  fromWarehouseId: null,
  fromState: null,
  toWarehouseId: OLD_WAREHOUSE,
  toState: 'ON_HAND',
};
const adjustedDown = {
  ...received,
  fromWarehouseId: OLD_WAREHOUSE,
  fromState: 'ON_HAND',
  toWarehouseId: null,
  toState: null,
};
const movedInside = { ...received, fromWarehouseId: OLD_WAREHOUSE, fromState: 'ON_HAND' };

function build(
  before: object[],
  after: object[] = before,
  stock: { warehouseId: string; qty: number }[] = [],
  lastEdit?: { id: string },
) {
  const calls: string[] = [];
  const inserts: { table: string; values: unknown }[] = [];
  const reads = [before, after];
  const joins: SQL[] = [];
  const dialect = new PgDialect();
  const tx = {
    execute: (query: SQL) => {
      const { sql: text, params } = dialect.sqlToQuery(query);
      calls.push(`${text.includes('pg_advisory_xact_lock') ? 'lock' : 'execute'} ${String(params[0])}`);

      return Promise.resolve([]);
    },
    select: () => {
      let rows: object[] = [];
      const query = {
        from: (table: Table) => {
          if (getTableName(table) === 'stock_event_edits') {
            calls.push('last edit');
            rows = lastEdit ? [lastEdit] : [];

            return query;
          }

          const isStock = getTableName(table) === 'stock_ledgers';
          calls.push(isStock ? 'stock' : 'read');
          rows = isStock ? stock.map((row) => ({ skuId: SKU, ...row })) : (reads.shift() ?? []);

          return query;
        },
        leftJoin: (_table: unknown, on: SQL) => {
          joins.push(on);

          return query;
        },
        where: () => query,
        groupBy: () => query,
        orderBy: () => query,
        limit: () => query,
        then: (resolve: (value: object[]) => unknown) => Promise.resolve(rows).then(resolve),
      };

      return query;
    },
    insert: (table: Table) => ({
      values: (values: unknown) => {
        inserts.push({ table: getTableName(table), values });

        return Promise.resolve();
      },
    }),
  };
  const run = (
    fn: () => Promise<unknown> = () => {
      calls.push('fn');

      return Promise.resolve('done');
    },
    input: { eventIds?: string[]; work?: StockEventWork; actorId?: string; lastEditId?: string | null } = {},
  ) =>
    withStockEventEdits(tx as unknown as DbTx, { eventIds: [EVENT], work: '입고 취소', actorId: ACTOR, ...input }, fn);

  return { tx: tx as unknown as DbTx, run, calls, inserts, joins };
}

const onlyRow = (inserts: { table: string; values: unknown }[]) => {
  expect(inserts).toHaveLength(1);
  expect(inserts[0].table).toBe('stock_event_edits');

  return (inserts[0].values as object[])[0];
};

describe('withStockEventEdits', () => {
  it('20개를 13개로 줄이면 수정으로 남고 재고 전후는 80, 73 이다', async () => {
    const { run, inserts } = build(
      [received],
      [{ ...received, quantity: 13 }],
      [{ warehouseId: OLD_WAREHOUSE, qty: 73 }],
    );

    await expect(run()).resolves.toBe('done');

    expect(onlyRow(inserts)).toEqual({
      eventId: EVENT,
      kind: 'edit',
      work: '입고 취소',
      actorId: ACTOR,
      createdAt: sql`clock_timestamp()`,
      warehouseIdBefore: OLD_WAREHOUSE,
      warehouseIdAfter: OLD_WAREHOUSE,
      supplierIdBefore: null,
      supplierIdAfter: null,
      quantityBefore: 20,
      quantityAfter: 13,
      unitCostBefore: 1200,
      unitCostAfter: 1200,
      stockQtyBefore: 80,
      stockQtyAfter: 73,
    });
  });

  it('남은 수량이 0이면 삭제로 남는다', async () => {
    const { run, inserts } = build(
      [{ ...received, quantity: 5 }],
      [{ ...received, quantity: 0 }],
      [{ warehouseId: OLD_WAREHOUSE, qty: 10 }],
    );

    await run();

    expect(onlyRow(inserts)).toMatchObject({ kind: 'delete', quantityBefore: 5, quantityAfter: 0, stockQtyBefore: 15 });
  });

  it('나간 기록을 되돌리면 재고 전이 더 작다', async () => {
    const { run, inserts } = build(
      [{ ...adjustedDown, quantity: 3 }],
      [{ ...adjustedDown, quantity: 0 }],
      [{ warehouseId: OLD_WAREHOUSE, qty: 53 }],
    );

    await run();

    expect(onlyRow(inserts)).toMatchObject({ kind: 'delete', stockQtyBefore: 50, stockQtyAfter: 53 });
  });

  it('창고 안 이동은 창고 재고가 그대로다', async () => {
    const { run, inserts } = build(
      [movedInside],
      [{ ...movedInside, quantity: 0 }],
      [{ warehouseId: OLD_WAREHOUSE, qty: 40 }],
    );

    await run();

    expect(onlyRow(inserts)).toMatchObject({ stockQtyBefore: 40, stockQtyAfter: 40 });
  });

  it('창고를 바꾸면 옛 창고의 재고로 계산한다', async () => {
    const { run, inserts } = build(
      [received],
      [{ ...received, warehouseId: NEW_WAREHOUSE, quantity: 25 }],
      [
        { warehouseId: OLD_WAREHOUSE, qty: 30 },
        { warehouseId: NEW_WAREHOUSE, qty: 999 },
      ],
    );

    await run(undefined, { work: '수정' });

    expect(onlyRow(inserts)).toMatchObject({
      kind: 'edit',
      warehouseIdBefore: OLD_WAREHOUSE,
      warehouseIdAfter: NEW_WAREHOUSE,
      stockQtyBefore: 50,
      stockQtyAfter: 30,
    });
  });

  it('같은 상품·창고의 기록을 함께 취소하면 모든 줄에 같은 작업 전후 재고가 남는다', async () => {
    const two = { ...received, quantity: 2 };
    const three = { ...received, eventId: OTHER, quantity: 3 };
    const { run, inserts } = build(
      [two, three],
      [
        { ...two, quantity: 0 },
        { ...three, quantity: 0 },
      ],
    );

    await run(undefined, { eventIds: [EVENT, OTHER] });

    expect(inserts[0].values).toEqual([
      expect.objectContaining({ quantityBefore: 2, stockQtyBefore: 5, stockQtyAfter: 0 }),
      expect.objectContaining({ quantityBefore: 3, stockQtyBefore: 5, stockQtyAfter: 0 }),
    ]);
  });

  it('함께 고쳐도 다른 창고의 변화는 섞지 않는다', async () => {
    const elsewhere = { ...received, eventId: OTHER, warehouseId: NEW_WAREHOUSE, toWarehouseId: NEW_WAREHOUSE };
    const { run, inserts } = build(
      [received, elsewhere],
      [
        { ...received, quantity: 13 },
        { ...elsewhere, quantity: 15 },
      ],
      [
        { warehouseId: OLD_WAREHOUSE, qty: 13 },
        { warehouseId: NEW_WAREHOUSE, qty: 15 },
      ],
    );

    await run(undefined, { eventIds: [EVENT, OTHER] });

    expect(inserts[0].values).toEqual([
      expect.objectContaining({ stockQtyBefore: 20, stockQtyAfter: 13 }),
      expect.objectContaining({ stockQtyBefore: 20, stockQtyAfter: 15 }),
    ]);
  });

  it('저장된 공급처가 없으면 고칠 때 화면에 보이던 공급처를 전후에 남긴다', async () => {
    const shown = { ...received, supplierId: OTHER };
    const { run, inserts } = build([shown], [{ ...shown, quantity: 13 }]);

    await run();

    expect(onlyRow(inserts)).toMatchObject({ supplierIdBefore: OTHER, supplierIdAfter: OTHER });
  });

  it('작업하는 사이 상품의 공급처가 바뀌어도 공급처를 고친 것으로 보지 않는다', async () => {
    const before = { ...received, supplierId: OTHER };
    const after = { ...received, supplierId: ACTOR };
    const untouched = build([before], [after]);
    const reduced = build([before], [{ ...after, quantity: 13 }]);

    await untouched.run();
    await reduced.run();

    expect(untouched.inserts).toEqual([]);
    expect(onlyRow(reduced.inserts)).toMatchObject({ supplierIdBefore: OTHER, supplierIdAfter: OTHER });
  });

  it('보이던 공급처를 그대로 저장한 것은 내역으로 남기지 않는다', async () => {
    const before = { ...received, supplierId: OTHER };
    const { run, inserts } = build([before], [{ ...before, storedSupplierId: OTHER }]);

    await run();

    expect(inserts).toEqual([]);
  });

  it('재고가 한 번도 없던 창고면 0으로 본다', async () => {
    const { run, inserts } = build([{ ...received, quantity: 5 }], [{ ...received, quantity: 0 }]);

    await run();

    expect(onlyRow(inserts)).toMatchObject({ stockQtyBefore: 5, stockQtyAfter: 0 });
  });

  it.each([
    ['공급처', { storedSupplierId: OTHER, supplierId: OTHER }],
    ['단가', { unitCost: 900 }],
  ])('%s만 바뀌어도 남긴다', async (_name, change) => {
    const { run, inserts } = build([received], [{ ...received, ...change }]);

    await run();

    expect(inserts).toHaveLength(1);
  });

  it('달라진 것이 없으면 넣지 않는다', async () => {
    const { run, inserts } = build([received]);

    await expect(run()).resolves.toBe('done');

    expect(inserts).toEqual([]);
  });

  it('안쪽이 실패하면 넣지 않고 그대로 던진다', async () => {
    const { run, inserts } = build([received], [{ ...received, quantity: 0 }]);
    const failure = new Error('거절');

    await expect(run(() => Promise.reject(failure))).rejects.toBe(failure);

    expect(inserts).toEqual([]);
  });

  it('이벤트를 찾지 못하면 안쪽만 부른다', async () => {
    const { run, inserts, calls } = build([]);

    await expect(run()).resolves.toBe('done');

    expect(calls).toEqual([`lock stock_event_edit:${EVENT}`, 'read', 'fn']);
    expect(inserts).toEqual([]);
  });

  it('id 가 없으면 잠그지도 읽지도 않는다', async () => {
    const { run, calls } = build([]);

    await run(undefined, { eventIds: [] });

    expect(calls).toEqual(['fn']);
  });

  it('여러 id 는 소문자로 맞춰 겹치는 것을 빼고 순서대로, 읽기 전에 잠근다', async () => {
    const { run, calls } = build([received]);

    await run(undefined, { eventIds: [OTHER, EVENT, OTHER.toUpperCase()] });

    expect(calls.slice(0, 4)).toEqual([
      `lock stock_event_edit:${EVENT}`,
      `lock stock_event_edit:${OTHER}`,
      'read',
      'fn',
    ]);
  });

  it.each([
    [null, { id: OTHER }],
    [OTHER, undefined],
    [OTHER, { id: ACTOR }],
  ])('본 수정이 %s 인데 지금은 %j 이면 잠근 뒤 409 이고 안쪽을 부르지 않는다', async (lastEditId, lastEdit) => {
    const { run, calls } = build([received], [received], [], lastEdit);
    const edited = run(undefined, { lastEditId });

    await expect(edited).rejects.toBeInstanceOf(ConflictError);
    await expect(edited).rejects.toThrow('다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요');
    expect(calls).toEqual([`lock stock_event_edit:${EVENT}`, 'last edit']);
  });

  it.each([
    [null, undefined],
    [OTHER.toUpperCase(), { id: OTHER }],
  ])('본 수정이 %s 이고 지금도 같으면 안쪽을 부른다', async (lastEditId, lastEdit) => {
    const { run } = build([received], [received], [], lastEdit);

    await expect(run(undefined, { lastEditId })).resolves.toBe('done');
  });

  it('본 수정을 보내지 않으면 견주지 않는다', async () => {
    const { run, calls } = build([received], [received], [], { id: OTHER });

    await run();

    expect(calls).not.toContain('last edit');
  });

  it.each([undefined, 'service-account'])('사람 id 가 %s 이면 비운다', async (actorId) => {
    const { run, inserts } = build([received], [{ ...received, quantity: 0 }]);

    await run(undefined, { actorId });

    expect(onlyRow(inserts)).toMatchObject({ actorId: null });
  });
});

describe('readStockEventSnapshots', () => {
  it('약속한 값만 돌려준다', async () => {
    const { tx } = build([received]);

    await expect(readStockEventSnapshots(tx, [EVENT])).resolves.toEqual([
      { eventId: EVENT, warehouseId: OLD_WAREHOUSE, supplierId: null, quantity: 20, unitCost: 1200 },
    ]);
  });
});

it('한 기록에 회차 줄이 둘이면 먼저 생긴 줄만 읽는다', async () => {
  const { tx, joins } = build([received]);

  await readStockEventSnapshots(tx, [EVENT]);

  const conditions = joins.map((on) => new PgDialect().sqlToQuery(on).sql);
  expect(conditions).toContainEqual(
    expect.stringMatching(/"irl"\."event_id" = "e"\."id".*not exists .*"earlier_line"/s),
  );
});

it('보이는 공급처는 저장된 값, 발주 공급처, 상품의 하나뿐인 공급처 순이다', () => {
  const text = new PgDialect().sqlToQuery(shownSupplierId(wmsTables.stockEventDetails.supplierId)).sql;

  expect(text.replace(/\s+/g, ' ')).toMatch(
    /^coalesce\("stock_event_details"\."supplier_id", \( select "purchase_orders"\."supplier_id".*"event_id" = "e"\."id".*from "sku_suppliers" where "sku_suppliers"\."sku_id" = "e"\."sku_id" having count\(\*\) = 1 \)\)$/,
  );
});

describe('remainingQuantitySql', () => {
  it('역분개, 회차 줄, 정정 순서로 판단하고 바깥 별칭 e, irl 을 쓴다', () => {
    const text = new PgDialect().sqlToQuery(remainingQuantitySql).sql.replace(/\s+/g, ' ');

    expect(text).toContain('from "stock_events" "reversal" where "reversal"."reversal_of_event_id" = "e"."id"');
    expect(text).toContain('when "irl"."id" is not null then "irl"."quantity" - "irl"."canceled_qty"');
    expect(text).toContain('from "stock_events" "correction" where "correction"."corrects_event_id" = "e"."id"');
  });
});
