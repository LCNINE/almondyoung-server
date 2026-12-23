import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { DbTransaction } from '../../catalog.types';
import { productMasterVariants, productVariants } from '../../schema/catalog.schema';
import { deleteOrphanVariants } from './delete-orphan-variants';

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
  it('다른 상품의 버전이 쓰고 있는 옵션은 지우지 않는다', async () => {
    const { tx, deleted } = setup([{ masterId: OTHER_MASTER, variantId: SHARED, status: 'draft' }]);

    await expect(deleteOrphanVariants(tx, [SHARED])).resolves.toEqual([]);
    expect(deleted).toEqual([]);
  });

  it('쓰는 버전이 하나도 없으면 옵션만 지우고 재고 연결, 매칭, 판매 방식은 건드리지 않는다', async () => {
    const { tx, deleted, deletedTables } = setup([]);

    await expect(deleteOrphanVariants(tx, [OPTION, SOLD, OPTION])).resolves.toEqual([OPTION, SOLD]);
    expect(deleted.map((entry) => entry.params)).toEqual([[OPTION], [SOLD]]);
    expect(deletedTables()).toEqual([productVariants, productVariants]);
  });
});
