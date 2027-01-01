import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { PublishProductVersionDto } from '../../catalog/core/products/dto/versions/publish-product-version.dto';
import { productMasterVariants } from '../../catalog/schema/catalog.schema';
import { ProductModel3dProjection } from '../../catalog/core/products/services/product-model3d-projection';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { HeldStockChangeDto, HeldStockLinkDto } from '../dto/held-stock-change.dto';
import { UpsertMatchingDto } from '../dto/upsert-matching.dto';
import { VariantMatchingBatchItemDto } from '../dto/variant-matching-batch.dto';
import { HeldStockChangedError } from '../product-matching.errors';
import { ProductSkuMappingService } from './product-sku-mapping.service';

const MASTER = '88888888-8888-4888-8888-888888888888';
const VARIANT_A = '11111111-1111-4111-8111-111111111111';
const VARIANT_B = '22222222-2222-4222-8222-222222222222';
const SKU_OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SKU_NEW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type Write = { kind: 'insert' | 'update' | 'delete'; table: unknown; values?: unknown };

function storedItem(variantId: string, overrides: Partial<VariantMatchingBatchItemDto['stockPolicy']> = {}) {
  const stockPolicy = {
    preStockSellable: false,
    alwaysSellableZeroStock: false,
    availabilityOverride: null,
    comingSoonDate: null,
    restockDate: null,
    restockApproximate: false,
    discontinuing: false,
    ...overrides,
  };

  return {
    variantId,
    exists: true,
    matching: {
      id: `matching-${variantId}`,
      variantId,
      masterId: MASTER,
      skuGroupId: null,
      status: 'matched',
      priority: 'normal',
      strategy: 'variant',
      isResolved: true,
      preStockSellable: stockPolicy.preStockSellable,
      alwaysSellableZeroStock: stockPolicy.alwaysSellableZeroStock,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      stockPolicy,
      links: [{ skuId: SKU_OLD, quantity: 1 }],
    },
    stockPolicy,
    projection: null,
  };
}

function setup(versionVariantIds: string[], stored: ReturnType<typeof storedItem>[]) {
  const order: string[] = [];
  const writes: Write[] = [];
  const matchingRow = (variantId: string) => ({
    id: `matching-${variantId}`,
    variantId,
    masterId: MASTER,
    preStockSellable: false,
    alwaysSellableZeroStock: false,
  });
  let lastVariantId = '';
  const tx = {
    execute: jest.fn(async () => {
      order.push('lockVariant');

      return [];
    }),
    select: jest.fn(() => ({
      from: (table: unknown) => ({
        where: async () =>
          table === productMasterVariants
            ? versionVariantIds.map((variantId) => ({ variantId, masterId: MASTER }))
            : [],
      }),
    })),
    query: {
      productMatchings: {
        findFirst: jest.fn(async () => matchingRow(lastVariantId)),
      },
      salesVariantPolicies: { findFirst: jest.fn(async () => null) },
      productVariantSkuLinks: {
        findMany: jest.fn(async () => [
          { productMatchingId: `matching-${lastVariantId}`, skuId: SKU_OLD, quantity: 1 },
        ]),
      },
    },
    insert: jest.fn((table: unknown) => ({
      values: (values: unknown) => {
        writes.push({ kind: 'insert', table, values });

        return { onConflictDoUpdate: async () => undefined, returning: async () => [] };
      },
    })),
    update: jest.fn((table: unknown) => ({
      set: (values: unknown) => {
        writes.push({ kind: 'update', table, values });

        return {
          where: () =>
            Object.assign(Promise.resolve([]), { returning: async () => [{ id: `matching-${lastVariantId}` }] }),
        };
      },
    })),
    delete: jest.fn((table: unknown) => ({
      where: async () => {
        writes.push({ kind: 'delete', table });
      },
    })),
  };
  const projection: Pick<ProductModel3dProjection, 'lockSkus' | 'lockVariantTargets' | 'capture' | 'refresh'> = {
    lockSkus: async () => {
      order.push('lockSkus');
    },
    lockVariantTargets: async () => {
      order.push('lockMaster');

      return [];
    },
    capture: async () => new Map(),
    refresh: jest.fn(async () => undefined),
  };
  const productSellableQuantity = {
    recalculateAndPublishForVariant: jest.fn(),
    recalculateAndPublishForVariants: jest.fn(),
    getByVariantIds: jest.fn(async () => []),
  };
  const fulfillmentBacklog = { wakeBacklogsWaitingForVariant: jest.fn(async () => 0) };
  const linkResolver = {
    resolve: jest.fn(async (links: { skuId: string; quantity: number }[]) => links),
    reserveNewSkuNames: jest.fn(),
  };
  const dbService = {
    run: jest.fn((fn: (trx: unknown) => unknown, outer?: unknown) => fn(outer ?? tx)),
  };
  const service: ProductSkuMappingService = Reflect.construct(ProductSkuMappingService, [
    dbService,
    productSellableQuantity,
    fulfillmentBacklog,
    linkResolver,
    projection,
  ]);

  jest.spyOn(service, 'getVariantMatchingBatch').mockResolvedValue({ data: stored });

  const apply = (changes: HeldStockChangeDto[]) => {
    lastVariantId = changes[0]?.variantId ?? '';

    return service.applyHeldStock(MASTER, changes, Object.assign(Object.create(null), tx));
  };
  const findUnapplied = (changes: HeldStockChangeDto[]) =>
    service.findUnappliedHeldStock(changes, Object.assign(Object.create(null), tx));

  return { apply, findUnapplied, order, writes, productSellableQuantity, fulfillmentBacklog, projection };
}

describe('ProductSkuMappingService.applyHeldStock', () => {
  it('예전에 무시로 표시한 매칭의 연결은 발행이 물려주지 않는 것처럼 없는 것으로 본다', async () => {
    const item = storedItem(VARIANT_A);
    const { apply, writes } = setup([VARIANT_A], [{ ...item, matching: { ...item.matching, status: 'ignored' } }]);
    const change = (links: HeldStockLinkDto[]) => [
      { variantId: VARIANT_A, links: [{ skuId: SKU_NEW, quantity: 1 }], expected: { links } },
    ];

    await expect(apply(change([{ skuId: SKU_OLD, quantity: 1 }]))).rejects.toBeInstanceOf(HeldStockChangedError);
    expect(writes).toEqual([]);

    await apply(change([]));
    expect(writes).toContainEqual(expect.objectContaining({ kind: 'insert', table: wmsTables.productVariantSkuLinks }));
  });

  it('그사이 바뀐 옵션이 있으면 아무것도 쓰지 않고 옵션을 모두 담아 한 번 거절한다', async () => {
    const { apply, writes } = setup(
      [VARIANT_A, VARIANT_B],
      [storedItem(VARIANT_A, { availabilityOverride: 'coming_soon' }), storedItem(VARIANT_B, { discontinuing: true })],
    );

    const result = apply([
      {
        variantId: VARIANT_A,
        policy: { availabilityOverride: 'manual_out_of_stock' },
        expected: { policy: { availabilityOverride: null } },
      },
      { variantId: VARIANT_B, policy: { discontinuing: true }, expected: { policy: { discontinuing: false } } },
    ]);

    await expect(result).rejects.toBeInstanceOf(HeldStockChangedError);
    await expect(result).rejects.toMatchObject({ variantIds: [VARIANT_A, VARIANT_B] });
    expect(writes).toEqual([]);
  });

  it('잠금은 발행이 이미 잡았으므로 더 잡지 않고 판매 방식만 바꾼다. 재계산과 최종 이벤트도 발행이 한다', async () => {
    const { apply, order, writes, productSellableQuantity, fulfillmentBacklog, projection } = setup(
      [VARIANT_A],
      [storedItem(VARIANT_A)],
    );

    await apply([
      {
        variantId: VARIANT_A.toUpperCase(),
        policy: { availabilityOverride: 'manual_out_of_stock', comingSoonDate: null },
        expected: { policy: { availabilityOverride: null, comingSoonDate: null } },
      },
    ]);

    expect(order).toEqual([]);
    expect(writes).toEqual([
      {
        kind: 'insert',
        table: wmsTables.salesVariantPolicies,
        values: expect.objectContaining({
          variantId: VARIANT_A,
          availabilityOverride: 'manual_out_of_stock',
          preStockSellable: false,
        }),
      },
    ]);
    expect(productSellableQuantity.recalculateAndPublishForVariant).not.toHaveBeenCalled();
    expect(productSellableQuantity.recalculateAndPublishForVariants).not.toHaveBeenCalled();
    expect(projection.refresh).not.toHaveBeenCalled();
    expect(fulfillmentBacklog.wakeBacklogsWaitingForVariant).not.toHaveBeenCalled();
  });

  it.each([
    ['재고 연결', { links: [{ skuId: SKU_NEW, quantity: 1 }] }],
    ['재입고 예정일', { policy: { discontinuing: false, restockDate: '2027-03-01' } }],
  ])('바꾸지 않고 본 값으로만 보낸 %s 도 그사이 달라졌으면 거절한다', async (_name, seen) => {
    const { apply, writes } = setup([VARIANT_A], [storedItem(VARIANT_A, {})]);

    await expect(
      apply([
        {
          variantId: VARIANT_A,
          policy: { discontinuing: false },
          expected: { policy: { discontinuing: false }, ...seen },
        },
      ]),
    ).rejects.toBeInstanceOf(HeldStockChangedError);
    expect(writes).toEqual([]);
  });

  it('재고 연결을 바꾸면 지금 판매 정책을 지키고 대기 중인 주문을 깨운다', async () => {
    const { apply, order, writes, fulfillmentBacklog } = setup(
      [VARIANT_A],
      [storedItem(VARIANT_A, { preStockSellable: false })],
    );

    await apply([
      {
        variantId: VARIANT_A,
        links: [{ skuId: SKU_NEW, quantity: 2 }],
        expected: { links: [{ skuId: SKU_OLD, quantity: 1 }] },
      },
    ]);

    expect(order).toEqual([]);
    expect(writes).toEqual([
      {
        kind: 'update',
        table: wmsTables.productMatchings,
        values: expect.objectContaining({ masterId: MASTER, status: 'matched', preStockSellable: false }),
      },
      { kind: 'delete', table: wmsTables.productVariantSkuLinks },
      {
        kind: 'insert',
        table: wmsTables.productVariantSkuLinks,
        values: [{ productMatchingId: `matching-${VARIANT_A}`, skuId: SKU_NEW, quantity: 2 }],
      },
      {
        kind: 'insert',
        table: wmsTables.salesVariantPolicies,
        values: expect.objectContaining({ variantId: VARIANT_A, preStockSellable: false }),
      },
    ]);
    expect(fulfillmentBacklog.wakeBacklogsWaitingForVariant).toHaveBeenCalledWith(VARIANT_A, expect.anything());
  });
});

describe('ProductSkuMappingService.findUnappliedHeldStock', () => {
  const soldOut = {
    variantId: VARIANT_A,
    policy: { availabilityOverride: 'manual_out_of_stock' as const },
    expected: { policy: { availabilityOverride: null } },
  };
  const relink = {
    variantId: VARIANT_B,
    links: [{ skuId: SKU_NEW, quantity: 2 }],
    expected: { links: [{ skuId: SKU_OLD, quantity: 1 }] },
  };

  it('보낸 값이 모두 저장돼 있으면 빠진 옵션이 없다', async () => {
    const applied = storedItem(VARIANT_B);
    applied.matching.links = [{ skuId: SKU_NEW, quantity: 2 }];
    const { findUnapplied, writes, order } = setup(
      [VARIANT_A, VARIANT_B],
      [storedItem(VARIANT_A, { availabilityOverride: 'manual_out_of_stock' }), applied],
    );

    await expect(findUnapplied([soldOut, relink])).resolves.toEqual([]);
    expect(writes).toEqual([]);
    expect(order).toEqual([]);
  });

  it('저장된 값이 보낸 값과 다른 옵션만 돌려준다. 화면이 본 예전 값은 따지지 않는다', async () => {
    const { findUnapplied } = setup(
      [VARIANT_A, VARIANT_B],
      [storedItem(VARIANT_A, { availabilityOverride: 'manual_out_of_stock' }), storedItem(VARIANT_B)],
    );

    await expect(findUnapplied([soldOut, relink])).resolves.toEqual([VARIANT_B]);
  });

  it('보내지 않은 칸은 달라도 빠진 것으로 보지 않는다', async () => {
    const { findUnapplied } = setup(
      [VARIANT_A],
      [storedItem(VARIANT_A, { availabilityOverride: 'manual_out_of_stock', discontinuing: true })],
    );

    await expect(findUnapplied([soldOut])).resolves.toEqual([]);
  });
});

describe('실제 검증 파이프를 거친 요청', () => {
  const pass = (body: unknown, metatype: typeof PublishProductVersionDto | typeof UpsertMatchingDto) =>
    createGlobalValidationPipe().transform(body, { type: 'body', metatype });
  const withDate = (comingSoonDate: string, side: 'policy' | 'expected') => {
    const soon = { availabilityOverride: 'coming_soon', comingSoonDate };
    const kept = { availabilityOverride: 'coming_soon', comingSoonDate: '2027-01-10' };

    return {
      heldStock: [
        {
          variantId: VARIANT_A,
          policy: side === 'policy' ? soon : kept,
          expected: { policy: side === 'expected' ? soon : kept },
        },
      ],
    };
  };

  it.each(['2027-01-10T00:00:00.000Z', '2027-01', '20270110', '2027-02-30'])(
    '출시일이 하루를 가리키는 날짜가 아니면(%s) 거절한다',
    async (date) => {
      await expect(pass(withDate(date, 'policy'), PublishProductVersionDto)).rejects.toMatchObject({ status: 400 });
      await expect(pass(withDate(date, 'expected'), PublishProductVersionDto)).rejects.toMatchObject({ status: 400 });
    },
  );

  it.each([
    ['policy', []],
    ['policy', [{ discontinuing: true }]],
    ['policy', 'discontinuing'],
    ['expected', []],
    ['expected', [{ discontinuing: false }]],
    ['expected', 'discontinuing'],
  ])('판매 정책이 객체가 아니면 거절한다: %s %j', async (side, value) => {
    const links = [{ skuId: SKU_NEW, quantity: 1 }];
    const change = {
      variantId: VARIANT_A,
      links,
      ...(side === 'policy' && { policy: value }),
      expected: { links, ...(side === 'expected' && { policy: value }) },
    };

    await expect(pass({ heldStock: [change] }, PublishProductVersionDto)).rejects.toMatchObject({ status: 400 });
  });

  it('출시일이 YYYY-MM-DD 면 받고, 다른 저장 경로는 지금 받는 값을 그대로 받는다', async () => {
    await expect(pass(withDate('2027-02-28', 'policy'), PublishProductVersionDto)).resolves.toBeDefined();
    await expect(
      pass({ links: [], policy: { comingSoonDate: '2027-01-10T00:00:00.000Z' } }, UpsertMatchingDto),
    ).resolves.toBeDefined();
  });

  it('재고 연결과 단종 예정만 보내면, 빠진 판매 값이 undefined 로 와도 저장된 값을 지킨다', async () => {
    const body = {
      heldStock: [
        {
          variantId: VARIANT_A,
          links: [{ skuId: SKU_NEW, quantity: 1 }],
          policy: { discontinuing: true },
          expected: { links: [{ skuId: SKU_OLD, quantity: 1 }], policy: { discontinuing: false } },
        },
      ],
    };
    const dto: PublishProductVersionDto = await createGlobalValidationPipe().transform(body, {
      type: 'body',
      metatype: PublishProductVersionDto,
    });
    const { apply, writes } = setup([VARIANT_A], [storedItem(VARIANT_A, { preStockSellable: false })]);

    await apply(dto.heldStock ?? []);

    expect(writes.find((write) => write.table === wmsTables.productMatchings)?.values).toMatchObject({
      preStockSellable: false,
      alwaysSellableZeroStock: false,
    });
    expect(writes.find((write) => write.table === wmsTables.salesVariantPolicies)?.values).toMatchObject({
      preStockSellable: false,
      alwaysSellableZeroStock: false,
      discontinuing: true,
    });
  });
});
