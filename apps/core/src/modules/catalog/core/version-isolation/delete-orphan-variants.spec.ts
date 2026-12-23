import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { productMatchings, salesVariantPolicies } from '../../../inventory/schema/inventory.schema';
import { DbTransaction } from '../../catalog.types';
import { productMasterVariants, productVariants } from '../../schema/catalog.schema';
import { deleteOrphanVariants, findNeverSoldVariantIds } from './delete-orphan-variants';

const dialect = new PgDialect();
const OPTION = '11111111-1111-4111-8111-111111111111';
const SHARED = '22222222-2222-4222-8222-222222222222';
const SOLD = '33333333-3333-4333-8333-333333333333';
const OTHER_MASTER = '99999999-9999-4999-8999-999999999999';

type Mapping = { masterId: string; variantId: string; status: 'draft' | 'active' | 'inactive' };

function setup(mappings: Mapping[]) {
  const deleted: Array<{ table: unknown; params: unknown[] }> = [];
  const reading = () => {
    let table: unknown;
    let joined = false;
    const query = {
      from: (selected: unknown) => {
        table = selected;

        return query;
      },
      innerJoin: () => {
        joined = true;

        return query;
      },
      where: (condition: SQL) => {
        const { params } = dialect.sqlToQuery(condition);
        const rows =
          table === productMasterVariants
            ? mappings.filter(
                (row) =>
                  params.includes(row.variantId) &&
                  (!joined || row.status !== 'draft') &&
                  params.every((param) => param === 'draft' || mappings.some((known) => known.variantId === param)),
              )
            : [];

        return Object.assign(Promise.resolve(rows), { limit: async () => rows });
      },
    };

    return query;
  };
  const fake = {
    execute: async () => [],
    select: reading,
    selectDistinct: reading,
    delete: (table: unknown) => ({
      where: async (condition: SQL) => {
        deleted.push({ table, params: dialect.sqlToQuery(condition).params });
      },
    }),
  };
  const tx: DbTransaction = Object.assign(Object.create(null), fake);

  return { tx, deleted, deletedTables: () => deleted.map((entry) => entry.table) };
}

describe('어느 버전에서도 쓰지 않는 옵션 지우기', () => {
  it('다른 상품의 버전이 쓰고 있는 옵션은 지우지 않고 재고 연결도 그대로 둔다', async () => {
    const { tx, deleted } = setup([{ masterId: OTHER_MASTER, variantId: SHARED, status: 'draft' }]);

    await expect(deleteOrphanVariants(tx, [SHARED], [SHARED])).resolves.toEqual([]);
    expect(deleted).toEqual([]);
  });

  it('쓰는 버전이 하나도 없으면 옵션을 지우고, 판매된 적 없는 옵션만 재고 연결과 판매 방식을 지운다', async () => {
    const { tx, deleted, deletedTables } = setup([]);

    await expect(deleteOrphanVariants(tx, [OPTION, SOLD, OPTION], [OPTION])).resolves.toEqual([OPTION, SOLD]);
    expect(deleted.filter((entry) => entry.table === productVariants).map((entry) => entry.params)).toEqual([
      [OPTION],
      [SOLD],
    ]);
    expect(deletedTables()).toContain(salesVariantPolicies);
    expect(deleted.filter((entry) => entry.table === salesVariantPolicies).map((entry) => entry.params)).toEqual([
      [OPTION],
    ]);
    expect(deleted.filter((entry) => entry.table === productMatchings)).toEqual([]);
  });

  it('판매된 적 없는 옵션이 없으면 재고 쪽은 아무것도 지우지 않는다', async () => {
    const { tx, deletedTables } = setup([]);

    await deleteOrphanVariants(tx, [SOLD], []);

    expect(deletedTables()).toEqual([productVariants]);
  });
});

describe('판매된 적 없는 옵션 고르기', () => {
  it('드래프트가 아닌 버전에 한 번이라도 들어간 옵션은 뺀다. 다른 상품의 버전도 본다', async () => {
    const { tx } = setup([
      { masterId: OTHER_MASTER, variantId: OPTION, status: 'draft' },
      { masterId: OTHER_MASTER, variantId: SOLD, status: 'inactive' },
      { masterId: OTHER_MASTER, variantId: SHARED, status: 'active' },
    ]);

    await expect(findNeverSoldVariantIds(tx, [OPTION, SOLD, SHARED, OPTION])).resolves.toEqual([OPTION]);
  });

  it('후보가 없으면 읽지 않는다', async () => {
    const { tx } = setup([]);

    await expect(findNeverSoldVariantIds(tx, [])).resolves.toEqual([]);
  });
});
