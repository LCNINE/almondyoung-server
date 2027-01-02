import { drizzle } from 'drizzle-orm/pg-proxy';
import { BadRequestError } from '@app/shared';
import { DbTx } from '../../schema/inventory.schema';
import { readShelfHistory, SHELF_HISTORY_PAGE_SIZE, ShelfHistoryQuery } from './shelf-history.reader';

const SKU = 'abcdef11-1111-4111-8111-111111111111';
const WAREHOUSE = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const CANCELER = '33333333-3333-4333-8333-333333333334';
const AT = '2026-12-22T01:00:00.000000Z';

const idOf = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

interface Row {
  id: string;
  at: string;
  kind: 'usual' | 'move';
  reversed?: boolean;
}

const usualRow = (n: number, at = AT): Row => ({ id: idOf(n), at, kind: 'usual' });
const moveRow = (n: number, at = AT, reversed = false): Row => ({ id: idOf(n), at, kind: 'move', reversed });

/** drizzle 이 만든 문장을 받아 적고, 종류마다 커서 조건과 정렬·제한을 흉내 내 돌려주는 가짜 DB. */
function fakeDb(rows: Row[], canceled: Record<string, string> = {}) {
  const statements: { sql: string; params: unknown[] }[] = [];

  const page = (kind: Row['kind'], part: string, params: unknown[]) => {
    const cursor = /< *\(\$(\d+)::timestamptz, \$(\d+)::uuid\)|<= *\(\$(\d+)::timestamptz, \$(\d+)::uuid\)/.exec(part);
    const [at, id] = (cursor?.slice(1).filter(Boolean) ?? []).map((n) => String(params[Number(n) - 1]));
    const inclusive = part.includes('<= (');

    return rows
      .filter((row) => row.kind === kind)
      .filter((row) => !at || row.at < at || (row.at === at && (row.id < id || (inclusive && row.id === id))))
      .sort((a, b) => `${b.at}${b.id}`.localeCompare(`${a.at}${a.id}`))
      .slice(0, SHELF_HISTORY_PAGE_SIZE + 1)
      .map(({ reversed, ...row }) => [
        row.id,
        row.kind,
        row.at,
        'A-01-01',
        'B-01-01',
        kind === 'move' ? 3 : null,
        reversed ? null : ACTOR,
        reversed ?? false,
      ]);
  };

  const db = drizzle((sql, params) => {
    statements.push({ sql, params });

    if (sql.includes('"inbound_work_logs"')) {
      return Promise.resolve({
        rows: Object.entries(canceled)
          .filter(([eventId]) => params.includes(eventId))
          .map(([eventId, by]) => [eventId, by]),
      });
    }

    const parts = sql.split(' union all ');
    const found = parts.flatMap((part) =>
      page(part.includes('from "sku_shelf_changes"') ? 'usual' : 'move', part, params),
    );

    return Promise.resolve({ rows: found });
  });

  return { tx: db as unknown as DbTx, statements };
}

const query = (extra: Partial<ShelfHistoryQuery> = {}): ShelfHistoryQuery => ({
  skuId: SKU,
  warehouseId: WAREHOUSE,
  kind: 'all',
  ...extra,
});

async function readAll(tx: DbTx) {
  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;

  do {
    const page = await readShelfHistory(tx, query({ cursor }));
    seen.push(...page.items.map((item) => `${item.id} ${item.kind}`));
    cursor = page.nextCursor ?? undefined;
    pages += 1;
  } while (cursor && pages < 10);

  return { seen, pages };
}

describe('readShelfHistory', () => {
  it('두 종류를 한 문장으로 읽어 최근 것부터 섞고, 옮긴 수량은 물건 옮김에만 있다', async () => {
    const { tx, statements } = fakeDb([
      usualRow(1, '2026-12-22T01:00:00.000002Z'),
      moveRow(2, '2026-12-22T01:00:00.000001Z'),
      moveRow(3, '2026-12-22T01:00:00.000003Z'),
    ]);

    const page = await readShelfHistory(tx, query());

    expect(statements).toHaveLength(1);
    expect(statements[0].sql.match(/ limit \$\d+/g)).toHaveLength(2);
    expect(statements[0].params.filter((param) => param === SHELF_HISTORY_PAGE_SIZE + 1)).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map(({ id, kind, quantity }) => [id, kind, quantity])).toEqual([
      [idOf(3), 'move', 3],
      [idOf(1), 'usual', null],
      [idOf(2), 'move', 3],
    ]);
    expect(page.items[1]).toEqual({
      id: idOf(1),
      kind: 'usual',
      occurredAt: '2026-12-22T01:00:00.000Z',
      fromCode: 'A-01-01',
      toCode: 'B-01-01',
      quantity: null,
      actorId: ACTOR,
    });
  });

  it('시각과 id 가 같은 줄이 많아도 정해진 순서로, 빠지거나 겹치지 않는다', async () => {
    const rows = Array.from({ length: 65 }, (_, i) => [usualRow(i), moveRow(i)]).flat();
    const expected = [...rows]
      .sort((a, b) => `${b.id} ${b.kind}`.localeCompare(`${a.id} ${a.kind}`))
      .map((row) => `${row.id} ${row.kind}`);

    const { seen, pages } = await readAll(fakeDb(rows).tx);

    expect(pages).toBe(3);
    expect(seen).toEqual(expected);
  });

  it('쪽이 시각·id 가 같은 두 줄 사이에서 끊겨도 나머지 한 줄이 다음 쪽에 있다', async () => {
    const rows = [moveRow(900), ...Array.from({ length: 40 }, (_, i) => [usualRow(i), moveRow(i)]).flat()];

    const { seen } = await readAll(fakeDb(rows).tx);

    expect(seen).toHaveLength(81);
    expect(new Set(seen).size).toBe(81);
  });

  it('딱 한 쪽이면 다음 쪽이 없다', async () => {
    const page = await readShelfHistory(
      fakeDb(Array.from({ length: SHELF_HISTORY_PAGE_SIZE }, (_, i) => usualRow(i))).tx,
      query(),
    );

    expect(page.items).toHaveLength(50);
    expect(page.nextCursor).toBeNull();
  });

  it.each([
    ['usual', 'from "sku_shelf_changes"', 'from "stock_events"'],
    ['move', 'from "stock_events"', 'from "sku_shelf_changes"'],
  ] as const)('%s 만 고르면 그 표만 읽는다', async (kind, read, skipped) => {
    const { tx, statements } = fakeDb([]);

    await readShelfHistory(tx, query({ kind }));

    expect(statements).toHaveLength(1);
    expect(statements[0].sql).toContain(read);
    expect(statements[0].sql).not.toContain(skipped);
  });

  it('물건 옮김은 같은 창고 안에서 정상 재고의 자리가 바뀐 이동만 읽는다', async () => {
    const { tx, statements } = fakeDb([]);

    await readShelfHistory(tx, query({ kind: 'move' }));

    const where = statements[0].sql.split(' where ')[1];
    expect(where).toMatch(/"from_warehouse_id" = .*"to_warehouse_id" = .*"from_state" = .*"to_state" = /);
    expect(where).not.toContain('reversal_of_event_id');
    expect(statements[0].params).toEqual(
      expect.arrayContaining([SKU, 'MOVE', WAREHOUSE, WAREHOUSE, 'ON_HAND', 'ON_HAND', 'POSTED']),
    );
  });

  it('되돌린 이동은 적치를 취소한 사람만 보이고, 모르면 비운다', async () => {
    const { tx, statements } = fakeDb([moveRow(3), moveRow(2, AT, true), moveRow(1, AT, true)], {
      [idOf(2)]: CANCELER,
    });

    const { items } = await readShelfHistory(tx, query());

    expect(items.map((item) => item.actorId)).toEqual([ACTOR, CANCELER, null]);
    expect(statements).toHaveLength(2);
    expect(statements[1].params).toEqual([idOf(2), idOf(1)]);
    expect(statements[0].sql).toMatch(/case when "stock_events"."reversal_of_event_id" is not null then null/);
  });

  it('본문으로 받은 작업자가 적힌 옛 이동은 작업자를 비운다', async () => {
    const { tx, statements } = fakeDb([]);

    await readShelfHistory(tx, query({ kind: 'move' }));

    expect(statements[0].sql).toMatch(
      /"source_type" = 'MOVEMENT' and coalesce\("stock_events"."idempotency_key", ''\) !~ '\^movement\[\.\]\[a-z-\]\+\[\.\]v2:' then null/,
    );
  });

  describe('커서', () => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const refuse = async (cursor: string, extra: Partial<ShelfHistoryQuery> = {}) => {
      const { tx, statements } = fakeDb([]);
      const refused = readShelfHistory(tx, query({ cursor, ...extra }));

      await expect(refused).rejects.toBeInstanceOf(BadRequestError);
      await expect(refused).rejects.toThrow('선반 내역을 처음부터 다시 불러와 주세요');
      expect(statements).toEqual([]);
    };

    async function realCursor() {
      const { nextCursor } = await readShelfHistory(
        fakeDb(Array.from({ length: 51 }, (_, i) => usualRow(i))).tx,
        query(),
      );

      return nextCursor ?? '';
    }

    async function realPosition(): Promise<unknown[]> {
      const position: unknown = JSON.parse(Buffer.from(await realCursor(), 'base64url').toString('utf8'));

      if (!Array.isArray(position)) {
        throw new Error('커서가 배열이 아니다');
      }

      return Array.from<unknown>(position);
    }

    it.each([
      ['빈 글자', ''],
      ['뜻 없는 글자', 'nope'],
      ['다른 모양', encode({ v: 1 })],
      ['모자란 배열', encode(['x'])],
      ['null', encode(null)],
    ])('%s 는 400', async (_label, cursor) => {
      await refuse(cursor);
    });

    it('시각, id, 종류를 고치거나 값 개수가 다른 커서는 400', async () => {
      const [scope, at, id, kind] = await realPosition();

      for (const broken of [
        [scope, '2026-13-40T01:00:00.000000Z', id, kind],
        [scope, '0000-01-01T00:00:00.000000Z', id, kind],
        [scope, "x'; --", id, kind],
        [scope, at, 'x', kind],
        [scope, at, id, 'all'],
        [scope, at, id],
        [scope, at, id, kind, 'more'],
      ]) {
        await refuse(encode(broken));
      }
    });

    it('뜻은 같아도 글자가 다른 커서는 400', async () => {
      const cursor = await realCursor();
      const spaced = Buffer.from(JSON.stringify(await realPosition(), null, 1)).toString('base64url');

      await refuse(`${cursor}=`);
      await refuse(`${cursor}!`);
      await refuse(spaced);
    });

    it('다른 상품이나 다른 종류의 커서는 400', async () => {
      const cursor = await realCursor();

      await refuse(cursor, { kind: 'usual' });
      await refuse(cursor, { skuId: ACTOR });
    });
  });
});
