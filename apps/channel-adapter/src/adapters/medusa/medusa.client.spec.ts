jest.mock('@medusajs/js-sdk', () => function Medusa() {});
jest.mock('./medusa-sdk.config', () => ({
  createMedusaSdk: jest.fn(),
}));

import { MedusaClient } from './medusa.client';
import { isTransientMedusaError } from './transient-error';

function makeShippingProjectionClient(initialMetadata: Record<string, unknown>) {
  let postedMetadata: Record<string, unknown> | undefined;
  const fetch = jest.fn((_path: string, options: { method: string; body?: { metadata: Record<string, unknown> } }) => {
    if (options.method === 'GET') return Promise.resolve({ order: { metadata: initialMetadata } });
    if (!options.body) throw new Error('POST metadata body is required');

    postedMetadata = options.body.metadata;
    return Promise.resolve({ order: { metadata: postedMetadata } });
  });
  const client = Object.create(MedusaClient.prototype) as MedusaClient;
  Object.defineProperties(client, {
    sdk: { value: { client: { fetch } } },
    logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } },
  });
  return { client, fetch, postedMetadata: () => postedMetadata };
}

function makeV2Dispatch(attemptNo: number, isPartial: boolean) {
  const order = {
    salesOrderId: '11111111-1111-4111-8111-111111111111',
    fulfillmentOrderId: '22222222-2222-4222-8222-222222222222',
    salesChannel: 'medusa' as const,
    channelOrderId: 'order_medusa_projection',
    isPartial,
    lines: [
      {
        shipmentLineId: '33333333-3333-4333-8333-333333333333',
        fulfillmentOrderItemId: '44444444-4444-4444-8444-444444444444',
        salesOrderLineId: '55555555-5555-4555-8555-555555555555',
        channelOrderItemId: 'item-1',
        skuId: '66666666-6666-4666-8666-666666666666',
        qty: 1,
        isPartialQuantity: false,
      },
    ],
  };
  const payload = {
    shipmentId: '77777777-7777-4777-8777-777777777777',
    dispatchAttemptId:
      attemptNo === 1 ? '88888888-8888-4888-8888-888888888888' : '99999999-9999-4999-8999-999999999999',
    attemptNo,
    warehouseId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    dispatchedAt: `2026-07-15T0${attemptNo}:00:00.000Z`,
    invoice: {
      invoiceId: attemptNo === 1 ? 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' : 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      carrier: 'HANJIN' as const,
      trackingNo: `TRACK-${attemptNo}`,
    },
    orders: [order],
  };
  return { order, payload };
}

describe('MedusaClient shipment attempt status precedence', () => {
  it('keeps an existing delivered state when a late dispatch performs metadata GET then POST', async () => {
    const { client, fetch, postedMetadata } = makeShippingProjectionClient({
      coreShippingStatus: 'delivered',
      coreFulfillmentId: 'fo-v1',
      coreDeliveredAt: '2026-07-15T00:30:00.000Z',
    });
    const dispatch = makeV2Dispatch(1, false);

    await client.updateOrderShipmentAttemptProjection('order_medusa_projection', {
      operation: 'dispatch',
      payload: dispatch.payload,
      order: dispatch.order,
    });

    expect(fetch).toHaveBeenNthCalledWith(1, '/admin/orders/order_medusa_projection', { method: 'GET' });
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      '/admin/orders/order_medusa_projection',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(postedMetadata()).toEqual(
      expect.objectContaining({
        coreShippingStatus: 'delivered',
        coreShipmentAttempts: [expect.objectContaining({ dispatchAttemptId: dispatch.payload.dispatchAttemptId })],
      }),
    );
  });

  it('advances an all-recalled V2 history when a new higher attempt is dispatched', async () => {
    const recalledAttempt = {
      shipmentId: '77777777-7777-4777-8777-777777777777',
      dispatchAttemptId: '88888888-8888-4888-8888-888888888888',
      attemptNo: 1,
      status: 'recalled',
      isPartial: false,
    };
    const { client, fetch, postedMetadata } = makeShippingProjectionClient({
      coreShippingStatus: 'recalled',
      coreShipmentAttempts: [recalledAttempt],
      coreShipments: [
        {
          shipmentId: recalledAttempt.shipmentId,
          attemptIds: [recalledAttempt.dispatchAttemptId],
          latestAttemptId: recalledAttempt.dispatchAttemptId,
          status: 'recalled',
        },
      ],
    });
    const redispatch = makeV2Dispatch(2, false);

    await client.updateOrderShipmentAttemptProjection('order_medusa_projection', {
      operation: 'dispatch',
      payload: redispatch.payload,
      order: redispatch.order,
    });

    expect(fetch).toHaveBeenNthCalledWith(1, '/admin/orders/order_medusa_projection', { method: 'GET' });
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      '/admin/orders/order_medusa_projection',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(postedMetadata()).toEqual(
      expect.objectContaining({
        coreShippingStatus: 'shipped',
        coreShipmentAttempts: [
          recalledAttempt,
          expect.objectContaining({
            dispatchAttemptId: redispatch.payload.dispatchAttemptId,
            attemptNo: 2,
            status: 'shipped',
          }),
        ],
      }),
    );
  });
});

describe('MedusaClient shipment attempt projection', () => {
  it('keeps split shipment history as arrays and recalls only the referenced attempt', async () => {
    let metadata: Record<string, unknown> = {};
    const fetch = jest.fn(async (_path: string, options: { method: string; body?: any }) => {
      if (options.method === 'GET') return { order: { metadata } };
      metadata = options.body.metadata;
      return { order: { metadata } };
    });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).sdk = { client: { fetch } };

    const order = {
      salesOrderId: 'so-1',
      fulfillmentOrderId: 'fo-1',
      salesChannel: 'medusa' as const,
      channelOrderId: 'order_medusa_1',
      isPartial: true,
      lines: [
        {
          shipmentLineId: 'shipment-line-1',
          fulfillmentOrderItemId: 'foi-1',
          salesOrderLineId: 'sales-order-line-1',
          channelOrderItemId: 'item-1',
          skuId: 'sku-1',
          qty: 1,
          isPartialQuantity: false,
        },
      ],
    };
    const first = {
      shipmentId: 'shipment-1',
      dispatchAttemptId: 'attempt-1',
      attemptNo: 1,
      warehouseId: 'warehouse-1',
      dispatchedAt: '2026-07-14T00:00:00.000Z',
      invoice: { invoiceId: 'invoice-1', carrier: 'HANJIN' as const, trackingNo: 'TRACK-1' },
      orders: [order],
    };
    await client.updateOrderShipmentAttemptProjection('order_medusa_1', {
      operation: 'dispatch',
      payload: first,
      order,
    });

    const completedOrder = { ...order, isPartial: false, lines: [{ ...order.lines[0], shipmentLineId: 'line-2' }] };
    await client.updateOrderShipmentAttemptProjection('order_medusa_1', {
      operation: 'dispatch',
      payload: {
        ...first,
        shipmentId: 'shipment-2',
        dispatchAttemptId: 'attempt-2',
        attemptNo: 2,
        invoice: { ...first.invoice, invoiceId: 'invoice-2', trackingNo: 'TRACK-2' },
        orders: [completedOrder],
      },
      order: completedOrder,
    });

    await client.updateOrderShipmentAttemptProjection('order_medusa_1', {
      operation: 'recall',
      payload: {
        shipmentId: 'shipment-1',
        dispatchAttemptId: 'attempt-1',
        attemptNo: 1,
        recallOperationId: 'recall-1',
        recalledAt: '2026-07-14T01:00:00.000Z',
      },
    });

    await client.updateOrderShipmentAttemptProjection('order_medusa_1', {
      operation: 'delivery',
      payload: {
        shipmentId: 'shipment-1',
        dispatchAttemptId: 'attempt-1',
        attemptNo: 1,
        providerEventId: 'late-delivery-1',
        deliveredAt: '2026-07-14T02:00:00.000Z',
      },
    });

    expect(metadata.coreShippingStatus).toBe('shipped');
    expect(metadata.coreShipments).toHaveLength(2);
    expect(metadata.coreShipmentAttempts).toEqual([
      expect.objectContaining({
        dispatchAttemptId: 'attempt-1',
        status: 'recalled',
        recallOperationId: 'recall-1',
        ignoredDeliveryEvents: [
          expect.objectContaining({
            providerEventId: 'late-delivery-1',
            ignoredReason: 'dispatch_attempt_recalled',
          }),
        ],
      }),
      expect.objectContaining({
        dispatchAttemptId: 'attempt-2',
        status: 'shipped',
        invoice: expect.objectContaining({ invoiceId: 'invoice-2', trackingNo: 'TRACK-2' }),
      }),
    ]);
    expect(metadata.coreShipmentProgress).toEqual({
      attemptCount: 2,
      activeAttemptCount: 1,
      deliveredAttemptCount: 0,
      recalledAttemptCount: 1,
    });
  });

  it('serializes concurrent updates for one order so neither attempt is lost', async () => {
    let metadata: Record<string, unknown> = {};
    const fetch = jest.fn(async (_path: string, options: { method: string; body?: any }) => {
      if (options.method === 'GET') {
        await Promise.resolve();
        return { order: { metadata } };
      }
      metadata = options.body.metadata;
      return { order: { metadata } };
    });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).sdk = { client: { fetch } };
    const order = {
      salesOrderId: '55555555-5555-4555-8555-555555555555',
      fulfillmentOrderId: '66666666-6666-4666-8666-666666666666',
      salesChannel: 'medusa' as const,
      channelOrderId: 'order_medusa_1',
      isPartial: true,
      lines: [
        {
          shipmentLineId: '77777777-7777-4777-8777-777777777777',
          fulfillmentOrderItemId: '88888888-8888-4888-8888-888888888888',
          salesOrderLineId: '99999999-9999-4999-8999-999999999999',
          channelOrderItemId: 'item-1',
          skuId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          qty: 1,
          isPartialQuantity: false,
        },
      ],
    };
    const event = (suffix: '1' | '2') => ({
      operation: 'dispatch' as const,
      payload: {
        shipmentId: suffix === '1' ? '11111111-1111-4111-8111-111111111111' : '12121212-1212-4212-8212-121212121212',
        dispatchAttemptId:
          suffix === '1' ? '22222222-2222-4222-8222-222222222222' : '13131313-1313-4313-8313-131313131313',
        attemptNo: Number(suffix),
        warehouseId: '33333333-3333-4333-8333-333333333333',
        dispatchedAt: `2026-07-14T00:0${suffix}:00.000Z`,
        invoice: {
          invoiceId: suffix === '1' ? '44444444-4444-4444-8444-444444444444' : '14141414-1414-4414-8414-141414141414',
          carrier: 'HANJIN' as const,
          trackingNo: `TRACK-${suffix}`,
        },
        orders: [order],
      },
      order,
    });

    await Promise.all([
      client.updateOrderShipmentAttemptProjection('order_medusa_1', event('1')),
      client.updateOrderShipmentAttemptProjection('order_medusa_1', event('2')),
    ]);

    expect(metadata.coreShipmentAttempts).toHaveLength(2);
  });

  it('rejects delivery or recall of an attempt that has never been projected', async () => {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).sdk = {
      client: { fetch: jest.fn().mockResolvedValue({ order: { metadata: {} } }) },
    };

    await expect(
      client.updateOrderShipmentAttemptProjection('order_medusa_1', {
        operation: 'recall',
        payload: {
          shipmentId: '11111111-1111-4111-8111-111111111111',
          dispatchAttemptId: '22222222-2222-4222-8222-222222222222',
          attemptNo: 1,
          recallOperationId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          recalledAt: '2026-07-14T01:00:00.000Z',
        },
      }),
    ).rejects.toThrow('unknown dispatch attempt');
  });
});

describe('MedusaClient.listOrders', () => {
  it('keeps Payment Accepted and lifecycle orders client-side without unsupported payment_status query filters', async () => {
    const authorizedOrder = {
      id: 'order_authorized',
      payment_status: 'authorized',
      payment_collections: [{ payments: [{ id: 'pay_authorized', captures: [] }] }],
    };
    const capturedOrder = {
      id: 'order_captured',
      payment_status: 'captured',
      payment_collections: [{ payments: [{ id: 'pay_captured', captures: [{ id: 'cap_1' }] }] }],
    };
    const unpaidOrder = {
      id: 'order_unpaid',
      payment_status: 'not_paid',
      payment_collections: [{ payments: [] }],
    };
    const refundedOrderWithPayment = {
      id: 'order_refunded',
      payment_status: 'refunded',
      payment_collections: [
        {
          payments: [
            {
              id: 'pay_refunded',
              captures: [{ id: 'cap_refunded' }],
              refunds: [{ id: 'ref_1', amount: 5000 }],
            },
          ],
        },
      ],
    };
    const canceledOrder = {
      id: 'order_canceled',
      status: 'canceled',
      payment_status: 'canceled',
    };
    const fetch = jest.fn().mockResolvedValue({
      orders: [authorizedOrder, capturedOrder, unpaidOrder, refundedOrderWithPayment, canceledOrder],
      count: 5,
    });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).sdk = { client: { fetch } };

    const orders = await client.listOrders({ since: new Date('2026-05-26T00:00:00.000Z') });

    expect(orders).toEqual([authorizedOrder, capturedOrder, refundedOrderWithPayment, canceledOrder]);

    expect(fetch).toHaveBeenCalledWith(
      '/admin/orders',
      expect.objectContaining({
        method: 'GET',
        query: expect.objectContaining({
          // Medusa v2 는 `$gt` 만 해석한다. `gt` 로 보내면 에러 없이 무시하고 전체를 돌려준다.
          updated_at: { $gt: '2026-05-26T00:00:00.000Z' },
        }),
      }),
    );
    const query = fetch.mock.calls[0][1].query;
    expect(query.fields).toContain('payment_status');
    expect(query.fields).toContain('status');
    expect(query.fields).toContain('payment_collections.payments.captures.id');
    expect(query.fields).toContain('transactions.reference_id');
    expect(query).not.toHaveProperty('payment_status');
  });
});

describe('MedusaClient product sellable inventory projection', () => {
  const logger = {
    log: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('preserves existing manage_inventory when enriching existing variant ids', async () => {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      variants: [
        {
          id: 'variant_medusa_1',
          sku: 'SKU-1',
          manage_inventory: true,
          metadata: { pimVariantId: 'pim-var-1' },
        },
      ],
    });

    const result = await (client as any).enrichPayloadWithExistingVariantIds('prod_1', {
      variants: [
        {
          title: 'Red',
          sku: 'SKU-1',
          manage_inventory: false,
          metadata: { pimVariantId: 'pim-var-1' },
        },
        {
          title: 'Blue',
          sku: 'SKU-2',
          manage_inventory: false,
          metadata: { pimVariantId: 'pim-var-2' },
        },
      ],
    });

    expect(result.variants[0]).toMatchObject({
      id: 'variant_medusa_1',
      manage_inventory: true,
    });
    expect(result.variants[1]).toMatchObject({
      sku: 'SKU-2',
      manage_inventory: false,
    });
    expect(result.variants[1]).not.toHaveProperty('id');
  });

  it('keeps projection-owned metadata (comingSoon, inboundDate) when a product edit re-syncs variants', async () => {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      variants: [
        {
          id: 'variant_medusa_1',
          sku: 'SKU-1',
          metadata: {
            pimVariantId: 'pim-var-1',
            membershipPrice: 1000,
            comingSoon: true,
            comingSoonDate: '2026-10-01',
            inboundDate: '2026-10-05',
            inboundApproximate: true,
          },
        },
      ],
    });

    const result = await (client as any).enrichPayloadWithExistingVariantIds('prod_1', {
      variants: [{ title: 'Red', sku: 'SKU-1', metadata: { pimVariantId: 'pim-var-1', membershipPrice: 880 } }],
    });

    expect(result.variants[0].metadata).toEqual({
      pimVariantId: 'pim-var-1',
      membershipPrice: 880,
      comingSoon: true,
      comingSoonDate: '2026-10-01',
      inboundDate: '2026-10-05',
      inboundApproximate: true,
    });
  });

  it('relinks by barcode when a republish issued a new pimVariantId', async () => {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      variants: [
        {
          id: 'variant_medusa_1',
          barcode: 'P0000CDH000A',
          manage_inventory: true,
          metadata: { pimVariantId: 'pim-var-old' },
        },
      ],
    });

    const result = await (client as any).enrichPayloadWithExistingVariantIds('prod_1', {
      variants: [
        {
          title: '골드',
          barcode: 'P0000CDH000A',
          manage_inventory: false,
          metadata: { pimVariantId: 'pim-var-new' },
        },
      ],
    });

    // 기존 variant 를 갱신해야 "barcode already exists" 로 생성이 거부되지 않는다.
    expect(result.variants[0]).toMatchObject({
      id: 'variant_medusa_1',
      metadata: { pimVariantId: 'pim-var-new' },
    });
  });

  it('creates variant projection inventory items instead of reusing product SKU inventory identities', async () => {
    const batchVariantInventoryItems = jest.fn().mockResolvedValue({});
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).logger = logger;
    (client as any).sdk = {
      admin: {
        inventoryItem: {
          list: jest.fn().mockResolvedValue({ inventory_items: [] }),
          create: jest.fn().mockResolvedValue({ inventory_item: { id: 'iitem_projection' } }),
        },
        product: {
          retrieve: jest.fn().mockResolvedValue({
            product: {
              id: 'prod_1',
              variants: [
                {
                  id: 'variant_medusa_1',
                  title: 'Red',
                  sku: 'CORE-SKU-1',
                  metadata: { pimVariantId: 'pim-var-1' },
                  inventory_items: [
                    {
                      inventory_item_id: 'iitem_old_sku',
                      inventory: { sku: 'CORE-SKU-1', metadata: {} },
                    },
                  ],
                },
              ],
            },
          }),
          batchVariantInventoryItems,
        },
      },
    };

    await (client as any).ensureVariantInventoryLinks('prod_1', [
      {
        title: 'Red',
        sku: 'CORE-SKU-1',
        metadata: { pimVariantId: 'pim-var-1' },
      },
    ]);

    expect((client as any).sdk.admin.inventoryItem.list).toHaveBeenCalledWith(
      expect.objectContaining({ sku: 'psq_pim-var-1' }),
    );
    expect((client as any).sdk.admin.inventoryItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sku: 'psq_pim-var-1',
        metadata: expect.objectContaining({
          projectionType: 'product_sellable_quantity',
          pimVariantId: 'pim-var-1',
        }),
      }),
    );
    expect(batchVariantInventoryItems).toHaveBeenCalledWith('prod_1', {
      create: [
        {
          inventory_item_id: 'iitem_projection',
          variant_id: 'variant_medusa_1',
          required_quantity: 1,
        },
      ],
      update: [],
      delete: [
        {
          inventory_item_id: 'iitem_old_sku',
          variant_id: 'variant_medusa_1',
        },
      ],
    });
  });

  it.each([
    { input: { inboundDate: '2026-10-18', inboundApproximate: true }, changed: true },
    { input: { inboundDate: null, inboundApproximate: false }, changed: true },
    { input: {}, changed: false },
  ])('재입고일 projection 갱신·제거·이전 이벤트 호환: %p', async ({ input, changed }) => {
    const storedMetadata: Record<string, unknown> = {
      pimVariantId: 'pim-var-1',
      inboundDate: '2026-10-17',
      inboundApproximate: false,
      custom: 'preserved',
    };
    // 우리가 사용하는 batchVariants API는 metadata 객체를 교체한다.
    const batchVariants = jest.fn(
      async (_id: string, body: { update: Array<{ metadata: Record<string, unknown> }> }) => {
        for (const key of Object.keys(storedMetadata)) delete storedMetadata[key];
        Object.assign(storedMetadata, body.update[0].metadata);

        return {};
      },
    );
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).logger = logger;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      id: 'prod_1',
      variants: [
        {
          id: 'variant_medusa_1',
          manage_inventory: true,
          allow_backorder: false,
          metadata: storedMetadata,
        },
      ],
    });
    (client as any).ensureVariantInventoryLinks = jest
      .fn()
      .mockResolvedValue(new Map([['pim-var-1', { inventoryItemId: 'inventory_1' }]]));
    (client as any).upsertProjectionInventoryLevel = jest.fn().mockResolvedValue(0);
    (client as any).sdk = { admin: { product: { batchVariants } } };

    const result = await client.applyProductSellableQuantityProjection({
      medusaProductId: 'prod_1',
      variantId: 'pim-var-1',
      masterId: 'master_1',
      sellableQuantity: 0,
      stockBoundQuantity: 0,
      isSellable: false,
      reason: 'INSUFFICIENT_COMPONENT_STOCK',
      calculatedAt: '2026-10-14T00:00:00Z',
      ...input,
    });

    expect(result.soldOutChanged).toBe(changed);
    if (changed) {
      const metadata = batchVariants.mock.calls[0][1].update[0].metadata;
      expect(metadata.custom).toBe('preserved');
      if (input.inboundDate) {
        expect(metadata).toMatchObject(input);
        expect(storedMetadata).toMatchObject(input);
      } else {
        expect(storedMetadata).not.toHaveProperty('inboundDate');
        expect(storedMetadata).not.toHaveProperty('inboundApproximate');
      }
    } else {
      expect(batchVariants).not.toHaveBeenCalled();
      expect(storedMetadata.inboundDate).toBe('2026-10-17');
    }

    expect(storedMetadata.custom).toBe('preserved');
  });

  it.each([
    { stored: {}, input: { discontinuing: true }, expected: true },
    { stored: { discontinuing: true }, input: { discontinuing: false }, expected: undefined },
    { stored: { discontinuing: true }, input: {}, expected: true },
  ])('단종 예정 projection 켜기·끄기·이전 이벤트 호환: %p', async ({ stored, input, expected }) => {
    const storedMetadata: Record<string, unknown> = { pimVariantId: 'pim-var-1', custom: 'preserved', ...stored };
    const batchVariants = jest.fn(
      async (_id: string, body: { update: Array<{ metadata: Record<string, unknown> }> }) => {
        for (const key of Object.keys(storedMetadata)) delete storedMetadata[key];
        Object.assign(storedMetadata, body.update[0].metadata);

        return {};
      },
    );
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).logger = logger;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      id: 'prod_1',
      variants: [{ id: 'variant_medusa_1', manage_inventory: true, allow_backorder: false, metadata: storedMetadata }],
    });
    (client as any).ensureVariantInventoryLinks = jest
      .fn()
      .mockResolvedValue(new Map([['pim-var-1', { inventoryItemId: 'inventory_1' }]]));
    (client as any).upsertProjectionInventoryLevel = jest.fn().mockResolvedValue(5);
    (client as any).sdk = { admin: { product: { batchVariants } } };

    await client.applyProductSellableQuantityProjection({
      medusaProductId: 'prod_1',
      variantId: 'pim-var-1',
      masterId: 'master_1',
      sellableQuantity: 5,
      stockBoundQuantity: 5,
      isSellable: true,
      reason: 'SELLABLE',
      calculatedAt: '2026-11-24T00:00:00Z',
      ...input,
    });

    expect(storedMetadata.discontinuing).toBe(expected);
    expect(storedMetadata.custom).toBe('preserved');
  });

  it.each([
    { stored: {}, input: { unlimitedStock: true }, expected: true },
    { stored: { unlimitedStock: true }, input: { unlimitedStock: false }, expected: undefined },
    { stored: { unlimitedStock: true }, input: {}, expected: true },
  ])('직배송 projection 켜기·끄기·이전 이벤트 호환: %p', async ({ stored, input, expected }) => {
    const storedMetadata: Record<string, unknown> = { pimVariantId: 'pim-var-1', custom: 'preserved', ...stored };
    const batchVariants = jest.fn(
      async (_id: string, body: { update: Array<{ metadata: Record<string, unknown> }> }) => {
        for (const key of Object.keys(storedMetadata)) delete storedMetadata[key];
        Object.assign(storedMetadata, body.update[0].metadata);

        return {};
      },
    );
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).logger = logger;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      id: 'prod_1',
      variants: [{ id: 'variant_medusa_1', manage_inventory: false, allow_backorder: false, metadata: storedMetadata }],
    });
    (client as any).ensureVariantInventoryLinks = jest
      .fn()
      .mockResolvedValue(new Map([['pim-var-1', { inventoryItemId: 'inventory_1' }]]));
    (client as any).upsertProjectionInventoryLevel = jest.fn().mockResolvedValue(0);
    (client as any).sdk = { admin: { product: { batchVariants } } };

    await client.applyProductSellableQuantityProjection({
      medusaProductId: 'prod_1',
      variantId: 'pim-var-1',
      masterId: 'master_1',
      sellableQuantity: 99_999_999,
      stockBoundQuantity: 0,
      isSellable: true,
      reason: 'ALWAYS_SELLABLE_ZERO_STOCK',
      calculatedAt: '2026-12-16T00:00:00Z',
      ...input,
    });

    expect(storedMetadata.unlimitedStock).toBe(expected);
    expect(storedMetadata.custom).toBe('preserved');
  });

  it('turns off managed inventory for missing matching projection events', async () => {
    const batchVariants = jest.fn().mockResolvedValue({});
    const upsertProjectionInventoryLevel = jest.fn().mockResolvedValue(undefined);
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).logger = logger;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      id: 'prod_1',
      variants: [
        {
          id: 'variant_medusa_1',
          title: 'Red',
          sku: 'SKU-1',
          manage_inventory: true,
          metadata: { pimVariantId: 'pim-var-1' },
          inventory_items: [
            {
              inventory_item_id: 'iitem_projection',
              inventory: {
                sku: 'psq_pim-var-1',
                metadata: { projectionType: 'product_sellable_quantity', pimVariantId: 'pim-var-1' },
              },
            },
          ],
        },
      ],
    });
    (client as any).sdk = {
      admin: {
        product: { batchVariants },
      },
    };
    (client as any).upsertProjectionInventoryLevel = upsertProjectionInventoryLevel;

    await client.applyProductSellableQuantityProjection({
      medusaProductId: 'prod_1',
      variantId: 'pim-var-1',
      masterId: 'master-1',
      sellableQuantity: 0,
      isSellable: false,
      reason: 'MATCHING_MISSING',
      calculatedAt: '2026-05-27T00:00:00.000Z',
    });

    expect(batchVariants).toHaveBeenCalledWith('prod_1', {
      update: [{ id: 'variant_medusa_1', manage_inventory: false, allow_backorder: false }],
    });
    expect(upsertProjectionInventoryLevel).toHaveBeenCalledWith('iitem_projection', 0);
  });

  it('skips stock projection and removes projection links for digital products', async () => {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).logger = logger;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      id: 'prod_digital',
      metadata: { fulfillmentKind: 'digital', requiresShipping: false },
      variants: [
        {
          id: 'variant_medusa_1',
          title: '기본 품목',
          sku: 'SKU-D',
          manage_inventory: false,
          metadata: { pimVariantId: 'pim-var-1' },
          inventory_items: [
            {
              inventory_item_id: 'iitem_projection',
              inventory: {
                sku: 'psq_pim-var-1',
                metadata: { projectionType: 'product_sellable_quantity', pimVariantId: 'pim-var-1' },
              },
            },
          ],
        },
      ],
    });
    const removeProjectionInventoryLinks = jest.fn().mockResolvedValue(undefined);
    const ensureVariantInventoryLinks = jest.fn();
    const batchVariants = jest.fn();
    (client as any).removeProjectionInventoryLinks = removeProjectionInventoryLinks;
    (client as any).ensureVariantInventoryLinks = ensureVariantInventoryLinks;
    (client as any).sdk = { admin: { product: { batchVariants } } };

    const result = await client.applyProductSellableQuantityProjection({
      medusaProductId: 'prod_digital',
      variantId: 'pim-var-1',
      masterId: 'master-1',
      sellableQuantity: 7,
      isSellable: true,
      reason: 'SELLABLE',
      calculatedAt: '2026-05-27T00:00:00.000Z',
    });

    expect(result).toEqual({ soldOutChanged: false });
    // 디지털은 projection inventory 를 만들지 않고 기존 링크를 제거한다.
    expect(removeProjectionInventoryLinks).toHaveBeenCalledWith(
      'prod_digital',
      expect.objectContaining({ id: 'prod_digital' }),
    );
    expect(ensureVariantInventoryLinks).not.toHaveBeenCalled();
    expect(batchVariants).not.toHaveBeenCalled();
  });

  it('turns on managed inventory and stores sellable quantity for stock-gated projection events', async () => {
    const batchVariants = jest.fn().mockResolvedValue({});
    const upsertProjectionInventoryLevel = jest.fn().mockResolvedValue(undefined);
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).logger = logger;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      id: 'prod_1',
      variants: [
        {
          id: 'variant_medusa_1',
          title: 'Red',
          sku: 'SKU-1',
          manage_inventory: false,
          metadata: { pimVariantId: 'pim-var-1' },
          inventory_items: [
            {
              inventory_item_id: 'iitem_projection',
              inventory: {
                sku: 'psq_pim-var-1',
                metadata: { projectionType: 'product_sellable_quantity', pimVariantId: 'pim-var-1' },
              },
            },
          ],
        },
      ],
    });
    (client as any).sdk = {
      admin: {
        product: { batchVariants },
      },
    };
    (client as any).upsertProjectionInventoryLevel = upsertProjectionInventoryLevel;

    await client.applyProductSellableQuantityProjection({
      medusaProductId: 'prod_1',
      variantId: 'pim-var-1',
      masterId: 'master-1',
      sellableQuantity: 7,
      isSellable: true,
      reason: 'SELLABLE',
      calculatedAt: '2026-05-27T00:00:00.000Z',
    });

    expect(batchVariants).toHaveBeenCalledWith('prod_1', {
      update: [{ id: 'variant_medusa_1', manage_inventory: true, allow_backorder: false }],
    });
    expect(upsertProjectionInventoryLevel).toHaveBeenCalledWith('iitem_projection', 7);
  });

  it('throws when no Medusa variant has the matching pimVariantId', async () => {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).getProductWithVariantDetails = jest.fn().mockResolvedValue({
      id: 'prod_1',
      variants: [
        {
          id: 'variant_medusa_1',
          title: 'Red',
          sku: 'SKU-1',
          metadata: { pimVariantId: 'other-pim-var' },
        },
      ],
    });

    await expect(
      client.applyProductSellableQuantityProjection({
        medusaProductId: 'prod_1',
        variantId: 'pim-var-1',
        masterId: 'master-1',
        sellableQuantity: 7,
        isSellable: true,
        reason: 'SELLABLE',
        calculatedAt: '2026-05-27T00:00:00.000Z',
      }),
    ).rejects.toThrow('Medusa variant with pimVariantId=pim-var-1 not found on product prod_1');
  });

  it('links configured projection stock location to the default sales channel', async () => {
    const retrieve = jest.fn().mockResolvedValue({
      stock_location: {
        id: 'sloc_configured',
        name: 'Projection Location',
        sales_channels: [],
      },
    });
    const updateSalesChannels = jest.fn().mockResolvedValue({});
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).configService = {
      get: jest.fn((key: string) =>
        key === 'MEDUSA_INVENTORY_PROJECTION_STOCK_LOCATION_ID' ? 'sloc_configured' : undefined,
      ),
    };
    (client as any).getDefaultSalesChannel = jest.fn().mockResolvedValue('sc_default');
    (client as any).sdk = {
      admin: {
        stockLocation: {
          retrieve,
          updateSalesChannels,
        },
      },
    };

    const stockLocationId = await (client as any).getProjectionStockLocationId();

    expect(stockLocationId).toBe('sloc_configured');
    expect(retrieve).toHaveBeenCalledWith('sloc_configured', {
      fields: 'id,name,*sales_channels',
    });
    expect(updateSalesChannels).toHaveBeenCalledWith('sloc_configured', {
      add: ['sc_default'],
    });
  });
});

describe('MedusaClient.syncProductMembershipPrices', () => {
  function makeClient(response: { status: number; body: unknown }) {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    const postAdmin = jest.fn().mockResolvedValue(response);
    (client as any).postAdmin = postAdmin;
    (client as any).logger = { log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
    return { client, postAdmin };
  }

  it('replaces the membership prices with one request', async () => {
    const { client, postAdmin } = makeClient({ status: 200, body: { created: 0, updated: 1, deleted: 0 } });
    const prices = [{ variant_id: 'variant_1', amount: 90 }];

    await client.syncProductMembershipPrices('prod_1', 'plist_1', prices);

    expect(postAdmin).toHaveBeenCalledTimes(1);
    expect(postAdmin).toHaveBeenCalledWith('/admin/membership-prices/products/prod_1', {
      price_list_id: 'plist_1',
      prices,
    });
  });

  it.each([
    ['a gateway timeout', { status: 504, body: {} }, true],
    ['a route the running Medusa does not have yet', { status: 404, body: {} }, true],
    ['another request holding the product lock', { status: 409, body: { type: 'conflict' } }, true],
    ['a rejected body', { status: 400, body: { type: 'invalid_data', message: 'bad' } }, false],
  ])('throws on %s', async (_name, response, transient) => {
    const { client } = makeClient(response);

    const error = await client.syncProductMembershipPrices('prod_1', 'plist_1', []).catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(isTransientMedusaError(error)).toBe(transient);
  });
});

describe('MedusaClient.ensurePriceList', () => {
  const logger = { log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
  const payload = (name: string) => ({
    name,
    description: 'd',
    type: 'sale' as const,
    status: 'active' as const,
    rules: { region_id: ['reg_kr'] },
  });

  function makeClient(existing: Array<{ id: string; title: string }>) {
    const priceList = {
      list: jest.fn(async ({ limit }: { limit?: number }) => ({ price_lists: existing.slice(0, limit ?? 50) })),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({ price_list: { id: 'pl_created' } }),
    };
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).sdk = { admin: { priceList } };
    (client as any).logger = logger;
    return { client, priceList };
  }

  it('does not reuse a list whose title only shares a prefix', async () => {
    const { client, priceList } = makeClient([{ id: 'pl_20', title: 'Tiered Prices - Min 20' }]);

    const id = await client.ensurePriceList(payload('Tiered Prices - Min 2'));

    expect(id).toBe('pl_created');
    expect(priceList.create).toHaveBeenCalledTimes(1);
  });

  it('finds the exact title even when it is not the first search hit', async () => {
    const { client, priceList } = makeClient([
      { id: 'pl_20', title: 'Tiered Prices - Min 20' },
      { id: 'pl_2', title: 'Tiered Prices - Min 2' },
    ]);

    const id = await client.ensurePriceList(payload('Tiered Prices - Min 2'));

    expect(id).toBe('pl_2');
    expect(priceList.create).not.toHaveBeenCalled();
  });

  it('returns the cached id without listing again', async () => {
    const { client, priceList } = makeClient([{ id: 'pl_2', title: 'Tiered Prices - Min 2' }]);

    await client.ensurePriceList(payload('Tiered Prices - Min 2'));
    const id = await client.ensurePriceList(payload('Tiered Prices - Min 2'));

    expect(id).toBe('pl_2');
    expect(priceList.list).toHaveBeenCalledTimes(1);
    expect(priceList.update).toHaveBeenCalledTimes(1);
  });
});

describe('MedusaClient.syncProductQuantityDiscount', () => {
  function makeClient(fetch: jest.Mock) {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).sdk = { client: { fetch } };
    (client as any).logger = { log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
    return client;
  }

  it('replaces the product tier prices with one request and returns the lists holding them', async () => {
    const fetch = jest.fn().mockResolvedValue({ price_list_ids: ['pl_g3', 'pl_m3'] });
    const client = makeClient(fetch);
    const body = {
      period: null,
      general: [{ variant_id: 'variant_1', min_quantity: 3, amount: 9500 }],
      membership: [{ variant_id: 'variant_1', min_quantity: 3, amount: 7200 }],
    };

    await expect(client.syncProductQuantityDiscount('prod_1', body)).resolves.toEqual(['pl_g3', 'pl_m3']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/admin/quantity-discounts/products/prod_1', { method: 'post', body });
  });

  it('fails loudly so the sync is recorded as failed and retried', async () => {
    const client = makeClient(jest.fn().mockRejectedValue(new Error('boom')));

    await expect(
      client.syncProductQuantityDiscount('prod_1', { period: null, general: [], membership: [] }),
    ).rejects.toThrow('syncProductQuantityDiscount');
  });
});

describe('MedusaClient.addCustomerToGroup', () => {
  const GROUP = 'cusgroup_membership';

  function makeClient(groups: { id: string }[]) {
    const retrieve = jest.fn().mockResolvedValue({ customer: { id: 'cus_1', groups } });
    const batchCustomerGroups = jest.fn().mockResolvedValue({});
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).sdk = { admin: { customer: { retrieve, batchCustomerGroups } } };
    (client as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    return { client, retrieve, batchCustomerGroups };
  }

  // 이미 소속인데 add 를 또 부르면 Medusa 가 link 행을 하나 더 만든다 (유니크 제약 없음).
  // 일일 정합성 크론이 매일 전체 회원을 돌기 때문에, 이 가드가 없으면 하루 한 행씩 쌓인다.
  it('skips the add when the customer already belongs to the group so links cannot pile up', async () => {
    const { client, batchCustomerGroups } = makeClient([{ id: GROUP }]);

    await expect(client.addCustomerToGroup('cus_1', GROUP)).resolves.toBe('already');

    expect(batchCustomerGroups).not.toHaveBeenCalled();
  });

  it('adds the customer when not yet in the group', async () => {
    const { client, batchCustomerGroups } = makeClient([{ id: 'cusgroup_other' }]);

    await expect(client.addCustomerToGroup('cus_1', GROUP)).resolves.toBe('added');

    expect(batchCustomerGroups).toHaveBeenCalledWith('cus_1', { add: [GROUP] });
  });
});

describe('MedusaClient.listCustomersInGroup', () => {
  const GROUP = 'cusgroup_membership';
  type Row = { id: string; metadata: Record<string, unknown> | null; groups: { id: string }[] };

  /** limit·offset 을 지키는 가짜 목록 */
  function makeClient(rows: Row[]) {
    const list = jest.fn(({ limit, offset }: { limit: number; offset: number }) =>
      Promise.resolve({ customers: rows.slice(offset, offset + limit), count: rows.length, limit, offset }),
    );
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { admin: { customer: { list } } } },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } },
    });
    return { client, list };
  }

  const row = (n: number, over: Partial<Row> = {}): Row => ({
    id: `cus_${n}`,
    metadata: { almond_user_id: `user-${n}` },
    groups: [{ id: GROUP }],
    ...over,
  });

  it('한 쪽에 다 안 담겨도 끝까지 읽는다', async () => {
    const rows = Array.from({ length: 450 }, (_, n) => row(n));
    const { client } = makeClient(rows);

    const members = await client.listCustomersInGroup(GROUP);

    expect(members.map((m) => m.customerId)).toEqual(rows.map((r) => r.id));
    expect(members[0]).toEqual({ customerId: 'cus_0', userId: 'user-0' });
  });

  it('회원번호가 없는 고객은 userId 를 null 로 돌려준다', async () => {
    const { client } = makeClient([row(1, { metadata: null }), row(2, { metadata: {} })]);

    await expect(client.listCustomersInGroup(GROUP)).resolves.toEqual([
      { customerId: 'cus_1', userId: null },
      { customerId: 'cus_2', userId: null },
    ]);
  });

  // 이 목록은 «뺄 사람» 을 고르는 데 쓰인다. 필터가 안 먹어 온 고객이 와도 그룹 밖은 섞이지 않아야 한다.
  it('그룹에 속하지 않은 고객이 응답에 섞여 와도 버린다', async () => {
    const { client } = makeClient([row(1), row(2, { groups: [{ id: 'cusgroup_other' }] })]);

    await expect(client.listCustomersInGroup(GROUP)).resolves.toEqual([{ customerId: 'cus_1', userId: 'user-1' }]);
  });
});

describe('MedusaClient.refreshCustomerCartPrices', () => {
  function makeRefreshClient() {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).apiUrl = 'http://medusa.local';
    (client as any).apiKey = 'sk_test';
    (client as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    return client;
  }

  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('2xx 응답이면 정상 완료한다', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 }) as any;

    await expect(makeRefreshClient().refreshCustomerCartPrices('cus_1')).resolves.toBeUndefined();
  });

  // 그룹은 바뀌었는데 카트 가격만 안 바뀐 상태가 조용히 남으면 안 된다 — 호출부(inbox 재시도)가
  // 실패를 알 수 있게 throw 가 계약이다.
  it('비 2xx 응답이면 throw 한다', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500 }) as any;

    await expect(makeRefreshClient().refreshCustomerCartPrices('cus_1')).rejects.toThrow(/status=500/);
  });

  it('네트워크 실패도 throw 한다', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as any;

    await expect(makeRefreshClient().refreshCustomerCartPrices('cus_1')).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe('MedusaClient.ensureCategoryFromSnapshot 부모 갱신', () => {
  // currentParent = Medusa 에 저장된 현재 부모. 이 값과 다를 때만 payload 에 실린다.
  function makeCategoryClient(parentLookup: { id: string } | null, currentParent: string | null = 'pcat_old_parent') {
    const update = jest.fn().mockResolvedValue({ product_category: { id: 'pcat_child' } });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { admin: { productCategory: { update } } } },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
      cacheOnlyMode: { value: false, writable: true },
      categoryCache: { value: new Map(), writable: true },
    });

    // ensureCategoryFromSnapshot 이 쓰는 조회/캐시 헬퍼만 대체한다.
    const existing = {
      id: 'pcat_child',
      handle: 'cafe24-cat-531',
      metadata: {},
      parent_category_id: currentParent,
    };
    (client as any).findCategoryByPimRef = jest.fn().mockResolvedValue(parentLookup);
    (client as any).findCategoryByCandidateHandles = jest.fn().mockResolvedValue(existing);
    (client as any).findCategoryByPimId = jest.fn().mockResolvedValue(existing);
    (client as any).getCategoryById = jest.fn().mockResolvedValue(existing);
    (client as any).setCategoryCache = jest.fn();

    return { client, update };
  }

  const snapshot = (parentId: string | null) => ({
    id: 'pim-child',
    name: '주얼리',
    slug: 'cafe24-cat-531',
    path: '530/531',
    parentId,
    isActive: true,
    visibility: true,
    showOnMainCategory: false,
  });

  it('PIM 부모가 없으면 parent_category_id 를 null 로 명시해 루트로 올린다', async () => {
    const { client, update } = makeCategoryClient(null);

    await client.ensureCategoryFromSnapshot(snapshot(null), { refreshFields: true });

    expect(update).toHaveBeenCalledWith('pcat_child', expect.objectContaining({ parent_category_id: null }));
  });

  it('PIM 부모를 찾으면 그 Medusa id 로 갱신한다', async () => {
    const { client, update } = makeCategoryClient({ id: 'pcat_parent' });

    await client.ensureCategoryFromSnapshot(snapshot('pim-parent'), { refreshFields: true });

    expect(update).toHaveBeenCalledWith('pcat_child', expect.objectContaining({ parent_category_id: 'pcat_parent' }));
  });

  it('PIM 부모가 있는데 Medusa 에서 못 찾으면 부모 필드를 건드리지 않는다', async () => {
    const { client, update } = makeCategoryClient(null);

    await client.ensureCategoryFromSnapshot(snapshot('pim-parent-missing'), { refreshFields: true });

    const payload = update.mock.calls[0][1];
    expect(payload).not.toHaveProperty('parent_category_id');
  });
});

describe('MedusaClient.ensureCategoryFromSnapshot 부모 필수 모드', () => {
  function makeClient() {
    const update = jest.fn().mockResolvedValue({ product_category: { id: 'pcat_child' } });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { admin: { productCategory: { update } } } },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
      cacheOnlyMode: { value: false, writable: true },
    });
    (client as any).findCategoryByPimRef = jest.fn().mockResolvedValue(null);
    (client as any).findCategoryByCandidateHandles = jest.fn().mockResolvedValue({ id: 'pcat_child', metadata: {} });
    (client as any).findCategoryByPimId = jest.fn().mockResolvedValue({ id: 'pcat_child', metadata: {} });
    (client as any).getCategoryById = jest.fn().mockResolvedValue({ id: 'pcat_child', metadata: {} });
    (client as any).setCategoryCache = jest.fn();
    return { client, update };
  }

  const snapshot = {
    id: 'pim-child',
    name: '자식',
    slug: 'child',
    path: 'p/child',
    parentId: 'pim-parent',
    isActive: true,
    visibility: true,
    showOnMainCategory: false,
  };

  it('부모를 못 찾으면 던져서 inbox 재시도에 맡긴다', async () => {
    const { client } = makeClient();

    await expect(client.ensureCategoryFromSnapshot(snapshot, { requireParent: true })).rejects.toThrow('재시도 대상');
  });

  it('requireParent 없이는 기존처럼 부모 필드를 건너뛰고 진행한다', async () => {
    const { client, update } = makeClient();

    await client.ensureCategoryFromSnapshot(snapshot, { refreshFields: true });

    expect(update).toHaveBeenCalled();
    expect(update.mock.calls[0][1]).not.toHaveProperty('parent_category_id');
  });
});

describe('MedusaClient.ensureCategoryFromSnapshot 멤버십 전용 플래그 보존', () => {
  function makeClient(existingMetadata: Record<string, unknown>) {
    const update = jest.fn().mockResolvedValue({ product_category: { id: 'pcat_x' } });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { admin: { productCategory: { update } } } },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
      cacheOnlyMode: { value: false, writable: true },
    });
    const existing = { id: 'pcat_x', handle: 'cafe24-cat-339', metadata: existingMetadata };
    (client as any).findCategoryByPimRef = jest.fn().mockResolvedValue(null);
    (client as any).findCategoryByCandidateHandles = jest.fn().mockResolvedValue(existing);
    (client as any).findCategoryByPimId = jest.fn().mockResolvedValue(existing);
    (client as any).getCategoryById = jest.fn().mockResolvedValue(existing);
    (client as any).setCategoryCache = jest.fn();
    return { client, update };
  }

  // 상품 동기화 경로가 넘기는 형태 — 멤버십 전용 필드가 없다
  const productPathSnapshot = {
    id: 'pim-339',
    name: '퍼마블렌드',
    slug: 'cafe24-cat-339',
    path: '339',
    parentId: null,
    isActive: true,
    visibility: true,
    showOnMainCategory: false,
  };

  it('플래그를 안 넘기면 기존 metadata 값을 덮어쓰지 않는다', async () => {
    const { client, update } = makeClient({ isVisibleToMembersOnly: true });

    await client.ensureCategoryFromSnapshot(productPathSnapshot, { refreshFields: true });

    const metadata = update.mock.calls[0][1].metadata;
    expect(metadata.isVisibleToMembersOnly).toBe(true);
  });

  it('플래그를 명시하면 그 값으로 갱신한다', async () => {
    const { client, update } = makeClient({ isVisibleToMembersOnly: true });

    await client.ensureCategoryFromSnapshot(
      { ...productPathSnapshot, isVisibleToMembersOnly: false },
      { refreshFields: true },
    );

    expect(update.mock.calls[0][1].metadata.isVisibleToMembersOnly).toBe(false);
  });
});

describe('MedusaClient.ensureCategoryFromSnapshot 상품 경로는 필드를 건드리지 않는다', () => {
  function makeClient() {
    const update = jest.fn().mockResolvedValue({ product_category: { id: 'pcat_x' } });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { admin: { productCategory: { update } } } },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
      cacheOnlyMode: { value: false, writable: true },
    });
    // list 응답이 캐시 등으로 낡아 flag=false 를 들고 있는 상황
    const stale = { id: 'pcat_x', handle: 'cafe24-cat-339', metadata: { isVisibleToMembersOnly: false } };
    (client as any).findCategoryByPimRef = jest.fn().mockResolvedValue(null);
    (client as any).findCategoryByCandidateHandles = jest.fn().mockResolvedValue(stale);
    (client as any).findCategoryByPimId = jest.fn().mockResolvedValue(stale);
    (client as any).getCategoryById = jest
      .fn()
      .mockResolvedValue({ ...stale, metadata: { isVisibleToMembersOnly: true } });
    (client as any).setCategoryCache = jest.fn();
    return { client, update };
  }

  const snapshot = {
    id: 'pim-339',
    name: '퍼마블렌드',
    slug: 'cafe24-cat-339',
    path: '339',
    parentId: null,
    isActive: true,
    visibility: true,
    showOnMainCategory: false,
  };

  it('refreshFields 없이 호출하면 update 를 아예 하지 않는다', async () => {
    const { client, update } = makeClient();

    const id = await client.ensureCategoryFromSnapshot(snapshot);

    expect(id).toBe('pcat_x');
    expect(update).not.toHaveBeenCalled();
  });

  it('refreshFields 면 갱신하되, 낡은 list 응답이 아니라 재조회 결과를 병합한다', async () => {
    const { client, update } = makeClient();

    await client.ensureCategoryFromSnapshot(snapshot, { refreshFields: true });

    expect(update).toHaveBeenCalled();
    expect(update.mock.calls[0][1].metadata.isVisibleToMembersOnly).toBe(true);
  });
});

/** rank·parent 는 형제 순서를 흔든다. 단건 갱신은 둘 다 건드리지 않아야 한다. */
describe('MedusaClient 카테고리 순서', () => {
  function makeClient() {
    const update = jest.fn().mockResolvedValue({ product_category: { id: 'pcat_x' } });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { admin: { productCategory: { update } } } },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } },
      cacheOnlyMode: { value: false, writable: true },
      categoryCache: { value: new Map(), writable: true },
    });
    (client as any).primeCategoryCache = jest.fn().mockResolvedValue(0);
    const existing = { id: 'pcat_x', handle: 'cafe24-cat-499', metadata: {} };
    (client as any).findCategoryByPimRef = jest.fn().mockResolvedValue(null);
    (client as any).findCategoryByCandidateHandles = jest.fn().mockResolvedValue(existing);
    (client as any).findCategoryByPimId = jest.fn().mockResolvedValue(existing);
    (client as any).getCategoryById = jest.fn().mockResolvedValue(existing);
    (client as any).setCategoryCache = jest.fn();
    return { client, update };
  }

  it('단건 갱신은 sortOrder 를 받아도 rank 를 보내지 않는다', async () => {
    const { client, update } = makeClient();

    await client.ensureCategoryFromSnapshot(
      {
        id: 'pim-499',
        name: '전체상품 보기',
        slug: 'cafe24-cat-499',
        path: '499',
        parentId: null,
        isActive: true,
        visibility: true,
        showOnMainCategory: false,
        sortOrder: 0,
      },
      { refreshFields: true },
    );

    expect(update).toHaveBeenCalled();
    expect(update.mock.calls[0][1]).not.toHaveProperty('rank');
  });

  it('부모가 그대로면 parent_category_id 를 보내지 않는다', async () => {
    const { client, update } = makeClient();

    await client.ensureCategoryFromSnapshot(
      {
        id: 'pim-499',
        name: '전체상품 보기',
        slug: 'cafe24-cat-499',
        path: '499',
        parentId: null,
        isActive: true,
        visibility: true,
        showOnMainCategory: false,
      },
      { refreshFields: true },
    );

    expect(update.mock.calls[0][1]).not.toHaveProperty('parent_category_id');
  });

  it('부모가 실제로 바뀌면 parent_category_id 를 보낸다', async () => {
    const { client, update } = makeClient();
    (client as any).findCategoryByPimRef = jest.fn().mockResolvedValue({ id: 'medusa-parent' });

    await client.ensureCategoryFromSnapshot(
      {
        id: 'pim-499',
        name: '전체상품 보기',
        slug: 'cafe24-cat-499',
        path: '499',
        parentId: 'pim-parent',
        isActive: true,
        visibility: true,
        showOnMainCategory: false,
      },
      { refreshFields: true },
    );

    expect(update.mock.calls[0][1].parent_category_id).toBe('medusa-parent');
  });

  it('syncSiblingRanks 는 배열 순서대로 rank 0..n-1 을 순차로 민다', async () => {
    const { client, update } = makeClient();
    (client as any).findCategoryByPimRef = jest.fn(async (pimId: string) => ({ id: `medusa-${pimId}` }));

    await client.syncSiblingRanks(['pim-a', 'pim-b', 'pim-c']);

    expect(update.mock.calls).toEqual([
      ['medusa-pim-a', { rank: 0 }],
      ['medusa-pim-b', { rank: 1 }],
      ['medusa-pim-c', { rank: 2 }],
    ]);
  });

  it('형제 목록은 한 번만 훑는다 (형제마다 LIST 스캔 금지)', async () => {
    const { client } = makeClient();
    (client as any).findCategoryByPimRef = jest.fn(async (pimId: string) => ({ id: `medusa-${pimId}` }));

    await client.syncSiblingRanks(['pim-a', 'pim-b', 'pim-c']);

    expect((client as any).primeCategoryCache).toHaveBeenCalledTimes(1);
    for (const call of (client as any).findCategoryByPimRef.mock.calls) {
      expect(call[1]).toEqual({ cacheOnly: true });
    }
  });

  // 슬롯을 비우면 그 자리를 남의 카테고리가 차지한다.
  it('update 가 실패한 형제는 rank 슬롯을 소비하지 않는다', async () => {
    const { client, update } = makeClient();
    (client as any).findCategoryByPimRef = jest.fn(async (pimId: string) => ({ id: `medusa-${pimId}` }));
    update.mockImplementation(async (id: string) => {
      if (id === 'medusa-pim-b') throw new Error('boom');
      return { product_category: { id } };
    });

    await client.syncSiblingRanks(['pim-a', 'pim-b', 'pim-c']);

    expect(update.mock.calls).toEqual([
      ['medusa-pim-a', { rank: 0 }],
      ['medusa-pim-b', { rank: 1 }],
      ['medusa-pim-c', { rank: 1 }],
    ]);
  });

  it('Medusa 에 아직 없는 형제 자리는 비우지 않고 뒤를 당긴다', async () => {
    const { client, update } = makeClient();
    (client as any).findCategoryByPimRef = jest.fn(async (pimId: string) =>
      pimId === 'pim-b' ? null : { id: `medusa-${pimId}` },
    );

    await client.syncSiblingRanks(['pim-a', 'pim-b', 'pim-c']);

    expect(update.mock.calls).toEqual([
      ['medusa-pim-a', { rank: 0 }],
      ['medusa-pim-c', { rank: 1 }],
    ]);
  });
});

describe('MedusaClient 회원 생애주기 (#786)', () => {
  function makeCustomerClient() {
    const fetch = jest.fn();
    const update = jest.fn().mockResolvedValue({ customer: {} });
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { client: { fetch }, admin: { customer: { update } } } },
      logger: { value: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } },
    });
    return { client, fetch, update, logger: (client as any).logger as Record<string, jest.Mock> };
  }

  describe('updateCustomerEmail', () => {
    it('코어 admin update 로 email 만 보낸다', async () => {
      const { client, update } = makeCustomerClient();
      await client.updateCustomerEmail('cus_1', 'new@example.com');
      expect(update).toHaveBeenCalledWith('cus_1', { email: 'new@example.com' });
    });

    it('실패는 삼키지 않고 던진다 — inbox 가 재시도/failed 를 판단한다', async () => {
      const { client, update } = makeCustomerClient();
      update.mockRejectedValueOnce(Object.assign(new Error('dup'), { status: 422 }));
      await expect(client.updateCustomerEmail('cus_1', 'taken@example.com')).rejects.toThrow('dup');
    });
  });

  describe('withdrawCustomer', () => {
    it('커스텀 라우트를 POST 하고 outcome 을 그대로 돌려준다', async () => {
      const { client, fetch } = makeCustomerClient();
      fetch.mockResolvedValueOnce({ customer: 'anonymized', auth_identities_deleted: 1 });

      const outcome = await client.withdrawCustomer('3f9a1c2e-1111-4222-8333-444455556666');

      expect(fetch).toHaveBeenCalledWith(
        '/admin/customers/by-almond-user/3f9a1c2e-1111-4222-8333-444455556666/withdraw',
        { method: 'POST' },
      );
      expect(outcome).toEqual({ customer: 'anonymized', auth_identities_deleted: 1 });
    });

    it('4xx 는 영구 실패 — error 로그 후 던진다 (조용히 성공 처리하지 않는다)', async () => {
      const { client, fetch, logger } = makeCustomerClient();
      fetch.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));

      await expect(client.withdrawCustomer('3f9a1c2e-1111-4222-8333-444455556666')).rejects.toThrow(
        'Medusa withdrawCustomer failed (status=404)',
      );
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('5xx 는 일시 실패 — warn 로그 후 던진다', async () => {
      const { client, fetch, logger } = makeCustomerClient();
      fetch.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 503 }));

      await expect(client.withdrawCustomer('3f9a1c2e-1111-4222-8333-444455556666')).rejects.toThrow(
        'Medusa withdrawCustomer failed (status=503)',
      );
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
    });
  });
});

describe('MedusaClient 취소 (#1016 35번 PR-B · 36번 재설계 PR 3)', () => {
  function makeClient() {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    (client as any).apiUrl = 'http://medusa.local';
    (client as any).apiKey = 'sk_test';
    (client as any).logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    return client;
  }
  const respond = (status: number, body?: unknown) =>
    jest.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json:
        body === undefined
          ? async () => {
              throw new SyntaxError('Unexpected end of JSON input');
            }
          : async () => body,
    }) as any;

  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const lastBody = () => JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);

  describe('cancelOrder — 채널 취소 라우트(#1016 36번 재설계 §6.1)', () => {
    const auto = { refundMode: 'auto' as const };

    it('채널 취소 라우트에 Basic 인증과 refundMode 를 POST 한다 — 기본 /cancel 은 환불 오류를 삼켜 환불 없이 취소한다', async () => {
      global.fetch = respond(200, { orderId: 'order_1', status: 'canceled', refund: { mode: 'auto', amount: 30000 } });
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({ kind: 'cancelled' });
      expect(global.fetch).toHaveBeenCalledWith(
        'http://medusa.local/admin/orders/order_1/channel-cancel',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ Authorization: `Basic ${Buffer.from('sk_test:').toString('base64')}` }),
        }),
      );
      expect(lastBody()).toEqual({ refundMode: 'auto' });
    });

    it('manual 도 그대로 싣는다', async () => {
      global.fetch = respond(200, {
        orderId: 'order_1',
        status: 'canceled',
        refund: { mode: 'manual', amount: 30000 },
      });
      await makeClient().cancelOrder('order_1', { refundMode: 'manual' });
      expect(lastBody()).toEqual({ refundMode: 'manual' });
    });

    it('«이미 취소됨» 400 은 성공 쪽이다', async () => {
      global.fetch = respond(400, { type: 'invalid_data', message: 'Order with id order_1 has been canceled.' });
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({ kind: 'already_cancelled' });
    });

    it('400 표지 wallet_refund_refused:* 는 환불 거절 — 코드는 표지 그대로, 문장은 wallet 이 준 그대로', async () => {
      global.fetch = respond(400, {
        type: 'not_allowed',
        code: 'wallet_refund_refused:REFUND_NOT_AUTOMATABLE',
        message: '자동 환불할 수 없는 결제수단입니다',
      });
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({
        kind: 'refund_refused',
        failureCode: 'wallet_refund_refused:REFUND_NOT_AUTOMATABLE',
        message: '자동 환불할 수 없는 결제수단입니다',
      });
    });

    it.each([
      [{ type: 'not_allowed', message: 'Order order_1 already has an existing active order change' }, 'not_allowed'],
      [{ type: 'not_allowed', message: 'All fulfillments must be canceled before canceling an order' }, 'not_allowed'],
      [{ type: 'invalid_data', message: "refundMode 는 'auto' 또는 'manual' 이어야 합니다" }, 'invalid_data'],
      [{ type: 'not_allowed', code: 'something_else', message: 'x' }, 'something_else'],
      [{ type: 'invalid_data', message: 'Return with id ret_1 has been canceled.' }, 'invalid_data'],
    ])('그 밖의 400(%o)은 취소 불가 — failureCode 는 code ?? type', async (body, failureCode) => {
      global.fetch = respond(400, body);
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({
        kind: 'not_cancelable',
        failureCode,
        message: body.message,
      });
    });

    it('본문 없는 400 은 취소 불가 http_400', async () => {
      global.fetch = respond(400, undefined);
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({
        kind: 'not_cancelable',
        failureCode: 'http_400',
        message: 'status 400',
      });
    });

    it('404 type=not_found 는 주문 없음', async () => {
      global.fetch = respond(404, { type: 'not_found', message: 'Order id not found: order_1' });
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({
        kind: 'not_found',
        message: 'Order id not found: order_1',
      });
    });

    it.each([
      [404, undefined, 'http_404'],
      [500, { type: 'unknown_error', message: 'An unknown error occurred.' }, 'http_500'],
      [502, undefined, 'http_502'],
      [401, { message: 'Unauthorized' }, 'http_401'],
      [409, { type: 'conflict', message: 'locked' }, 'http_409'],
      [422, { type: 'duplicate_error', message: 'dup' }, 'http_422'],
    ])('%i(본문 %o)은 일시 실패 %s — 본문 없는 404 는 라우트 없는 옛 Medusa 다', async (status, body, failureCode) => {
      global.fetch = respond(status, body);
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({
        kind: 'transient',
        failureCode,
        message: (body as { message?: string } | undefined)?.message ?? `status ${status}`,
      });
    });

    it('연결 실패는 던지지 않고 일시 실패 network 다', async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })) as any;
      await expect(makeClient().cancelOrder('order_1', auto)).resolves.toEqual({
        kind: 'transient',
        failureCode: 'network',
        message: expect.stringContaining('fetch failed'),
      });
    });
  });

  describe('settleReturn (K8 PR6)', () => {
    const input = {
      requestId: 'cr-1',
      items: [{ itemId: 'ordli_1', received: 1, dismissed: 1 }],
      refundMode: 'auto' as const,
    };
    const settle = () => makeClient().settleReturn('order_1', 'ret_1', input);

    it('200 → settled, 정산 라우트에 item_id·received·dismissed·refundMode 를 보낸다', async () => {
      global.fetch = respond(200, { requestId: 'cr-1', stage: 'refunded' });
      await expect(settle()).resolves.toEqual({ kind: 'settled' });
      expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(
        'http://medusa.local/admin/orders/order_1/returns/ret_1/settle',
      );
      expect(lastBody()).toEqual({
        requestId: 'cr-1',
        items: [{ item_id: 'ordli_1', received: 1, dismissed: 1 }],
        refundMode: 'auto',
      });
    });

    it('400 return_settle_rejected → rejected(reason)', async () => {
      global.fetch = respond(400, { type: 'not_allowed', code: 'return_settle_rejected', reason: 'items_mismatch', message: 'x' });
      await expect(settle()).resolves.toEqual({ kind: 'rejected', reason: 'items_mismatch', message: 'x' });
    });

    it('모르는 400 not_allowed → 일시(재시도) 실패, 그 code 를 싣는다', async () => {
      global.fetch = respond(400, { type: 'not_allowed', code: 'order_change_open', message: '열린 주문 수정' });
      await expect(settle()).resolves.toEqual({ kind: 'transient', failureCode: 'order_change_open', message: '열린 주문 수정' });
      global.fetch = respond(400, { type: 'not_allowed', message: 'x' });
      await expect(settle()).resolves.toMatchObject({ kind: 'transient', failureCode: 'not_allowed' });
    });

    it('400 wallet_refund_refused:X → refund_refused', async () => {
      global.fetch = respond(400, { type: 'not_allowed', code: 'wallet_refund_refused:X', stage: 'received', message: 'w' });
      await expect(settle()).resolves.toEqual({ kind: 'refund_refused', failureCode: 'wallet_refund_refused:X', message: 'w' });
    });

    it('502 본문 refund_pending → refund_pending', async () => {
      global.fetch = respond(502, { type: 'refund_pending', stage: 'received', message: 'p' });
      await expect(settle()).resolves.toEqual({ kind: 'refund_pending', message: 'p' });
    });

    it('본문 있는 404 → not_found', async () => {
      global.fetch = respond(404, { type: 'not_found', message: 'n' });
      await expect(settle()).resolves.toEqual({ kind: 'not_found', message: 'n' });
    });

    it('본문 없는 502 → 일시 http_502, 500 → http_500', async () => {
      global.fetch = respond(502);
      await expect(settle()).resolves.toMatchObject({ kind: 'transient', failureCode: 'http_502' });
      global.fetch = respond(500, { message: '다른 반품이 택배비 청구를 기다립니다' });
      await expect(settle()).resolves.toMatchObject({ kind: 'transient', failureCode: 'http_500' });
    });

    it('연결 실패는 던지지 않고 일시 network 다', async () => {
      global.fetch = jest.fn().mockRejectedValue(new TypeError('fetch failed')) as any;
      await expect(settle()).resolves.toMatchObject({ kind: 'transient', failureCode: 'network' });
    });
  });

  describe('settleReturn 의 CS 칸 (K8 PR6b)', () => {
    const base = {
      requestId: 'cr-1',
      items: [{ itemId: 'ordli_1', received: 1, dismissed: 0 }],
      refundMode: 'auto' as const,
    };

    it('세 칸은 snake_case 로 싣고 camelCase 는 본문에 없다 — hold_deduction 이 빠지면 과환불이다', async () => {
      global.fetch = respond(200, {});
      await makeClient().settleReturn('order_1', 'ret_1', {
        ...base,
        holdDeduction: { amount: 5000, memo: '파손' },
        alreadyRefundedAmount: 12000,
        closesMissing: true,
      });
      expect(lastBody()).toEqual({
        requestId: 'cr-1',
        items: [{ item_id: 'ordli_1', received: 1, dismissed: 0 }],
        refundMode: 'auto',
        hold_deduction: { amount: 5000, memo: '파손' },
        already_refunded_amount: 12000,
        closes_missing: true,
      });
      const raw = (global.fetch as jest.Mock).mock.calls[0][1].body as string;
      expect(raw).not.toMatch(/holdDeduction|alreadyRefundedAmount|closesMissing/);
    });

    it('false·0 도 싣는다 (있는 칸은 값이 무엇이든 보낸다)', async () => {
      global.fetch = respond(200, {});
      await makeClient().settleReturn('order_1', 'ret_1', { ...base, alreadyRefundedAmount: 0, closesMissing: false });
      expect(lastBody()).toMatchObject({ already_refunded_amount: 0, closes_missing: false });
    });
  });

  describe('prepayReturn (K8 PR6b)', () => {
    const input = { requestId: 'cr-1', amount: 8000, refundMode: 'auto' as const, memo: '선환불' };
    const prepay = () => makeClient().prepayReturn('order_1', 'ret_1', input);

    it('200 → prepaid, 선환불 라우트에 requestId·amount·refundMode·memo 를 보낸다', async () => {
      global.fetch = respond(200, {});
      await expect(prepay()).resolves.toEqual({ kind: 'prepaid' });
      expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(
        'http://medusa.local/admin/orders/order_1/returns/ret_1/prepay',
      );
      expect(lastBody()).toEqual({ requestId: 'cr-1', amount: 8000, refundMode: 'auto', memo: '선환불' });
    });

    it('금액이 없으면 amount 키를 싣지 않는다 (Medusa 가 기본값을 정한다)', async () => {
      global.fetch = respond(200, {});
      await makeClient().prepayReturn('order_1', 'ret_1', { requestId: 'cr-1', refundMode: 'manual', memo: 'm' });
      expect(lastBody()).toEqual({ requestId: 'cr-1', refundMode: 'manual', memo: 'm' });
    });

    it('400 return_prepay_rejected → rejected(reason)', async () => {
      global.fetch = respond(400, { type: 'not_allowed', code: 'return_prepay_rejected', reason: 'return_already_settled', message: 'x' });
      await expect(prepay()).resolves.toEqual({ kind: 'rejected', reason: 'return_already_settled', message: 'x' });
    });

    it('정산의 거절 코드는 선환불에서 정해진 거절이 아니다 → 일시', async () => {
      global.fetch = respond(400, { type: 'not_allowed', code: 'return_settle_rejected', reason: 'x', message: 'x' });
      await expect(prepay()).resolves.toMatchObject({ kind: 'transient', failureCode: 'return_settle_rejected' });
    });

    it('400 wallet_refund_refused:X → refund_refused', async () => {
      global.fetch = respond(400, { code: 'wallet_refund_refused:X', message: 'w' });
      await expect(prepay()).resolves.toEqual({ kind: 'refund_refused', failureCode: 'wallet_refund_refused:X', message: 'w' });
    });

    it('502 본문 refund_pending → refund_pending, 본문 없는 502 → 일시 http_502', async () => {
      global.fetch = respond(502, { type: 'refund_pending', message: 'p' });
      await expect(prepay()).resolves.toEqual({ kind: 'refund_pending', message: 'p' });
      global.fetch = respond(502);
      await expect(prepay()).resolves.toMatchObject({ kind: 'transient', failureCode: 'http_502' });
    });

    it('본문 있는 404 → not_found, 모르는 400 → 일시(N12), 500 → http_500, 연결 실패 → network', async () => {
      global.fetch = respond(404, { type: 'not_found', message: 'n' });
      await expect(prepay()).resolves.toEqual({ kind: 'not_found', message: 'n' });
      global.fetch = respond(400, { type: 'not_allowed', code: 'order_change_open', message: 'o' });
      await expect(prepay()).resolves.toEqual({ kind: 'transient', failureCode: 'order_change_open', message: 'o' });
      global.fetch = respond(500, {});
      await expect(prepay()).resolves.toMatchObject({ kind: 'transient', failureCode: 'http_500' });
      global.fetch = jest.fn().mockRejectedValue(new TypeError('fetch failed')) as any;
      await expect(prepay()).resolves.toMatchObject({ kind: 'transient', failureCode: 'network' });
    });
  });

  describe('partialCancelOrder', () => {
    const input = { requestId: 'req-1', items: [{ itemId: 'ordli_1', quantity: 2 }], refundMode: 'auto' as const };

    it('부분취소 라우트에 item_id·취소할 수량·refundMode 를 보낸다', async () => {
      global.fetch = respond(200, {
        requestId: 'req-1',
        refundAmount: 27500,
        shippingDelta: -3000,
        shippingNotAdjusted: false,
        stage: 'refunded',
        refund: { mode: 'auto', amount: 27500 },
      });
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
        kind: 'cancelled',
        refundAmount: 27500,
        shippingDelta: -3000,
        shippingNotAdjusted: false,
      });
      expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(
        'http://medusa.local/admin/orders/order_1/partial-cancel',
      );
      expect(lastBody()).toEqual({
        requestId: 'req-1',
        items: [{ item_id: 'ordli_1', quantity: 2 }],
        refundMode: 'auto',
      });
    });

    it('이미 환불한 금액은 already_refunded 로 싣고, manual 도 그대로 싣는다', async () => {
      global.fetch = respond(200, {
        requestId: 'req-1',
        refundAmount: 20000,
        shippingDelta: 0,
        shippingNotAdjusted: false,
        stage: 'refunded',
      });
      await makeClient().partialCancelOrder('order_1', { ...input, alreadyRefunded: 10000, refundMode: 'manual' });
      expect(lastBody()).toEqual({
        requestId: 'req-1',
        items: [{ item_id: 'ordli_1', quantity: 2 }],
        already_refunded: 10000,
        refundMode: 'manual',
      });
    });

    it('취소 사유·요청 주체는 있을 때만 reasonCode·requestedBy 로 싣는다', async () => {
      global.fetch = respond(200, { requestId: 'req-1', refundAmount: 1, shippingDelta: 0, shippingNotAdjusted: false, stage: 'refunded' });
      await makeClient().partialCancelOrder('order_1', { ...input, reasonCode: 'OUT_OF_STOCK', requestedBy: 'operator' });
      expect(lastBody()).toEqual({
        requestId: 'req-1',
        items: [{ item_id: 'ordli_1', quantity: 2 }],
        refundMode: 'auto',
        reasonCode: 'OUT_OF_STOCK',
        requestedBy: 'operator',
      });
    });

    it('사유·요청 주체가 없으면 두 칸의 키가 없다', async () => {
      global.fetch = respond(200, { requestId: 'req-1', refundAmount: 1, shippingDelta: 0, shippingNotAdjusted: false, stage: 'refunded' });
      await makeClient().partialCancelOrder('order_1', input);
      expect(lastBody()).not.toHaveProperty('reasonCode');
      expect(lastBody()).not.toHaveProperty('requestedBy');
    });

    it('external_refund_* 사유의 거절은 사유·금액과 함께 따로 돌려준다', async () => {
      global.fetch = respond(400, {
        type: 'not_allowed',
        code: 'partial_cancel_rejected',
        reason: 'external_refund_unresolved',
        unresolvedAmount: 10000,
        message: '외부 환불 10,000원',
      });
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
        kind: 'external_refund',
        reason: 'external_refund_unresolved',
        message: '외부 환불 10,000원',
        unresolvedAmount: 10000,
      });
    });

    it('미해결 금액이 소수로 오면 원 단위로 반올림한다 — 계약은 0 이상 정수다', async () => {
      global.fetch = respond(400, {
        type: 'not_allowed',
        code: 'partial_cancel_rejected',
        reason: 'external_refund_unresolved',
        unresolvedAmount: 9999.6,
        message: '외부 환불',
      });
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toMatchObject({
        kind: 'external_refund',
        unresolvedAmount: 10000,
      });
    });

    it('code=partial_cancel_rejected 는 정해진 거절이다', async () => {
      global.fetch = respond(400, {
        type: 'not_allowed',
        code: 'partial_cancel_rejected',
        message: '수량이 남은 수량보다 많습니다',
      });
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
        kind: 'rejected',
        message: '수량이 남은 수량보다 많습니다',
      });
    });

    it('400 표지 + stage edited 는 «수정은 확정됐고 환불만 거절»', async () => {
      global.fetch = respond(400, {
        type: 'not_allowed',
        code: 'wallet_refund_refused:ALREADY_CANCELED_PAYMENT',
        stage: 'edited',
        requestId: 'req-1',
        message: '이미 취소된 결제입니다',
      });
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
        kind: 'refund_refused',
        failureCode: 'wallet_refund_refused:ALREADY_CANCELED_PAYMENT',
        message: '이미 취소된 결제입니다',
        edited: true,
      });
    });

    it('표지는 있는데 stage 가 없으면 edited 가 아니다 — 수정됐다고 지어내지 않는다', async () => {
      global.fetch = respond(400, { type: 'not_allowed', code: 'wallet_refund_refused:X', message: '거절' });
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
        kind: 'refund_refused',
        failureCode: 'wallet_refund_refused:X',
        message: '거절',
        edited: false,
      });
    });

    it('502 refund_pending 은 환불 미완 결과다', async () => {
      global.fetch = respond(502, {
        type: 'refund_pending',
        stage: 'edited',
        requestId: 'req-1',
        message: '환불이 끝나지 않았습니다',
      });
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
        kind: 'refund_pending',
        message: '환불이 끝나지 않았습니다',
      });
    });

    it.each([
      [
        { type: 'not_allowed', message: 'Order order_1 already has an existing active order change' },
        400,
        'not_allowed',
      ],
      [{ type: 'invalid_data', message: 'items 가 비어 있습니다' }, 400, 'invalid_data'],
      [{ type: 'not_found', message: 'Order id not found: order_1' }, 404, 'not_found'],
    ])('Medusa 자신의 거절(%o)은 취소 불가 — failureCode 는 code ?? type', async (body, status, failureCode) => {
      global.fetch = respond(status, body);
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
        kind: 'not_cancelable',
        failureCode,
        message: body.message,
      });
    });

    it.each([
      [404, undefined, 'http_404'],
      [502, undefined, 'http_502'],
      [500, { type: 'unknown_error', message: 'An unknown error occurred.' }, 'http_500'],
      [401, { message: 'Unauthorized' }, 'http_401'],
    ])(
      '%i(본문 %o)은 일시 실패 %s — 본문 없는 502 는 ALB, 404 는 라우트 없는 옛 Medusa',
      async (status, body, failureCode) => {
        global.fetch = respond(status, body);
        await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toEqual({
          kind: 'transient',
          failureCode,
          message: (body as { message?: string } | undefined)?.message ?? `status ${status}`,
        });
      },
    );

    it('연결 실패는 일시 실패 network 다', async () => {
      global.fetch = jest.fn().mockRejectedValue(new TypeError('fetch failed')) as any;
      await expect(makeClient().partialCancelOrder('order_1', input)).resolves.toMatchObject({
        kind: 'transient',
        failureCode: 'network',
      });
    });
  });
});

describe('MedusaClient line-item reservations (#1247)', () => {
  function makeClient() {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      apiUrl: { value: 'http://medusa.test' },
      apiKey: { value: 'sk_x' },
    });
    return client;
  }
  afterEach(() => jest.restoreAllMocks());

  it('setLineItemReservations: snake_case 본문, 120초 타임아웃, 결과를 camelCase 로', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ results: [{ line_item_id: 'li1', outcome: 'deferred', quantity_before: 3, quantity_after: 3, message: 'm' }] }),
        { status: 200 },
      ),
    );
    const out = await makeClient().setLineItemReservations([{ lineItemId: 'li1', quantity: 1, allowDecrease: false }]);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('http://medusa.test/admin/line-item-reservations');
    expect(JSON.parse(String(init?.body))).toEqual({ items: [{ line_item_id: 'li1', quantity: 1, allow_decrease: false }] });
    expect(init?.signal).toBeDefined();
    expect(out).toEqual([{ lineItemId: 'li1', outcome: 'deferred', quantityBefore: 3, quantityAfter: 3, message: 'm' }]);
  });

  it('setLineItemReservations: dryRun 이면 본문에 dry_run: true', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 }));
    await makeClient().setLineItemReservations([{ lineItemId: 'li1', quantity: 1, allowDecrease: true }], { dryRun: true });
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toMatchObject({ dry_run: true });
  });

  it('setLineItemReservations: 빈 배열은 Medusa 를 부르지 않는다', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    await expect(makeClient().setLineItemReservations([])).resolves.toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('setLineItemReservations: 모르는 outcome·숫자 아닌 수량은 error 로', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            { line_item_id: 'a', outcome: 'weird', quantity_before: 1, quantity_after: 1 },
            { line_item_id: 'b', outcome: 'set', quantity_before: 'x', quantity_after: 1 },
            'junk',
          ],
        }),
        { status: 200 },
      ),
    );
    const out = await makeClient().setLineItemReservations([{ lineItemId: 'a', quantity: 1, allowDecrease: true }]);
    expect(out.map((r) => [r.lineItemId, r.outcome])).toEqual([['a', 'error'], ['b', 'error']]);
    expect(out[0].message).toContain('weird');
  });

  it('setLineItemReservations: 5xx 는 던진다', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 502 }));
    await expect(makeClient().setLineItemReservations([{ lineItemId: 'a', quantity: 1, allowDecrease: true }])).rejects.toThrow(/status=502/);
  });

  it('listLineItemReservations: 쿼리를 만들고 camelCase 로 돌려준다', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          reservations: [{ id: 'r1', line_item_id: 'li1', quantity: 2, order_created_at: '2026-11-10T00:00:00.000Z' }],
          next_after_id: 'r1',
        }),
        { status: 200 },
      ),
    );
    const out = await makeClient().listLineItemReservations({
      orderCreatedFrom: new Date('2026-11-09T00:00:00Z'),
      afterId: 'r0',
      limit: 500,
    });
    const url = String(fetchSpy.mock.calls[0][0]);
    expect(url).toContain('order_created_from=2026-11-09T00%3A00%3A00.000Z');
    expect(url).toContain('after_id=r0');
    expect(url).toContain('limit=500');
    expect(out).toEqual({
      reservations: [{ id: 'r1', lineItemId: 'li1', quantity: 2, orderCreatedAt: new Date('2026-11-10T00:00:00Z') }],
      nextAfterId: 'r1',
    });
  });
});

describe('MedusaClient.findProductByHandle with a required product list', () => {
  function createClient(response: { products?: unknown }) {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    Object.defineProperties(client, {
      sdk: { value: { admin: { product: { list: jest.fn().mockResolvedValue(response) } } } },
      logger: { value: { debug: jest.fn(), error: jest.fn() } },
    });

    return client;
  }

  it.each([{}, { products: null }])('rejects an incomplete list response (%j)', async (response) => {
    const client = createClient(response);

    const lookup = client.findProductByHandle('master-id', { requireProductList: true });
    await expect(lookup).rejects.toThrow('Medusa product list response');
    await lookup.catch((error) => expect(isTransientMedusaError(error)).toBe(true));
  });

  it('returns null for a confirmed empty product list', async () => {
    const client = createClient({ products: [] });

    await expect(client.findProductByHandle('master-id', { requireProductList: true })).resolves.toBeNull();
  });
});

describe('MedusaClient.upsertProduct 수정 경로', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const respond = (status: number, body?: unknown) =>
    jest.fn().mockResolvedValue({
      status,
      json: async () => {
        if (body === undefined) throw new SyntaxError('Unexpected end of JSON input');
        return body;
      },
    }) as any;

  const payload = {
    title: '마스카라',
    handle: 'master-1',
    status: 'published',
    options: [{ title: '색상', values: ['빨강'] }],
    variants: [{ title: '빨강', sku: 'SKU-1', options: { 색상: '빨강' }, metadata: { pimVariantId: 'pim-1' } }],
    metadata: { pimMasterId: 'master-1' },
  } as any;

  function makeClient() {
    const client = Object.create(MedusaClient.prototype) as MedusaClient;
    const retrieve = jest.fn().mockResolvedValue({
      product: { id: 'prod_1', variants: [{ id: 'variant_1', sku: 'SKU-1', metadata: { pimVariantId: 'pim-1' } }] },
    });
    const created = jest.fn().mockResolvedValue({ id: 'prod_new', variants: [] });
    const findByHandle = jest.fn().mockResolvedValue(null);
    Object.assign(client as any, {
      apiUrl: 'http://medusa.test',
      apiKey: 'sk_test',
      sdk: { admin: { product: { retrieve } } },
      logger: { log: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
      createProductChunked: created,
      findProductByHandle: findByHandle,
      ensureVariantInventoryLinks: jest.fn().mockResolvedValue(undefined),
    });
    return { client, retrieve, created, findByHandle };
  }
  const failure = (client: MedusaClient) =>
    client.upsertProduct(payload, 'prod_1').then(
      () => {
        throw new Error('성공하면 안 된다');
      },
      (error: unknown) => error as Error & { status?: number; code?: string },
    );

  it('상품 동기화 라우트로 options 까지 한 번에 보낸다', async () => {
    global.fetch = respond(200, { product: { id: 'prod_1', handle: 'master-1', variants: [] } });
    const { client } = makeClient();

    const result = await client.upsertProduct(payload, 'prod_1');

    expect(result).toMatchObject({ action: 'updated', product: { id: 'prod_1' } });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('http://medusa.test/admin/product-sync/products/prod_1');
    expect(init.method).toBe('POST');
    const sent = JSON.parse(init.body);
    expect(sent.options).toEqual(payload.options);
    expect(sent.variants[0]).toMatchObject({ id: 'variant_1', options: { 색상: '빨강' } });
  });

  it('지워진 상품(본문 not_found)이면 새로 만든다', async () => {
    global.fetch = respond(404, { type: 'not_found', message: 'Product with id "prod_1" not found' });
    const { client, created, findByHandle } = makeClient();

    await expect(client.upsertProduct(payload, 'prod_1')).resolves.toMatchObject({ action: 'created' });
    expect(findByHandle).toHaveBeenCalledWith('master-1');
    expect(created).toHaveBeenCalledTimes(1);
  });

  it('수정 전에 variant 를 읽다가 404 면 새로 만든다', async () => {
    global.fetch = respond(200, {});
    const { client, retrieve, created } = makeClient();
    retrieve.mockRejectedValue(Object.assign(new Error('Product not found'), { status: 404 }));

    await expect(client.upsertProduct(payload, 'prod_1')).resolves.toMatchObject({ action: 'created' });
    expect(created).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('라우트가 없는 Medusa 의 404 면 만들지 않고 나중에 다시 시도한다', async () => {
    global.fetch = respond(404);
    const { client, created, findByHandle } = makeClient();

    const error = await failure(client);

    expect(error).toMatchObject({ status: 404, code: 'MEDUSA_ROUTE_MISSING' });
    expect(isTransientMedusaError(error)).toBe(true);
    expect(created).not.toHaveBeenCalled();
    expect(findByHandle).not.toHaveBeenCalled();
  });

  it('400 은 Medusa 의 메시지와 상태를 그대로 던진다', async () => {
    global.fetch = respond(400, { type: 'invalid_data', message: 'boom' });
    const { client, created } = makeClient();

    const error = await failure(client);

    expect(error).toMatchObject({ message: 'boom', status: 400 });
    expect(isTransientMedusaError(error)).toBe(false);
    expect(created).not.toHaveBeenCalled();
  });

  it('성공 응답이 본문 중간에 끊기면 일시 오류다', async () => {
    global.fetch = respond(200);
    const { client, created } = makeClient();

    const error = await failure(client);

    expect(error.message).toContain('no product');
    expect(isTransientMedusaError(error)).toBe(true);
    expect(created).not.toHaveBeenCalled();
  });

  it('503 과 끊긴 연결은 일시 오류다', async () => {
    global.fetch = respond(503);
    expect(isTransientMedusaError(await failure(makeClient().client))).toBe(true);

    global.fetch = jest
      .fn()
      .mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })) as any;
    expect(isTransientMedusaError(await failure(makeClient().client))).toBe(true);
  });
});
