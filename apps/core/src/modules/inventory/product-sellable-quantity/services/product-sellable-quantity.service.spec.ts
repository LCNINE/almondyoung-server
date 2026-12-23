import { DbService } from '@app/db';
import { MergedSchema } from '../../../../platform/database/merged-schema';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import type { PublisherFor } from '@app/events';
import { OnHandChange, ProductSellableQuantityService } from './product-sellable-quantity.service';
import { wmsTables } from '../../schema/inventory.schema';
import { ProductSellableQuantityResult } from './product-sellable-quantity.calculator';

describe('ProductSellableQuantityService.recalculateAndPublishForVariant', () => {
  type RecalculateTx = NonNullable<Parameters<ProductSellableQuantityService['recalculateAndPublishForVariant']>[1]>;
  type PreviousProjection = {
    masterId: string | null;
    versionId: string | null;
    matchingId: string | null;
    sellableQuantity: number;
    stockBoundQuantity: number;
    isSellable: boolean;
    reason: string;
    restockCalculatedAt?: Date | null;
    inboundDate?: string | null;
    inboundApproximate?: boolean;
  };
  // 회수 후 서비스가 받는 것은 스트림 publisher 다 (ADR-0029 §5-1, Task 6-C-2). 목의 타입을
  // 그대로 좁혀 두면 `aggregateType`·`topic` 처럼 이제 **파생되는** 필드를 단언하려 할 때
  // 컴파일이 막는다 — 그게 이 스펙이 옛 계약을 붙들지 않게 하는 장치다.
  type InventoryPublisher = PublisherFor<typeof INVENTORY_STREAM>;
  type OutboxMock = {
    enqueue: jest.Mock<ReturnType<InventoryPublisher['enqueue']>, Parameters<InventoryPublisher['enqueue']>>;
  };

  const projection: ProductSellableQuantityResult = {
    variantId: '11111111-1111-1111-1111-111111111111',
    masterId: '22222222-2222-2222-2222-222222222222',
    versionId: '33333333-3333-3333-3333-333333333333',
    matchingId: '44444444-4444-4444-4444-444444444444',
    sellableQuantity: 7,
    stockBoundQuantity: 7,
    isSellable: true,
    comingSoonDate: null,
    discontinuing: false,
    unlimitedStock: false,
    reason: 'SELLABLE',
    preStockSellable: false,
    alwaysSellableZeroStock: false,
    availabilityOverride: null,
    components: [],
    calculatedAt: new Date('2026-05-26T00:00:00.000Z'),
  };

  function makeTx(previous: PreviousProjection | null = null): {
    tx: RecalculateTx;
    inserted: Array<Record<string, unknown>>;
  } {
    const inserted: Array<Record<string, unknown>> = [];
    const tx = {
      execute: jest.fn().mockResolvedValue(undefined),
      query: {
        productSellableQuantityProjections: {
          findFirst: jest.fn().mockResolvedValue(previous ? { restockCalculatedAt: new Date(), ...previous } : null),
        },
      },
      insert: jest.fn(() => ({
        values: (values: Record<string, unknown>) => {
          inserted.push(values);
          return {
            onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
    } as unknown as RecalculateTx;

    return {
      inserted,
      tx,
    };
  }

  function makeSelectBuilder(rows: unknown[]) {
    const builder = {
      from: jest.fn(() => builder),
      innerJoin: jest.fn(() => builder),
      where: jest.fn(() => builder),
      orderBy: jest.fn(() => Promise.resolve(rows)),
      groupBy: jest.fn(() => Promise.resolve(rows)),
      then: (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(rows).then(resolve, reject),
    };

    return builder;
  }

  function makePolicyCalculationTx(): {
    tx: RecalculateTx;
    inserted: Array<Record<string, unknown>>;
  } {
    const inserted: Array<Record<string, unknown>> = [];
    const selectResults: unknown[][] = [
      [{ id: projection.variantId, status: 'active' }],
      [
        {
          variantId: projection.variantId,
          masterId: projection.masterId,
          versionId: projection.versionId,
          salesStartDate: null,
          salesEndDate: null,
        },
      ],
      [],
      [{ variantId: projection.variantId, availabilityOverride: 'manual_out_of_stock' }],
    ];
    const tx = {
      execute: jest.fn().mockResolvedValue(undefined),
      select: jest.fn(() => makeSelectBuilder(selectResults.shift() ?? [])),
      query: {
        productSellableQuantityProjections: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
      },
      insert: jest.fn(() => ({
        values: (values: Record<string, unknown>) => {
          inserted.push(values);
          return {
            onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
          };
        },
      })),
    } as unknown as RecalculateTx;

    return {
      inserted,
      tx,
    };
  }

  function makeOutbox(): OutboxMock {
    return {
      enqueue: jest
        .fn<ReturnType<InventoryPublisher['enqueue']>, Parameters<InventoryPublisher['enqueue']>>()
        .mockResolvedValue(undefined),
    };
  }

  function makeDbService(): DbService<MergedSchema> {
    const dbService = {
      run: jest.fn(async <T>(fn: (tx: unknown) => Promise<T>, tx?: unknown) =>
        tx ? fn(tx) : Promise.reject(new Error('transaction opened unexpectedly in test')),
      ),
      db: { transaction: jest.fn() },
    } as unknown as DbService<MergedSchema>;
    return dbService;
  }

  function makeService(outbox: OutboxMock) {
    const db = makeDbService();
    const service = new ProductSellableQuantityService(db, outbox as unknown as InventoryPublisher);
    const getByVariantId = jest.spyOn(service, 'getByVariantId').mockResolvedValue(projection);
    return { service, getByVariantId };
  }

  it('이전 projection이 없으면 상태를 저장하고 ProductSellableQuantityChanged를 enqueue한다', async () => {
    const outbox = makeOutbox();
    const { service } = makeService(outbox);
    const { tx, inserted } = makeTx();

    const result = await service.recalculateAndPublishForVariant(projection.variantId, tx);

    expect(result.published).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    const [params, enqueueTx] = outbox.enqueue.mock.calls[0];
    expect(enqueueTx).toBe(tx);
    expect(params.eventType).toBe('ProductSellableQuantityChanged');
    expect(params.aggregateId).toBe(projection.variantId);
    expect(params.partitionKey).toBe(projection.variantId);
    expect(params.payload).toMatchObject({
      variantId: projection.variantId,
      sellableQuantity: 7,
      isSellable: true,
      calculatedAt: projection.calculatedAt.toISOString(),
    });
  });

  it('sales variant policy override가 있으면 매칭이 없어도 수동 품절 projection을 publish한다', async () => {
    const outbox = makeOutbox();
    const db = makeDbService();
    const service = new ProductSellableQuantityService(db, outbox as unknown as InventoryPublisher);
    const { tx, inserted } = makePolicyCalculationTx();

    const result = await service.recalculateAndPublishForVariant(projection.variantId, tx);

    expect(result.published).toBe(true);
    expect(result.projection).toMatchObject({
      variantId: projection.variantId,
      sellableQuantity: 0,
      stockBoundQuantity: 0,
      isSellable: false,
      reason: 'MANUAL_OUT_OF_STOCK',
      availabilityOverride: 'manual_out_of_stock',
    });
    expect(inserted[0]).toMatchObject({
      variantId: projection.variantId,
      sellableQuantity: 0,
      stockBoundQuantity: 0,
      isSellable: false,
      reason: 'MANUAL_OUT_OF_STOCK',
    });
    const [params] = outbox.enqueue.mock.calls[0];
    expect(params.payload).toMatchObject({
      variantId: projection.variantId,
      sellableQuantity: 0,
      stockBoundQuantity: 0,
      isSellable: false,
      reason: 'MANUAL_OUT_OF_STOCK',
      availabilityOverride: 'manual_out_of_stock',
    });
  });

  it('masterId가 없으면(죽은 버전 매칭) projection만 저장하고 publish하지 않는다', async () => {
    const outbox = makeOutbox();
    const db = makeDbService();
    const service = new ProductSellableQuantityService(db, outbox as unknown as InventoryPublisher);
    jest.spyOn(service, 'getByVariantId').mockResolvedValue({
      ...projection,
      masterId: null,
      versionId: null,
      sellableQuantity: 0,
      stockBoundQuantity: 0,
      isSellable: false,
      reason: 'NOT_ACTIVE_VERSION',
    });
    const { tx, inserted } = makeTx();

    const result = await service.recalculateAndPublishForVariant(projection.variantId, tx);

    // 소비자가 Medusa 상품을 특정할 수 없어 발행하면 반드시 실패한다.
    expect(result.published).toBe(false);
    expect(inserted).toHaveLength(1);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('계산 결과가 이전 projection과 같으면 outbox enqueue 없이 no-op 처리한다', async () => {
    const outbox = makeOutbox();
    const { service } = makeService(outbox);
    const { tx, inserted } = makeTx({
      masterId: projection.masterId,
      versionId: projection.versionId,
      matchingId: projection.matchingId,
      sellableQuantity: projection.sellableQuantity,
      stockBoundQuantity: projection.stockBoundQuantity,
      isSellable: projection.isSellable,
      reason: projection.reason,
    });

    const result = await service.recalculateAndPublishForVariant(projection.variantId, tx);

    expect(result.published).toBe(false);
    expect(inserted).toHaveLength(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    { inboundDate: '2026-10-18', inboundApproximate: false },
    { inboundDate: '2026-10-17', inboundApproximate: true },
    { inboundDate: null, inboundApproximate: false },
  ])('재고 수량이 같아도 재입고 일정 변경을 발행한다: %p', async (restock) => {
    const outbox = makeOutbox();
    const { service, getByVariantId } = makeService(outbox);
    getByVariantId.mockResolvedValue({ ...projection, stockBoundQuantity: 0, ...restock });
    const { tx, inserted } = makeTx({
      ...projection,
      stockBoundQuantity: 0,
      inboundDate: '2026-10-17',
      inboundApproximate: false,
    });

    const result = await service.recalculateAndPublishForVariant(projection.variantId, tx);

    expect(result.published).toBe(true);
    expect(inserted[0]).toMatchObject(restock);
    expect(outbox.enqueue.mock.calls[0][0].payload).toMatchObject(restock);
  });

  it('기존 스크립트의 stale 표시 제거를 위해 이전 projection을 최초 1회 재발행한다', async () => {
    const outbox = makeOutbox();
    const { service } = makeService(outbox);
    const { tx } = makeTx({ ...projection, restockCalculatedAt: null });

    expect((await service.recalculateAndPublishForVariant(projection.variantId, tx)).published).toBe(true);
    expect(outbox.enqueue.mock.calls[0][0].payload).toMatchObject({ inboundDate: null, inboundApproximate: false });
  });

  describe('판매 표시를 지우는 때', () => {
    const comingSoon: ProductSellableQuantityResult = {
      ...projection,
      sellableQuantity: 0,
      stockBoundQuantity: 5,
      isSellable: false,
      reason: 'COMING_SOON',
      availabilityOverride: 'coming_soon',
      comingSoonDate: '2027-01-10',
    };
    const emptyBefore: PreviousProjection = {
      masterId: null,
      versionId: null,
      matchingId: projection.matchingId,
      sellableQuantity: 0,
      stockBoundQuantity: 0,
      isSellable: false,
      reason: 'NOT_ACTIVE_VERSION',
    };

    function makePolicyTx(previous: PreviousProjection | null) {
      const { tx, inserted } = makeTx(previous);
      const cleared: Array<Record<string, unknown>> = [];
      const update = jest.fn(() => ({
        set: (values: Record<string, unknown>) => {
          cleared.push(values);

          return { where: jest.fn().mockResolvedValue(undefined) };
        },
      }));

      return { tx: Object.assign(tx, { update }), inserted, cleared };
    }

    const SKU = 'sku-1';
    const OTHER = 'sku-2';
    const HOME = 'wh-sellable';
    const HOME_2 = 'wh-sellable-2';
    const ABROAD = 'wh-abroad';
    const added = (delta: number, warehouseId = HOME, skuId = SKU) => ({ skuId, warehouseId, delta });

    function prepareReceipt(input: {
      onHand: Record<string, number>;
      links?: { skuId: string; quantity: number }[];
      previous?: PreviousProjection | null;
      current?: ProductSellableQuantityResult;
    }) {
      const { service, getByVariantId } = makeService(makeOutbox());
      const { current = comingSoon, links = [{ skuId: SKU, quantity: 1 }] } = input;
      getByVariantId.mockResolvedValueOnce(current).mockResolvedValue(projection);
      const { tx, inserted, cleared } = makePolicyTx(input.previous ?? null);
      const rowsOf = (table: unknown) => {
        if (table === wmsTables.productVariantSkuLinks) {
          return links;
        }

        return table === wmsTables.warehouses
          ? [{ id: HOME }, { id: HOME_2 }]
          : Object.entries(input.onHand).map(([skuId, onHand]) => ({ skuId, onHand }));
      };
      const select = jest.fn(() => ({ from: (table: unknown) => makeSelectBuilder(rowsOf(table)) }));
      const recalculate = (onHandChanges?: OnHandChange[]) =>
        service.recalculateAndPublishForVariant(
          projection.variantId,
          Object.assign(tx, { select }),
          onHandChanges && { onHandChanges },
        );

      return { service, recalculate, inserted, cleared, select };
    }

    const CLEARED = [
      expect.objectContaining({
        restockDate: null,
        restockApproximate: false,
        availabilityOverride: null,
        comingSoonDate: null,
      }),
    ];

    it.each([
      ['판매 시작으로 보이게 된 재고', emptyBefore],
      ['판매 시작일이 되어 보이게 된 재고', { ...comingSoon, reason: 'SALES_NOT_STARTED', stockBoundQuantity: 0 }],
      ['재고 연결을 바꿔 보이게 된 재고', { ...comingSoon, reason: 'MATCHING_MISSING', stockBoundQuantity: 0 }],
      ['예약이 풀려 보이게 된 재고', { ...comingSoon, stockBoundQuantity: 0 }],
    ])('들어온 수량을 듣지 않은 재계산은 지우지 않는다: %s', async (_name, previous) => {
      const { recalculate, inserted, cleared, select } = prepareReceipt({ onHand: { [SKU]: 5 }, previous });

      const result = await recalculate();

      expect(cleared).toEqual([]);
      expect(select).not.toHaveBeenCalled();
      expect(result.projection).toMatchObject({ reason: 'COMING_SOON', isSellable: false });
      expect(inserted[0]).toMatchObject({ reason: 'COMING_SOON', stockBoundQuantity: 5, comingSoonDate: '2027-01-10' });
    });

    it.each([
      ['이전 계산이 없어도', null],
      ['예약이 풀려 이전 계산에 이미 재고가 있다고 적혀 있어도', { ...comingSoon, stockBoundQuantity: 4 }],
      ['배포 전에 적힌 계산이 0 이어도', { ...comingSoon, stockBoundQuantity: 0 }],
    ])('없던 재고가 들어오면 %s 출시 예정과 재입고일을 지운다', async (_name, previous) => {
      const { recalculate, cleared } = prepareReceipt({ onHand: { [SKU]: 5 }, previous });

      const result = await recalculate([added(5)]);

      expect(cleared).toEqual(CLEARED);
      expect(result.projection).toMatchObject({ reason: 'SELLABLE' });
    });

    it('들어온 재고가 모두 예약돼 팔 수량이 0 이어도 지운다', async () => {
      const { recalculate, cleared } = prepareReceipt({
        onHand: { [SKU]: 3 },
        current: { ...comingSoon, stockBoundQuantity: 0 },
      });

      await recalculate([added(3)]);

      expect(cleared).toEqual(CLEARED);
    });

    it('출시 예정이 아니면 재입고일만 지우고, 지운 뒤의 값으로 다시 계산한다', async () => {
      const { recalculate, cleared, inserted } = prepareReceipt({
        onHand: { [SKU]: 3 },
        current: { ...projection, stockBoundQuantity: 0, inboundDate: '2027-01-10' },
      });

      await recalculate([added(3)]);

      expect(cleared).toHaveLength(1);
      expect(cleared[0]).not.toHaveProperty('availabilityOverride');
      expect(cleared[0]).toMatchObject({ restockDate: null });
      expect(inserted[0]).toMatchObject({ inboundDate: null });
    });

    it.each([
      ['재고가 이미 있었으면', { [SKU]: 8 }, [added(3)]],
      ['재고가 나간 것이면', { [SKU]: 8 }, [added(-3)]],
      ['팔지 않는 창고에 들어온 것이면', { [SKU]: 2 }, [added(3, ABROAD)]],
      ['파는 창고끼리 옮긴 것이면', { [SKU]: 3 }, [added(-3), added(3, HOME_2)]],
      ['들어오자마자 모두 나갔으면', { [SKU]: 0 }, [added(3)]],
      ['다른 재고가 들어온 것이면', { [SKU]: 3 }, [added(3, HOME, OTHER)]],
    ])('%s 지우지 않는다', async (_name, onHand, changes) => {
      const { recalculate, cleared } = prepareReceipt({ onHand });

      await recalculate(changes);

      expect(cleared).toEqual([]);
    });

    it('판매 중인 버전에 없는 옵션은 첫 재고가 들어와도 지우지 않는다', async () => {
      const { recalculate, cleared, select } = prepareReceipt({
        onHand: { [SKU]: 3 },
        current: { ...comingSoon, masterId: null, versionId: null, reason: 'NOT_ACTIVE_VERSION' },
      });

      await recalculate([added(3)]);

      expect(cleared).toEqual([]);
      expect(select).not.toHaveBeenCalled();
    });

    it.each([
      ['다른 파는 창고에서 떠난 재고가 도착하면 지우지 않는다', HOME_2, []],
      ['떠난 이동을 되돌려 제자리로 오면 지우지 않는다', HOME, []],
      ['팔지 않는 창고에서 떠난 재고가 도착하면 지운다', ABROAD, CLEARED],
    ])('이동 중이던 재고: %s', async (_name, transferredFrom, expected) => {
      const { recalculate, cleared } = prepareReceipt({ onHand: { [SKU]: 3 } });

      await recalculate([{ ...added(3), transferredFrom }]);

      expect(cleared).toEqual(expected);
    });

    it('팔지 않는 창고에서 파는 창고로 옮겨 오면 들어온 것이다', async () => {
      const { recalculate, cleared } = prepareReceipt({ onHand: { [SKU]: 3 } });

      await recalculate([added(-3, ABROAD), added(3)]);

      expect(cleared).toEqual(CLEARED);
    });

    it.each([
      ['구성이 모자라면 지우지 않고', { [SKU]: 3, [OTHER]: 1 }, 0],
      ['마지막 구성이 차면 지운다', { [SKU]: 3, [OTHER]: 2 }, 1],
    ])('묶음은 %s', async (_name, onHand, count) => {
      const { recalculate, cleared } = prepareReceipt({
        onHand,
        links: [
          { skuId: SKU, quantity: 1 },
          { skuId: OTHER, quantity: 2 },
        ],
      });

      await recalculate([added(1, HOME, OTHER)]);

      expect(cleared).toHaveLength(count);
    });

    it('재고를 세지 않는 옵션은 지우지 않는다', async () => {
      const { recalculate, cleared } = prepareReceipt({ onHand: {}, links: [] });

      await recalculate([added(3)]);

      expect(cleared).toEqual([]);
    });

    it('여러 옵션 재계산도 들은 값을 그대로 넘긴다', async () => {
      const { service, getByVariantId } = makeService(makeOutbox());
      const one = jest.spyOn(service, 'recalculateAndPublishForVariant').mockResolvedValue({
        projection: null,
        published: false,
      });
      getByVariantId.mockResolvedValue(comingSoon);
      const { tx } = makePolicyTx(comingSoon);
      const options = { onHandChanges: [added(3)] };

      await service.recalculateAndPublishForVariants([projection.variantId], tx, options);
      await service.recalculateAndPublishForVariants([projection.variantId], tx);

      expect(one.mock.calls.map((call) => call[2])).toEqual([options, {}]);
    });
  });

  it('여러 variant 재계산은 advisory lock 순서를 안정화하기 위해 정렬하고 중복 제거한다', async () => {
    const outbox = makeOutbox();
    const { service, getByVariantId } = makeService(outbox);
    const { tx } = makeTx();

    await service.recalculateAndPublishForVariants(
      [
        'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      ],
      tx,
    );

    expect(getByVariantId.mock.calls.map((call) => call[0])).toEqual([
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    ]);
  });
});

describe('재입고 날짜 만료 작업 범위', () => {
  function createRefreshService(rows: Array<{ variantId: string }>) {
    const builder = {
      from: jest.fn(() => builder),
      innerJoin: jest.fn(() => builder),
      where: jest.fn(() => builder),
      orderBy: jest.fn(() => builder),
      limit: jest.fn().mockResolvedValue(rows),
    };
    const dbService = { db: { select: jest.fn(() => builder) } };
    const service = new ProductSellableQuantityService(dbService as never, {} as never);
    const recalculate = jest
      .spyOn(service, 'recalculateAndPublishForVariant')
      .mockResolvedValue({ projection: null, published: false });

    return { service, builder, recalculate };
  }

  it('날짜 만료/최초 반영 후보가 없으면 재계산하지 않는다', async () => {
    const { service, recalculate } = createRefreshService([]);

    await service.refreshRestockProjections();

    expect(recalculate).not.toHaveBeenCalled();
  });

  it('한 번에 제한된 후보만 처리하고 전체 상품/발주 목록을 순회하지 않는다', async () => {
    const { service, builder, recalculate } = createRefreshService([
      { variantId: 'expired' },
      { variantId: 'uninitialized' },
    ]);

    await service.refreshRestockProjections();

    expect(builder.limit).toHaveBeenCalledTimes(1);
    expect(builder.limit).toHaveBeenCalledWith(100);
    expect(recalculate.mock.calls.map(([id]) => id)).toEqual(['expired', 'uninitialized']);
  });

  it('한 후보 처리 실패가 다음 후보 처리를 막지 않는다', async () => {
    const { service, recalculate } = createRefreshService([{ variantId: 'failed' }, { variantId: 'next' }]);
    recalculate.mockRejectedValueOnce(new Error('temporary failure'));

    await service.refreshRestockProjections();

    expect(recalculate).toHaveBeenCalledWith('next');
  });
});
