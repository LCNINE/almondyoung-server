import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { productVariants } from '../../../catalog/schema/catalog.schema';
import { wmsTables } from '../../schema/inventory.schema';
import { SkuIdTakenError, SkuNameTakenError } from '../sku-catalog.errors';
import { SkuCatalogManager } from './sku-catalog.manager';

const dialect = new PgDialect();
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const VARIANT = '33333333-3333-4333-8333-333333333333';
const SUPPLIER = '55555555-5555-4555-8555-555555555555';

type Row = Record<string, unknown>;
type Stored = { id: string; name: string; code: string; isDeleted: boolean };

function setup(state: { skus?: Stored[]; users?: string[]; liveUsers?: string[] } = {}) {
  const skus = state.skus ?? [];
  const steps: string[] = [];
  const inserted: Array<{ table: unknown; values: Row }> = [];
  const updated: unknown[] = [];
  const tablesRead: unknown[] = [];
  const rows = (table: unknown, joined: unknown[], params: unknown[]): Row[] => {
    if (table === wmsTables.skus) {
      return skus.filter((sku) => params.includes(sku.id) || params.includes(sku.name));
    }

    if (table === wmsTables.productVariantSkuLinks) {
      const users = joined.includes(productVariants) ? (state.liveUsers ?? []) : (state.users ?? []);

      return users.map((variantId) => ({ variantId, productMatchingId: `matching-${variantId}` }));
    }

    if (table === wmsTables.suppliers) {
      return [{ id: SUPPLIER, isDirectDelivery: true }];
    }

    return table === wmsTables.stockLedgers ? [{ qty: 0 }] : [];
  };
  const reading = () => {
    let table: unknown;
    const joined: unknown[] = [];
    let found: Row[] = [];
    const result = () =>
      Object.assign(Promise.resolve(found), {
        limit: async () => found,
        orderBy: () =>
          Object.assign(Promise.resolve(found), {
            limit: async () => [],
            for: async () => {
              steps.push('lock supplier');

              return found;
            },
          }),
      });
    const query = {
      from: (selected: unknown) => {
        table = selected;
        tablesRead.push(selected);

        return query;
      },
      innerJoin: (other: unknown) => {
        joined.push(other);

        return query;
      },
      where: (condition: SQL) => {
        found = rows(table, joined, dialect.sqlToQuery(condition).params);

        return result();
      },
    };

    return query;
  };
  const tx = {
    execute: async (statement: SQL) => {
      const { sql: text } = dialect.sqlToQuery(statement);

      if (text.includes('set_config')) {
        steps.push('limit');
      }

      if (text.includes('pg_advisory_xact_lock')) {
        steps.push('lock creation');
      }

      return text.includes('current_setting') ? [{ value: '0' }] : [];
    },
    select: reading,
    insert: (table: unknown) => ({
      values: (values: Row) => {
        inserted.push({ table, values });

        return Object.assign(Promise.resolve(undefined), {
          returning: async () => [{ id: values.id ?? 'generated', name: values.name, code: values.code }],
        });
      },
    }),
    update: (table: unknown) => ({
      set: () => ({
        where: () => ({
          returning: async () => {
            updated.push(table);

            return [{ id: ID }];
          },
        }),
      }),
    }),
  };
  const manager: SkuCatalogManager = Reflect.construct(SkuCatalogManager, [
    { run: (fn: (trx: unknown) => unknown, outer?: unknown) => fn(outer ?? tx) },
    { getById: jest.fn(async (id: string) => ({ id })), findById: jest.fn() },
    { recalculateAndPublishForSku: jest.fn() },
  ]);
  const insertedSkus = () => inserted.filter((entry) => entry.table === wmsTables.skus).map((entry) => entry.values);

  return { manager, steps, insertedSkus, updated, tablesRead };
}

const made = (overrides: Partial<Stored> = {}): Stored => ({
  id: ID,
  name: '젤 [레드]',
  code: 'P00007',
  isDeleted: false,
  ...overrides,
});
const SECOND_ID = '66666666-6666-4666-8666-666666666666';
const requests = [
  { id: ID, name: '젤 [레드]', stockType: 'infinite' as const },
  { id: SECOND_ID, name: '젤 [블루]', stockType: 'infinite' as const },
];
const second = (overrides: Partial<Stored> = {}): Stored =>
  made({ id: SECOND_ID, name: '젤 [블루]', code: 'P00008', ...overrides });

describe('화면이 번호를 정해 보낸 재고 만들기', () => {
  it('처음 보는 번호면 그 번호로 모두 만들고 보낸 순서대로 돌려준다', async () => {
    const { manager, insertedSkus } = setup();

    await expect(manager.createStocks(requests)).resolves.toMatchObject([
      { id: ID, name: '젤 [레드]' },
      { id: SECOND_ID, name: '젤 [블루]' },
    ]);
    expect(insertedSkus()).toMatchObject([{ id: ID }, { id: SECOND_ID }]);
  });

  it('모두 있는 번호면 같은 요청이 다시 온 것이다. 이름이 바뀌었어도 지금 재고를 돌려주고 아무것도 쓰지 않는다', async () => {
    const { manager, insertedSkus, steps } = setup({ skus: [second(), made({ name: '바꾼 이름' })] });

    await expect(manager.createStocks(requests)).resolves.toEqual([
      { id: ID, name: '바꾼 이름', code: 'P00007' },
      { id: SECOND_ID, name: '젤 [블루]', code: 'P00008' },
    ]);
    expect(insertedSkus()).toEqual([]);
    expect(steps).toEqual(['limit', 'lock creation', 'limit']);
  });

  it('다시 온 요청은 재고가 어디에 연결됐는지 보지 않는다', async () => {
    const { manager, tablesRead } = setup({ skus: [made(), second()], users: [VARIANT] });

    await expect(manager.createStocks(requests)).resolves.toHaveLength(2);
    expect(tablesRead).not.toContain(wmsTables.productVariantSkuLinks);
  });

  it.each([
    ['지운 재고가 섞여 있으면', [made(), second({ isDeleted: true })]],
    ['일부만 있으면', [made()]],
  ])('%s 거절하고 아무것도 만들지 않는다', async (_name, skus) => {
    const { manager, insertedSkus } = setup({ skus });
    const attempt = manager.createStocks(requests);

    await expect(attempt).rejects.toBeInstanceOf(SkuIdTakenError);
    expect(new SkuIdTakenError().getErrorCode()).toBe('SKU_ID_TAKEN');
    expect(new SkuIdTakenError().getHttpStatus()).toBe(409);
    expect(insertedSkus()).toEqual([]);
  });

  it('번호는 처음인데 같은 이름을 다른 재고가 쓰고 있으면 모두 거절한다', async () => {
    const { manager, insertedSkus } = setup({ skus: [second({ id: OTHER_ID })] });
    const attempt = manager.createStocks(requests);

    await expect(attempt).rejects.toBeInstanceOf(SkuNameTakenError);
    await expect(attempt).rejects.toMatchObject({ duplicates: [{ name: '젤 [블루]', skuIds: [OTHER_ID] }] });
    expect(insertedSkus()).toEqual([]);
  });

  it('번호를 보내지 않으면 지금처럼 같은 이름을 거절하고, 없으면 서버가 번호를 정해 만든다', async () => {
    const stock = { name: '젤 [레드]', stockType: 'infinite' as const };

    await expect(setup({ skus: [made()] }).manager.createStocks([stock])).rejects.toBeInstanceOf(SkuNameTakenError);
    await expect(setup().manager.createStocks([stock])).resolves.toMatchObject([{ id: 'generated' }]);
  });

  it('공급사 잠금도 기다림 제한을 걸고 잡는다', async () => {
    const { manager, steps } = setup();

    await manager.createBare({ name: '젤 [레드]', stockType: 'drop_shipped', supplierIds: [SUPPLIER] });

    expect(steps).toEqual(['limit', 'lock creation', 'limit', 'limit', 'lock supplier', 'limit']);
  });
});

describe('재고를 지울 때 쓰는 곳 세기', () => {
  it('상품 목록에 남아 있는 옵션의 연결만 센다. 지워진 옵션의 연결만 남았으면 지울 수 있다', async () => {
    const { manager, updated } = setup({ skus: [made()], users: [VARIANT], liveUsers: [] });

    await expect(manager.delete(ID)).resolves.toBeUndefined();
    expect(updated).toEqual([wmsTables.skus]);
  });

  it('남아 있는 옵션이 쓰고 있으면 지금처럼 거절한다', async () => {
    const { manager, updated } = setup({ skus: [made()], users: [VARIANT], liveUsers: [VARIANT] });

    await expect(manager.delete(ID)).rejects.toThrow('Used in 1 product matching(s)');
    expect(updated).toEqual([]);
  });
});
