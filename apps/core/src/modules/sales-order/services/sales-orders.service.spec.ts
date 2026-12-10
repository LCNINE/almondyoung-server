import { wmsTables } from '../../inventory/schema/inventory.schema';
import { printOrders } from '../../print-order/schema/print-order.schema';
import { PRINT_SOURCE_MISSING_ERROR } from '../../print-order/print-source';
import { SalesOrderAmendmentsService } from './sales-order-amendments.service';
import { PRINT_PAYMENT_UNCONFIRMED_ERROR, SalesOrdersService } from './sales-orders.service';
import { CANCELLABLE_FULFILLMENT_STATUSES } from '../../fulfillment/unboxed-demand/unboxed-demand-cancellation';
import {
  CORE_ORDER_STREAM,
  FULFILLMENT_STREAM,
  ORDER_STREAM,
  SHIPMENT_STREAM,
  type OrderCreatedPayload,
} from '@packages/event-contracts/streams';
import type { PublisherFor } from '@app/events';

describe('SalesOrdersService external order-line identity', () => {
  const salesOrderId = '11111111-1111-4111-8111-111111111111';
  const variantId = '22222222-2222-4222-8222-222222222222';

  function payload(items: OrderCreatedPayload['items']): OrderCreatedPayload {
    return {
      orderId: 'event-order-1',
      externalOrderId: 'channel-order-1',
      salesChannel: 'naver',
      customerId: null,
      items,
      totalAmount: 1000,
      subtotalAmount: 1000,
      shippingAmount: 0,
      discountAmount: 0,
      currency: 'KRW',
      shippingAddress: {
        recipientName: 'Recipient',
        phone: '',
        postalCode: '',
        roadAddress: '',
        detailAddress: '',
      },
      status: 'confirmed',
      createdAt: '2026-07-14T01:00:00.000Z',
    };
  }

  function item(overrides: Partial<OrderCreatedPayload['items'][number]> = {}) {
    return {
      orderItemId: 'naver-product-order-1',
      channelProductId: 'naver-product-1',
      skuId: variantId,
      masterId: 'master-1',
      versionId: 'version-1',
      variantId,
      productName: 'Product',
      quantity: 1,
      unitPrice: 1000,
      totalPrice: 1000,
      ...overrides,
    };
  }

  function makeService(returnOrder: <T>(rows: T[]) => T[] = (rows) => rows) {
    const state = {
      salesOrders: [] as Array<Record<string, any>>,
      salesOrderLines: [] as Array<Record<string, any>>,
      printOrders: [] as Array<Record<string, unknown>>,
      printOrderConflictTargets: [] as unknown[],
      madeToOrderVariants: [] as string[],
    };
    const tx: any = {
      select: jest.fn(() => ({
        from: () => ({
          where: jest.fn(() =>
            Promise.resolve(state.madeToOrderVariants.map((madeToOrder) => ({ variantId: madeToOrder }))),
          ),
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, any> | Array<Record<string, any>>) => {
          if (table === wmsTables.salesOrders) {
            const row = { id: salesOrderId, ...(values as Record<string, any>) };
            state.salesOrders.push(row);
            return { returning: jest.fn().mockResolvedValue([row]) };
          }
          if (table === wmsTables.salesOrderLines) {
            const rows = Array.isArray(values) ? values : [values];
            const stored = rows.map((row, index) => ({
              id: `sales-order-line-${index + 1}`,
              ...row,
            }));
            state.salesOrderLines.push(...stored);
            return { returning: jest.fn().mockResolvedValue(returnOrder(stored)) };
          }
          if (table === printOrders) {
            const rows = Array.isArray(values) ? values : [values];
            state.printOrders.push(...rows);
            return {
              onConflictDoNothing: jest.fn((config: { target: unknown }) => {
                state.printOrderConflictTargets.push(config.target);
                return Promise.resolve();
              }),
            };
          }
          return Promise.resolve();
        },
      })),
    };
    const db = { run: jest.fn((fn: (trx: any) => unknown, explicitTx?: any) => fn(explicitTx ?? tx)) };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const service = new SalesOrdersService(
      db as any,
      outbox as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      outbox as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, state, tx };
  }

  it('round-trips provider IDs through OrderCreated, Core SO line, and ShipmentShipped', async () => {
    const { service, state } = makeService();
    const orderEvent = ORDER_STREAM.events.OrderCreated.schema!.parse(payload([item()]));

    await service.createFromEvent(orderEvent);

    expect(state.salesOrderLines[0]).toMatchObject({
      channelOrderItemId: 'naver-product-order-1',
      channelProductId: 'naver-product-1',
    });

    const shipmentEvent = {
      shipmentId: '33333333-3333-4333-8333-333333333333',
      dispatchAttemptId: '44444444-4444-4444-8444-444444444444',
      attemptNo: 1,
      warehouseId: '55555555-5555-4555-8555-555555555555',
      dispatchedAt: '2026-07-14T02:00:00.000Z',
      invoice: {
        invoiceId: '66666666-6666-4666-8666-666666666666',
        carrier: 'CJ' as const,
        trackingNo: 'tracking-1',
      },
      orders: [
        {
          salesOrderId,
          fulfillmentOrderId: '77777777-7777-4777-8777-777777777777',
          salesChannel: 'naver' as const,
          channelOrderId: 'channel-order-1',
          isPartial: false,
          lines: [
            {
              shipmentLineId: '88888888-8888-4888-8888-888888888888',
              fulfillmentOrderItemId: '99999999-9999-4999-8999-999999999999',
              salesOrderLineId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              channelOrderItemId: state.salesOrderLines[0].channelOrderItemId,
              skuId: variantId,
              qty: 1,
              isPartialQuantity: false,
            },
          ],
        },
      ],
    };

    expect(SHIPMENT_STREAM.events.ShipmentShipped.schema!.parse(shipmentEvent)).toEqual(shipmentEvent);
    expect(shipmentEvent.orders[0].lines[0].channelOrderItemId).toBe(orderEvent.items[0].orderItemId);
    expect(state.salesOrderLines[0].channelProductId).toBe(orderEvent.items[0].channelProductId);
  });

  it('creates one pending print_orders row per almond line with onConflictDoNothing', async () => {
    const { service, state } = makeService();
    const designId = '12121212-1212-4212-8212-121212121212';

    await service.createFromEvent(
      payload([
        item({ orderItemId: 'item-almond', almondDesignId: designId }),
        item({ orderItemId: 'item-plain', variantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
      ]),
    );

    expect(state.salesOrderLines[0]).toMatchObject({ almondDesignId: designId });
    expect(state.salesOrderLines[1].almondDesignId).toBeNull();
    expect(state.printOrders).toEqual([
      {
        salesOrderId,
        salesOrderLineId: 'sales-order-line-1',
        almondDesignId: designId,
        printFileId: null,
        status: 'pending',
      },
    ]);
    expect(state.printOrderConflictTargets).toEqual([printOrders.salesOrderLineId]);
  });

  it('persists addon keys on lines', async () => {
    const { service, state } = makeService();
    const groupKey = '1a2b3c4d-1111-4222-8333-444455556666';

    await service.createFromEvent(
      payload([
        item({ orderItemId: 'item-main', addonGroupKey: groupKey }),
        item({ orderItemId: 'item-addon', variantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', addonOfKey: groupKey }),
        item({ orderItemId: 'item-plain', variantId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }),
      ]),
    );

    expect(state.salesOrderLines[0]).toMatchObject({ addonGroupKey: groupKey, addonOfKey: null });
    expect(state.salesOrderLines[1]).toMatchObject({ addonGroupKey: null, addonOfKey: groupKey });
    expect(state.salesOrderLines[2]).toMatchObject({ addonGroupKey: null, addonOfKey: null });
  });

  it('pairs each print_order with its own line even when RETURNING order differs from input order', async () => {
    const { service, state } = makeService((rows) => [...rows].reverse());
    const designA = '12121212-1212-4212-8212-121212121212';
    const designB = '34343434-3434-4434-8434-343434343434';

    await service.createFromEvent(
      payload([
        item({ orderItemId: 'item-a', almondDesignId: designA }),
        item({ orderItemId: 'item-b', variantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', almondDesignId: designB }),
      ]),
    );

    const idByDesign = new Map(state.salesOrderLines.map((l) => [l.almondDesignId, l.id]));
    expect(state.printOrders).toHaveLength(2);
    for (const row of state.printOrders) {
      expect(row.salesOrderLineId).toBe(idByDesign.get(row.almondDesignId));
    }
  });

  it('keeps the print of an unconfirmed-payment order off the queue but on the board', async () => {
    const { service, state } = makeService();

    await service.createFromEvent({
      ...payload([item({ almondDesignId: '12121212-1212-4212-8212-121212121212' })]),
      status: 'pending',
    });

    expect(state.printOrders).toEqual([
      {
        salesOrderId,
        salesOrderLineId: 'sales-order-line-1',
        almondDesignId: '12121212-1212-4212-8212-121212121212',
        printFileId: null,
        status: 'failed',
        lastError: PRINT_PAYMENT_UNCONFIRMED_ERROR,
      },
    ]);
  });

  it('does not touch print_orders when no line has an almond design', async () => {
    const { service, state } = makeService();

    await service.createFromEvent(payload([item()]));

    expect(state.printOrders).toHaveLength(0);
  });

  it('creates a pending print_orders row for a customer print file line', async () => {
    const { service, state } = makeService();
    const fileId = '56565656-5656-4656-8656-565656565656';

    await service.createFromEvent(payload([item({ printFileId: fileId })]));

    expect(state.salesOrderLines[0]).toMatchObject({ almondDesignId: null, printFileId: fileId });
    expect(state.printOrders).toEqual([
      {
        salesOrderId,
        salesOrderLineId: 'sales-order-line-1',
        almondDesignId: null,
        printFileId: fileId,
        status: 'pending',
      },
    ]);
  });

  it('keeps the design and drops the file when a line carries both', async () => {
    const { service, state } = makeService();
    const designId = '12121212-1212-4212-8212-121212121212';

    await service.createFromEvent(
      payload([item({ almondDesignId: designId, printFileId: '56565656-5656-4656-8656-565656565656' })]),
    );

    expect(state.salesOrderLines[0]).toMatchObject({ almondDesignId: designId, printFileId: null });
  });

  it('puts a made-to-order line with neither a design nor a file on the board as failed', async () => {
    const { service, state } = makeService();
    state.madeToOrderVariants.push(variantId);

    await service.createFromEvent(payload([item()]));

    expect(state.printOrders).toEqual([
      {
        salesOrderId,
        salesOrderLineId: 'sales-order-line-1',
        almondDesignId: null,
        printFileId: null,
        status: 'failed',
        lastError: PRINT_SOURCE_MISSING_ERROR,
      },
    ]);
  });

  it('keeps a finished aftercare card off the board even when its spec row was copied to the table', async () => {
    const { service, state } = makeService();
    const cardVariantId = '8f1018f2-9285-4d74-8e15-e70e74eb706f';
    state.madeToOrderVariants.push(cardVariantId);

    await service.createFromEvent(payload([item({ variantId: cardVariantId })]));

    expect(state.printOrders).toEqual([]);
  });

  it('stores absent legacy/manual identity as null without using channelOrderId', async () => {
    const { service, state } = makeService();

    await service.create({
      channelOrderId: 'must-not-be-a-line-id',
      salesChannel: '3pl',
      shippingAddress: {
        recipientName: 'Recipient',
        phone: '',
        postalCode: '',
        roadAddress: '',
        detailAddress: '',
      },
      lines: [{ variantId, productName: 'Manual product', quantity: 1 }],
    });

    expect(state.salesOrderLines[0]).toMatchObject({
      channelOrderItemId: null,
      channelProductId: null,
    });
    expect(state.salesOrderLines[0].channelOrderItemId).not.toBe('must-not-be-a-line-id');
  });

  it.each([
    {
      name: 'order-item-only',
      input: { orderItemId: 'provider-order-item-only', channelProductId: undefined },
      stored: { channelOrderItemId: 'provider-order-item-only', channelProductId: null },
    },
    {
      name: 'product-only',
      input: { orderItemId: undefined, channelProductId: 'provider-product-only' },
      stored: { channelOrderItemId: null, channelProductId: 'provider-product-only' },
    },
  ])('stores a present $name identity without copying it into the other field', async ({ input, stored }) => {
    const { service, state } = makeService();

    await service.createFromEvent(payload([item(input)]));

    expect(state.salesOrderLines[0]).toMatchObject(stored);
  });

  it('rejects duplicate trusted channel order-item IDs before inserting the order', async () => {
    const { service, state } = makeService();

    await expect(
      service.createFromEvent(
        payload([
          item(),
          item({ channelProductId: 'different-product', variantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
        ]),
      ),
    ).rejects.toThrow('Duplicate channel order item ID');
    expect(state.salesOrders).toHaveLength(0);
  });

  it('allows an expand-phase missing identity but blocks it at the V2 planning boundary', async () => {
    const { service, state } = makeService();
    const legacyItem = item({ orderItemId: undefined, channelProductId: undefined });

    await service.createFromEvent(payload([legacyItem]));

    expect(state.salesOrderLines[0]).toMatchObject({
      channelOrderItemId: null,
      channelProductId: null,
    });
    expect(() =>
      service.assertV2PlanningExternalLineIdentity('naver', [
        { id: state.salesOrderLines[0].id, channelOrderItemId: state.salesOrderLines[0].channelOrderItemId },
      ]),
    ).toThrow('V2 planning requires channelOrderItemId');
    expect(() =>
      service.assertV2PlanningExternalLineIdentity('3pl', [
        { id: state.salesOrderLines[0].id, channelOrderItemId: null },
      ]),
    ).not.toThrow();
    expect(() =>
      service.assertV2PlanningExternalLineIdentity('naver', [
        {
          id: state.salesOrderLines[0].id,
          channelOrderItemId: 'legacy-duplicated-id',
          channelProductId: 'legacy-duplicated-id',
        },
      ]),
    ).toThrow('trusted channelOrderItemId');
  });
});

function collectSqlFragments(value: unknown, seen = new WeakSet<object>()): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((item) => collectSqlFragments(item, seen));
  if (!value || typeof value !== 'object') return [];

  if (seen.has(value)) return [];
  seen.add(value);

  const record = value as Record<string, unknown>;
  if (Array.isArray(record.queryChunks)) return collectSqlFragments(record.queryChunks, seen);
  if (Array.isArray(record.chunks)) return collectSqlFragments(record.chunks, seen);
  if (typeof record.sql === 'string') return [record.sql];
  if (Array.isArray(record.value) || typeof record.value === 'string') {
    return collectSqlFragments(record.value, seen);
  }

  return [];
}

/** 라인 수량 문의 SKU 층 읽기(`line_sku` 파생 테이블) — 그 execute 에만 SKU 행을 돌려준다 (K6 PR2b). */
function isLineSkuRead(statement: unknown): boolean {
  return /\bline_sku\b/.test(collectSqlFragments(statement).join(' '));
}

/** 취소가 없는 라인의 라인 수량 문 행 — 전체취소 가짜들은 취소 라인 행을 두지 않는다. */
function uncancelledLineQuantityRows(lines: Array<{ id: string; quantity: number }>) {
  return lines.map((line) => ({
    salesOrderLineId: line.id,
    ordered: line.quantity,
    canceledBeforeShipment: 0,
    canceledAfterShipment: 0,
    canceled: 0,
    demand: line.quantity,
    remaining: line.quantity,
    returnHeld: 0,
  }));
}

/**
 * `UnboxedDemandCancellation` 의 가짜 — 같은 state 의 FO·FOI 를 명령처럼 읽고 쓴다(K7 PR3).
 * 잠금·예약 검사(N13)·FO 투영의 세부는 명령의 통합 스펙이 본다. 여기선 «전량 취소면 FO canceled» 만 흉내 낸다.
 */
function fakeUnboxedDemand(state: {
  fulfillmentOrders: Array<Record<string, any>>;
  fulfillmentOrderItems?: Array<Record<string, any>>;
}) {
  const itemsOf = (salesOrderId: string) => {
    const foIds = new Set(state.fulfillmentOrders.filter((fo) => fo.salesOrderId === salesOrderId).map((fo) => fo.id));
    return (state.fulfillmentOrderItems ?? []).filter((item) => foIds.has(item.fulfillmentOrderId));
  };
  const statusOf = (foId: string) => state.fulfillmentOrders.find((fo) => fo.id === foId)?.status ?? '';
  const setItem = (id: string, set: Record<string, unknown>) => {
    state.fulfillmentOrderItems = (state.fulfillmentOrderItems ?? []).map((row) =>
      row.id === id ? { ...row, ...set } : row,
    );
  };
  const project = (foId: string) => {
    const items = (state.fulfillmentOrderItems ?? []).filter((item) => item.fulfillmentOrderId === foId);
    if (!items.every((item) => item.qty - (item.canceledQty ?? 0) === 0)) return;
    state.fulfillmentOrders = state.fulfillmentOrders.map((fo) =>
      fo.id === foId ? { ...fo, status: 'canceled', canceledAt: fo.canceledAt ?? new Date() } : fo,
    );
  };
  return {
    lockForCancellation: jest.fn(async (salesOrderId: string) =>
      itemsOf(salesOrderId).map((item) => {
        const canceledQty = item.canceledQty ?? 0;
        const status = statusOf(item.fulfillmentOrderId);
        return {
          fulfillmentOrderItemId: item.id,
          fulfillmentOrderId: item.fulfillmentOrderId,
          fulfillmentOrderStatus: status,
          salesOrderLineId: item.salesOrderLineId,
          skuId: item.skuId,
          qty: item.qty,
          canceledQty,
          shippedQty: item.shippedQty ?? 0,
          pickedQty: item.pickedQty ?? 0,
          reservedQty: item.reservedQty ?? 0,
          cancellableQty: CANCELLABLE_FULFILLMENT_STATUSES.has(status)
            ? Math.max(0, item.qty - canceledQty - Math.max(item.pickedQty ?? 0, item.shippedQty ?? 0))
            : 0,
        };
      }),
    ),
    reduce: jest.fn(
      async (salesOrderId: string, reductions: Array<{ fulfillmentOrderItemId: string; qty: number }>) => {
        const reduced = reductions.map(({ fulfillmentOrderItemId, qty }) => {
          const item = itemsOf(salesOrderId).find((row) => row.id === fulfillmentOrderItemId)!;
          const previousCanceledQty = item.canceledQty ?? 0;
          const newCanceledQty = previousCanceledQty + qty;
          const newStatus = newCanceledQty === item.qty ? 'canceled' : item.status;
          setItem(item.id, { canceledQty: newCanceledQty, status: newStatus });
          return {
            fulfillmentOrderItemId,
            fulfillmentOrderId: item.fulfillmentOrderId,
            skuId: item.skuId,
            qty,
            previousCanceledQty,
            newCanceledQty,
            previousStatus: item.status,
            newStatus,
          };
        });
        new Set(reduced.map((row) => row.fulfillmentOrderId)).forEach(project);
        return reduced;
      },
    ),
    cancelOrder: jest.fn(async (salesOrderId: string) =>
      state.fulfillmentOrders
        .filter((fo) => fo.salesOrderId === salesOrderId && CANCELLABLE_FULFILLMENT_STATUSES.has(fo.status))
        .map((fo) => {
          for (const item of itemsOf(salesOrderId).filter((row) => row.fulfillmentOrderId === fo.id)) {
            const canceledQty = item.qty - (item.shippedQty ?? 0);
            setItem(item.id, { canceledQty, status: canceledQty === item.qty ? 'canceled' : item.status });
          }
          project(fo.id);
          return { fulfillmentOrderId: fo.id, previousStatus: fo.status };
        }),
    ),
  };
}

function rejectRawDeleteSql(statement: unknown) {
  const sqlText = collectSqlFragments(statement).join(' ');
  if (/\bdelete\b/i.test(sqlText)) {
    throw new Error(`Unexpected raw DELETE SQL in SalesOrder cancellation test: ${sqlText}`);
  }
}

describe('SalesOrdersService.cancel fulfillment backlog lifecycle', () => {
  const salesOrderId = '11111111-1111-1111-1111-111111111111';

  type Rows<T> = T[] & { limit: (count: number) => Promise<T[]>; orderBy: () => Rows<T> };
  function rows<T>(value: T[]): Rows<T> {
    const result = [...value] as Rows<T>;
    result.limit = (count: number) => Promise.resolve(result.slice(0, count));
    // getOne 이 최근 취소 요청 행을 정렬해 읽고(`.orderBy().limit()`), 라인 수량 문은 정렬만 하고 그대로 기다린다
    // (`.orderBy()`) — 이 가짜는 정렬하지 않고 같은 배열을 돌려준다
    result.orderBy = () => result;
    return result;
  }

  function makeService(status: 'confirmed' | 'cancelled', options: { existingCancellation?: boolean } = {}) {
    const state = {
      salesOrders: [{ id: salesOrderId, status, channelOrderId: 'channel-order-1' }],
      salesOrderLines: [
        {
          id: 'line-1',
          salesOrderId,
          variantId: 'variant-1',
          productName: 'Accepted Product',
          quantity: 2,
          unitPrice: 5000,
          totalPrice: 10000,
        },
      ] as Array<Record<string, any>>,
      fulfillmentOrders: [
        {
          id: 'fo-1',
          salesOrderId,
          status: 'ready',
        },
      ] as Array<Record<string, any>>,
      salesOrderCancellations: options.existingCancellation
        ? [
            {
              id: 'cancellation-1',
              salesOrderId,
              cancellationScope: 'full',
              status: 'applied',
              effects: [],
              metadata: {},
              occurredAt: new Date('2026-05-30T01:00:00.000Z'),
              createdAt: new Date('2026-05-30T01:00:00.000Z'),
            },
          ]
        : ([] as Array<Record<string, any>>),
      businessLinks: [] as Array<Record<string, any>>,
    };

    const selectRowsFor = (table: unknown, selection?: Record<string, unknown>) => {
      if (table === wmsTables.salesOrders) return state.salesOrders;
      if (table === wmsTables.salesOrderLines && selection && 'canceled' in selection) {
        return uncancelledLineQuantityRows(
          state.salesOrderLines.map((line) => ({ id: line.id, quantity: line.quantity })),
        );
      }
      if (table === wmsTables.salesOrderLines) return state.salesOrderLines;
      if (table === wmsTables.fulfillmentOrders) return state.fulfillmentOrders;
      if (table === wmsTables.salesOrderCancellations) return state.salesOrderCancellations;
      if (table === wmsTables.businessLinks) return state.businessLinks;
      return [];
    };

    const tx: any = {
      execute: jest.fn((statement: unknown) => {
        rejectRawDeleteSql(statement);
        return Promise.resolve([]);
      }),
      select: jest.fn((selection?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          const chain: { innerJoin: () => unknown; where: () => unknown } = {
            innerJoin: () => chain,
            where: () => rows(selectRowsFor(table, selection)),
          };
          return chain;
        },
      })),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => ({
          where: () => {
            if (table === wmsTables.salesOrders) {
              state.salesOrders = state.salesOrders.map((row) => ({ ...row, ...set }));
            }
            if (table === wmsTables.fulfillmentOrders) {
              state.fulfillmentOrders = state.fulfillmentOrders.map((row) => ({ ...row, ...set }));
            }
            return [];
          },
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, any> | Array<Record<string, any>>) => {
          const insertedValues = Array.isArray(values) ? values : [values];
          if (table === wmsTables.salesOrderCancellations) {
            const inserted = insertedValues.map((value, index) => ({
              ...value,
              // 서비스가 먼저 정한 id(출고 명령에 넘긴 값)는 여기서 무시한다 — 이 더블은 순번 id 로 단정한다
              id: `cancellation-${state.salesOrderCancellations.length + index + 1}`,
              createdAt: new Date('2026-05-30T01:00:00.000Z'),
              updatedAt: new Date('2026-05-30T01:00:00.000Z'),
            }));
            state.salesOrderCancellations.push(...inserted);
            return { returning: jest.fn().mockResolvedValue(inserted) };
          }
          if (table === wmsTables.businessLinks) {
            const inserted = insertedValues.map((value, index) => ({
              id: `business-link-${state.businessLinks.length + index + 1}`,
              ...value,
              createdAt: new Date('2026-05-30T01:00:00.000Z'),
              updatedAt: new Date('2026-05-30T01:00:00.000Z'),
            }));
            state.businessLinks.push(...inserted);
            return Promise.resolve();
          }
          return { returning: jest.fn().mockResolvedValue([]) };
        },
      })),
      delete: jest.fn(() => ({ where: () => [] })),
    };

    const db = {
      db: { ...tx, transaction: jest.fn((fn) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const unboxedDemand = fakeUnboxedDemand(state);
    const backlog = {
      closeOpenForSalesOrder: jest.fn().mockResolvedValue(1),
    };
    const library = {
      revokeOwnershipsForOrderDetailed: jest
        .fn()
        .mockResolvedValue({ revokedCount: 1, ownershipIds: ['77777777-7777-4777-8777-777777777777'] }),
    };

    const service = new SalesOrdersService(
      db as any,
      outbox as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      outbox as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      unboxedDemand as any,
      {} as any,
      backlog as any,
      undefined,
      undefined,
      library as any,
    );

    return { service, tx, state, outbox, backlog, library };
  }

  it('records full cancellation effects and closes open fulfillment creation backlog', async () => {
    const { service, tx, state, backlog } = makeService('confirmed');
    const originalLines = state.salesOrderLines.map((line) => ({ ...line }));

    const updated = await service.cancel(salesOrderId, {
      reasonCode: 'CUSTOMER_REQUEST',
      cancelledBy: 'admin-1',
    });

    // SO lock + boxed-history probe + 출고 수량 판정(라인 수량 문의 SKU 층) + 응답 getOne 의 출고 단계·디지털 줄 단계 조회.
    // FO·FOI 잠금은 출고 모듈 명령이 한다(K7 PR3)
    expect(tx.execute).toHaveBeenCalledTimes(5);
    expect(state.salesOrders[0].status).toBe('cancelled');
    expect(state.salesOrderLines).toEqual(originalLines);
    expect(state.salesOrderCancellations).toEqual([
      expect.objectContaining({
        id: 'cancellation-1',
        salesOrderId,
        cancellationScope: 'full',
        reasonCode: 'CUSTOMER_REQUEST',
        cancelledBy: 'admin-1',
        effects: expect.arrayContaining([
          expect.objectContaining({ type: 'cancelled_fulfillment_order', targetId: 'fo-1' }),
          expect.objectContaining({ type: 'closed_fulfillment_creation_backlog' }),
          expect.objectContaining({ type: 'revoked_digital_ownership' }),
        ]),
      }),
    ]);
    expect(backlog.closeOpenForSalesOrder).toHaveBeenCalledWith(salesOrderId, tx);
    expect(updated?.businessTimeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relationName: 'opened_cancellation',
          linkedEntity: { type: 'order_cancellation', id: 'cancellation-1', externalRef: null },
        }),
        expect.objectContaining({
          relationName: 'cancellation_cancelled_fulfillment_order',
          linkedEntity: { type: 'fulfillment_order', id: 'fo-1', externalRef: null },
        }),
      ]),
    );
  });

  it('preserves the accepted sales order contract and lines instead of hard-deleting evidence', async () => {
    const { service, tx, state } = makeService('confirmed');
    const originalOrder = { ...state.salesOrders[0] };
    const originalLines = state.salesOrderLines.map((line) => ({ ...line }));

    await service.cancel(salesOrderId, {
      reasonCode: 'CUSTOMER_REQUEST',
      cancelledBy: 'admin-1',
    });

    // ADR-0016: cancellation never hard-deletes accepted SalesOrder evidence.
    expect(tx.delete).not.toHaveBeenCalled();

    // The original contract row survives as an audit record; only status transitions.
    expect(state.salesOrders).toHaveLength(1);
    expect(state.salesOrders[0]).toEqual(
      expect.objectContaining({
        id: originalOrder.id,
        channelOrderId: originalOrder.channelOrderId,
        status: 'cancelled',
      }),
    );

    // The original contract lines remain intact for audit.
    expect(state.salesOrderLines).toEqual(originalLines);

    // The action is recorded as an explicit lifecycle event, not a deletion.
    expect(state.salesOrderCancellations).toHaveLength(1);
    expect(state.salesOrderCancellations[0]).toEqual(
      expect.objectContaining({ salesOrderId, cancellationScope: 'full', status: 'applied' }),
    );
  });

  it('is idempotent when full cancellation is retried for an already-cancelled order', async () => {
    const { service, tx, backlog, outbox, state } = makeService('cancelled', { existingCancellation: true });

    await service.cancel(salesOrderId);

    expect(tx.execute).toHaveBeenCalledTimes(4); // SO lock + boxed-history probe + 응답 getOne 의 출고 단계·디지털 줄 단계 조회
    expect(backlog.closeOpenForSalesOrder).toHaveBeenCalledWith(salesOrderId, tx);
    expect(state.salesOrderCancellations).toHaveLength(1);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });
});

describe('SalesOrdersService.update accepted contract immutability', () => {
  const salesOrderId = '22222222-2222-4222-8222-222222222222';

  function rows<T>(
    value: T[],
  ): T[] & { limit: (count: number) => Promise<T[]>; orderBy: () => T[] & { limit: (count: number) => Promise<T[]> } } {
    const result = [...value] as T[] & {
      limit: (count: number) => Promise<T[]>;
      orderBy: () => T[] & { limit: (count: number) => Promise<T[]> };
    };
    result.limit = (count: number) => Promise.resolve(result.slice(0, count));
    // getOne 이 최근 취소 요청 행을 정렬해 읽는다 — 이 가짜는 정렬하지 않는다
    result.orderBy = () => result;
    return result;
  }

  function makeService() {
    const originalShippingAddress = {
      recipientName: 'Jane Kim',
      phone: '010-0000-0000',
      postalCode: '12345',
      roadAddress: 'Seoul',
      detailAddress: '101',
    };
    const state = {
      salesOrders: [
        {
          id: salesOrderId,
          status: 'pending',
          salesChannel: 'medusa',
          channelOrderId: 'medusa_order_1',
          customerName: 'Jane Kim',
          customerEmail: 'jane@example.com',
          customerPhone: '010-0000-0000',
          shippingAddress: originalShippingAddress,
          totalAmount: 10000,
          shippingFee: 3000,
          memo: null,
          processedAt: null,
        },
      ] as Array<Record<string, any>>,
      salesOrderLines: [
        {
          id: 'line-1',
          salesOrderId,
          variantId: 'variant-1',
          productName: 'Original Product',
          quantity: 1,
          unitPrice: 10000,
          totalPrice: 10000,
        },
      ] as Array<Record<string, any>>,
    };

    const selectRowsFor = (table: unknown) => {
      if (table === wmsTables.salesOrders) return state.salesOrders;
      if (table === wmsTables.salesOrderLines) return state.salesOrderLines;
      return [];
    };

    const tx: any = {
      // getOne 이 출고 단계를 raw SQL 한 번으로 읽는다 — 행이 없으면 중립값으로 떨어진다
      execute: jest.fn().mockResolvedValue([]),
      select: jest.fn(() => ({
        from: (table: unknown) => ({
          where: () => rows(selectRowsFor(table)),
        }),
      })),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => ({
          where: () => {
            if (table === wmsTables.salesOrders) {
              state.salesOrders = state.salesOrders.map((row) => ({ ...row, ...set }));
            }
            return [];
          },
        }),
      })),
    };

    const db = {
      db: { ...tx, transaction: jest.fn((fn) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const service = new SalesOrdersService(
      db as any,
      outbox as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      outbox as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      {} as any,
      {} as any,
      {} as any,
    );

    return { service, state, outbox };
  }

  it('rejects contract field mutation for an accepted channel sales order', async () => {
    const { service, state, outbox } = makeService();

    await expect(service.update(salesOrderId, { totalAmount: 12000 })).rejects.toThrow(
      'Accepted SalesOrder contract fields are immutable: totalAmount',
    );

    expect(state.salesOrders[0].totalAmount).toBe(10000);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('rejects direct line replacement shortcuts for an accepted channel sales order', async () => {
    const { service, state, outbox } = makeService();

    await expect(
      service.update(salesOrderId, { items: [{ skuId: 'sku-1', quantity: 2, unitPrice: 5000 }] } as any),
    ).rejects.toThrow('Accepted SalesOrder contract fields are immutable: items');

    expect(state.salesOrderLines[0].quantity).toBe(1);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('allows memo updates without clearing accepted contract fields', async () => {
    const { service, state, outbox } = makeService();

    const updated = await service.update(salesOrderId, { memo: 'operator note' });

    expect(updated).toMatchObject({
      id: salesOrderId,
      totalAmount: 10000,
      shippingFee: 3000,
      memo: 'operator note',
      lines: expect.arrayContaining([expect.objectContaining({ quantity: 1 })]),
    });
    expect(state.salesOrders[0]).toMatchObject({
      customerName: 'Jane Kim',
      shippingAddress: expect.objectContaining({ roadAddress: 'Seoul' }),
      totalAmount: 10000,
      shippingFee: 3000,
      memo: 'operator note',
    });
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('SalesOrdersService.cancel partial pre-shipment lifecycle', () => {
  const salesOrderId = '22222222-2222-4222-8222-222222222222';
  const salesOrderLineId = '33333333-3333-4333-8333-333333333333';
  const fulfillmentOrderId = '44444444-4444-4444-8444-444444444444';
  const fulfillmentOrderItemId = '55555555-5555-4555-8555-555555555555';

  type Rows<T> = T[] & { limit: (count: number) => Promise<T[]>; orderBy: () => Rows<T> };
  function rows<T>(value: T[]): Rows<T> {
    const result = [...value] as Rows<T>;
    result.limit = (count: number) => Promise.resolve(result.slice(0, count));
    // getOne 이 최근 취소 요청 행을 정렬해 읽고(`.orderBy().limit()`), 라인 수량 문은 정렬만 하고 그대로 기다린다
    // (`.orderBy()`) — 이 가짜는 정렬하지 않고 같은 배열을 돌려준다
    result.orderBy = () => result;
    return result;
  }

  function makeService(
    options: {
      fulfillmentOrders?: Array<Record<string, any>>;
      fulfillmentOrderItems?: Array<Record<string, any>>;
      fulfillmentOrderCreationBacklogs?: Array<Record<string, any>>;
      lineOverrides?: { almondDesignId?: string; exchangeReturnLineId?: string | null };
      afterBoxingHistory?: boolean;
    } = {},
  ) {
    const state = {
      salesOrders: [
        {
          id: salesOrderId,
          status: 'confirmed',
          salesChannel: 'medusa',
          channelOrderId: 'medusa_order_partial_1',
          shippingAddress: {},
          orderDate: new Date('2026-05-30T00:00:00.000Z'),
        },
      ] as Array<Record<string, any>>,
      salesOrderLines: [
        {
          id: salesOrderLineId,
          salesOrderId,
          variantId: '77777777-7777-4777-8777-777777777777',
          productName: 'Accepted Product',
          quantity: 3,
          unitPrice: 5000,
          totalPrice: 15000,
          // 실제 행은 언제나 이 칸을 갖는다 — 교환 줄 판정은 칸이 없으면 멈춘다(K8 PR11)
          exchangeReturnLineId: null,
          ...options.lineOverrides,
        },
      ] as Array<Record<string, any>>,
      fulfillmentOrders:
        options.fulfillmentOrders ??
        ([
          {
            id: fulfillmentOrderId,
            salesOrderId,
            status: 'ready',
            totalItems: 1,
            totalQty: 3,
            totalReservedQty: 3,
            canceledAt: null,
          },
        ] as Array<Record<string, any>>),
      fulfillmentOrderItems:
        options.fulfillmentOrderItems ??
        ([
          {
            id: fulfillmentOrderItemId,
            fulfillmentOrderId,
            salesOrderId,
            salesOrderLineId,
            skuId: '88888888-8888-4888-8888-888888888888',
            qty: 3,
            reservedQty: 3,
            shippedQty: 0,
            status: 'pending',
          },
        ] as Array<Record<string, any>>),
      fulfillmentOrderCreationBacklogs: options.fulfillmentOrderCreationBacklogs ?? ([] as Array<Record<string, any>>),
      salesOrderCancellations: [] as Array<Record<string, any>>,
      salesOrderCancellationLines: [] as Array<Record<string, any>>,
      businessLinks: [] as Array<Record<string, any>>,
    };

    // 라인 수량 문(readLineQuantities)의 가짜 — 쓰기 문이 이 목에 넣은 취소 라인 행을 라인별·갈래별로 합한다 (K6 PR2a)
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
      if (table === wmsTables.salesOrderLines && selection && 'canceled' in selection) return lineQuantityRows();
      if (table === wmsTables.salesOrderLines) return state.salesOrderLines;
      if (table === wmsTables.salesOrderCancellationLines) return state.salesOrderCancellationLines;
      if (table === wmsTables.fulfillmentOrders) return state.fulfillmentOrders;
      if (table === wmsTables.fulfillmentOrderItems) return state.fulfillmentOrderItems;
      if (table === wmsTables.fulfillmentOrderCreationBacklogs) return state.fulfillmentOrderCreationBacklogs;
      // 전체취소 존재 확인(`select({ id })`)만 full 로 거른다 — effects 만 읽는 엔진 문맥은 모든 scope 를 본다
      if (
        table === wmsTables.salesOrderCancellations &&
        selection &&
        Object.keys(selection).length === 1 &&
        'id' in selection
      ) {
        return state.salesOrderCancellations.filter((row) => row.cancellationScope === 'full');
      }
      if (table === wmsTables.salesOrderCancellations) return state.salesOrderCancellations;
      if (table === wmsTables.businessLinks) return state.businessLinks;
      return [];
    };

    const tx: any = {
      execute: jest.fn().mockResolvedValue(options.afterBoxingHistory ? [{ id: 'shipment-1' }] : []),
      select: jest.fn((selection?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          const chain: { innerJoin: () => unknown; where: () => unknown } = {
            innerJoin: () => chain,
            where: () => rows(selectRowsFor(table, selection)),
          };
          return chain;
        },
      })),
      update: jest.fn((table: unknown) => ({
        set: (set: Record<string, unknown>) => ({
          where: () => {
            // FO·FOI·예약은 출고 모듈 명령(`fakeUnboxedDemand`)만 쓴다 — 판매주문이 직접 쓰면 여기서 터진다(K7 PR3)
            if (
              table === wmsTables.fulfillmentOrderItems ||
              table === wmsTables.fulfillmentOrders ||
              table === wmsTables.stockReservations
            ) {
              throw new Error('SalesOrdersService must not write fulfillment tables directly');
            }
            if (table === wmsTables.fulfillmentOrderCreationBacklogs) {
              state.fulfillmentOrderCreationBacklogs = state.fulfillmentOrderCreationBacklogs.map((row) => ({
                ...row,
                ...set,
              }));
            }
            return [];
          },
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, any> | Array<Record<string, any>>) => {
          const insertedValues = Array.isArray(values) ? values : [values];
          if (table === wmsTables.salesOrderCancellations) {
            const inserted = insertedValues.map((value, index) => ({
              ...value,
              // 서비스가 먼저 정한 id(출고 명령에 넘긴 값)는 여기서 무시한다 — 이 더블은 순번 id 로 단정한다
              id: `cancellation-${state.salesOrderCancellations.length + index + 1}`,
              createdAt: new Date('2026-05-30T01:00:00.000Z'),
              updatedAt: new Date('2026-05-30T01:00:00.000Z'),
            }));
            state.salesOrderCancellations.push(...inserted);
            return { returning: jest.fn().mockResolvedValue(inserted) };
          }
          if (table === wmsTables.salesOrderCancellationLines) {
            state.salesOrderCancellationLines.push(...insertedValues);
            return Promise.resolve();
          }
          if (table === wmsTables.businessLinks) {
            const inserted = insertedValues.map((value, index) => ({
              id: `business-link-${state.businessLinks.length + index + 1}`,
              ...value,
              createdAt: new Date(`2026-05-30T01:0${state.businessLinks.length + index}:00.000Z`),
              updatedAt: new Date(`2026-05-30T01:0${state.businessLinks.length + index}:00.000Z`),
            }));
            state.businessLinks.push(...inserted);
            return Promise.resolve();
          }
          return { returning: jest.fn().mockResolvedValue([]) };
        },
      })),
    };

    const db = {
      db: { ...tx, transaction: jest.fn((fn) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const unboxedDemand = fakeUnboxedDemand(state);
    const service = new SalesOrdersService(
      db as any,
      outbox as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      outbox as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      unboxedDemand as any,
      {} as any,
      {} as any,
      undefined,
      undefined,
      undefined,
      // 생성자 파라미터가 ModuleRef 라 최소 더블(get 만)을 넘긴다
      options.afterBoxingHistory ? ({ get: () => ({}) } as any) : undefined,
    );

    return { service, state, tx, outbox, unboxedDemand };
  }

  it('교환 줄 칸(exchangeReturnLineId)을 고르지 않은 줄이면 «교환 아님»으로 새지 않고 멈춘다 (K8 PR11)', async () => {
    const { service, state, unboxedDemand } = makeService({ lineOverrides: { exchangeReturnLineId: undefined } });
    const originalLines = state.salesOrderLines.map((line) => ({ ...line }));

    await expect(
      service.cancel(salesOrderId, {
        lines: [{ salesOrderLineId, quantity: 1 }],
        reasonCode: 'CUSTOMER_REQUEST',
        cancelledBy: 'admin-1',
        occurredAt: '2026-05-30T01:00:00.000Z',
      }),
    ).rejects.toThrow('sales order line was read without exchange_return_line_id');
    expect(state.salesOrderLines).toEqual(originalLines);
    expect(unboxedDemand.reduce).not.toHaveBeenCalled();
  });

  it('records a line-scoped cancellation, reduces ready fulfillment demand through the unboxed command, and links refund', async () => {
    const { service, state, tx, outbox, unboxedDemand } = makeService();
    const originalLines = state.salesOrderLines.map((line) => ({ ...line }));

    const updated = await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 1 }],
      reasonCode: 'CUSTOMER_REQUEST',
      cancelledBy: 'admin-1',
      walletRefund: {
        externalRef: 'wallet:refund:rf_partial_1',
        amount: 5000,
        currency: 'KRW',
        refundStatus: 'PENDING',
      },
      occurredAt: '2026-05-30T01:00:00.000Z',
    });

    expect(state.salesOrders[0].status).toBe('confirmed');
    expect(state.salesOrderLines).toEqual(originalLines);
    // D3 — qty 를 깎지 않고 canceledQty 를 올린다. FO totalQty 는 그대로(상자 후 취소와 같다)
    expect(state.fulfillmentOrderItems[0]).toMatchObject({
      id: fulfillmentOrderItemId,
      qty: 3,
      canceledQty: 1,
      status: 'pending',
    });
    // FO status 는 출고 명령의 투영이다 — 이 더블은 투영하지 않으니 여기서 단정하지 않는다(통합 스펙이 고정)
    expect(state.fulfillmentOrders[0]).toMatchObject({ totalQty: 3 });
    // 요청 전체에 한 번, 잠근 뒤에
    expect(unboxedDemand.lockForCancellation).toHaveBeenCalledWith(salesOrderId, tx);
    expect(unboxedDemand.reduce).toHaveBeenCalledTimes(1);
    expect(unboxedDemand.reduce).toHaveBeenCalledWith(salesOrderId, [{ fulfillmentOrderItemId, qty: 1 }], tx);
    expect(state.salesOrderCancellations).toEqual([
      expect.objectContaining({
        id: 'cancellation-1',
        salesOrderId,
        cancellationScope: 'partial',
        reasonCode: 'CUSTOMER_REQUEST',
        metadata: expect.not.objectContaining({ cancelledLines: expect.anything() }),
        effects: expect.arrayContaining([
          expect.objectContaining({
            type: 'adjusted_fulfillment_order_item',
            targetType: 'fulfillment_order_item',
            targetId: fulfillmentOrderItemId,
            // N15 — 새 표현의 키. 예약 키는 없다(상자 전 수요엔 예약이 없다)
            metadata: {
              fulfillmentOrderId,
              salesOrderLineId,
              skuId: '88888888-8888-4888-8888-888888888888',
              qty: 3,
              previousCanceledQty: 0,
              newCanceledQty: 1,
              quantityDelta: -1,
              previousStatus: 'pending',
              newStatus: 'pending',
            },
          }),
          expect.objectContaining({
            type: 'linked_wallet_refund',
            targetType: 'wallet_refund',
            targetExternalRef: 'wallet:refund:rf_partial_1',
          }),
        ]),
      }),
    ]);
    // K6 PR6 — 취소 라인은 metadata 가 아니라 라인 행으로만 남는다.
    expect(state.salesOrderCancellationLines).toEqual(
      expect.arrayContaining([expect.objectContaining({ salesOrderLineId, quantity: 1 })]),
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'SalesOrderCancelled',
        payload: expect.objectContaining({
          orderId: salesOrderId,
          channelOrderId: 'medusa_order_partial_1',
          reason: 'CUSTOMER_REQUEST',
          cancelledBy: 'admin-1',
          cancellationScope: 'partial',
          cancelledLines: [{ salesOrderLineId, quantity: 1 }],
          refundRequired: false,
          refundAmount: 5000,
        }),
      }),
      tx,
    );
    expect(updated?.businessTimeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relationName: 'opened_cancellation',
          linkedEntity: { type: 'order_cancellation', id: 'cancellation-1', externalRef: null },
          metadata: expect.objectContaining({ cancellationScope: 'partial' }),
        }),
        expect.objectContaining({
          relationName: 'cancellation_adjusted_fulfillment_order_item',
          linkedEntity: { type: 'fulfillment_order_item', id: fulfillmentOrderItemId, externalRef: null },
        }),
        expect.objectContaining({
          relationName: 'cancellation_linked_wallet_refund',
          linkedEntity: { type: 'wallet_refund', id: null, externalRef: 'wallet:refund:rf_partial_1' },
          effectStatus: { owner: 'wallet', value: 'PENDING' },
        }),
      ]),
    );
  });

  it('cancels an outsourced line with no fulfillment item as no physical adjustment', async () => {
    const { service, state } = makeService({
      fulfillmentOrders: [],
      fulfillmentOrderItems: [],
      lineOverrides: { almondDesignId: '5a1d1d1d-0000-4000-8000-000000000001' },
      afterBoxingHistory: true,
    });

    await service.cancel(salesOrderId, { lines: [{ salesOrderLineId, quantity: 1 }], reasonCode: 'CUSTOMER_REQUEST' });

    expect(state.salesOrderCancellations[0].effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'no_physical_fulfillment_adjustment_required',
          targetId: salesOrderLineId,
          metadata: { cancelledQuantity: 1, fulfillmentKind: 'outsourced' },
        }),
      ]),
    );
  });

  it('rejects an explicit empty line array instead of falling through to full cancellation', async () => {
    const { service, state, outbox } = makeService();

    await expect(service.cancel(salesOrderId, { lines: [] })).rejects.toThrow(
      'Partial cancellation lines cannot be empty',
    );

    expect(state.salesOrders[0].status).toBe('confirmed');
    expect(state.salesOrderCancellations).toHaveLength(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('records backlog quantity reduction instead of no-physical adjustment when FO creation is still pending', async () => {
    const backlogId = '99999999-9999-4999-8999-999999999999';
    const { service, state } = makeService({
      fulfillmentOrders: [],
      fulfillmentOrderItems: [],
      fulfillmentOrderCreationBacklogs: [
        {
          id: backlogId,
          salesOrderId,
          status: 'awaiting_matching',
        },
      ],
    });

    await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 1 }],
      reasonCode: 'CUSTOMER_REQUEST',
    });

    expect(state.salesOrderCancellations[0]).toMatchObject({
      cancellationScope: 'partial',
      effects: expect.arrayContaining([
        expect.objectContaining({
          type: 'reduced_pending_fulfillment_quantity',
          targetType: 'fulfillment_order_creation_backlog',
          targetId: backlogId,
          metadata: expect.objectContaining({
            salesOrderLineId,
            cancelledQuantity: 1,
            backlogStatus: 'awaiting_matching',
          }),
        }),
      ]),
    });
    expect(state.salesOrderCancellations[0].effects).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'no_physical_fulfillment_adjustment_required' })]),
    );
    expect(state.fulfillmentOrderCreationBacklogs[0]).toMatchObject({
      id: backlogId,
      status: 'pending',
      waitingVariantIds: [],
      failureReason: null,
      failureDetails: null,
      lockedAt: null,
    });
  });

  it('records post-shipment cancellation handoff without rewriting shipped fulfillment evidence', async () => {
    const { service, state, outbox } = makeService({
      fulfillmentOrders: [
        {
          id: fulfillmentOrderId,
          salesOrderId,
          status: 'shipped',
          totalItems: 1,
          totalQty: 3,
          totalReservedQty: 0,
          canceledAt: null,
        },
      ],
      fulfillmentOrderItems: [
        {
          id: fulfillmentOrderItemId,
          fulfillmentOrderId,
          salesOrderId,
          salesOrderLineId,
          skuId: '88888888-8888-4888-8888-888888888888',
          qty: 3,
          reservedQty: 0,
          shippedQty: 3,
          status: 'ready',
        },
      ],
    });
    const originalFulfillmentOrder = { ...state.fulfillmentOrders[0] };
    const originalFulfillmentOrderItem = { ...state.fulfillmentOrderItems[0] };

    const updated = await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 1 }],
      reasonCode: 'CUSTOMER_REQUEST',
      postShipmentHandoff: {
        type: 'return',
        externalRef: 'return:request:ret_partial_1',
        status: 'requested',
      },
      walletRefund: {
        externalRef: 'wallet:refund:rf_partial_shipped_1',
        amount: 5000,
        currency: 'KRW',
        refundStatus: 'PENDING',
      },
    });

    expect(state.fulfillmentOrders[0]).toEqual(originalFulfillmentOrder);
    expect(state.fulfillmentOrderItems[0]).toEqual(originalFulfillmentOrderItem);
    expect(state.salesOrderCancellations).toEqual([
      expect.objectContaining({
        cancellationScope: 'partial',
        metadata: expect.not.objectContaining({ cancelledLines: expect.anything() }),
        effects: expect.arrayContaining([
          expect.objectContaining({
            type: 'preserved_shipped_fulfillment_order_item',
            targetType: 'fulfillment_order_item',
            targetId: fulfillmentOrderItemId,
            metadata: expect.objectContaining({
              fulfillmentOrderId,
              salesOrderLineId,
              affectedShippedQuantity: 1,
              shippedQty: 3,
              preservationPolicy: 'do_not_reduce_or_rewrite_shipped_fulfillment_evidence',
            }),
          }),
          expect.objectContaining({
            type: 'linked_post_shipment_return_handoff',
            targetType: 'return_handoff',
            targetExternalRef: 'return:request:ret_partial_1',
            metadata: expect.objectContaining({
              handoffType: 'return',
              owner: 'logistics',
              returnStatus: 'requested',
              affectedShippedQuantity: 1,
            }),
          }),
          expect.objectContaining({
            type: 'linked_wallet_refund',
            targetType: 'wallet_refund',
            targetExternalRef: 'wallet:refund:rf_partial_shipped_1',
            metadata: expect.objectContaining({
              refundStatus: 'PENDING',
            }),
          }),
        ]),
      }),
    ]);
    // K6 PR6 — 취소 라인은 metadata 가 아니라 라인 행으로만 남는다.
    expect(state.salesOrderCancellationLines).toEqual(
      expect.arrayContaining([expect.objectContaining({ salesOrderLineId, quantity: 1 })]),
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'SalesOrderCancelled',
        payload: expect.objectContaining({
          orderId: salesOrderId,
          cancellationScope: 'partial',
          cancelledLines: [{ salesOrderLineId, quantity: 1 }],
          refundRequired: false,
          refundAmount: 5000,
        }),
      }),
      expect.anything(),
    );
    expect(updated?.businessTimeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relationName: 'cancellation_preserved_shipped_fulfillment_order_item',
          linkedEntity: { type: 'fulfillment_order_item', id: fulfillmentOrderItemId, externalRef: null },
          metadata: expect.objectContaining({
            reason: 'affected_quantity_already_shipped',
          }),
        }),
        expect.objectContaining({
          relationName: 'cancellation_linked_post_shipment_return_handoff',
          linkedEntity: { type: 'return_handoff', id: null, externalRef: 'return:request:ret_partial_1' },
          effectStatus: { owner: 'logistics', value: 'requested' },
        }),
        expect.objectContaining({
          relationName: 'cancellation_linked_wallet_refund',
          linkedEntity: { type: 'wallet_refund', id: null, externalRef: 'wallet:refund:rf_partial_shipped_1' },
          effectStatus: { owner: 'wallet', value: 'PENDING' },
        }),
      ]),
    );
  });

  it('allows subsequent post-shipment partial cancellations on the same shipped line', async () => {
    const { service, state, outbox } = makeService({
      fulfillmentOrders: [
        {
          id: fulfillmentOrderId,
          salesOrderId,
          status: 'shipped',
          totalItems: 1,
          totalQty: 3,
          totalReservedQty: 0,
          canceledAt: null,
        },
      ],
      fulfillmentOrderItems: [
        {
          id: fulfillmentOrderItemId,
          fulfillmentOrderId,
          salesOrderId,
          salesOrderLineId,
          skuId: '88888888-8888-4888-8888-888888888888',
          qty: 3,
          reservedQty: 0,
          shippedQty: 3,
          status: 'shipped',
        },
      ],
    });
    const originalFulfillmentOrder = { ...state.fulfillmentOrders[0] };
    const originalFulfillmentOrderItem = { ...state.fulfillmentOrderItems[0] };

    await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 1 }],
      reasonCode: 'CUSTOMER_REQUEST',
      postShipmentHandoff: {
        type: 'return',
        externalRef: 'return:request:ret_partial_1',
        status: 'requested',
      },
    });

    await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 1 }],
      reasonCode: 'CUSTOMER_REQUEST',
      postShipmentHandoff: {
        type: 'return',
        externalRef: 'return:request:ret_partial_2',
        status: 'requested',
      },
    });

    expect(state.fulfillmentOrders[0]).toEqual(originalFulfillmentOrder);
    expect(state.fulfillmentOrderItems[0]).toEqual(originalFulfillmentOrderItem);
    expect(state.salesOrderCancellations).toHaveLength(2);
    expect(state.salesOrderCancellations[1]).toEqual(
      expect.objectContaining({
        id: 'cancellation-2',
        cancellationScope: 'partial',
        metadata: expect.not.objectContaining({ cancelledLines: expect.anything() }),
        effects: expect.arrayContaining([
          expect.objectContaining({
            type: 'preserved_shipped_fulfillment_order_item',
            targetId: fulfillmentOrderItemId,
            metadata: expect.objectContaining({
              affectedShippedQuantity: 1,
              previouslyPreservedShippedQuantity: 1,
              shippedQty: 3,
            }),
          }),
          expect.objectContaining({
            type: 'linked_post_shipment_return_handoff',
            targetExternalRef: 'return:request:ret_partial_2',
          }),
        ]),
      }),
    );
    // K6 PR6 — 취소 라인은 metadata 가 아니라 라인 행으로만 남는다.
    expect(state.salesOrderCancellationLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ salesOrderLineId, quantity: 1, cancellationId: 'cancellation-2' }),
      ]),
    );
    expect(outbox.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: 'SalesOrderCancelled',
        payload: expect.objectContaining({
          orderId: salesOrderId,
          cancellationScope: 'partial',
          cancelledLines: [{ salesOrderLineId, quantity: 1 }],
          refundRequired: false,
        }),
      }),
      expect.anything(),
    );
  });

  // P7(K6 PR2b) — 상자 전 엔진의 출고 수량은 FOI shipped_qty 하나다. FO shipped_at 으로 FOI 전량을 출고로 보던 대체는 지웠다.
  it.each([
    { name: 'without item shipped quantity', shippedQty: 0 },
    { name: 'with a partial item shipped quantity', shippedQty: 1 },
  ])('ignores the fulfillment order shipped timestamp $name (P7)', async ({ shippedQty }) => {
    const { service, state } = makeService({
      fulfillmentOrders: [
        {
          id: fulfillmentOrderId,
          salesOrderId,
          status: 'ready',
          shippedAt: new Date('2026-05-30T02:00:00.000Z'),
          totalItems: 1,
          totalQty: 3,
          totalReservedQty: 0,
          canceledAt: null,
        },
      ],
      fulfillmentOrderItems: [
        {
          id: fulfillmentOrderItemId,
          fulfillmentOrderId,
          salesOrderId,
          salesOrderLineId,
          skuId: '88888888-8888-4888-8888-888888888888',
          qty: 3,
          reservedQty: 0,
          pickedQty: 0,
          shippedQty,
          status: 'pending',
        },
      ],
    });

    await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 1 }],
      reasonCode: 'CUSTOMER_REQUEST',
      postShipmentHandoff: { type: 'return', externalRef: 'return:request:ret_fo_level_shipped', status: 'requested' },
    });

    // 안 나간 몫(3 − shipped)이 1 이상이므로 출고 전 취소로 FOI 수요를 줄인다 — 보존·후속 인계 효과가 없다
    expect(state.fulfillmentOrderItems[0]).toMatchObject({ qty: 3, canceledQty: 1, shippedQty });
    const [cancellation] = state.salesOrderCancellations;
    const effectTypes = (cancellation.effects as Array<{ type: string }>).map((effect) => effect.type);
    expect(effectTypes).toContain('adjusted_fulfillment_order_item');
    expect(effectTypes).not.toContain('preserved_shipped_fulfillment_order_item');
    expect(effectTypes).not.toContain('linked_post_shipment_return_handoff');
  });

  it('rejects non-UUID post-shipment handoff IDs before business link insert', async () => {
    const { service, state, outbox } = makeService({
      fulfillmentOrders: [
        {
          id: fulfillmentOrderId,
          salesOrderId,
          status: 'shipped',
          totalItems: 1,
          totalQty: 3,
          totalReservedQty: 0,
          canceledAt: null,
        },
      ],
      fulfillmentOrderItems: [
        {
          id: fulfillmentOrderItemId,
          fulfillmentOrderId,
          salesOrderId,
          salesOrderLineId,
          skuId: '88888888-8888-4888-8888-888888888888',
          qty: 3,
          reservedQty: 0,
          shippedQty: 3,
          status: 'shipped',
        },
      ],
    });

    await expect(
      service.cancel(salesOrderId, {
        lines: [{ salesOrderLineId, quantity: 1 }],
        reasonCode: 'CUSTOMER_REQUEST',
        postShipmentHandoff: {
          type: 'return',
          id: 'ret_123',
          status: 'requested',
        },
      }),
    ).rejects.toThrow('postShipmentHandoff.id must be a UUID');

    expect(state.salesOrderCancellations).toHaveLength(0);
    expect(state.businessLinks).toHaveLength(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('rejects partial cancellation that would reduce fulfillment quantity below picked quantity', async () => {
    const { service, state, outbox } = makeService({
      fulfillmentOrders: [
        {
          id: fulfillmentOrderId,
          salesOrderId,
          // 'picking' 은 fulfillment_status enum 에 없다(N12) — 취소 가능한 ready 에서 FOI 피킹 수량이 막는지 본다
          status: 'ready',
          totalItems: 1,
          totalQty: 3,
          totalReservedQty: 3,
          canceledAt: null,
        },
      ],
      fulfillmentOrderItems: [
        {
          id: fulfillmentOrderItemId,
          fulfillmentOrderId,
          salesOrderId,
          salesOrderLineId,
          skuId: '88888888-8888-4888-8888-888888888888',
          qty: 3,
          reservedQty: 3,
          pickedQty: 3,
          shippedQty: 0,
          status: 'picking',
        },
      ],
    });

    await expect(
      service.cancel(salesOrderId, {
        lines: [{ salesOrderLineId, quantity: 1 }],
        reasonCode: 'CUSTOMER_REQUEST',
      }),
    ).rejects.toThrow('이미 피킹 또는 출고 처리된 상태입니다');

    expect(state.fulfillmentOrderItems[0]).toMatchObject({
      qty: 3,
      pickedQty: 3,
      reservedQty: 3,
    });
    expect(state.salesOrderCancellations).toHaveLength(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('allows reducing only unpicked fulfillment quantity and preserves picked quantity invariants', async () => {
    const { service, state } = makeService({
      fulfillmentOrders: [
        {
          id: fulfillmentOrderId,
          salesOrderId,
          // 'picking' 은 fulfillment_status enum 에 없다(N12) — 취소 가능한 ready 에서 FOI 피킹 수량이 막는지 본다
          status: 'ready',
          totalItems: 1,
          totalQty: 3,
          totalReservedQty: 3,
          canceledAt: null,
        },
      ],
      fulfillmentOrderItems: [
        {
          id: fulfillmentOrderItemId,
          fulfillmentOrderId,
          salesOrderId,
          salesOrderLineId,
          skuId: '88888888-8888-4888-8888-888888888888',
          qty: 3,
          reservedQty: 3,
          pickedQty: 1,
          shippedQty: 0,
          status: 'picking',
        },
      ],
    });

    await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 2 }],
      reasonCode: 'CUSTOMER_REQUEST',
    });

    expect(state.fulfillmentOrderItems[0]).toMatchObject({
      qty: 3,
      canceledQty: 2,
      pickedQty: 1,
      status: 'picking',
    });
    expect(state.fulfillmentOrders[0]).toMatchObject({ totalQty: 3 });
  });

  it('reduces only the unshipped demand of a partially shipped item', async () => {
    const { service, state } = makeService({
      fulfillmentOrders: [
        {
          id: fulfillmentOrderId,
          salesOrderId,
          status: 'ready',
          totalItems: 1,
          totalQty: 3,
          totalReservedQty: 2,
          canceledAt: null,
        },
      ],
      fulfillmentOrderItems: [
        {
          id: fulfillmentOrderItemId,
          fulfillmentOrderId,
          salesOrderId,
          salesOrderLineId,
          skuId: '88888888-8888-4888-8888-888888888888',
          qty: 3,
          reservedQty: 2,
          pickedQty: 0,
          shippedQty: 1,
          status: 'pending',
        },
      ],
    });

    await service.cancel(salesOrderId, {
      lines: [{ salesOrderLineId, quantity: 1 }],
      reasonCode: 'CUSTOMER_REQUEST',
    });

    expect(state.fulfillmentOrderItems[0]).toMatchObject({ qty: 3, canceledQty: 1, shippedQty: 1 });
    expect(state.fulfillmentOrders[0]).toMatchObject({ totalQty: 3 });
  });
});

describe('SalesOrderAmendmentsService.create', () => {
  const salesOrderId = '33333333-3333-4333-8333-333333333333';
  const lineId = '44444444-4444-4444-8444-444444444444';
  const amendmentId = '55555555-5555-4555-8555-555555555555';

  function rows<T>(
    value: T[],
  ): T[] & { limit: (count: number) => Promise<T[]>; orderBy: () => T[] & { limit: (count: number) => Promise<T[]> } } {
    const result = [...value] as T[] & {
      limit: (count: number) => Promise<T[]>;
      orderBy: () => T[] & { limit: (count: number) => Promise<T[]> };
    };
    result.limit = (count: number) => Promise.resolve(result.slice(0, count));
    // getOne 이 최근 취소 요청 행을 정렬해 읽는다 — 이 가짜는 정렬하지 않는다
    result.orderBy = () => result;
    return result;
  }

  function makeService() {
    const now = new Date('2026-05-30T05:30:00.000Z');
    const state = {
      salesOrders: [{ id: salesOrderId, status: 'confirmed' }],
      salesOrderLines: [
        {
          id: lineId,
          salesOrderId,
          variantId: '66666666-6666-4666-8666-666666666666',
          productName: 'Accepted Product',
          quantity: 2,
          unitPrice: 5000,
          totalPrice: 10000,
        },
      ] as Array<Record<string, any>>,
      salesOrderAmendments: [] as Array<Record<string, any>>,
      businessLinks: [] as Array<Record<string, any>>,
    };

    const selectRowsFor = (table: unknown) => {
      if (table === wmsTables.salesOrders) return state.salesOrders;
      if (table === wmsTables.salesOrderLines) return state.salesOrderLines;
      if (table === wmsTables.salesOrderAmendments) return state.salesOrderAmendments;
      return [];
    };

    const tx: any = {
      select: jest.fn(() => ({
        from: (table: unknown) => ({
          where: () => rows(selectRowsFor(table)),
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, any>) => {
          if (table === wmsTables.salesOrderAmendments) {
            const row = {
              id: amendmentId,
              ...values,
              occurredAt: values.occurredAt ?? now,
              createdAt: now,
              updatedAt: now,
            };
            state.salesOrderAmendments.push(row);
            return { returning: jest.fn().mockResolvedValue([row]) };
          }
          if (table === wmsTables.businessLinks) {
            state.businessLinks.push({ id: 'business-link-1', ...values });
            return Promise.resolve();
          }
          return { returning: jest.fn().mockResolvedValue([]) };
        },
      })),
      update: jest.fn(),
    };

    const db = {
      db: { ...tx, transaction: jest.fn((fn) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const service = new SalesOrderAmendmentsService(db as any);

    return { service, state, tx };
  }

  it('records typed deltas and links the amendment without mutating original SalesOrder lines', async () => {
    const { service, state, tx } = makeService();
    const originalLines = state.salesOrderLines.map((line) => ({ ...line }));

    const amendment = await service.create({
      salesOrderId,
      amendmentKind: 'commercial',
      decision: 'approved',
      reasonCode: 'CS_PRODUCT_SWAP',
      deltas: [
        {
          type: 'quantity_correction',
          salesOrderLineId: lineId,
          quantityDelta: -1,
          reason: 'Customer requested quantity correction',
        },
      ],
    });

    expect(amendment).toMatchObject({
      id: amendmentId,
      salesOrderId,
      amendmentKind: 'commercial',
      decision: 'approved',
      deltas: [expect.objectContaining({ type: 'quantity_correction', salesOrderLineId: lineId })],
    });
    expect(state.salesOrderLines).toEqual(originalLines);
    expect(tx.update).not.toHaveBeenCalled();
    expect(state.businessLinks).toEqual([
      expect.objectContaining({
        sourceType: 'sales_order',
        sourceId: salesOrderId,
        targetType: 'sales_order_amendment',
        targetId: amendmentId,
        relationName: 'opened_amendment',
        metadata: expect.objectContaining({
          amendmentKind: 'commercial',
          deltaTypes: ['quantity_correction'],
        }),
      }),
    ]);
  });

  it('rejects commercial deltas in fulfillment-only amendments', async () => {
    const { service } = makeService();

    await expect(
      service.create({
        salesOrderId,
        amendmentKind: 'fulfillment_only',
        deltas: [
          {
            type: 'amount_correction',
            amountDelta: -1000,
          },
        ],
      }),
    ).rejects.toThrow('fulfillment_only amendments cannot include amount_correction deltas');
  });

  it('rejects commercial fields on fulfillment-only correction deltas', async () => {
    const { service } = makeService();

    await expect(
      service.create({
        salesOrderId,
        amendmentKind: 'fulfillment_only',
        deltas: [
          {
            type: 'fulfillment_only_correction',
            fulfillmentInstruction: 'Ship the accepted line separately',
            amountDelta: -1000,
          },
        ],
      }),
    ).rejects.toThrow('fulfillment_only amendments cannot include commercial fields: amountDelta');
  });
});

describe('SalesOrdersService business links', () => {
  const salesOrderId = '33333333-3333-4333-8333-333333333333';
  const amendmentId = '44444444-4444-4444-8444-444444444444';
  const cancellationId = '55555555-5555-4555-8555-555555555555';

  function rows<T>(
    value: T[],
  ): T[] & { limit: (count: number) => Promise<T[]>; orderBy: () => T[] & { limit: (count: number) => Promise<T[]> } } {
    const result = [...value] as T[] & {
      limit: (count: number) => Promise<T[]>;
      orderBy: () => T[] & { limit: (count: number) => Promise<T[]> };
    };
    result.limit = (count: number) => Promise.resolve(result.slice(0, count));
    // getOne 이 최근 취소 요청 행을 정렬해 읽는다 — 이 가짜는 정렬하지 않는다
    result.orderBy = () => result;
    return result;
  }

  function makeService() {
    const state = {
      salesOrders: [
        {
          id: salesOrderId,
          status: 'confirmed',
          salesChannel: 'medusa',
          channelOrderId: 'medusa_order_2',
          shippingAddress: {},
          orderDate: new Date('2026-05-30T00:00:00.000Z'),
        },
      ] as Array<Record<string, any>>,
      salesOrderLines: [] as Array<Record<string, any>>,
      salesOrderAmendments: [{ id: amendmentId, salesOrderId }] as Array<Record<string, any>>,
      salesOrderCancellations: [{ id: cancellationId, salesOrderId }] as Array<Record<string, any>>,
      businessLinks: [] as Array<Record<string, any>>,
    };

    const selectRowsFor = (table: unknown) => {
      if (table === wmsTables.salesOrders) return state.salesOrders;
      if (table === wmsTables.salesOrderLines) return state.salesOrderLines;
      if (table === wmsTables.salesOrderAmendments) return state.salesOrderAmendments;
      if (table === wmsTables.salesOrderCancellations) return state.salesOrderCancellations;
      if (table === wmsTables.businessLinks) return state.businessLinks;
      return [];
    };

    const tx: any = {
      // getOne 이 출고 단계를 raw SQL 한 번으로 읽는다 — 행이 없으면 중립값으로 떨어진다
      execute: jest.fn().mockResolvedValue([]),
      select: jest.fn(() => ({
        from: (table: unknown) => ({
          where: () => {
            const result = rows(selectRowsFor(table));
            // 이 가짜는 where 를 무시한다 — getOne 의 «최근 취소 요청» 조회에는 요청 행이 없는 것으로 답한다
            if (table === wmsTables.salesOrderAmendments) result.orderBy = () => rows([]);
            return result;
          },
        }),
      })),
      insert: jest.fn((table: unknown) => ({
        values: (values: Record<string, unknown>) => ({
          returning: () => {
            if (table !== wmsTables.businessLinks) return [];
            const inserted = {
              id: `business-link-${state.businessLinks.length + 1}`,
              ...values,
              createdAt: new Date(`2026-05-30T00:0${state.businessLinks.length}:00.000Z`),
              updatedAt: new Date(`2026-05-30T00:0${state.businessLinks.length}:00.000Z`),
            };
            state.businessLinks.push(inserted);
            return [inserted];
          },
        }),
      })),
    };

    const db = {
      db: { ...tx, transaction: jest.fn((fn) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const service = new SalesOrdersService(
      db as any,
      {} as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      {} as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      {} as any,
      {} as any,
      {} as any,
    );

    return { service, state, tx };
  }

  it('links different entity types to the same SalesOrder without foreign-key ownership', async () => {
    const { service, state } = makeService();

    await service.createBusinessLink(salesOrderId, {
      relationName: 'opened_amendment',
      target: { type: 'sales_order_amendment', id: amendmentId },
      occurredAt: '2026-05-30T01:00:00.000Z',
      metadata: { reason: 'customer_request' },
    });
    await service.createBusinessLink(salesOrderId, {
      relationName: 'caused_refund',
      target: { type: 'wallet_refund', externalRef: 'wallet:refund:rf_123' },
      occurredAt: '2026-05-30T02:00:00.000Z',
      metadata: { amount: 3000 },
    });

    expect(state.businessLinks).toHaveLength(2);
    expect(state.businessLinks[0]).toMatchObject({
      sourceType: 'sales_order',
      sourceId: salesOrderId,
      targetType: 'sales_order_amendment',
      targetId: amendmentId,
      targetExternalRef: null,
    });
    expect(state.businessLinks[1]).toMatchObject({
      sourceType: 'sales_order',
      sourceId: salesOrderId,
      targetType: 'wallet_refund',
      targetId: null,
      targetExternalRef: 'wallet:refund:rf_123',
    });

    const detail = await service.getOne(salesOrderId);

    expect(detail?.businessTimeline).toEqual([
      expect.objectContaining({
        relationName: 'opened_amendment',
        direction: 'outbound',
        linkedEntity: { type: 'sales_order_amendment', id: amendmentId, externalRef: null },
      }),
      expect.objectContaining({
        relationName: 'caused_refund',
        direction: 'outbound',
        linkedEntity: { type: 'wallet_refund', id: null, externalRef: 'wallet:refund:rf_123' },
      }),
    ]);
  });

  it('주문 쓰기 경로에서는 정·역방향 CS 사례 연결을 모두 거절한다', async () => {
    const { service, state } = makeService();

    await expect(
      service.createBusinessLink(salesOrderId, {
        relationName: 'related_case',
        target: { type: 'cs_case', id: '33333333-3333-4333-8333-333333333333' },
      }),
    ).rejects.toThrow('CS 사례 연결은 CS 전용 경로에서만 할 수 있습니다.');

    await expect(
      service.createBusinessLink(salesOrderId, {
        relationName: 'related_case',
        source: { type: 'cs_case', externalRef: 'external-case' },
        target: { type: 'sales_order', id: salesOrderId },
      }),
    ).rejects.toThrow('CS 사례 연결은 CS 전용 경로에서만 할 수 있습니다.');

    expect(state.businessLinks).toHaveLength(0);
  });

  it('links a cancellation-caused Wallet refund into the SalesOrder timeline without owning Wallet data', async () => {
    const { service, state } = makeService();

    await service.createBusinessLink(salesOrderId, {
      source: { type: 'order_cancellation', id: cancellationId },
      relationName: 'caused_refund',
      target: { type: 'wallet_refund', externalRef: 'wallet:refund:rf_cancel_1' },
      occurredAt: '2026-05-30T03:00:00.000Z',
      metadata: { amount: 5000, currency: 'KRW', refundStatus: 'SUCCEEDED' },
    });

    expect(state.businessLinks).toEqual([
      expect.objectContaining({
        sourceType: 'order_cancellation',
        sourceId: cancellationId,
        targetType: 'wallet_refund',
        targetId: null,
        targetExternalRef: 'wallet:refund:rf_cancel_1',
      }),
    ]);

    const detail = await service.getOne(salesOrderId);

    expect(detail?.businessTimeline).toEqual([
      expect.objectContaining({
        relationName: 'caused_refund',
        direction: 'outbound',
        source: { type: 'order_cancellation', id: cancellationId, externalRef: null },
        linkedEntity: { type: 'wallet_refund', id: null, externalRef: 'wallet:refund:rf_cancel_1' },
        effectStatus: { owner: 'wallet', value: 'SUCCEEDED' },
      }),
    ]);
  });

  it('links an independent Wallet refund to a SalesOrder after creation for operator traceability', async () => {
    const { service, state } = makeService();

    await service.createBusinessLink(salesOrderId, {
      relationName: 'linked_independent_refund',
      target: { type: 'wallet_refund', externalRef: 'wallet:refund:rf_manual_1' },
      occurredAt: '2026-05-30T04:00:00.000Z',
      metadata: {
        amount: 1200,
        currency: 'KRW',
        refundStatus: 'PENDING',
        linkReason: 'operator_traceability',
      },
    });

    expect(state.businessLinks).toEqual([
      expect.objectContaining({
        sourceType: 'sales_order',
        sourceId: salesOrderId,
        targetType: 'wallet_refund',
        targetExternalRef: 'wallet:refund:rf_manual_1',
      }),
    ]);

    const detail = await service.getOne(salesOrderId);

    expect(detail?.businessTimeline).toEqual([
      expect.objectContaining({
        relationName: 'linked_independent_refund',
        direction: 'outbound',
        linkedEntity: { type: 'wallet_refund', id: null, externalRef: 'wallet:refund:rf_manual_1' },
        effectStatus: { owner: 'wallet', value: 'PENDING' },
        metadata: expect.objectContaining({ linkReason: 'operator_traceability' }),
      }),
    ]);
  });
});

// ─── Full cancel shipped evidence guards ──────────────────────────────────────

describe('SalesOrdersService.cancel full cancel shipped evidence guard', () => {
  const salesOrderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  type Rows<T> = T[] & { limit: (count: number) => Promise<T[]>; orderBy: () => Rows<T> };
  function rows<T>(value: T[]): Rows<T> {
    const result = [...value] as Rows<T>;
    result.limit = (count: number) => Promise.resolve(result.slice(0, count));
    // getOne 이 최근 취소 요청 행을 정렬해 읽고(`.orderBy().limit()`), 라인 수량 문은 정렬만 하고 그대로 기다린다
    // (`.orderBy()`) — 이 가짜는 정렬하지 않고 같은 배열을 돌려준다
    result.orderBy = () => result;
    return result;
  }

  function makeService(
    options: {
      foStatus?: string;
      foShippedAt?: Date | null;
      foiShippedQty?: number;
    } = {},
  ) {
    const { foStatus = 'ready', foShippedAt = null, foiShippedQty = 0 } = options;

    const fo = {
      id: 'fo-guard-1',
      salesOrderId,
      status: foStatus,
      shippedAt: foShippedAt,
      totalQty: 2,
      totalReservedQty: 2,
      canceledAt: null,
    };
    const foi = {
      id: 'foi-guard-1',
      fulfillmentOrderId: 'fo-guard-1',
      salesOrderId,
      salesOrderLineId: 'sol-guard-1',
      skuId: 'sku-guard-1',
      qty: 2,
      reservedQty: 2,
      shippedQty: foiShippedQty,
      status: 'ready',
    };

    const selectRowsFor = (table: unknown, selection?: Record<string, unknown>): any[] => {
      if (table === wmsTables.salesOrderLines && selection && 'canceled' in selection) {
        return uncancelledLineQuantityRows([{ id: 'sol-guard-1', quantity: 2 }]);
      }
      if (table === wmsTables.salesOrders) {
        return [
          {
            id: salesOrderId,
            status: 'confirmed',
            salesChannel: 'medusa',
            channelOrderId: 'ch-1',
            shippingAddress: {},
            orderDate: new Date(),
          },
        ];
      }
      if (table === wmsTables.salesOrderCancellations) return [];
      if (table === wmsTables.salesOrderLines) return [{ id: 'sol-guard-1', salesOrderId, quantity: 2 }];
      if (table === wmsTables.fulfillmentOrders) return [fo];
      if (table === wmsTables.fulfillmentOrderItems) return [foi];
      if (table === wmsTables.businessLinks) return [];
      return [];
    };

    // 라인 수량 문의 SKU 층 — FOI 하나가 그대로 (라인, SKU) 한 행이다(구성 1개당 1)
    const skuRow = {
      sales_order_line_id: foi.salesOrderLineId,
      sku_id: foi.skuId,
      qty_per_unit: 1,
      required: foi.qty,
      shipped: foi.shippedQty,
      forwarded: 0,
      delivered: 0,
      partner_completed: 0,
      outstanding: foi.qty - foi.shippedQty,
    };

    const tx: any = {
      execute: jest.fn((statement: unknown) => Promise.resolve(isLineSkuRead(statement) ? [skuRow] : [])),
      select: jest.fn((selection?: Record<string, unknown>) => ({
        from: (table: unknown) => ({
          where: () => rows(selectRowsFor(table, selection) as any),
        }),
      })),
      update: jest.fn(() => ({ set: () => ({ where: () => [] }) })),
      insert: jest.fn(() => ({
        values: () => ({ returning: jest.fn().mockResolvedValue([{ id: 'cancel-1', effects: [], metadata: {} }]) }),
      })),
      delete: jest.fn(() => ({ where: () => [] })),
    };

    const db = {
      db: { ...tx, transaction: jest.fn((fn) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const library = {
      revokeOwnershipsForOrderDetailed: jest.fn().mockResolvedValue({ revokedCount: 0, ownershipIds: [] }),
    };
    const backlog = { closeOpenForSalesOrder: jest.fn().mockResolvedValue(0) };
    const unboxedDemand = fakeUnboxedDemand({ fulfillmentOrders: [fo], fulfillmentOrderItems: [foi] });

    const service = new SalesOrdersService(
      db as any,
      outbox as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      outbox as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      unboxedDemand as any,
      {} as any,
      backlog as any,
      undefined,
      undefined,
      library as any,
    );
    return { service };
  }

  it('rejects full cancel when a fulfillment order has status shipped', async () => {
    const { service } = makeService({ foStatus: 'shipped' });
    await expect(service.cancel(salesOrderId, { reasonCode: 'CUSTOMER_REQUEST' })).rejects.toThrow(
      '출고 완료된 항목이 포함된 주문은 전체 취소를 할 수 없습니다',
    );
  });

  it('rejects full cancel when a fulfillment order has status completed', async () => {
    const { service } = makeService({ foStatus: 'completed' });
    await expect(service.cancel(salesOrderId, { reasonCode: 'CUSTOMER_REQUEST' })).rejects.toThrow(
      '출고 완료된 항목이 포함된 주문은 전체 취소를 할 수 없습니다',
    );
  });

  it('rejects full cancel when a fulfillment order has shippedAt set (status still ready)', async () => {
    const { service } = makeService({ foStatus: 'ready', foShippedAt: new Date('2026-05-30T10:00:00.000Z') });
    await expect(service.cancel(salesOrderId, { reasonCode: 'CUSTOMER_REQUEST' })).rejects.toThrow(
      '출고 완료된 항목이 포함된 주문은 전체 취소를 할 수 없습니다',
    );
  });

  it('rejects full cancel when a fulfillment order item has shippedQty > 0', async () => {
    const { service } = makeService({ foStatus: 'ready', foiShippedQty: 1 });
    await expect(service.cancel(salesOrderId, { reasonCode: 'CUSTOMER_REQUEST' })).rejects.toThrow(
      '출고 수량이 있는 항목이 포함되어 전체 취소를 할 수 없습니다',
    );
  });

  // happy path (ready FO, shippedQty=0 → cancel proceeds) is covered by the existing
  // 24 passing tests in 'SalesOrdersService.cancel fulfillment backlog lifecycle'
});

// ─── P0: confirm() 상태 가드 ────────────────────────────────────────────────────

describe('SalesOrdersService.confirm() state guard', () => {
  const salesOrderId = 'confirm-so-1111-1111-1111-111111111111';

  function makeConfirmService(status: string) {
    const state = {
      salesOrders: [{ id: salesOrderId, status }],
      salesOrderLines: [] as Array<Record<string, any>>,
    };

    const tx: any = {
      execute: jest.fn().mockResolvedValue([]),
      select: jest.fn(() => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: (n: number) => Promise.resolve(table === wmsTables.salesOrders ? state.salesOrders.slice(0, n) : []),
          }),
        }),
      })),
      update: jest.fn(() => ({
        set: (set: Record<string, unknown>) => ({
          where: () => {
            state.salesOrders = state.salesOrders.map((row) => ({ ...row, ...set }));
            return Promise.resolve([]);
          },
        }),
      })),
      insert: jest.fn(() => ({ values: () => ({ returning: jest.fn().mockResolvedValue([]) }) })),
    };

    const db = {
      db: { ...tx, transaction: jest.fn((fn: any) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };

    const service = new SalesOrdersService(
      db as any,
      outbox as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      outbox as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      {} as any,
      {} as any,
      {} as any,
    );

    // getOne calls complex multi-table queries; stub it to return the current state
    jest
      .spyOn(service, 'getOne')
      .mockImplementation(
        async () => ({ id: salesOrderId, status: state.salesOrders[0]?.status ?? 'confirmed' }) as any,
      );

    return { service, state, tx };
  }

  it('pending → confirmed 정상 전이', async () => {
    const { service, state } = makeConfirmService('pending');
    await service.confirm(salesOrderId);
    expect(state.salesOrders[0].status).toBe('confirmed');
  });

  it('confirmed → confirmed 멱등 반환 (status 재설정 없음)', async () => {
    const { service, tx } = makeConfirmService('confirmed');
    await service.confirm(salesOrderId);
    // 핵심: execute(FOR UPDATE) 1회 + select 1회는 있지만 update는 없어야 한다
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('cancelled 주문은 ConflictException', async () => {
    const { service } = makeConfirmService('cancelled');
    const { ConflictException } = await import('@nestjs/common');
    await expect(service.confirm(salesOrderId)).rejects.toThrow(ConflictException);
  });

  it('shipped 주문은 ConflictException', async () => {
    const { service } = makeConfirmService('shipped');
    const { ConflictException } = await import('@nestjs/common');
    await expect(service.confirm(salesOrderId)).rejects.toThrow(ConflictException);
  });

  it('delivered 주문은 ConflictException', async () => {
    const { service } = makeConfirmService('delivered');
    const { ConflictException } = await import('@nestjs/common');
    await expect(service.confirm(salesOrderId)).rejects.toThrow(ConflictException);
  });

  it('timeout 주문은 ConflictException', async () => {
    const { service } = makeConfirmService('timeout');
    const { ConflictException } = await import('@nestjs/common');
    await expect(service.confirm(salesOrderId)).rejects.toThrow(ConflictException);
  });

  it('processing 주문은 ConflictException', async () => {
    const { service } = makeConfirmService('processing');
    const { ConflictException } = await import('@nestjs/common');
    await expect(service.confirm(salesOrderId)).rejects.toThrow(ConflictException);
  });

  it('존재하지 않는 주문은 NotFoundException', async () => {
    const tx: any = {
      execute: jest.fn().mockResolvedValue([]),
      select: jest.fn(() => ({
        from: () => ({ where: () => ({ limit: () => Promise.resolve([]) }) }),
      })),
    };
    const db = {
      db: { ...tx, transaction: jest.fn((fn: any) => fn(tx)) },
      run: jest.fn((fn: any, t?: any) => (t ? fn(t) : fn(tx))),
    };
    const service = new SalesOrdersService(
      db as any,
      {} as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      {} as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      {} as any,
      {} as any,
      {} as any,
    );
    const { NotFoundException } = await import('@nestjs/common');
    await expect(service.confirm('nonexistent-id')).rejects.toThrow(NotFoundException);
  });
});

describe('SalesOrdersService.getStats() — 출고완료 FO 도출 (작업 15)', () => {
  // getStats 의 쿼리 체인을 (from 테이블, innerJoin 테이블, groupBy 여부)로 판별해 캔드 결과를
  // 돌려주는 목. drizzle 연산자(and/or/eq/inArray/isNotNull)는 실제 실행돼도 AST 만 만들고
  // DB 를 건드리지 않으므로 목이 인자를 무시하면 된다.
  // 숫자는 DB 가 세서 한 행으로 내려주므로 캔드도 `[{ cnt }]` 모양이다 —
  // 실제 SQL 이 그 숫자를 맞게 세는지는 sales-orders-stats.integration.spec.ts 가 실 DB 로 본다.
  function makeStatsService(canned: {
    today: number;
    statusCounts: Array<{ status: string; cnt: number }>;
    waitingMatch: number;
    cannotShip: number;
    partialOutbound: number;
    directShip: number;
    outboundComplete: number;
  }): SalesOrdersService {
    function builder() {
      const state: { from?: unknown; joins: unknown[]; grouped: boolean } = { joins: [], grouped: false };
      const resolveRows = (): unknown[] => {
        const { from, joins } = state;
        if (from === wmsTables.orderProgress) {
          return [{ cannotShip: canned.cannotShip, waitingMatching: canned.waitingMatch }];
        }
        if (from === wmsTables.salesOrders && joins.length === 0) {
          return state.grouped ? canned.statusCounts : [{ cnt: canned.today }];
        }
        if (from === wmsTables.fulfillmentOrders && joins.includes(wmsTables.salesOrders)) {
          return [{ cnt: canned.directShip }];
        }
        return [];
      };
      const b: any = {
        from: (t: unknown) => {
          state.from = t;
          return b;
        },
        innerJoin: (t: unknown) => {
          state.joins.push(t);
          return b;
        },
        where: () => b,
        groupBy: () => {
          state.grouped = true;
          return b;
        },
        having: () => b,
        then: (onF: any, onR: any) => Promise.resolve(resolveRows()).then(onF, onR),
      };
      return b;
    }
    // 출고완료·부분출고는 라인 수량을 접는 raw SQL 한 쿼리라 execute 로 온다
    const db = {
      db: {
        select: () => builder(),
        execute: () =>
          Promise.resolve([{ outboundComplete: canned.outboundComplete, partialOutbound: canned.partialOutbound }]),
      },
    };
    return new SalesOrdersService(
      db as any,
      {} as unknown as PublisherFor<typeof FULFILLMENT_STREAM>,
      {} as unknown as PublisherFor<typeof CORE_ORDER_STREAM>,
      {} as any,
      {} as any,
      {} as any,
    );
  }

  it('outboundComplete 는 FO 출고행 수이며 dead SO.status 합(processing/shipped/delivered)과 무관하다', async () => {
    const service = makeStatsService({
      today: 3,
      // OLD 코드라면 shipped(5)+delivered(3)+processing(1)=9 를 반환했을 것
      statusCounts: [
        { status: 'confirmed', cnt: 10 },
        { status: 'shipped', cnt: 5 },
        { status: 'delivered', cnt: 3 },
        { status: 'processing', cnt: 1 },
      ],
      waitingMatch: 4,
      cannotShip: 0,
      partialOutbound: 0,
      directShip: 0,
      outboundComplete: 2, // 진행 중 SO(pending·confirmed·processing) 중 전량 나간 2건 — 라인 수량 쿼리가 낸 값
    });

    const stats = await service.getStats();

    expect(stats.outboundComplete).toBe(2); // FO 도출 — dead status 합(9)이 아님
    expect(stats.outboundRequested).toBe(10); // byStatus('confirmed') 유지
    // 완료 ⊆ 요청은 성립하지 않는다 — 출고완료 모집단은 pending 도 담는다(R14), 출고 요청은 confirmed 만 센다
    expect(stats.todayCount).toBe(3);
    expect(stats.waitingMatching).toBe(4);
  });
});
