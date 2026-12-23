import { PgDialect } from 'drizzle-orm/pg-core';
import { SQL } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { rememberInboundShelf, rememberInboundShelves, resolveUsualShelves, usualShelfFields } from './usual-shelf';

const WAREHOUSE = 'warehouse';

interface Rows {
  /** 상품의 평소 선반. 지정하지 않으면 비어 있다. */
  primary?: object;
  position?: string;
  /** 가져온 글자로 찾은 이 창고의 쓰는 선반들. */
  shelves?: { id: string; code: string }[];
}

function fakeTx({ primary, position, shelves = [] }: Rows, skuIds = ['sku']) {
  const wheres: { table: unknown; sql: string; params: unknown[] }[] = [];
  const updated: unknown[] = [];
  const empty = { primaryLocationId: null, code: null, warehouseId: null, isActive: null, isSystem: null };
  const rowsOf = (table: unknown): unknown[] => {
    if (table === wmsTables.skus) return skuIds.map((skuId) => ({ skuId, ...empty, ...primary }));
    if (table === wmsTables.skuShelfPositions) {
      return position === undefined ? [] : skuIds.map((skuId) => ({ skuId, positionCode: position }));
    }

    return shelves;
  };
  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const query = {
          leftJoin: () => query,
          where: (where: SQL) => {
            wheres.push({ table, ...new PgDialect().sqlToQuery(where) });

            return Object.assign(Promise.resolve(rowsOf(table)), {
              limit: () => Promise.resolve([{ id: 'chosen' }]),
              for: () => Promise.resolve(rowsOf(table)),
            });
          },
        };

        return query;
      },
    }),
    update: () => ({
      set: (value: unknown) => ({
        where: () => {
          updated.push(value);

          return Promise.resolve();
        },
      }),
    }),
    insert: () => ({ values: () => Promise.resolve() }),
  } as unknown as DbTx;

  return { tx, wheres, updated };
}

const usable = {
  primaryLocationId: 'primary',
  code: 'A-01-01',
  warehouseId: WAREHOUSE,
  isActive: true,
  isSystem: false,
};

describe('resolveUsualShelves', () => {
  const resolve = async (rows: Rows) => (await resolveUsualShelves(fakeTx(rows).tx, ['sku'], WAREHOUSE)).get('sku');

  it('이 창고의 쓰는 평소 선반이 가져온 글자보다 먼저다', async () => {
    expect(await resolve({ primary: usable, position: 'Z-02-09' })).toEqual({
      id: 'primary',
      code: 'A-01-01',
      canRemember: false,
    });
  });

  it.each([
    ['정확히 같으면', 'z-02-09'],
    ['자릿수만 다르면', 'Z-2-9'],
  ])('가져온 글자가 등록된 선반과 %s 그 선반의 등록된 코드를 쓴다', async (_label, position) => {
    expect(await resolve({ position, shelves: [{ id: 'imported', code: 'Z-02-09' }] })).toEqual({
      id: 'imported',
      code: 'Z-02-09',
      canRemember: false,
    });
  });

  it('적힌 그대로인 선반을 자릿수를 채운 선반보다 먼저 고른다', async () => {
    const shelves = [
      { id: 'padded', code: 'Z-02-09' },
      { id: 'written', code: 'Z-2-9' },
    ];

    expect(await resolve({ position: 'Z-2-9', shelves })).toMatchObject({ id: 'written', code: 'Z-2-9' });
  });

  it('등록되지 않은 글자는 id 없이 글자만 보이고, 고른 선반을 기억할 수 있다', async () => {
    expect(await resolve({ position: '옛 창고' })).toEqual({ id: null, code: '옛 창고', canRemember: true });
  });

  it('대시를 잘못 친 글자는 고쳐 찾지 않는다', async () => {
    const { tx, wheres } = fakeTx({ position: 'O21-30-' });

    await resolveUsualShelves(tx, ['sku'], WAREHOUSE);

    expect(wheres.find((where) => where.table === wmsTables.locations)?.params).not.toContain('O-21-30');
  });

  it.each([
    ['다른 창고', { warehouseId: 'other' }],
    ['중지', { isActive: false }],
    ['시스템 자리', { isSystem: true }],
  ])('평소 선반이 %s면 없는 것으로 보되 덮어 기억할 수 없다', async (_label, facts) => {
    expect(await resolve({ primary: { ...usable, ...facts } })).toEqual({ id: null, code: null, canRemember: false });
  });

  it('가져온 글자는 이 창고의 쓰는 일반 선반에서만 찾는다', async () => {
    const { tx, wheres } = fakeTx({ position: 'Z-2-9' });

    await resolveUsualShelves(tx, ['sku'], WAREHOUSE);

    const where = wheres.find((entry) => entry.table === wmsTables.locations);
    expect(where?.sql).toMatch(/"warehouse_id" = .*"is_active" = .*"is_system" = /);
    expect(where?.params).toEqual([WAREHOUSE, 'Z-2-9', 'Z-02-09', true, false]);
  });

  it('상품이 많아도 조회 횟수는 그대로다', async () => {
    const skuIds = Array.from({ length: 50 }, (_, i) => `sku-${i}`);
    const { tx, wheres } = fakeTx({ position: 'Z-02-09', shelves: [{ id: 'imported', code: 'Z-02-09' }] }, skuIds);

    const shelves = await resolveUsualShelves(tx, skuIds, WAREHOUSE);

    expect(shelves.size).toBe(50);
    expect(wheres).toHaveLength(3);
  });
});

describe('usualShelfFields', () => {
  it('응답 칸으로 옮기고, 모르는 상품은 비운다', () => {
    expect(usualShelfFields({ id: 'a', code: 'A-01-01', canRemember: false })).toEqual({
      usualShelfId: 'a',
      usualShelfCode: 'A-01-01',
      canRememberUsual: false,
    });
    expect(usualShelfFields(undefined)).toEqual({ usualShelfId: null, usualShelfCode: null, canRememberUsual: false });
  });
});

describe('rememberInboundShelf', () => {
  it('가져온 선반 글자가 다른 등록된 선반이면 기억하지 않는다', async () => {
    const { tx, updated } = fakeTx({ position: 'z-2-9', shelves: [{ id: 'imported', code: 'Z-02-09' }] });

    expect(await rememberInboundShelf(tx, 'sku', 'chosen', WAREHOUSE, undefined)).toBe(false);
    expect(updated).toEqual([]);
  });

  it('가져온 선반과 같은 선반을 골라도 이미 정해진 선반이라 새로 적지 않는다', async () => {
    const { tx, updated } = fakeTx({ position: 'Z-02-09', shelves: [{ id: 'chosen', code: 'Z-02-09' }] });

    expect(await rememberInboundShelf(tx, 'sku', 'chosen', WAREHOUSE, undefined)).toBe(false);
    expect(updated).toEqual([]);
  });

  it.each<[string, Rows]>([
    ['가져온 글자가 없으면', {}],
    ['가져온 글자가 등록된 선반이 아니면', { position: '옛 창고' }],
  ])('%s 고른 선반을 기억한다', async (_label, rows) => {
    const { tx, updated } = fakeTx(rows);

    expect(await rememberInboundShelf(tx, 'sku', 'CHOSEN', WAREHOUSE, undefined)).toBe(true);
    expect(updated).toEqual([{ primaryLocationId: 'chosen' }]);
  });

  it('여러 상품은 상품 순서로 적고, 정한 상품을 돌려준다', async () => {
    const { tx, updated } = fakeTx({}, ['a', 'b']);

    const remembered = await rememberInboundShelves(
      tx,
      [
        { skuId: 'b', locationId: 'shelf-b' },
        { skuId: 'a', locationId: 'shelf-a' },
      ],
      WAREHOUSE,
      undefined,
    );

    expect(updated).toEqual([{ primaryLocationId: 'shelf-a' }, { primaryLocationId: 'shelf-b' }]);
    expect(remembered).toEqual(new Set(['a', 'b']));
  });
});
