import { wmsTables } from '../../schema/inventory.schema';
import { setUsualShelf } from '../../core/services/usual-shelf';
import { SkuCatalogManager } from './sku-catalog.manager';

jest.mock('../../core/services/usual-shelf', () => ({ setUsualShelf: jest.fn().mockResolvedValue(true) }));

const SHELF = '44444444-4444-4444-8444-444444444444';
const ACTOR = '55555555-5555-4555-8555-555555555555';

function build() {
  const written: { table: unknown; values: object }[] = [];
  const row = { id: 'sku', code: 'P1', name: '상품', stockType: 'physical', deliveryProfileId: 'profile' };
  const rows = Object.assign(Promise.resolve([row]), {
    where: () => rows,
    innerJoin: () => rows,
    orderBy: () => rows,
    limit: () => rows,
    for: () => rows,
    returning: () => rows,
  });
  const write = (table: unknown) => (values: object) => {
    written.push({ table, values });

    return rows;
  };
  const tx = {
    select: () => ({ from: () => rows }),
    insert: (table: unknown) => ({ values: write(table) }),
    update: (table: unknown) => ({ set: write(table) }),
  };
  const manager = new SkuCatalogManager(
    { run: (fn: (trx: unknown) => Promise<unknown>) => fn(tx) } as never,
    { getById: jest.fn().mockResolvedValue({ id: 'sku' }) } as never,
    {} as never,
  );
  const skuWrites = () => written.filter(({ table }) => table === wmsTables.skus).map(({ values }) => values);

  return { manager, tx, skuWrites };
}

describe('SkuCatalogManager 정해진 선반', () => {
  beforeEach(() => jest.mocked(setUsualShelf).mockClear());

  it('수정은 선반을 기록하는 함수로만 바꾼다', async () => {
    const { manager, tx, skuWrites } = build();

    await manager.update('sku', { name: '새 이름', primaryLocationId: SHELF }, undefined, ACTOR);

    expect(skuWrites()).toEqual([{ name: '새 이름' }]);
    expect(jest.mocked(setUsualShelf).mock.calls).toEqual([[tx, { skuId: 'sku', locationId: SHELF, actorId: ACTOR }]]);
  });

  it('선반을 안 보낸 수정은 선반을 건드리지 않는다', async () => {
    const { manager } = build();

    await manager.update('sku', { name: '새 이름' }, undefined, ACTOR);

    expect(setUsualShelf).not.toHaveBeenCalled();
  });

  it('선반을 정해 만든 상품도 같은 함수로 적는다', async () => {
    const { manager, tx, skuWrites } = build();

    await manager.create(
      { name: '상품', holderId: 'holder', deliveryProfileId: 'profile', primaryLocationId: SHELF },
      undefined,
      { nameReserved: true, actorId: ACTOR },
    );

    expect(skuWrites()[0]).not.toHaveProperty('primaryLocationId');
    expect(jest.mocked(setUsualShelf).mock.calls).toEqual([[tx, { skuId: 'sku', locationId: SHELF, actorId: ACTOR }]]);
  });
});
