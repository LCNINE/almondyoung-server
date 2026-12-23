import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { changeUsualShelf, rememberUsualShelf, setUsualShelf } from './usual-shelf';

const WAREHOUSE = 'warehouse';
const OTHER = 'other-warehouse';
const ACTOR = '99999999-9999-4999-8999-999999999999';

const shelf = (id: string, code: string, extra: object = {}) => ({
  id,
  code,
  warehouseId: WAREHOUSE,
  isActive: true,
  isSystem: false,
  ...extra,
});

const LOCATIONS = [
  shelf('a', 'A-01-01'),
  shelf('b', 'B-01-01'),
  shelf('imported', 'Z-02-09'),
  shelf('stopped', 'C-01-01', { isActive: false }),
  shelf('far', 'F-01-01', { warehouseId: OTHER }),
];

/** 상품 한 줄과 로케이션 몇 개만 기억하는 가짜 DB. 로케이션은 조건에 든 id·코드로 찾는다. */
function fakeDb(start: { primary?: string | null; position?: string; missing?: boolean; deleted?: boolean }) {
  const state = { primary: start.primary ?? null };
  const steps: string[] = [];
  const inserted: Record<string, unknown>[] = [];

  const read = (table: unknown, where: SQL): object[] => {
    if (table === wmsTables.skus) {
      const location = LOCATIONS.find(({ id }) => id === state.primary);
      const onlyUnset = new PgDialect().sqlToQuery(where).sql.includes('"primary_location_id" is null');

      return start.missing || (onlyUnset && state.primary !== null)
        ? []
        : [
            {
              skuId: 'sku',
              primaryLocationId: state.primary,
              isDeleted: start.deleted ?? false,
              code: location?.code ?? null,
              warehouseId: location?.warehouseId ?? null,
              isActive: location?.isActive ?? null,
              isSystem: location?.isSystem ?? null,
            },
          ];
    }
    if (table === wmsTables.skuShelfPositions) {
      return start.position ? [{ skuId: 'sku', positionCode: start.position }] : [];
    }

    const { params, sql } = new PgDialect().sqlToQuery(where);

    return LOCATIONS.filter(
      ({ id, code, warehouseId, isActive }) =>
        (params.includes(id) || params.includes(code)) &&
        (!sql.includes('"warehouse_id" =') || params.includes(warehouseId)) &&
        (!sql.includes('"is_active" =') || isActive),
    );
  };

  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const query = {
          leftJoin: () => query,
          where: (where: SQL) => {
            const found = read(table, where);
            const rows = Promise.resolve(found);

            return Object.assign(rows, {
              limit: () => rows,
              for: (strength: string) => {
                if (found.length > 0) {
                  steps.push(`lock ${strength}`);
                }

                return rows;
              },
            });
          },
        };

        return query;
      },
    }),
    update: () => ({
      set: ({ primaryLocationId }: { primaryLocationId: string | null }) => ({
        where: () => {
          steps.push('update');
          state.primary = primaryLocationId;

          return Promise.resolve([]);
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>[]) => {
        expect(table).toBe(wmsTables.skuShelfChanges);
        steps.push('record');
        inserted.push(...values);

        return Promise.resolve();
      },
    }),
  } as unknown as DbTx;

  return { tx, state, steps, inserted };
}

const change = (tx: DbTx, locationId: string) =>
  changeUsualShelf(tx, { skuId: 'sku', warehouseId: WAREHOUSE, locationId, actorId: ACTOR });

describe('changeUsualShelf', () => {
  it('상품 줄을 잠근 뒤 읽은 이전 선반과 새 선반을 적는다', async () => {
    const { tx, state, steps, inserted } = fakeDb({ primary: 'a' });

    expect(await change(tx, 'b')).toBe(true);
    expect(state.primary).toBe('b');
    expect(steps).toEqual(['lock no key update', 'update', 'record']);
    expect(inserted).toEqual([
      {
        skuId: 'sku',
        warehouseId: WAREHOUSE,
        fromLocationId: 'a',
        toLocationId: 'b',
        fromCode: 'A-01-01',
        toCode: 'B-01-01',
        actorId: ACTOR,
      },
    ]);
  });

  it.each([
    ['등록된 가져온 선반', 'z-2-9', 'imported', 'Z-02-09'],
    ['등록되지 않은 가져온 글자', '옛 창고', null, '옛 창고'],
  ])('%s만 있던 상품은 그 번호가 이전 선반이다', async (_label, position, fromLocationId, fromCode) => {
    const { tx, inserted } = fakeDb({ position });

    expect(await change(tx, 'b')).toBe(true);
    expect(inserted).toEqual([expect.objectContaining({ fromLocationId, fromCode, toCode: 'B-01-01' })]);
  });

  it.each([
    ['정해진 선반이', { primary: 'a' }, 'a'],
    ['가져온 선반이', { position: 'Z-02-09' }, 'imported'],
  ])('%s 이미 그 선반이면 아무것도 적지 않는다', async (_label, start, locationId) => {
    const { tx, state, inserted } = fakeDb(start);

    expect(await change(tx, locationId)).toBe(false);
    expect(state.primary).toBe('primary' in start ? start.primary : null);
    expect(inserted).toEqual([]);
  });

  it('다른 창고에 정해져 있으면 거절한다', async () => {
    const { tx, state, inserted } = fakeDb({ primary: 'far', position: 'Z-02-09' });
    const refused = change(tx, 'imported');

    await expect(refused).rejects.toBeInstanceOf(ConflictError);
    await expect(refused).rejects.toThrow('다른 창고에 정해진 선반이 있어요');
    expect(state.primary).toBe('far');
    expect(inserted).toEqual([]);
  });

  it('중지된 선반이 정해져 있으면 화면처럼 이전 선반 없음으로 바꾼다', async () => {
    const { tx, inserted } = fakeDb({ primary: 'stopped' });

    expect(await change(tx, 'b')).toBe(true);
    expect(inserted).toEqual([expect.objectContaining({ fromLocationId: null, fromCode: null, toCode: 'B-01-01' })]);
  });

  it('없는 상품은 404', async () => {
    await expect(change(fakeDb({ missing: true }).tx, 'b')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('지워진 상품은 잠근 뒤 404', async () => {
    const { tx, state, steps } = fakeDb({ primary: 'a', deleted: true });

    await expect(change(tx, 'b')).rejects.toBeInstanceOf(NotFoundError);
    expect(steps).toEqual(['lock no key update']);
    expect(state.primary).toBe('a');
  });
});

describe('rememberUsualShelf', () => {
  it('처음 기억한 선반도 이전 선반 없음으로 적고, 상품 줄은 한 번만 잠근다', async () => {
    const { tx, steps, inserted } = fakeDb({});

    expect(await rememberUsualShelf(tx, 'sku', 'b', WAREHOUSE, ACTOR)).toBe(true);
    expect(steps).toEqual(['lock no key update', 'update', 'record']);
    expect(inserted).toEqual([
      expect.objectContaining({ fromLocationId: null, fromCode: null, toLocationId: 'b', actorId: ACTOR }),
    ]);
  });

  it('작업자를 모르면 비워 둔다', async () => {
    const { tx, inserted } = fakeDb({});

    await rememberUsualShelf(tx, 'sku', 'b', WAREHOUSE, undefined);

    expect(inserted).toEqual([expect.objectContaining({ actorId: null })]);
  });

  it.each(['stopped', 'far'])('이 창고의 쓰는 선반이 아니면(%s) 기억하지 않는다', async (locationId) => {
    const { tx, state } = fakeDb({});

    expect(await rememberUsualShelf(tx, 'sku', locationId, WAREHOUSE, ACTOR)).toBe(false);
    expect(state.primary).toBeNull();
  });

  it('이미 정해져 있으면 잠그지도 덮지도 적지도 않는다', async () => {
    const { tx, state, steps, inserted } = fakeDb({ primary: 'a' });

    expect(await rememberUsualShelf(tx, 'sku', 'b', WAREHOUSE, ACTOR)).toBe(false);
    expect(steps).toEqual([]);
    expect(state.primary).toBe('a');
    expect(inserted).toEqual([]);
  });
});

describe('setUsualShelf', () => {
  const set = (tx: DbTx, locationId: string | null, actorId = ACTOR) =>
    setUsualShelf(tx, { skuId: 'sku', locationId, actorId });

  it('지우면 바뀐 선반 없음으로 적는다', async () => {
    const { tx, inserted } = fakeDb({ primary: 'a' });

    expect(await set(tx, null)).toBe(true);
    expect(inserted).toEqual([expect.objectContaining({ fromCode: 'A-01-01', toLocationId: null, toCode: null })]);
  });

  it('같은 값이면 쓰지도 적지도 않는다', async () => {
    const { tx, steps } = fakeDb({ primary: 'a' });

    expect(await set(tx, 'A')).toBe(false);
    expect(steps).toEqual(['lock no key update']);
  });

  it('다른 창고로 옮기면 두 창고의 내역에 하나씩 적는다', async () => {
    const { tx, inserted } = fakeDb({ primary: 'a' });

    expect(await set(tx, 'far')).toBe(true);
    expect(inserted).toEqual([
      expect.objectContaining({ warehouseId: WAREHOUSE, fromCode: 'A-01-01', toCode: null }),
      expect.objectContaining({ warehouseId: OTHER, fromCode: null, toCode: 'F-01-01' }),
    ]);
  });

  it('보이는 선반이 그대로면 값만 쓰고 적지 않는다', async () => {
    const { tx, state, inserted } = fakeDb({ position: 'Z-02-09' });

    expect(await set(tx, 'imported')).toBe(true);
    expect(state.primary).toBe('imported');
    expect(inserted).toEqual([]);
  });

  it('uuid 가 아닌 작업자는 비워 둔다', async () => {
    const { tx, inserted } = fakeDb({ primary: 'a' });

    await set(tx, 'b', 'service-account');

    expect(inserted).toEqual([expect.objectContaining({ actorId: null })]);
  });
});
