import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BadRequestError } from '@app/shared';
import { LockWait } from '../../../platform/database/lock-wait';
import { SkuCreationBusyError } from '../../inventory/sku-catalog/sku-catalog.errors';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { productMasterVariants, productVariants } from '../../catalog/schema/catalog.schema';
import { ProductModel3dProjection } from '../../catalog/core/products/services/product-model3d-projection';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { BulkUpsertMatchingDto } from '../dto/bulk-upsert-matching.dto';
import { UpsertMatchingDto } from '../dto/upsert-matching.dto';
import { VariantLinksChangedError } from '../product-matching.errors';
import { ProductSkuMappingService } from './product-sku-mapping.service';

const VARIANT = '11111111-1111-4111-8111-111111111111';
const LIVE_VARIANT = '55555555-5555-4555-8555-555555555555';
const SKU = '22222222-2222-4222-8222-222222222222';
const MASTER = '33333333-3333-4333-8333-333333333333';
const OTHER_MASTER = '44444444-4444-4444-8444-444444444444';
const FIXED = { preStockSellable: true, alwaysSellableZeroStock: false };
const STOCK_BOUND = { preStockSellable: false, alwaysSellableZeroStock: false };
const FULL_MARKS = {
  availabilityOverride: null,
  comingSoonDate: null,
  restockDate: null,
  restockApproximate: false,
  discontinuing: false,
};

type Row = Record<string, unknown>;

function rowsOrLimit(rows: Row[]) {
  return Object.assign(Promise.resolve(rows), { limit: async () => rows });
}

const dialect = new PgDialect();

function createStore(
  initial: { matching?: Row | null; policy?: Row | null; links?: Row[]; masterId?: string; busy?: boolean } = {},
) {
  const executed: string[] = [];
  const tablesRead: unknown[] = [];
  let matching: Row | null = initial.matching ?? null;
  let policy: Row | null = initial.policy ?? null;
  let links: Row[] = initial.links ?? [];
  const steps: string[] = [];
  const masterRows = [
    { variantId: VARIANT, masterId: initial.masterId ?? MASTER },
    { variantId: LIVE_VARIANT, masterId: initial.masterId ?? MASTER },
  ];
  const rowsOf = (table: unknown): Row[] => {
    if (table === productVariants) {
      return [{ id: VARIANT }, { id: LIVE_VARIANT }];
    }

    if (table === productMasterVariants) {
      return masterRows;
    }

    if (table === wmsTables.productMatchings) {
      return matching ? [matching] : [];
    }

    if (table === wmsTables.salesVariantPolicies) {
      return policy ? [policy] : [];
    }

    return table === wmsTables.productVariantSkuLinks ? links.map((link) => ({ variantId: VARIANT, ...link })) : [];
  };
  const reading = () => {
    let table: unknown;
    const query = {
      from: (selected: unknown) => {
        table = selected;
        tablesRead.push(selected);

        return query;
      },
      leftJoin: () => query,
      innerJoin: () => query,
      where: () => rowsOrLimit(rowsOf(table)),
    };

    return query;
  };
  const tx = {
    execute: async (statement: SQL) => {
      const { sql: text } = dialect.sqlToQuery(statement);

      executed.push(text);

      if (initial.busy && text.includes('pg_advisory_xact_lock')) {
        throw new Error('Failed query', { cause: { code: '55P03' } });
      }

      return text.includes('current_setting') ? [{ value: '0' }] : [];
    },
    query: {
      productMatchings: { findFirst: async () => matching },
      salesVariantPolicies: { findFirst: async () => policy },
      productVariantSkuLinks: { findMany: async () => links },
    },
    select: reading,
    selectDistinct: reading,
    update: (table: unknown) => ({
      set: (set: Row) => ({
        where: () => {
          if (table === wmsTables.productMatchings && matching) {
            matching = { ...matching, ...set };
          }

          return Object.assign(Promise.resolve([]), { returning: async () => (matching ? [matching] : []) });
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: async () => {
        if (table === wmsTables.productVariantSkuLinks) {
          links = [];
        }
      },
    }),
    insert: (table: unknown) => ({
      values: (values: Row | Row[]) => {
        steps.push('write');

        if (table === wmsTables.productVariantSkuLinks) {
          links = Array.isArray(values) ? values : [values];
        }

        return {
          returning: async () => {
            if (table === wmsTables.productMatchings && !Array.isArray(values)) {
              matching = { id: 'matching-1', createdAt: new Date(0), updatedAt: new Date(0), ...values };
            }

            return matching ? [matching] : [];
          },
          onConflictDoUpdate: async ({ set }: { set: Row }) => {
            policy = policy ? { ...policy, ...set } : Array.isArray(values) ? null : values;
          },
        };
      },
    }),
  };
  const projection: Pick<ProductModel3dProjection, 'lockSkus' | 'lockVariantTargets' | 'capture' | 'refresh'> = {
    lockSkus: async () => undefined,
    lockVariantTargets: async () => [],
    capture: async () => new Map(),
    refresh: async () => undefined,
  };
  const linkResolver = {
    reserveNewSkuNames: jest.fn(async (reserved: Array<{ newSku?: { name: string } }>) => {
      const names = reserved.flatMap((link) => (link.newSku ? [link.newSku.name] : []));

      if (names.length > 0) {
        steps.push(`reserve ${names.join(',')}`);
      }
    }),
    resolve: jest.fn(async (input: Array<{ skuId?: string; quantity?: number; newSku?: { name: string } }>) =>
      input.map((link) => ({
        skuId: link.skuId ?? `created-${link.newSku?.name}`,
        quantity: link.quantity ?? 1,
      })),
    ),
    createStocks: jest.fn(async (newStocks: Array<{ variantId: string; newSku: { name: string } }>, _tx: unknown) =>
      newStocks.map(({ variantId, newSku }) => {
        steps.push(`create ${newSku.name}`);

        return { variantId, skuId: `created-${newSku.name}`, skuName: newSku.name, skuCode: 'P00001' };
      }),
    ),
  };
  const sellable = {
    recalculateAndPublishForVariant: jest.fn(async () => undefined),
    recalculateAndPublishForVariants: jest.fn(async () => {
      steps.push('recalculate');
    }),
    getByVariantIds: jest.fn(async () => []),
  };
  const dbService = {
    run: jest.fn(async (fn: (trx: unknown) => unknown, outer?: unknown) => {
      const result = await fn(outer ?? tx);

      if (!outer) {
        steps.push('commit');
      }

      return result;
    }),
  };
  const service: ProductSkuMappingService = Reflect.construct(ProductSkuMappingService, [
    dbService,
    sellable,
    { wakeBacklogsWaitingForVariant: jest.fn(async () => 0) },
    linkResolver,
    projection,
  ]);

  return {
    service,
    tx,
    executed,
    tablesRead,
    steps,
    linkResolver,
    read: () => ({ matching, policy, links }),
  };
}

const pipe = createGlobalValidationPipe();

async function upsert(store: ReturnType<typeof createStore>, body: Row) {
  const dto: UpsertMatchingDto = await pipe.transform(body, { type: 'body', metatype: UpsertMatchingDto });

  await store.service.upsert(VARIANT, dto);

  return store.read();
}

async function upsertMany(store: ReturnType<typeof createStore>, body: Row) {
  const dto: BulkUpsertMatchingDto = await pipe.transform(body, { type: 'body', metatype: BulkUpsertMatchingDto });

  return store.service.upsertMany(dto);
}

const matched = (flags: Row) => ({
  matching: {
    id: 'matching-1',
    variantId: VARIANT,
    masterId: MASTER,
    status: 'matched',
    strategy: 'variant',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...flags,
  },
  policy: { variantId: VARIANT, ...FULL_MARKS, ...flags },
  links: [{ productMatchingId: 'matching-1', skuId: SKU, quantity: 1 }],
});

describe('재고 구성만 바꾸는 저장', () => {
  it.each([
    ['주문 화면이 늘 보내던 고정 값', { policy: FIXED }],
    ['빈 판매 정책', { policy: {} }],
    ['판매 정책 없음', {}],
  ])('%s: 재고만큼만 파는 옵션의 수량을 바꿔도 판매 값은 그대로다', async (_name, extra) => {
    const { matching, policy, links } = await upsert(createStore(matched(STOCK_BOUND)), {
      links: [{ skuId: SKU, quantity: 3 }],
      ...extra,
    });

    expect(links).toEqual([{ productMatchingId: 'matching-1', skuId: SKU, quantity: 3 }]);
    expect(matching).toMatchObject(STOCK_BOUND);
    expect(policy).toMatchObject(STOCK_BOUND);
  });

  it('상품과 판매 값을 모두 적은 저장은 사람이 고른 재고 없어도 주문 받기로 받는다', async () => {
    const { matching, policy } = await upsert(createStore(matched(STOCK_BOUND)), {
      masterId: MASTER,
      links: [{ skuId: SKU, quantity: 1 }],
      policy: { ...FIXED, ...FULL_MARKS },
    });

    expect(matching).toMatchObject(FIXED);
    expect(policy).toMatchObject(FIXED);
  });

  it('매칭도 판매 정책도 없는 옵션에만 기본값을 쓴다', async () => {
    const { matching, policy } = await upsert(createStore(), { links: [{ skuId: SKU, quantity: 1 }], policy: FIXED });

    expect(matching).toMatchObject(FIXED);
    expect(policy).toMatchObject(FIXED);
  });

  it('매칭은 없고 판매 정책만 있으면 그 값을 따른다', async () => {
    const stored = { preStockSellable: false, alwaysSellableZeroStock: true };
    const { matching, policy } = await upsert(
      createStore({ policy: { variantId: VARIANT, ...FULL_MARKS, ...stored } }),
      {
        links: [{ skuId: SKU, quantity: 1 }],
        policy: FIXED,
      },
    );

    expect(matching).toMatchObject(stored);
    expect(policy).toMatchObject(stored);
  });
});

describe('연결을 모두 지우는 저장', () => {
  it('판매 값을 함께 보내면 매칭과 판매 정책 두 곳을 모두 바꾼다', async () => {
    const { matching, policy, links } = await upsert(createStore(matched(FIXED)), {
      masterId: MASTER,
      links: [],
      policy: { preStockSellable: false },
    });

    expect(links).toEqual([]);
    expect(matching).toMatchObject({ status: 'pending', strategy: null, isResolved: false, ...STOCK_BOUND });
    expect(policy).toMatchObject(STOCK_BOUND);
  });

  it('주문 화면의 고정 값으로 지우면 판매 값은 그대로다', async () => {
    const { matching, policy } = await upsert(createStore(matched(STOCK_BOUND)), { links: [], policy: FIXED });

    expect(matching).toMatchObject({ status: 'pending', ...STOCK_BOUND });
    expect(policy).toMatchObject(STOCK_BOUND);
  });
});

describe('판매 정책 행이 있는지', () => {
  it('행이 있을 때만 true 다. 기본값과 같은 값을 저장한 행도 있다고 알려 준다', async () => {
    const withRow = createStore({ policy: { variantId: VARIANT, ...FULL_MARKS, ...FIXED } });
    const withoutRow = createStore();

    expect((await withRow.service.getVariantMatchingBatch([VARIANT])).data[0]).toMatchObject({
      hasPolicy: true,
      stockPolicy: FIXED,
    });
    expect((await withoutRow.service.getVariantMatchingBatch([VARIANT])).data[0]).toMatchObject({
      hasPolicy: false,
      stockPolicy: FIXED,
    });
  });
});

describe('여러 옵션의 새 재고를 한 번에 만들기', () => {
  const newSku = (name: string) => ({ name, holderId: MASTER, stockType: 'infinite' });

  it('연결할 옵션과 재고만 만들 옵션을 한 트랜잭션에서 만들고 응답도 그 트랜잭션 안에서 읽는다', async () => {
    const store = createStore();
    const read = jest.spyOn(store.service, 'getVariantMatchingBatch').mockImplementation(async () => {
      store.steps.push('read');

      return { data: [] };
    });
    const response = await upsertMany(store, {
      items: [{ variantId: VARIANT, masterId: MASTER, links: [{ newSku: newSku('새 옵션') }], policy: FIXED }],
      newStocks: [{ variantId: LIVE_VARIANT, newSku: newSku('판매 중 옵션') }],
    });

    expect(response.createdStocks).toEqual([
      { variantId: LIVE_VARIANT, skuId: 'created-판매 중 옵션', skuName: '판매 중 옵션', skuCode: 'P00001' },
    ]);
    expect(store.steps.filter((step) => step !== 'write')).toEqual([
      'reserve 새 옵션',
      'create 판매 중 옵션',
      'recalculate',
      'read',
      'commit',
    ]);
    expect(read).toHaveBeenCalledWith([VARIANT], store.tx);
    expect(store.read().links).toEqual([{ productMatchingId: 'matching-1', skuId: 'created-새 옵션', quantity: 1 }]);
  });

  it('재고만 만드는 요청은 연결과 매칭을 쓰지 않는다', async () => {
    const store = createStore();
    const response = await upsertMany(store, {
      items: [],
      newStocks: [{ variantId: LIVE_VARIANT, newSku: newSku('판매 중 옵션') }],
    });

    expect(response).toEqual({
      data: [],
      createdStocks: [
        { variantId: LIVE_VARIANT, skuId: 'created-판매 중 옵션', skuName: '판매 중 옵션', skuCode: 'P00001' },
      ],
    });
    expect(store.steps).toEqual(['create 판매 중 옵션', 'recalculate', 'commit']);
    expect(store.executed).toEqual([]);
    expect(store.tablesRead).toEqual([]);
    expect(store.read()).toEqual({ matching: null, policy: null, links: [] });
  });

  it('번호는 소문자로 맞춰 옵션과 함께 한 번에 넘긴다', async () => {
    const store = createStore();
    const id = '66666666-6666-4666-8666-66666666abcd';

    await upsertMany(store, {
      items: [],
      newStocks: [{ variantId: LIVE_VARIANT, newSku: { ...newSku('판매 중 옵션'), id: id.toUpperCase() } }],
    });

    expect(store.linkResolver.createStocks.mock.calls).toEqual([
      [[{ variantId: LIVE_VARIANT, newSku: { ...newSku('판매 중 옵션'), id } }], store.tx],
    ]);
  });

  it('새 재고가 없는 옵션은 재고 만들기 잠금보다 먼저 저장한다', async () => {
    const store = createStore();

    await upsertMany(store, {
      items: [{ variantId: VARIANT, links: [{ skuId: SKU, quantity: 1 }], policy: FIXED }],
      newStocks: [{ variantId: LIVE_VARIANT, newSku: newSku('판매 중 옵션') }],
    });

    expect(store.steps.indexOf('write')).toBeLessThan(store.steps.indexOf('create 판매 중 옵션'));
  });

  it('newStocks 를 보내지 않으면 응답에 createdStocks 가 없다', async () => {
    const response = await upsertMany(createStore(), {
      items: [{ variantId: VARIANT, links: [{ skuId: SKU, quantity: 1 }], policy: FIXED }],
    });

    expect(response).not.toHaveProperty('createdStocks');
  });

  it('다른 상품의 옵션을 적으면 아무것도 쓰지 않고 거절한다', async () => {
    const store = createStore({ masterId: OTHER_MASTER });
    const attempt = upsertMany(store, {
      items: [{ variantId: VARIANT, masterId: MASTER, links: [{ skuId: SKU, quantity: 1 }], policy: FIXED }],
    });

    await expect(attempt).rejects.toBeInstanceOf(BadRequestError);
    await expect(attempt).rejects.toThrow(`상품에 없는 옵션입니다: ${VARIANT}`);
    expect(store.steps).toEqual([]);
    expect(store.linkResolver.reserveNewSkuNames).not.toHaveBeenCalled();
  });
});

describe('저장한 값으로 답하기', () => {
  it('한 옵션 저장의 응답도 끝나기 전에 같은 트랜잭션에서 읽는다', async () => {
    const store = createStore(matched(STOCK_BOUND));
    const read = jest.spyOn(store.service, 'getByVariant').mockImplementation(async () => {
      store.steps.push('read');

      return null;
    });

    await upsert(store, { links: [{ skuId: SKU, quantity: 2 }], policy: {} });

    expect(store.steps.filter((step) => step !== 'write')).toEqual(['read', 'commit']);
    expect(read).toHaveBeenCalledWith(VARIANT, store.tx);
  });

  it('여러 옵션 저장은 이 요청이 쓴 연결과 판매 값을 돌려준다', async () => {
    const store = createStore();
    const response = await upsertMany(store, {
      items: [{ variantId: VARIANT, masterId: MASTER, links: [{ skuId: SKU, quantity: 4 }], policy: STOCK_BOUND }],
    });

    expect(response.data).toMatchObject([
      { variantId: VARIANT, stockPolicy: STOCK_BOUND, matching: { links: [{ skuId: SKU, quantity: 4 }] } },
    ]);
  });
});

describe('새 재고를 만드는 요청의 잠금 기다리기', () => {
  const creating = {
    items: [
      {
        variantId: VARIANT,
        masterId: MASTER,
        links: [{ skuId: SKU, quantity: 1 }, { newSku: { name: '새 재고', holderId: MASTER, stockType: 'infinite' } }],
        policy: FIXED,
      },
    ],
  };
  const SET = "SELECT set_config('lock_timeout', $1, true)";
  const LOCK = 'SELECT pg_advisory_xact_lock(hashtext($1))';

  it('옵션 잠금 앞에서 기다림 제한을 걸고, 잠근 뒤 원래 값으로 돌리며, 같은 제한을 재고 만들기 잠금에 넘긴다', async () => {
    const store = createStore();

    await upsertMany(store, creating);

    expect(store.executed).toEqual(["SELECT current_setting('lock_timeout') AS value", SET, LOCK, SET]);
    expect(store.linkResolver.reserveNewSkuNames).toHaveBeenCalledWith(
      expect.anything(),
      store.tx,
      expect.any(LockWait),
    );
  });

  it('제때 잠그지 못하면 아무것도 쓰지 않고 다시 누르라는 거절을 준다', async () => {
    const store = createStore({ busy: true });

    await expect(upsertMany(store, creating)).rejects.toBeInstanceOf(SkuCreationBusyError);
    expect(store.steps).toEqual([]);
  });

  it('새 재고가 없는 저장은 기다림 제한을 걸지 않는다', async () => {
    const store = createStore();

    await upsertMany(store, {
      items: [{ variantId: VARIANT, masterId: MASTER, links: [{ skuId: SKU, quantity: 1 }], policy: FIXED }],
    });

    expect(store.executed).toEqual([LOCK]);
    expect(store.linkResolver.reserveNewSkuNames).toHaveBeenCalledWith(expect.anything(), store.tx, undefined);
  });
});

describe('화면이 본 연결을 함께 보낸 저장', () => {
  const OTHER = '77777777-7777-4777-8777-777777777777';
  const THIRD = '88888888-8888-4888-8888-888888888888';
  const linkOf = (skuId: string, quantity = 1) => ({ skuId, quantity });
  const rowsOf = (links: Row[]) => links.map((link) => ({ productMatchingId: 'matching-1', ...link }));
  const storeWith = (links: Row[]) => createStore({ ...matched(STOCK_BOUND), links: rowsOf(links) });
  const save = (links: Row[], expectedLinks?: Row[]) => ({
    items: [{ variantId: VARIANT, masterId: MASTER, links, policy: FIXED, ...(expectedLinks && { expectedLinks }) }],
  });

  it('화면이 본 연결 그대로면 저장한다', async () => {
    const store = storeWith([linkOf(OTHER)]);

    await upsertMany(store, save([linkOf(SKU, 2)], [linkOf(OTHER)]));

    expect(store.read().links).toEqual(rowsOf([linkOf(SKU, 2)]));
  });

  it('연결이 없던 옵션이고 지금도 없으면 저장한다', async () => {
    const store = createStore();

    await upsertMany(store, save([linkOf(SKU)], []));

    expect(store.read().links).toEqual(rowsOf([linkOf(SKU)]));
  });

  it.each<[string, Row[], Row[]]>([
    ['다른 연결로 바꾸기', [linkOf(SKU)], [linkOf(OTHER)]],
    ['연결이 없다고 보고 연결하기', [linkOf(SKU)], []],
    ['연결 지우기', [], [linkOf(OTHER)]],
    ['수량만 바뀐 연결', [linkOf(SKU)], [linkOf(THIRD, 2)]],
    ['바꾸지 않은 연결', [linkOf(OTHER)], [linkOf(OTHER)]],
    ['새 재고 연결', [{ newSku: { name: '새 재고', holderId: MASTER } }], [linkOf(OTHER)]],
  ])('%s: 그사이 다른 연결이 들어왔으면 지금 연결을 알리고 아무것도 쓰지 않는다', async (_name, links, seen) => {
    const store = storeWith([linkOf(THIRD, 3)]);
    const attempt = upsertMany(store, save(links, seen));

    await expect(attempt).rejects.toBeInstanceOf(VariantLinksChangedError);
    await expect(attempt).rejects.toMatchObject({
      variants: [{ variantId: VARIANT, links: [{ skuId: THIRD, quantity: 3 }] }],
    });
    expect(store.steps).toEqual([]);
    expect(store.read().links).toEqual(rowsOf([linkOf(THIRD, 3)]));
  });

  it('그사이 연결이 지워졌으면 빈 연결을 알리고 거절한다', async () => {
    const store = storeWith([]);

    await expect(upsertMany(store, save([linkOf(SKU)], [linkOf(OTHER)]))).rejects.toMatchObject({
      variants: [{ variantId: VARIANT, links: [] }],
    });
    expect(store.steps).toEqual([]);
  });

  it.each<[string, Row[], Row[]]>([
    ['연결', [linkOf(SKU), linkOf(OTHER, 2)], [linkOf(THIRD)]],
    ['연결 지우기', [], [linkOf(OTHER)]],
  ])('%s: 커밋된 요청이 그대로 다시 오면 받아들인다', async (_name, links, seen) => {
    const store = storeWith(seen);

    await upsertMany(store, save(links, seen));
    await upsertMany(store, save(links, seen));

    expect(store.read().links).toEqual(rowsOf(links));
  });

  it('순서와 글자 크기가 달라도 같은 연결로 본다', async () => {
    const store = storeWith([linkOf(OTHER, 2), linkOf(THIRD)]);
    const ID = 'abcdefab-cdef-4bcd-8bcd-abcdefabcdef';

    await upsertMany(store, save([linkOf(ID)], [linkOf(THIRD), linkOf(OTHER, 2)]));
    await upsertMany(store, save([linkOf(SKU)], [linkOf(ID.toUpperCase())]));

    expect(store.read().links).toEqual(rowsOf([linkOf(SKU)]));
  });

  it('본 연결을 보내지 않는 요청은 하던 대로 저장한다', async () => {
    const store = storeWith([linkOf(THIRD)]);

    await upsertMany(store, save([linkOf(SKU)]));

    expect(store.read().links).toEqual(rowsOf([linkOf(SKU)]));
  });
});

describe('화면이 본 판매 방식을 함께 보낸 저장', () => {
  const RESTOCK = { ...STOCK_BOUND, ...FULL_MARKS, restockDate: '2027-02-01' };
  const SOLD_OUT = { ...STOCK_BOUND, ...FULL_MARKS, availabilityOverride: 'manual_out_of_stock' };
  const DEFAULT = { ...FIXED, ...FULL_MARKS };
  const LINKS = [{ skuId: SKU, quantity: 1 }];
  const save = (policy: Row, expectedPolicy: Row | undefined, links: Row[] = LINKS) => ({
    items: [
      {
        variantId: VARIANT,
        masterId: MASTER,
        links,
        policy,
        expectedLinks: LINKS,
        ...(expectedPolicy && { expectedPolicy }),
      },
    ],
  });

  it('화면이 본 값 그대로면 저장한다', async () => {
    const store = createStore(matched(STOCK_BOUND));

    await upsertMany(store, save(SOLD_OUT, { ...STOCK_BOUND, ...FULL_MARKS }));

    expect(store.read().policy).toMatchObject(SOLD_OUT);
  });

  it('저장된 적 없는 옵션은 기본 값을 본 것으로 저장한다', async () => {
    const store = createStore();

    await upsertMany(store, {
      items: [{ variantId: VARIANT, links: LINKS, policy: SOLD_OUT, expectedLinks: [], expectedPolicy: DEFAULT }],
    });

    expect(store.read().policy).toMatchObject(SOLD_OUT);
  });

  it.each<[string, Row[]]>([
    ['연결은 그대로 두고 저장하기', LINKS],
    ['연결까지 바꾸기', [{ skuId: SKU, quantity: 5 }]],
    ['연결 지우기', []],
  ])('%s: 그사이 다른 사람이 판매 방식을 바꿨으면 지금 값을 알리고 아무것도 쓰지 않는다', async (_name, links) => {
    const store = createStore(matched(RESTOCK));
    const attempt = upsertMany(store, save(DEFAULT, { ...STOCK_BOUND, ...FULL_MARKS }, links));

    await expect(attempt).rejects.toBeInstanceOf(VariantLinksChangedError);
    await expect(attempt).rejects.toMatchObject({ variants: [{ variantId: VARIANT, links: LINKS, policy: RESTOCK }] });
    expect(store.steps).toEqual([]);
    expect(store.read().policy).toMatchObject(RESTOCK);
  });

  it('본 연결 없이 본 판매 방식만 보내도 확인한다', async () => {
    const store = createStore(matched(RESTOCK));
    const [item] = save(DEFAULT, DEFAULT).items;

    await expect(upsertMany(store, { items: [{ ...item, expectedLinks: undefined }] })).rejects.toBeInstanceOf(
      VariantLinksChangedError,
    );
  });

  it('연결은 그사이 바뀌고 판매 방식은 그대로여도 거절한다', async () => {
    const store = createStore({
      ...matched(STOCK_BOUND),
      links: [{ productMatchingId: 'matching-1', skuId: SKU, quantity: 9 }],
    });

    await expect(upsertMany(store, save(SOLD_OUT, { ...STOCK_BOUND, ...FULL_MARKS }))).rejects.toBeInstanceOf(
      VariantLinksChangedError,
    );
  });

  it('커밋된 요청이 그대로 다시 오면 받아들인다', async () => {
    const store = createStore(matched(STOCK_BOUND));
    const request = save(SOLD_OUT, { ...STOCK_BOUND, ...FULL_MARKS }, [{ skuId: SKU, quantity: 2 }]);

    await upsertMany(store, request);
    await upsertMany(store, request);

    expect(store.read().policy).toMatchObject(SOLD_OUT);
  });

  it('본 판매 방식을 보내지 않는 요청은 하던 대로 저장한다', async () => {
    const store = createStore(matched(RESTOCK));

    await upsertMany(store, save(SOLD_OUT, undefined));

    expect(store.read().policy).toMatchObject(SOLD_OUT);
  });
});

describe('같은 새 이름을 연결과 새 재고 양쪽에 적은 요청', () => {
  it('아무것도 쓰기 전에 400 으로 거절한다', async () => {
    const store = createStore();
    const attempt = upsertMany(store, {
      items: [{ variantId: VARIANT, links: [{ newSku: { name: '누드핑크', holderId: MASTER } }], policy: FIXED }],
      newStocks: [{ variantId: LIVE_VARIANT, newSku: { name: ' 누드핑크 '.normalize('NFD'), holderId: MASTER } }],
    });

    await expect(attempt).rejects.toBeInstanceOf(BadRequestError);
    await expect(attempt).rejects.toThrow('같은 이름의 새 재고');
    expect(store.steps).toEqual([]);
    expect(store.executed).toEqual([]);
  });
});
