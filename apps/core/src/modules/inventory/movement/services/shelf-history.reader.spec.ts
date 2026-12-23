import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BadRequestError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { readShelfHistory, SHELF_HISTORY_PAGE_SIZE, ShelfHistoryQuery } from './shelf-history.reader';

const SKU = '11111111-1111-4111-8111-111111111111';
const WAREHOUSE = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';

const idOf = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

interface Row {
  id: string;
  at: string;
}

const usualRow = (n: number, at: string) => ({
  id: idOf(n),
  at,
  fromCode: null,
  toCode: 'B-01-01',
  actorId: ACTOR,
});

const place = (code: string | null, extra: object = {}) => ({
  code,
  displayName: code,
  isSystem: false,
  systemRole: null,
  ...extra,
});

const moveRow = (n: number, at: string, from: object = place('A-01-01'), to: object = place('B-01-01')) => ({
  id: idOf(n),
  at,
  quantity: 3,
  actorId: null,
  from,
  to,
});

/** 두 표의 줄을 커서 조건과 정렬대로 돌려주는 가짜 DB. */
function fakeDb(usual: Row[], moves: Row[]) {
  const wheres: { table: unknown; sql: string; params: unknown[] }[] = [];
  const limits: number[] = [];

  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const query = {
          leftJoin: () => query,
          where: (where: SQL) => {
            const { sql, params } = new PgDialect().sqlToQuery(where);
            wheres.push({ table, sql, params });

            return {
              orderBy: () => ({
                limit: (limit: number) => {
                  limits.push(limit);
                  const rows = table === wmsTables.skuShelfChanges ? usual : moves;
                  const [at, id] = sql.includes('::timestamptz') ? params.slice(-2).map(String) : ['~', ''];

                  return Promise.resolve(
                    rows
                      .filter((row) => row.at < at || (row.at === at && row.id < id))
                      .sort((a, b) => `${b.at}${b.id}`.localeCompare(`${a.at}${a.id}`))
                      .slice(0, limit),
                  );
                },
              }),
            };
          },
        };

        return query;
      },
    }),
  } as unknown as DbTx;

  return { tx, wheres, limits };
}

const query = (extra: Partial<ShelfHistoryQuery> = {}): ShelfHistoryQuery => ({
  skuId: SKU,
  warehouseId: WAREHOUSE,
  kind: 'all',
  ...extra,
});

describe('readShelfHistory', () => {
  it('두 종류를 최근 것부터 섞고, 옮긴 수량은 물건 옮김에만 있다', async () => {
    const { tx } = fakeDb(
      [usualRow(1, '2026-12-22T01:00:00.000002Z')],
      [moveRow(2, '2026-12-22T01:00:00.000001Z'), moveRow(3, '2026-12-22T01:00:00.000003Z')],
    );

    const page = await readShelfHistory(tx, query());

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
      fromCode: null,
      toCode: 'B-01-01',
      quantity: null,
      actorId: ACTOR,
    });
  });

  it('같은 시각이 여럿이어도 쪽을 넘기며 빠지거나 겹치지 않는다', async () => {
    const same = '2026-12-22T01:00:00.123456Z';
    const usual = Array.from({ length: 70 }, (_, i) => usualRow(i * 2, same));
    const moves = Array.from({ length: 60 }, (_, i) =>
      moveRow(i * 2 + 1, i < 40 ? same : `2026-12-22T01:00:00.1234${String(i).padStart(2, '0')}Z`),
    );
    const { tx } = fakeDb(usual, moves);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;

    do {
      const page = await readShelfHistory(tx, query({ cursor }));
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(seen).toHaveLength(130);
    expect(new Set(seen).size).toBe(130);
  });

  it('딱 한 쪽이면 다음 쪽이 없다', async () => {
    const rows = Array.from({ length: SHELF_HISTORY_PAGE_SIZE }, (_, i) => usualRow(i, '2026-12-22T01:00:00.000000Z'));
    const { tx, limits } = fakeDb(rows, []);

    const page = await readShelfHistory(tx, query());

    expect(page.items).toHaveLength(50);
    expect(page.nextCursor).toBeNull();
    expect(limits).toEqual([51, 51]);
  });

  it.each([
    ['usual', wmsTables.skuShelfChanges],
    ['move', wmsTables.stockEvents],
  ] as const)('%s 만 고르면 그 표만 읽는다', async (kind, table) => {
    const { tx, wheres } = fakeDb([], []);

    await readShelfHistory(tx, query({ kind }));

    expect(wheres.map((where) => where.table)).toEqual([table]);
  });

  it('물건 옮김은 같은 창고 안에서 정상 재고의 자리가 바뀐 이동만 읽는다', async () => {
    const { tx, wheres } = fakeDb([], []);

    await readShelfHistory(tx, query({ kind: 'move' }));

    expect(wheres[0].sql).toMatch(/"from_warehouse_id" = .*"to_warehouse_id" = .*"from_state" = .*"to_state" = /);
    expect(wheres[0].params).toEqual([SKU, 'MOVE', WAREHOUSE, WAREHOUSE, 'ON_HAND', 'ON_HAND', 'POSTED']);
    expect(wheres[0].sql).not.toContain('reversal_of_event_id');
  });

  it('시스템 자리는 화면에서 쓰는 이름으로, 지워진 자리는 null 로 보인다', async () => {
    const at = '2026-12-22T01:00:00.000000Z';
    const inbound = place('zone-inbound-default', {
      displayName: '입고 기본존',
      isSystem: true,
      systemRole: 'inbound_default',
    });
    const returned = place('zone-return-default', {
      displayName: '반품 기본존',
      isSystem: true,
      systemRole: 'return_default',
    });
    const gone = place(null, { isSystem: null });
    const { tx } = fakeDb([], [moveRow(2, at, inbound), moveRow(1, at, returned, gone)]);

    const { items } = await readShelfHistory(tx, query({ kind: 'move' }));

    expect(items.map(({ fromCode, toCode }) => [fromCode, toCode])).toEqual([
      ['입고존', 'B-01-01'],
      ['반품 기본존', null],
    ]);
  });

  describe('커서', () => {
    async function realCursor() {
      const rows = Array.from({ length: 51 }, (_, i) => usualRow(i, '2026-12-22T01:00:00.000000Z'));
      const { nextCursor } = await readShelfHistory(fakeDb(rows, []).tx, query());

      return nextCursor ?? '';
    }

    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

    it.each([
      ['빈 글자', ''],
      ['뜻 없는 글자', 'nope'],
      ['다른 모양', encode({ v: 1 })],
      ['모자란 배열', encode(['x'])],
      ['null', encode(null)],
    ])('%s 는 400', async (_label, cursor) => {
      const { tx, wheres } = fakeDb([], []);

      await expect(readShelfHistory(tx, query({ cursor }))).rejects.toBeInstanceOf(BadRequestError);
      expect(wheres).toEqual([]);
    });

    it('시각이나 id 를 고친 커서는 400', async () => {
      const [scope, at, id]: unknown[] = JSON.parse(Buffer.from(await realCursor(), 'base64url').toString('utf8'));

      for (const broken of [
        [scope, '2026-13-40T01:00:00.000000Z', id],
        [scope, "x'; --", id],
        [scope, at, 'x'],
      ]) {
        const cursor = encode(broken);

        await expect(readShelfHistory(fakeDb([], []).tx, query({ cursor }))).rejects.toBeInstanceOf(BadRequestError);
      }
    });

    it('다른 상품이나 다른 종류의 커서는 400', async () => {
      const cursor = await realCursor();

      await expect(readShelfHistory(fakeDb([], []).tx, query({ cursor, kind: 'usual' }))).rejects.toThrow(
        '선반 내역을 처음부터 다시 불러와 주세요',
      );
      await expect(readShelfHistory(fakeDb([], []).tx, query({ cursor, skuId: ACTOR }))).rejects.toBeInstanceOf(
        BadRequestError,
      );
    });
  });
});
