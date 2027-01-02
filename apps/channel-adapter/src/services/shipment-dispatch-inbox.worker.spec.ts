import type { ShipmentEventOrder, ShipmentShippedPayload } from '@packages/event-contracts/streams';
import { ShipmentDispatchInboxWorker } from './shipment-dispatch-inbox.worker';
import { DemoChannelDispatchMock } from '../demo/demo-channel-dispatch.mock';

function collectConditionValues(value: unknown, seen = new WeakSet<object>()): unknown[] {
  if (value === null || value === undefined) return [];
  if (value instanceof Date) return [value.toISOString()];
  if (typeof value !== 'object') return [value];
  if (seen.has(value)) return [];
  seen.add(value);
  return Object.values(value as Record<string, unknown>).flatMap((item) => collectConditionValues(item, seen));
}

const SHIPPED: ShipmentShippedPayload = {
  shipmentId: '11111111-1111-4111-8111-111111111111',
  dispatchAttemptId: '22222222-2222-4222-8222-222222222222',
  attemptNo: 1,
  warehouseId: '33333333-3333-4333-8333-333333333333',
  dispatchedAt: '2026-07-14T00:00:00.000Z',
  invoice: {
    invoiceId: '44444444-4444-4444-8444-444444444444',
    carrier: 'HANJIN',
    trackingNo: 'TRACK-1',
  },
  orders: [],
};

function makeOrder(
  salesChannel: ShipmentEventOrder['salesChannel'],
  overrides: Partial<ShipmentEventOrder> = {},
): ShipmentEventOrder {
  return {
    salesOrderId:
      salesChannel === 'coupang' ? '66666666-6666-4666-8666-666666666666' : '55555555-5555-4555-8555-555555555555',
    fulfillmentOrderId: '77777777-7777-4777-8777-777777777777',
    salesChannel,
    channelOrderId: salesChannel === 'coupang' ? '9001' : '1000000001',
    isPartial: false,
    lines: [
      {
        shipmentLineId: '88888888-8888-4888-8888-888888888888',
        fulfillmentOrderItemId: '99999999-9999-4999-8999-999999999999',
        salesOrderLineId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        channelOrderItemId: salesChannel === 'coupang' ? '3001' : '100000001',
        // 리스팅 식별자. 쿠팡 발송 API 는 이 값(vendorItemId)에 키를 걸고, 네이버는 위
        // channelOrderItemId(productOrderId)에 건다.
        channelProductId: salesChannel === 'coupang' ? '8001' : '200000001',
        skuId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        qty: 1,
        isPartialQuantity: false,
      },
    ],
    ...overrides,
  };
}

function makeOperation(order: ShipmentEventOrder, operation = 'dispatch') {
  return {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    dispatchAttemptId: SHIPPED.dispatchAttemptId,
    shipmentId: SHIPPED.shipmentId,
    salesOrderId: order.salesOrderId,
    operation,
    channel: order.salesChannel,
    externalOrderId: order.channelOrderId,
    providerIdempotencyKey: `shipment:${SHIPPED.dispatchAttemptId}:${order.salesOrderId}:${operation}`,
    requestSnapshot: { eventType: 'ShipmentShipped', payload: { ...SHIPPED, orders: [order] }, order },
    status: 'processing',
    attempts: 1,
  } as any;
}

function makeWorker() {
  const naverExecute = jest.fn().mockResolvedValue({ success: true, data: { provider: 'naver' } });
  const coupangExecute = jest.fn().mockResolvedValue({ success: true, data: { provider: 'coupang' } });
  const factory = {
    getAdapter: jest.fn((channel: string) => ({
      executeCommand: channel === 'naver_smartstore' ? naverExecute : coupangExecute,
    })),
  };
  const medusaClient = { updateOrderShipmentAttemptProjection: jest.fn().mockResolvedValue(undefined) };
  const advisoryExecute = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn(async (callback: (transaction: unknown) => Promise<unknown>) =>
    callback({ execute: advisoryExecute }),
  );
  const worker = new ShipmentDispatchInboxWorker({ db: { transaction } } as any, factory as any, medusaClient as any);
  return { worker, factory, naverExecute, coupangExecute, medusaClient, transaction, advisoryExecute };
}

describe('ShipmentDispatchInboxWorker routing', () => {
  it('records a useful mock acknowledgement in demo without calling any external channel client', async () => {
    const { factory, medusaClient } = makeWorker();
    const mock = new DemoChannelDispatchMock();
    const worker = new ShipmentDispatchInboxWorker({ db: {} } as any, factory as any, medusaClient as any, mock);
    const order = makeOrder('medusa');

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual({
      manual: false,
      result: expect.objectContaining({
        mocked: true,
        mode: 'demo',
        operation: 'dispatch',
        channel: 'medusa',
        externalOrderId: order.channelOrderId,
        providerIdempotencyKey: expect.any(String),
      }),
    });
    expect(factory.getAdapter).not.toHaveBeenCalled();
    expect(medusaClient.updateOrderShipmentAttemptProjection).not.toHaveBeenCalled();
  });

  it('accepts an internal shipment fact without creating a channel operation', async () => {
    const { worker, factory } = makeWorker();
    const internal = worker as unknown as {
      ensureOperations(
        inboxEventId: string,
        eventType: 'ShipmentShipped',
        payload: ShipmentShippedPayload,
      ): Promise<void>;
    };

    await expect(internal.ensureOperations('inbox-internal', 'ShipmentShipped', SHIPPED)).resolves.toBeUndefined();

    expect(factory.getAdapter).not.toHaveBeenCalled();
  });

  it('routes each mixed-channel order to exactly its own adapter with external IDs', async () => {
    const { worker, factory, naverExecute, coupangExecute } = makeWorker();
    const naverOrder = makeOrder('naver');
    const coupangOrder = makeOrder('coupang');

    await (worker as any).executeOperation(makeOperation(naverOrder));
    await (worker as any).executeOperation(makeOperation(coupangOrder));

    expect(factory.getAdapter.mock.calls).toEqual([['naver_smartstore'], ['coupang']]);
    expect(naverExecute).toHaveBeenCalledTimes(1);
    expect(naverExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `shipment:${SHIPPED.dispatchAttemptId}:${naverOrder.salesOrderId}:dispatch`,
        orderId: naverOrder.channelOrderId,
        items: [
          {
            orderItemId: naverOrder.lines[0].channelOrderItemId,
            channelProductId: naverOrder.lines[0].channelProductId,
            quantity: 1,
          },
        ],
      }),
    );
    expect(coupangExecute).toHaveBeenCalledTimes(1);
    expect(coupangExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `shipment:${SHIPPED.dispatchAttemptId}:${coupangOrder.salesOrderId}:dispatch`,
        orderId: coupangOrder.channelOrderId,
        // 두 식별자를 함께 싣는다 — 어댑터가 무엇에 키를 걸지는 채널이 정한다.
        items: [
          {
            orderItemId: coupangOrder.lines[0].channelOrderItemId,
            channelProductId: coupangOrder.lines[0].channelProductId,
            quantity: 1,
          },
        ],
      }),
    );
  });

  describe('입점사 출처·새 택배사 (K3 PR 3, E4)', () => {
    const SUPPLIER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const { warehouseId: _warehouse, ...noOrigin } = SHIPPED;
    const supplierShipped: ShipmentShippedPayload = { ...noOrigin, supplierId: SUPPLIER_ID };
    const withCarrier = (payload: ShipmentShippedPayload, carrier: ShipmentShippedPayload['invoice']['carrier']) => ({
      ...payload,
      invoice: { ...payload.invoice, carrier },
    });
    const operationFor = (payload: ShipmentShippedPayload, order: ShipmentEventOrder) => {
      const operation = makeOperation(order);
      operation.requestSnapshot = { eventType: 'ShipmentShipped', payload: { ...payload, orders: [order] }, order };
      return operation;
    };

    it('routes a supplier-origin shipment on an adapter channel to manual', async () => {
      const { worker, factory } = makeWorker();

      const result = await (worker as any).executeOperation(operationFor(supplierShipped, makeOrder('naver')));

      expect(result).toEqual(expect.objectContaining({ manual: true, reason: expect.stringContaining('drop-ship') }));
      expect(factory.getAdapter).not.toHaveBeenCalled();
    });

    it('쿠팡 isPartial 주문은 manual 로 간다', async () => {
      const { worker, factory } = makeWorker();

      const result = await (worker as any).executeOperation(
        operationFor(SHIPPED, makeOrder('coupang', { isPartial: true })),
      );

      expect(result).toEqual(expect.objectContaining({ manual: true, reason: expect.stringContaining('multiple') }));
      expect(factory.getAdapter).not.toHaveBeenCalled();
    });

    it('routes a carrier outside the adapter tables to manual', async () => {
      const { worker, factory } = makeWorker();

      const result = await (worker as any).executeOperation(
        operationFor(withCarrier(SHIPPED, 'EPOST'), makeOrder('coupang')),
      );

      expect(result).toEqual(expect.objectContaining({ manual: true, reason: expect.stringContaining('EPOST') }));
      expect(factory.getAdapter).not.toHaveBeenCalled();
    });

    it.each(['LOTTE', 'LOGEN'] as const)('쿠팡 코드를 확인하지 못한 %s 는 manual 로 간다 (#1136)', async (carrier) => {
      const { worker, factory } = makeWorker();

      const result = await (worker as any).executeOperation(
        operationFor(withCarrier(SHIPPED, carrier), makeOrder('coupang')),
      );

      expect(result).toEqual(expect.objectContaining({ manual: true, reason: expect.stringContaining(carrier) }));
      expect(factory.getAdapter).not.toHaveBeenCalled();
    });

    it.each([
      ['naver', 'LOTTE'],
      ['naver', 'KDEXP'],
      ['coupang', 'CJGLS'],
    ] as const)('%s 의 %s 상자는 어댑터로 보낸다 (#1136)', async (channel, carrier) => {
      const { worker, factory } = makeWorker();

      const result = await (worker as any).executeOperation(
        operationFor(withCarrier(SHIPPED, carrier), makeOrder(channel)),
      );

      expect(result).toEqual(expect.objectContaining({ manual: false }));
      expect(factory.getAdapter).toHaveBeenCalledTimes(1);
    });

    it('still dispatches a HANJIN warehouse shipment through the adapter', async () => {
      const { worker, naverExecute } = makeWorker();

      await (worker as any).executeOperation(operationFor(SHIPPED, makeOrder('naver')));

      expect(naverExecute).toHaveBeenCalledWith(
        expect.objectContaining({ tracking: { companyCode: 'HANJIN', number: 'TRACK-1' } }),
      );
    });

    it('projects a supplier-origin EPOST shipment to Medusa', async () => {
      const { worker, medusaClient } = makeWorker();

      const result = await (worker as any).executeOperation(
        operationFor(withCarrier(supplierShipped, 'EPOST'), makeOrder('medusa')),
      );

      expect(result).toEqual(expect.objectContaining({ manual: false }));
      expect(medusaClient.updateOrderShipmentAttemptProjection).toHaveBeenCalledTimes(1);
    });
  });

  it('marks unsupported Naver partial-line quantity dispatch for manual adjustment', async () => {
    const { worker, factory } = makeWorker();
    const base = makeOrder('naver', { isPartial: true });
    const order = { ...base, lines: [{ ...base.lines[0], isPartialQuantity: true }] };

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual(
      expect.objectContaining({ manual: true, reason: expect.stringContaining('partial-quantity') }),
    );
    expect(factory.getAdapter).not.toHaveBeenCalled();
  });

  it('allows a partial order made of whole-line quantities for a multi-tracking provider', async () => {
    const { worker, naverExecute } = makeWorker();
    const order = makeOrder('naver', { isPartial: true });

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual(expect.objectContaining({ manual: false }));
    expect(naverExecute).toHaveBeenCalledTimes(1);
  });

  it('never reports unsupported provider recall as success', async () => {
    const { worker, factory } = makeWorker();
    const order = makeOrder('coupang');
    const operation = makeOperation(order, 'recall');
    operation.requestSnapshot = {
      eventType: 'ShipmentDispatchRecalled',
      payload: {
        shipmentId: SHIPPED.shipmentId,
        dispatchAttemptId: SHIPPED.dispatchAttemptId,
        attemptNo: 1,
        recallOperationId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        recalledAt: '2026-07-14T01:00:00.000Z',
      },
    };

    const result = await (worker as any).executeOperation(operation);

    expect(result).toEqual(expect.objectContaining({ manual: true, reason: expect.stringContaining('recall') }));
    expect(factory.getAdapter).not.toHaveBeenCalled();
  });

  it('derives delivery only from an applied dispatch for the exact attempt and shipment', async () => {
    const order = makeOrder('naver');
    const previous = { ...makeOperation(order), status: 'succeeded' };
    const conditions: unknown[] = [];
    const inserted: Array<Record<string, unknown>> = [];
    const db = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn((condition: unknown) => {
            conditions.push(condition);
            return Promise.resolve([previous]);
          }),
        })),
      })),
      insert: jest.fn(() => ({
        values: jest.fn((values: Array<Record<string, unknown>>) => {
          inserted.push(...values);
          return { onConflictDoNothing: jest.fn().mockResolvedValue(undefined) };
        }),
      })),
    };
    const worker = new ShipmentDispatchInboxWorker(
      { db } as any,
      { getAdapter: jest.fn() } as any,
      { updateOrderShipmentAttemptProjection: jest.fn() } as any,
    );
    const delivered = {
      shipmentId: SHIPPED.shipmentId,
      dispatchAttemptId: SHIPPED.dispatchAttemptId,
      attemptNo: 1,
      providerEventId: 'provider-event-1',
      deliveredAt: '2026-07-14T01:00:00.000Z',
    };

    await (worker as any).ensureOperations('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'ShipmentDelivered', delivered);

    expect(collectConditionValues(conditions[0])).toEqual(
      expect.arrayContaining([SHIPPED.dispatchAttemptId, SHIPPED.shipmentId, 'dispatch']),
    );
    expect(inserted).toEqual([
      expect.objectContaining({
        dispatchAttemptId: SHIPPED.dispatchAttemptId,
        shipmentId: SHIPPED.shipmentId,
        salesOrderId: order.salesOrderId,
        operation: 'delivery',
        channel: 'naver',
        externalOrderId: order.channelOrderId,
      }),
    ]);
  });

  it('terminally mirrors a manual prior dispatch instead of retrying delivery forever', async () => {
    const order = makeOrder('naver');
    const previous = {
      ...makeOperation(order),
      status: 'manual_adjustment_required',
      errorMessage: 'provider dispatch must be entered by an operator',
    };
    const inserted: Array<Record<string, unknown>> = [];
    const db = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({ where: jest.fn().mockResolvedValue([previous]) })),
      })),
      insert: jest.fn(() => ({
        values: jest.fn((values: Array<Record<string, unknown>>) => {
          inserted.push(...values);
          return { onConflictDoNothing: jest.fn().mockResolvedValue(undefined) };
        }),
      })),
    };
    const worker = new ShipmentDispatchInboxWorker(
      { db } as any,
      { getAdapter: jest.fn() } as any,
      { updateOrderShipmentAttemptProjection: jest.fn() } as any,
    );

    await (worker as any).ensureOperations('inbox-delivery', 'ShipmentDelivered', {
      shipmentId: SHIPPED.shipmentId,
      dispatchAttemptId: SHIPPED.dispatchAttemptId,
      attemptNo: 1,
      providerEventId: 'provider-event-1',
      deliveredAt: '2026-07-14T01:00:00.000Z',
    });

    expect(inserted).toEqual([
      expect.objectContaining({
        salesOrderId: order.salesOrderId,
        operation: 'delivery',
        status: 'manual_adjustment_required',
        errorMessage: expect.stringContaining('provider dispatch must be entered by an operator'),
      }),
    ]);
  });

  it.each(['pending', 'processing', 'failed'])(
    'keeps a %s prior dispatch retryable without creating a downstream operation',
    async (status) => {
      const previous = { ...makeOperation(makeOrder('naver')), status };
      const insert = jest.fn();
      const db = {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn().mockResolvedValue([previous]) })),
        })),
        insert,
      };
      const worker = new ShipmentDispatchInboxWorker(
        { db } as any,
        { getAdapter: jest.fn() } as any,
        { updateOrderShipmentAttemptProjection: jest.fn() } as any,
      );

      await expect(
        (worker as any).ensureOperations('inbox-delivery', 'ShipmentDelivered', {
          shipmentId: SHIPPED.shipmentId,
          dispatchAttemptId: SHIPPED.dispatchAttemptId,
          attemptNo: 1,
          providerEventId: 'provider-event-1',
          deliveredAt: '2026-07-14T01:00:00.000Z',
        }),
      ).rejects.toThrow('is not terminal');
      expect(insert).not.toHaveBeenCalled();
    },
  );

  it('projects Medusa shipment attempts without calling a legacy adapter', async () => {
    const { worker, factory, medusaClient } = makeWorker();
    const order = makeOrder('medusa', { channelOrderId: 'order_medusa_1', isPartial: true });

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual({ manual: false, result: { projected: true } });
    expect(factory.getAdapter).not.toHaveBeenCalled();
    expect(medusaClient.updateOrderShipmentAttemptProjection).toHaveBeenCalledWith(
      'order_medusa_1',
      expect.objectContaining({ operation: 'dispatch', order }),
    );
  });

  it('quarantines unsupported 3PL routing as an operator-visible manual operation', async () => {
    const { worker, factory } = makeWorker();
    const order = makeOrder('3pl', { channelOrderId: '3pl-order-1' });

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual(expect.objectContaining({ manual: true, reason: expect.stringContaining('3PL') }));
    expect(factory.getAdapter).not.toHaveBeenCalled();
  });

  it('classifies malformed provider identities as manual before any provider call', async () => {
    const { worker, factory } = makeWorker();
    const order = makeOrder('coupang', { channelOrderId: 'not-a-number' });

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual(expect.objectContaining({ manual: true, reason: expect.stringContaining('invalid') }));
    expect(factory.getAdapter).not.toHaveBeenCalled();
  });

  it('쿠팡 발송에 리스팅 식별자가 없으면 provider 호출 전에 수동 작업으로 남긴다', async () => {
    // 쿠팡 송장 API 는 vendorItemId(= channelProductId)에 키를 건다. 없는 식별자는 재시도로
    // 생기지 않으므로 실패가 아니라 운영자가 볼 수동 작업이다.
    const { worker, factory } = makeWorker();
    const base = makeOrder('coupang');
    const order = { ...base, lines: [{ ...base.lines[0], channelProductId: undefined }] };

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual(
      expect.objectContaining({ manual: true, reason: expect.stringContaining('listing identifier') }),
    );
    expect(factory.getAdapter).not.toHaveBeenCalled();
  });

  it('네이버 발송은 리스팅 식별자가 없어도 주문 라인 식별자만으로 진행한다', async () => {
    // 네이버는 productOrderId(= channelOrderItemId)에 키를 걸므로 리스팅 식별자가 필요 없다.
    const { worker, naverExecute } = makeWorker();
    const base = makeOrder('naver');
    const order = { ...base, lines: [{ ...base.lines[0], channelProductId: undefined }] };

    const result = await (worker as any).executeOperation(makeOperation(order));

    expect(result).toEqual(expect.objectContaining({ manual: false }));
    expect(naverExecute).toHaveBeenCalledTimes(1);
  });

  it('fails a provider result instead of recording a false success', async () => {
    const { worker, naverExecute } = makeWorker();
    const order = makeOrder('naver');
    naverExecute.mockResolvedValueOnce({ success: false, errors: [{ message: 'provider rejected' }] });

    await expect((worker as any).executeOperation(makeOperation(order))).rejects.toThrow('provider rejected');
  });

  it('쿠팡이 «다시 보내도 안 된다»(retryRequired:false)고 거절하면 재시도하지 않고 수동 처리로 돌린다', async () => {
    const { worker, coupangExecute } = makeWorker();
    coupangExecute.mockResolvedValueOnce({
      success: false,
      errors: [{ id: '100000000000000001', message: 'INVALID_STATUS: 상품준비중이 아님', retryable: false }],
    });

    const result = await (worker as any).executeOperation(makeOperation(makeOrder('coupang')));

    expect(result).toEqual({ manual: true, reason: expect.stringContaining('INVALID_STATUS: 상품준비중이 아님') });
  });

  it('쿠팡 거절에 재시도할 항목(retryRequired:true)이 하나라도 있으면 실패로 남겨 다시 보낸다', async () => {
    const { worker, coupangExecute } = makeWorker();
    coupangExecute.mockResolvedValueOnce({
      success: false,
      errors: [
        { id: '100000000000000001', message: 'INVALID_STATUS', retryable: false },
        { id: '100000000000000002', message: 'BUSY (재시도 필요)', retryable: true },
      ],
    });

    await expect((worker as any).executeOperation(makeOperation(makeOrder('coupang')))).rejects.toThrow('BUSY');
  });

  it('retryable 을 모르는 실패(전송 오류 등)는 지금처럼 다시 보낸다', async () => {
    const { worker, coupangExecute } = makeWorker();
    coupangExecute.mockResolvedValueOnce({ success: false, errors: [{ message: '발송 처리 실패: 쿠팡 네트워크' }] });

    await expect((worker as any).executeOperation(makeOperation(makeOrder('coupang')))).rejects.toThrow(
      '쿠팡 네트워크',
    );
  });

  it('skips an already-succeeded per-order operation after a worker restart', async () => {
    const { worker, factory } = makeWorker();
    const operation = makeOperation(makeOrder('naver'));
    operation.status = 'succeeded';

    await (worker as any).processOperation(operation);

    expect(factory.getAdapter).not.toHaveBeenCalled();
  });

  it('serializes Medusa projection with a database advisory transaction lock', async () => {
    const { worker, transaction, advisoryExecute, medusaClient } = makeWorker();
    const order = makeOrder('medusa', { channelOrderId: 'order_medusa_1' });

    await (worker as any).executeOperation(makeOperation(order));

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(advisoryExecute).toHaveBeenCalledTimes(1);
    expect(medusaClient.updateOrderShipmentAttemptProjection).toHaveBeenCalledTimes(1);
  });
});

describe('ShipmentDispatchInboxWorker operation observability', () => {
  it.each([
    ['pending', 'pending'],
    ['processing', 'pending'],
    ['provider_acknowledged', 'pending'],
    ['failed', 'recovery_required'],
    ['manual_adjustment_required', 'manual_adjustment_required'],
    ['succeeded', 'succeeded'],
  ] as const)('maps durable %s state to operator status %s keyed by attempt and order', async (status, expected) => {
    const order = makeOrder('naver');
    const operation = {
      ...makeOperation(order),
      status,
      attempts: 2,
      errorMessage: status === 'failed' ? 'provider timeout' : null,
      lastAttemptAt: new Date('2026-07-14T01:00:00.000Z'),
      updatedAt: new Date('2026-07-14T01:01:00.000Z'),
    };
    const conditions: unknown[] = [];
    const db = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn((condition: unknown) => {
            conditions.push(condition);
            return { orderBy: jest.fn().mockResolvedValue([operation]) };
          }),
        })),
      })),
    };
    const worker = new ShipmentDispatchInboxWorker(
      { db } as any,
      { getAdapter: jest.fn() } as any,
      { updateOrderShipmentAttemptProjection: jest.fn() } as any,
    );

    const [observation] = await worker.getOperationObservability(SHIPPED.dispatchAttemptId, order.salesOrderId);

    expect(collectConditionValues(conditions[0])).toEqual(
      expect.arrayContaining([SHIPPED.dispatchAttemptId, order.salesOrderId]),
    );
    expect(observation).toEqual(
      expect.objectContaining({
        dispatchAttemptId: SHIPPED.dispatchAttemptId,
        salesOrderId: order.salesOrderId,
        status: expected,
        attempts: 2,
      }),
    );
  });
});

function makeDurableOperationWorker(
  operation: any,
  options: { failProviderAckOnce?: boolean; reconciliationApplied?: boolean } = {},
) {
  const updates: Array<Record<string, unknown>> = [];
  const conditions: unknown[] = [];
  let providerAckFailed = false;
  const update = jest.fn(() => ({
    set: jest.fn((values: Record<string, unknown>) => ({
      where: jest.fn((condition: unknown) => {
        updates.push(values);
        conditions.push(condition);
        const shouldFail =
          options.failProviderAckOnce && values.status === 'provider_acknowledged' && !providerAckFailed;
        if (shouldFail) providerAckFailed = true;
        const completed = (shouldFail ? Promise.reject(new Error('provider ack write failed')) : Promise.resolve()) as
          | (Promise<void> & { returning: () => Promise<any[]> })
          | any;
        completed.returning = async () => [
          {
            ...operation,
            ...values,
            attempts: values.attempts ? Number(operation.attempts ?? 0) + 1 : operation.attempts,
          },
        ];
        return completed;
      }),
    })),
  }));
  const adapterExecute = jest.fn().mockResolvedValue({ success: true, data: {} });
  const reconcileCommand = jest.fn().mockResolvedValue({
    applied: options.reconciliationApplied ?? false,
    evidence: { trackingMatched: options.reconciliationApplied ?? false },
  });
  const factory = { getAdapter: jest.fn(() => ({ executeCommand: adapterExecute, reconcileCommand })) };
  const worker = new ShipmentDispatchInboxWorker(
    { db: { update } } as any,
    factory as any,
    { updateOrderShipmentAttemptProjection: jest.fn() } as any,
  );
  return { worker, updates, conditions, factory, adapterExecute, reconcileCommand };
}

describe('ShipmentDispatchInboxWorker durable operation recovery', () => {
  it.each([
    [false, 'manual_adjustment_required'],
    [true, 'failed'],
  ])('쿠팡 거절의 retryable=%s 는 작업을 %s 로 남긴다', async (retryable, status) => {
    const operation = { ...makeOperation(makeOrder('coupang')), status: 'pending', attempts: 0 };
    const { worker, updates, adapterExecute } = makeDurableOperationWorker(operation);
    adapterExecute.mockResolvedValueOnce({
      success: false,
      errors: [{ id: '100000000000000001', message: 'INVALID_STATUS', retryable }],
    });

    await (worker as any).processOperation(operation);

    expect(updates.at(-1)).toEqual(
      expect.objectContaining({ status, errorMessage: expect.stringContaining('INVALID_STATUS') }),
    );
  });

  it('reclaims an expired processing operation with a fresh bounded lease', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-14T01:00:00.000Z'));
    try {
      const order = makeOrder('naver');
      const operation = {
        ...makeOperation(order),
        status: 'processing',
        leaseExpiresAt: new Date('2026-07-14T00:59:00.000Z'),
      };
      const { worker, updates, conditions } = makeDurableOperationWorker(operation);

      await (worker as any).processOperation(operation);

      expect(updates[0]).toEqual(
        expect.objectContaining({
          status: 'processing',
          processingStartedAt: new Date('2026-07-14T01:00:00.000Z'),
          leaseExpiresAt: new Date('2026-07-14T01:05:00.000Z'),
        }),
      );
      expect(updates).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'provider_acknowledged' })]));
      expect(collectConditionValues(conditions[0])).toEqual(
        expect.arrayContaining(['processing', '2026-07-14T01:00:00.000Z']),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('resumes after a crash following durable provider acknowledgement without a second provider call', async () => {
    const order = makeOrder('naver');
    const operation = makeOperation(order);
    operation.status = 'pending';
    operation.attempts = 0;
    const { worker, updates, adapterExecute } = makeDurableOperationWorker(operation);
    const finalize = jest
      .spyOn(worker as any, 'finalizeProviderAcknowledgement')
      .mockRejectedValueOnce(new Error('simulated crash'))
      .mockResolvedValueOnce(undefined);

    await expect((worker as any).processOperation(operation)).rejects.toThrow('simulated crash');
    expect(updates).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'provider_acknowledged' })]));

    await (worker as any).processOperation({ ...operation, status: 'provider_acknowledged' });

    expect(adapterExecute).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledTimes(2);
  });

  it('reconciles provider state after provider success but before the DB acknowledgement write', async () => {
    const order = makeOrder('naver');
    const operation = { ...makeOperation(order), status: 'pending', attempts: 0 };
    const { worker, adapterExecute, reconcileCommand } = makeDurableOperationWorker(operation, {
      failProviderAckOnce: true,
      reconciliationApplied: true,
    });

    await expect((worker as any).processOperation(operation)).rejects.toThrow('provider ack write failed');
    expect(adapterExecute).toHaveBeenCalledTimes(1);

    operation.status = 'processing';
    operation.attempts = 1;
    operation.leaseExpiresAt = new Date(0);
    await (worker as any).processOperation(operation);

    expect(reconcileCommand).toHaveBeenCalledTimes(1);
    expect(adapterExecute).toHaveBeenCalledTimes(1);
  });

  it.each(['FulfillmentProgressed', 'FulfillmentReopened'] as const)(
    'terminally acknowledges %s so the inbox cannot accumulate an unowned backlog',
    async (eventType) => {
      const { worker, updates, factory } = makeDurableOperationWorker({});
      await worker.processClaimedEvent({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        eventType,
        payload: {} as any,
      });

      expect(updates).toEqual([expect.objectContaining({ status: 'published', errorMessage: null })]);
      expect(factory.getAdapter).not.toHaveBeenCalled();
    },
  );
});
