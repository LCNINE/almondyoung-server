import { BadRequestException } from '@nestjs/common';

import { wmsTables } from '../../inventory/schema/inventory.schema';
import { LineCompositionReader } from '../../product-matching/line-composition/line-composition.reader';
import { FulfillmentsService } from './fulfillments.service';
import type { CreateFulfillmentOrderDto } from '../dto/create-fulfillment-order.dto';

describe('FulfillmentsService', () => {
  const salesOrderId = '11111111-1111-1111-1111-111111111111';
  const salesOrderLineId = '22222222-2222-2222-2222-222222222222';
  const warehouseId = '33333333-3333-3333-3333-333333333333';
  const variantId = '44444444-4444-4444-4444-444444444444';
  const skuId = '55555555-5555-5555-5555-555555555555';
  const voidVariantId = '66666666-6666-6666-6666-666666666666';
  const voidSalesOrderLineId = '77777777-7777-7777-7777-777777777777';

  type FakeState = {
    salesOrders: Array<Record<string, any>>;
    warehouses: Array<Record<string, any>>;
    salesOrderLines: Array<Record<string, any>>;
    salesOrderLineCompositions: Array<Record<string, any>>;
    skus: Array<Record<string, any>>;
    fulfillmentOrders: Array<Record<string, any>>;
    fulfillmentOrderItems: Array<Record<string, any>>;
    shipments: Array<Record<string, any>>;
    shipmentLines: Array<Record<string, any>>;
    reservations: Array<Record<string, any>>;
    salesOrderCancellationLines: Array<Record<string, any>>;
    salesOrderAmendments: Array<Record<string, any>>;
    businessLinks: Array<Record<string, any>>;
  };

  type QueryRows<T> = T[] & {
    limit: (count: number) => QueryRows<T>;
    offset: (count: number) => QueryRows<T>;
    orderBy: (...args: unknown[]) => QueryRows<T>;
    /** SELECT … FOR UPDATE — 구현이 붙이면서 목에도 필요해졌다. */
    for: (...args: unknown[]) => QueryRows<T>;
  };

  function rows<T>(value: T[]): QueryRows<T> {
    const result = [...value] as QueryRows<T>;
    result.limit = (count: number) => rows(result.slice(0, count));
    result.offset = (count: number) => rows(result.slice(count));
    result.orderBy = () => result;
    result.for = () => result;
    return result;
  }

  function makeTx(state: FakeState) {
    // 라인 수량 문(readLineQuantities)의 가짜 — 취소 라인 행을 라인별·갈래별로 합한다 (K6 PR2a)
    const lineQuantityRows = () =>
      state.salesOrderLines.map((line) => {
        const cancelledOf = (phase: 'before_shipment' | 'after_shipment') =>
          state.salesOrderCancellationLines
            .filter((row) => row.salesOrderLineId === line.id && row.shipmentPhase === phase)
            .reduce((total, row) => total + row.quantity, 0);
        const before = cancelledOf('before_shipment');
        const after = cancelledOf('after_shipment');
        return {
          salesOrderLineId: line.id,
          ordered: line.quantity,
          canceledBeforeShipment: before,
          canceledAfterShipment: after,
          canceled: before + after,
          demand: line.quantity - before,
          remaining: line.quantity - before - after,
          returnHeld: 0,
        };
      });

    const selectRowsFor = (table: unknown, selection?: Record<string, unknown>) => {
      if (table === wmsTables.salesOrders) return state.salesOrders;
      if (table === wmsTables.salesOrderLines && selection && 'demand' in selection) return lineQuantityRows();
      if (table === wmsTables.warehouses) return state.warehouses;
      if (table === wmsTables.salesOrderLines) return state.salesOrderLines;
      if (table === wmsTables.salesOrderLineCompositions) return state.salesOrderLineCompositions;
      if (table === wmsTables.skus) return state.skus;
      if (table === wmsTables.fulfillmentOrders) return state.fulfillmentOrders;
      if (table === wmsTables.fulfillmentOrderItems) return state.fulfillmentOrderItems;
      if (table === wmsTables.shipments) return state.shipments;
      if (table === wmsTables.shipmentLines) return state.shipmentLines;
      if (table === wmsTables.salesOrderCancellationLines) return state.salesOrderCancellationLines;
      if (table === wmsTables.salesOrderAmendments) return state.salesOrderAmendments;
      if (table === wmsTables.businessLinks) return state.businessLinks;
      return [];
    };

    const tx: any = {
      execute: jest.fn().mockResolvedValue([]),
      select: jest.fn((selection?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          const result = rows(selectRowsFor(table, selection));
          const query: any = {
            innerJoin: () => query,
            leftJoin: () => query,
            where: (_where: unknown) => result,
            limit: (count: number) => result.limit(count),
            orderBy: (...args: unknown[]) => result.orderBy(...args),
          };
          return query;
        },
      })),
      insert: jest.fn((table: unknown) => ({
        values: (value: any) => {
          if (table === wmsTables.businessLinks) {
            const values = Array.isArray(value) ? value : [value];
            const inserted = values.map((link, index) => ({
              id: `business-link-${state.businessLinks.length + index + 1}`,
              ...link,
              createdAt: new Date('2026-05-30T00:00:00.000Z'),
              updatedAt: new Date('2026-05-30T00:00:00.000Z'),
            }));
            state.businessLinks.push(...inserted);
            return { returning: () => inserted };
          }

          return {
            returning: () => {
              if (table === wmsTables.fulfillmentOrders) {
                const row = { id: `fo-${state.fulfillmentOrders.length + 1}`, ...value };
                state.fulfillmentOrders.push(row);
                return [row];
              }

              if (table === wmsTables.fulfillmentOrderItems) {
                const values = Array.isArray(value) ? value : [value];
                const inserted = values.map((item, index) => ({
                  id: `foi-${state.fulfillmentOrderItems.length + index + 1}`,
                  ...item,
                }));
                state.fulfillmentOrderItems.push(...inserted);
                return inserted;
              }

              if (table === wmsTables.shipments) {
                const row = { id: `shipment-${state.shipments.length + 1}`, ...value };
                state.shipments.push(row);
                return [row];
              }

              if (table === wmsTables.shipmentLines) {
                const values = Array.isArray(value) ? value : [value];
                const inserted = values.map((line, index) => ({
                  id: `shipment-line-${state.shipmentLines.length + index + 1}`,
                  ...line,
                }));
                state.shipmentLines.push(...inserted);
                return inserted;
              }

              return [];
            },
          };
        },
      })),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, any>) => ({
          where: (_where: unknown) => {
            if (table === wmsTables.fulfillmentOrders) {
              state.fulfillmentOrders = state.fulfillmentOrders.map((row) => ({ ...row, ...set }));
            }
            if (table === wmsTables.fulfillmentOrderItems) {
              state.fulfillmentOrderItems = state.fulfillmentOrderItems.map((row) => ({ ...row, ...set }));
            }
            return [];
          },
        }),
      })),
    };

    return tx;
  }

  function makeService(
    options: {
      salesOrderStatus?: string;
      warehouses?: Array<Record<string, any>>;
      lines?: Array<Record<string, any>>;
      skus?: Array<Record<string, any>>;
      links?: Array<{ skuId: string; quantity: number }> | null;
      matching?: Record<string, any> | null;
      matchingsByVariant?: Record<string, Record<string, any> | null>;
      lineCompositions?: Array<Record<string, any>>;
      policy?: {
        inventoryManagement: boolean;
        preStockSellable: boolean;
        alwaysSellableZeroStock: boolean;
      };
      availableQty?: number;
      reserveError?: Error;
      fulfillmentOrders?: Array<Record<string, any>>;
      fulfillmentOrderItems?: Array<Record<string, any>>;
      shipments?: Array<Record<string, any>>;
      salesOrderCancellationLines?: Array<Record<string, any>>;
      salesOrderAmendments?: Array<Record<string, any>>;
      businessLinks?: Array<Record<string, any>>;
    } = {},
  ) {
    const state: FakeState = {
      salesOrders: [{ id: salesOrderId, status: options.salesOrderStatus ?? 'confirmed' }],
      // isSellable 은 명시한다 — assertWarehouseSellable 이 falsy 를 비판매로 읽어
      // 필드를 빠뜨린 더블은 출고 생성 전부가 BadRequestError 로 죽는다.
      warehouses: options.warehouses ?? [{ id: warehouseId, isSellable: true }],
      salesOrderLines: (options.lines ?? [{ id: salesOrderLineId, salesOrderId, variantId, quantity: 1 }]).map(
        (line) => ({ compositionSource: null, ...line }),
      ),
      salesOrderLineCompositions: options.lineCompositions ?? [],
      skus: options.skus ?? [{ id: skuId, holderId: null }],
      fulfillmentOrders: options.fulfillmentOrders ?? [],
      fulfillmentOrderItems: options.fulfillmentOrderItems ?? [],
      shipments: options.shipments ?? [],
      shipmentLines: [],
      reservations: [],
      salesOrderCancellationLines: options.salesOrderCancellationLines ?? [],
      salesOrderAmendments: options.salesOrderAmendments ?? [],
      businessLinks: options.businessLinks ?? [],
    };
    const tx = makeTx(state);
    const db = {
      db: { transaction: jest.fn((fn) => fn(tx)) },
      run: jest.fn((fn: (t: any) => any, aTx?: any) => fn(aTx ?? tx)),
    };
    const productSkuMapping = {
      getByVariant: jest.fn().mockImplementation((requestedVariantId: string) => {
        if (options.matchingsByVariant && requestedVariantId in options.matchingsByVariant) {
          return Promise.resolve(options.matchingsByVariant[requestedVariantId]);
        }

        if (options.matching !== undefined) {
          return Promise.resolve(options.matching);
        }

        return Promise.resolve(
          options.links === null
            ? null
            : {
                status: 'matched',
                strategy: 'variant',
                links: options.links ?? [{ skuId, quantity: 2 }],
              },
        );
      }),
    };
    const reservationLifecycle = {
      handleFulfillmentOrderStatusChange: jest.fn().mockResolvedValue(undefined),
      releaseLeftoverReservations: jest.fn().mockResolvedValue(0),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const shipmentReservation = {
      recompute: jest.fn().mockResolvedValue(undefined),
    };
    // 맞추기는 목 — 재고가 없어 아무 줄도 바뀌지 않은 결과를 돌려준다(그러면 새 상자는 recompute 로 투영한다)
    const allocationSettler = {
      settle: jest.fn().mockResolvedValue({ changed: [], releasedStrays: 0 }),
    };
    const fulfillmentProgress = {
      projectOrder: jest.fn().mockReturnValue({ status: 'created' }),
    };

    const lineCompositionManager = { freezeFromMatching: jest.fn().mockResolvedValue(undefined) };
    const service = new FulfillmentsService(
      db as any,
      new LineCompositionReader(db as any, productSkuMapping as any),
      {
        assertV2MutationAllowed: jest.fn(),
        assertOperationalMutationAllowed: jest.fn(),
      } as any,
      lineCompositionManager as any,
      allocationSettler as any,
      shipmentReservation as any,
      fulfillmentProgress as any,
    );

    return {
      service,
      state,
      tx,
      productSkuMapping,
      lineCompositionManager,
      reservationLifecycle,
      shipmentReservation,
      allocationSettler,
      fulfillmentProgress,
      outbox,
    };
  }

  it('매칭이 없는 sales order line 이 있으면 FO를 만들지 않고 matching failure를 반환한다', async () => {
    const { service, state } = makeService({ links: null });

    try {
      await service.create({ salesOrderId, warehouseId });
      fail('expected create to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'PRODUCT_SKU_MATCHING_REQUIRED',
        missingLines: [{ salesOrderLineId, variantId, reason: 'NO_PRODUCT_SKU_MATCHING' }],
      });
    }

    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
  });

  it('legacy ignored 매칭은 SKU link가 있어도 미해결로 보고 FO를 만들지 않는다', async () => {
    const { service, state } = makeService({
      matching: {
        status: 'ignored',
        strategy: 'variant',
        links: [{ skuId, quantity: 1 }],
      },
    });

    try {
      await service.create({ salesOrderId, warehouseId });
      fail('expected create to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'PRODUCT_SKU_MATCHING_REQUIRED',
        missingLines: [{ salesOrderLineId, variantId, reason: 'LEGACY_PRODUCT_MATCHING_IGNORED' }],
      });
    }

    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
  });

  it('salesOrderId와 explicit items를 함께 보내면 매칭 검증 우회를 막는다', async () => {
    const { service, state, productSkuMapping } = makeService({ links: null });

    try {
      await service.create({
        salesOrderId,
        warehouseId,
        items: [{ skuId, quantity: 1, salesOrderLineId, variantId }],
      });
      throw new Error('expected create to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'SALES_ORDER_ITEMS_DERIVED_FROM_MATCHING',
      });
    }

    expect(productSkuMapping.getByVariant).not.toHaveBeenCalled();
    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
  });

  const withoutSalesOrder: Array<[string, Partial<CreateFulfillmentOrderDto>]> = [
    ['items', { items: [{ skuId, quantity: 1 }] }],
    ['lines', { lines: [{ skuId, quantity: 1 }] }],
    ['빈 요청', {}],
  ];
  it.each(withoutSalesOrder)(
    'salesOrderId 없는 출고주문은 만들지 않는다 — %s (K6 PR4, 판매주문 없는 FO 는 취소·완료 길이 없다)',
    async (_label, extra) => {
      const { service, state } = makeService({ links: null });

      try {
        await service.create({ warehouseId, ...extra });
        throw new Error('expected create to throw');
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: 'FULFILLMENT_REQUIRES_SALES_ORDER',
        });
      }

      expect(state.fulfillmentOrders).toHaveLength(0);
      expect(state.fulfillmentOrderItems).toHaveLength(0);
    },
  );

  it('salesOrderId에 대한 FO가 이미 있으면 새 FO를 만들지 않고 기존 FO를 반환한다', async () => {
    const { service, state, productSkuMapping, allocationSettler } = makeService({
      fulfillmentOrders: [
        {
          id: 'fo-existing-1',
          salesOrderId,
          warehouseId,
          status: 'ready',
        },
      ],
    });

    const result = await service.create({ salesOrderId, warehouseId });

    expect(result).toMatchObject({ id: 'fo-existing-1', salesOrderId, status: 'ready' });
    expect(state.fulfillmentOrders).toHaveLength(1);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
    expect(productSkuMapping.getByVariant).not.toHaveBeenCalled();
    expect(allocationSettler.settle).not.toHaveBeenCalled();
  });

  it('출고 전 취소된 SalesOrder line 수량은 backlog retry의 FO 생성 수량에서 차감한다', async () => {
    const { service, state, shipmentReservation, allocationSettler } = makeService({
      lines: [
        {
          id: salesOrderLineId,
          salesOrderId,
          variantId,
          quantity: 3,
        },
      ],
      // 취소 기록 문이 남기는 라인 행(K6) — FO 생성 수량은 라인 수량 문의 demand(주문 − 출고 전 취소)다
      salesOrderCancellationLines: [
        {
          cancellationId: '99999999-9999-4999-8999-999999999999',
          salesOrderId,
          salesOrderLineId,
          quantity: 1,
          shipmentPhase: 'before_shipment',
        },
      ],
    });

    const result = await service.create({ salesOrderId, warehouseId });

    // V2 create 는 Draft shipment line 을 만들고 끝에서 한 번 배정을 맞춘다 —
    // FO 상태 투영은 맞추기·recompute 몫이므로(여기서는 목) row 는 created 로 남는다.
    expect(result).toMatchObject({
      id: 'fo-1',
      status: 'created',
      totalQty: 4,
    });
    expect(state.fulfillmentOrderItems[0]).toMatchObject({
      salesOrderLineId,
      skuId,
      qty: 4,
      reservedQty: 0,
    });
    expect(state.shipmentLines).toHaveLength(1);
    expect(state.shipmentLines[0]).toMatchObject({ skuId, qty: 4 });
    const shipmentId = String(state.shipmentLines[0].shipmentId);
    expect(allocationSettler.settle).toHaveBeenCalledWith(
      [{ skuId, warehouseId }],
      { kind: 'shipment', operation: 'open', shipmentId },
      expect.anything(),
    );
    // 새 상자가 아무것도 받지 못했으니 투영·불변식은 opener 가 맞춘다
    expect(shipmentReservation.recompute).toHaveBeenCalledWith(shipmentId, expect.anything());
  });

  it('matched + void line만 있는 sales order는 물리 FO가 필요 없다고 판별한다', async () => {
    const { service, state, outbox } = makeService({
      matching: {
        status: 'matched',
        strategy: 'void',
        links: [],
      },
    });

    await expect(service.requiresPhysicalFulfillmentOrder(salesOrderId)).resolves.toBe(false);

    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('matched + void line과 variant line이 섞이면 물리 FO가 필요하다고 판별한다', async () => {
    const { service, state } = makeService({
      lines: [
        {
          id: salesOrderLineId,
          salesOrderId,
          variantId,
          quantity: 1,
        },
        {
          id: voidSalesOrderLineId,
          salesOrderId,
          variantId: voidVariantId,
          quantity: 3,
        },
      ],
      matchingsByVariant: {
        [variantId]: {
          status: 'matched',
          strategy: 'variant',
          links: [{ skuId, quantity: 2 }],
        },
        [voidVariantId]: {
          status: 'matched',
          strategy: 'void',
          links: [],
        },
      },
    });

    await expect(service.requiresPhysicalFulfillmentOrder(salesOrderId)).resolves.toBe(true);

    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
  });

  it('디지털 라인만 있는 sales order는 물리 FO가 필요 없다고 판별한다', async () => {
    const { service, productSkuMapping } = makeService({
      lines: [
        {
          id: salesOrderLineId,
          salesOrderId,
          variantId,
          quantity: 1,
          fulfillmentKind: 'digital',
          requiresShipping: false,
        },
      ],
    });

    await expect(service.requiresPhysicalFulfillmentOrder(salesOrderId)).resolves.toBe(false);
    // 디지털 라인은 matching 조회 이전에 제외된다.
    expect(productSkuMapping.getByVariant).not.toHaveBeenCalled();
  });

  it('creates no fulfillment order item for an outsourced line', async () => {
    const { service, state, productSkuMapping, allocationSettler } = makeService({
      lines: [{ id: salesOrderLineId, salesOrderId, variantId, quantity: 1, almondDesignId: 'd1' }],
    });

    const result = await service.create({ salesOrderId, warehouseId });

    expect(result).toBeNull();
    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
    expect(productSkuMapping.getByVariant).not.toHaveBeenCalled();
    expect(allocationSettler.settle).not.toHaveBeenCalled();
  });

  it('디지털 라인과 물리 라인이 섞이면 물리 FO가 필요하다고 판별한다 (디지털 라인은 제외)', async () => {
    const { service } = makeService({
      lines: [
        {
          id: salesOrderLineId,
          salesOrderId,
          variantId,
          quantity: 1,
        },
        {
          id: voidSalesOrderLineId,
          salesOrderId,
          variantId: voidVariantId,
          quantity: 1,
          fulfillmentKind: 'digital',
          requiresShipping: false,
        },
      ],
      matchingsByVariant: {
        [variantId]: {
          status: 'matched',
          strategy: 'variant',
          links: [{ skuId, quantity: 1 }],
        },
      },
    });

    await expect(service.requiresPhysicalFulfillmentOrder(salesOrderId)).resolves.toBe(true);
  });

  it.each(['shipped', 'delivered'])(
    '셀메이트가 %s 로 표시한 판매주문에는 FO 를 만들지 않고 null 을 반환한다 (#1016 12번)',
    async (salesOrderStatus) => {
      const { service, state, productSkuMapping, allocationSettler } = makeService({ salesOrderStatus });

      const result = await service.create({ salesOrderId, warehouseId });

      expect(result).toBeNull();
      expect(state.fulfillmentOrders).toHaveLength(0);
      expect(state.fulfillmentOrderItems).toHaveLength(0);
      expect(productSkuMapping.getByVariant).not.toHaveBeenCalled();
      expect(allocationSettler.settle).not.toHaveBeenCalled();
    },
  );

  it('matched + void line만 있는 sales order는 placeholder FO 없이 null을 반환한다', async () => {
    const { service, state, allocationSettler, outbox } = makeService({
      matching: {
        status: 'matched',
        strategy: 'void',
        links: [],
      },
    });

    const result = await service.create({ salesOrderId, warehouseId });

    // V2 는 digital-only/void-matched 주문에 placeholder FO 를 만들지 않는다 (V1 의 completed 빈 FO 제거).
    expect(result).toBeNull();
    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
    expect(allocationSettler.settle).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('matched + void line과 variant line이 섞인 주문은 물리 출고 item만 생성한다', async () => {
    const { service, state, allocationSettler } = makeService({
      lines: [
        {
          id: salesOrderLineId,
          salesOrderId,
          variantId,
          quantity: 1,
        },
        {
          id: voidSalesOrderLineId,
          salesOrderId,
          variantId: voidVariantId,
          quantity: 3,
        },
      ],
      matchingsByVariant: {
        [variantId]: {
          status: 'matched',
          strategy: 'variant',
          links: [{ skuId, quantity: 2 }],
        },
        [voidVariantId]: {
          status: 'matched',
          strategy: 'void',
          links: [],
        },
      },
    });

    const result = await service.create({ salesOrderId, warehouseId });

    expect(result).toMatchObject({
      id: 'fo-1',
      status: 'created',
      totalItems: 1,
      totalQty: 2,
    });
    expect(state.fulfillmentOrderItems).toHaveLength(1);
    expect(state.fulfillmentOrderItems[0]).toMatchObject({
      salesOrderLineId,
      variantId,
      skuId,
      qty: 2,
    });
    expect(allocationSettler.settle).toHaveBeenCalledTimes(1);
  });

  it('void 매칭 라인과 미해결 라인이 섞이면 void 라인은 제외하고 남은 라인만 awaiting_matching 사유로 남긴다', async () => {
    const { service, state } = makeService({
      lines: [
        {
          id: salesOrderLineId,
          salesOrderId,
          variantId,
          quantity: 1,
        },
        {
          id: voidSalesOrderLineId,
          salesOrderId,
          variantId: voidVariantId,
          quantity: 3,
        },
      ],
      matchingsByVariant: {
        [variantId]: null,
        [voidVariantId]: {
          status: 'matched',
          strategy: 'void',
          links: [],
        },
      },
    });

    try {
      await service.create({ salesOrderId, warehouseId });
      fail('expected create to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'PRODUCT_SKU_MATCHING_REQUIRED',
        missingLines: [{ salesOrderLineId, variantId, reason: 'NO_PRODUCT_SKU_MATCHING' }],
      });
    }

    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
  });

  it('상품매칭을 따르는 라인만 굳히기로 넘기고, 이미 굳힌 라인은 굳힌 구성으로 FO 항목을 만든다', async () => {
    const frozenLineId = '88888888-8888-8888-8888-888888888888';
    const frozenSkuId = '99999999-9999-9999-9999-999999999999';
    const { service, state, lineCompositionManager } = makeService({
      lines: [
        { id: salesOrderLineId, salesOrderId, variantId, quantity: 1 },
        { id: frozenLineId, salesOrderId, variantId: voidVariantId, quantity: 2, compositionSource: 'operator' },
      ],
      skus: [
        { id: skuId, holderId: null },
        { id: frozenSkuId, holderId: null },
      ],
      lineCompositions: [{ salesOrderLineId: frozenLineId, skuId: frozenSkuId, qtyPerUnit: 1 }],
      links: [{ skuId, quantity: 2 }],
    });

    await service.create({ salesOrderId, warehouseId });

    expect(lineCompositionManager.freezeFromMatching).toHaveBeenCalledWith(
      [{ salesOrderLineId, items: [{ skuId, qtyPerUnit: 2 }] }],
      expect.anything(),
    );
    expect(state.fulfillmentOrderItems.map((i) => [i.salesOrderLineId, i.skuId, i.qty])).toEqual([
      [salesOrderLineId, skuId, 2],
      [frozenLineId, frozenSkuId, 2],
    ]);
  });

  it('sales order line 이 없으면 빈 FO를 만들지 않는다', async () => {
    const { service, state } = makeService({ lines: [] });

    await expect(service.create({ salesOrderId, warehouseId })).rejects.toThrow(
      `Sales order ${salesOrderId} has no lines`,
    );
    expect(state.fulfillmentOrders).toHaveLength(0);
    expect(state.fulfillmentOrderItems).toHaveLength(0);
  });

  describe('computeBlockedReasons', () => {
    function makeFoDetail(
      status: string,
      options: {
        shippedQty?: number;
      } = {},
    ) {
      const { shippedQty = 0 } = options;
      return makeService({
        fulfillmentOrders: [
          {
            id: 'fo-action-test',
            salesOrderId,
            warehouseId,
            status,
            fulfillmentMode: 'in_house',
            batchId: null,
          },
        ],
        fulfillmentOrderItems: [
          {
            id: 'foi-action-test',
            fulfillmentOrderId: 'fo-action-test',
            salesOrderId,
            salesOrderLineId,
            variantId,
            skuId,
            qty: 2,
            reservedQty: 2,
            pickedQty: 0,
            shippedQty,
            status: 'ready',
          },
        ],
      });
    }

    it('shipped 상태에서 TERMINAL_STATUS blockedReason을 반환한다 (수동 배송완료 은퇴, K6 D10)', async () => {
      const { service, tx } = makeFoDetail('shipped');
      const detail = await service.getOne('fo-action-test', tx);
      expect(detail?.blockedReasons).toContain('TERMINAL_STATUS');
    });

    it('completed 상태에서 TERMINAL_STATUS blockedReason을 반환한다', async () => {
      const { service, tx } = makeFoDetail('completed');
      const detail = await service.getOne('fo-action-test', tx);
      expect(detail?.blockedReasons).toContain('TERMINAL_STATUS');
    });

    it('canceled 상태에서 TERMINAL_STATUS blockedReason을 반환한다', async () => {
      const { service, tx } = makeFoDetail('canceled');
      const detail = await service.getOne('fo-action-test', tx);
      expect(detail?.blockedReasons).toContain('TERMINAL_STATUS');
    });

    it('ready 상태에서 막는 사유가 없다 (수동 예약 라우트 은퇴, FO 취소 은퇴 K6 D11)', async () => {
      const { service, tx } = makeFoDetail('ready');
      const detail = await service.getOne('fo-action-test', tx);
      expect(detail?.blockedReasons).toHaveLength(0);
    });

    it('shipped item이 있으면 SHIPPED_EVIDENCE를 추가한다', async () => {
      const { service, tx } = makeFoDetail('ready', { shippedQty: 1 });
      const detail = await service.getOne('fo-action-test', tx);
      expect(detail?.blockedReasons).toContain('SHIPPED_EVIDENCE');
    });

    it('terminal 상태 + shipped item이면 TERMINAL_STATUS와 SHIPPED_EVIDENCE 둘 다 반환한다', async () => {
      const { service, tx } = makeFoDetail('shipped', { shippedQty: 2 });
      const detail = await service.getOne('fo-action-test', tx);
      expect(detail?.blockedReasons).toContain('TERMINAL_STATUS');
      expect(detail?.blockedReasons).toContain('SHIPPED_EVIDENCE');
    });
  });
});
