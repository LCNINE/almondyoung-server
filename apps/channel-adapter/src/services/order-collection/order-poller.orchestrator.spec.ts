import { Logger } from '@nestjs/common';
import { Param, SQL } from 'drizzle-orm';
import { ConflictError } from '@app/shared';
import { ORDER_STREAM } from '@packages/event-contracts/streams';
import { OrderPollerOrchestrator } from './order-poller.orchestrator';
import {
  CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
  COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED,
  ChannelOrderProvider,
  OrderCollectionFailureItem,
  OrderFetchItem,
  OrderLifecycleEventItem,
  ORDER_COLLECTION_PROCESSING_FAILED,
  OrderProcessingFailureItem,
} from './channel-order-provider.interface';
import { OrderProcessingStageError } from './order-processing-stage.error';
import { NaverOrderSource } from './naver-order.source';
import { ChannelOrderTranslator } from './channel-order.translator';
import { createOrderProvider, TranslatingOrderProvider } from './translating-order.provider';
import { CoupangOrderSource } from './coupang-order.source';
import { CollectedOrderReader } from './collected-order.reader';
import { MarketOrderTracker } from '../market-stock/market-order-tracker';
import { InMemoryMarketStock } from '../market-stock/testing/in-memory-market-stock';
import { CoupangRateLimiter, coupangRateLimiter } from '../../adapters/coupang/clients/coupang-rate-limiter';

describe('OrderPollerOrchestrator', () => {
  it('ingests a virtual provider through the transactional mapping and typed outbox path without polling Core', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [makeOrder('2026-09-16T12:00:00.000Z')],
        failures: [],
        lifecycleEvents: [],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const salesChannels = makeSalesChannelClient(['medusa']);
    const orchestrator = new OrderPollerOrchestrator(
      [],
      syncStatus as any,
      outbox as any,
      makeHashService() as any,
      makeFailureService() as any,
      db as any,
      salesChannels as any,
      makeMarketOrderTracker() as any,
    );

    const result = await orchestrator.ingestProvider(provider);

    expect(result).toEqual([
      {
        externalOrderId: 'medusa_order_1',
        orderId: '11111111-1111-4111-8111-111111111111',
        enqueued: true,
      },
    ]);
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'OrderCreated' }),
      expect.anything(),
    );
    expect(salesChannels.getActiveSites).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncStart).not.toHaveBeenCalled();
  });

  it('does not create a duplicate Core order when a Medusa order changes from authorized to captured', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] })
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:10:00.000Z')], failures: [] }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();

    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'OrderCreated',
        aggregateId: '11111111-1111-4111-8111-111111111111',
      }),
      expect.anything(),
    );
    expect(db.mappings.size).toBe(1);
    expect(syncStatus.recordSyncComplete).toHaveBeenCalledTimes(2);
  });

  it('uses one Core order aggregate for creation and lifecycle events observed in the same batch', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [makeOrder('2026-05-26T01:00:00.000Z')],
        failures: [],
        lifecycleEvents: [makeLifecycleEvent('OrderCancelled', 'cancelled', '2026-05-26T01:00:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    // 이 케이스만 mock 을 타입 지어 둔다 — 아래에서 `partitionKey` 를 실제로 읽기 때문이다.
    const outbox = {
      enqueue: jest
        .fn<Promise<void>, [{ eventType: string; aggregateId: string; partitionKey?: string }, unknown]>()
        .mockResolvedValue(undefined),
    };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(outbox.enqueue).toHaveBeenCalledTimes(2);
    expect(outbox.enqueue.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({
        eventType: 'OrderCreated',
        aggregateId: '11111111-1111-4111-8111-111111111111',
      }),
      expect.objectContaining({
        eventType: 'OrderCancelled',
        aggregateId: '11111111-1111-4111-8111-111111111111',
        payload: expect.objectContaining({
          orderId: '11111111-1111-4111-8111-111111111111',
        }),
      }),
    ]);

    // 두 적재 모두 파티션 키가 **채널명**이어야 한다 (Task 6-C-3). ORDER_STREAM 에는 파생
    // 함수가 없어 생략하면 `aggregateId`(주문 UUID)로 떨어지고, 그 순간 채널 단위 순서가
    // 조용히 사라진다 — 옛 경로는 행의 `partition_key` 컬럼(= 채널명)을 Kafka 키로 썼다.
    // 이 단언이 없으면 `partitionKey` 를 지워도 스펙이 초록이다.
    expect(outbox.enqueue.mock.calls.map(([event]) => event.partitionKey)).toEqual(['medusa', 'medusa']);
  });

  it('수집된 주문의 해시가 바뀌면 격리하지 않고 OrderModified 를 한 번 보낸다', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] })
        .mockResolvedValueOnce({
          orders: [makeOrder('2026-05-26T01:10:00.000Z', { totalAmount: 12000 })],
          failures: [],
        })
        .mockResolvedValueOnce({
          orders: [makeOrder('2026-05-26T01:10:00.000Z', { totalAmount: 12000 })],
          failures: [],
        }),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const failures = makeFailureService();
    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      makeSyncStatus() as any,
      outbox as any,
      makeHashService() as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();
    await orchestrator.poll();

    const modified = outbox.enqueue.mock.calls.filter(([event]) => event.eventType === 'OrderModified');
    expect(modified).toHaveLength(1);
    expect(modified[0][0]).toMatchObject({
      aggregateId: '11111111-1111-4111-8111-111111111111',
      partitionKey: 'medusa',
      payload: {
        orderId: '11111111-1111-4111-8111-111111111111',
        salesChannel: 'medusa',
        externalOrderId: 'medusa_order_1',
        modifiedAt: '2026-05-26T01:10:00.000Z',
        snapshot: { lines: [expect.objectContaining({ channelOrderItemId: 'item_1', quantity: 1 })] },
      },
    });
    expect(failures.recordFailure).not.toHaveBeenCalled();
  });

  it('emits collected Medusa cancellation and refund lifecycle events separately from order modifications', async () => {
    const db = makeDb();
    const lifecycleEvents = [
      makeLifecycleEvent('OrderCancelled', 'cancelled', '2026-05-26T01:10:00.000Z'),
      makeLifecycleEvent('OrderRefundCreated', 'refund:ref_1', '2026-05-26T01:10:00.000Z'),
    ];
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] })
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:10:00.000Z')], failures: [], lifecycleEvents })
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:10:00.000Z')], failures: [], lifecycleEvents }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();
    await orchestrator.poll();

    expect(outbox.enqueue).toHaveBeenCalledTimes(3);
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'OrderCancelled',
        aggregateId: '11111111-1111-4111-8111-111111111111',
        payload: expect.objectContaining({
          orderId: '11111111-1111-4111-8111-111111111111',
          reason: 'ADMIN_CANCEL',
        }),
      }),
      expect.anything(),
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'OrderRefundCreated',
        aggregateId: '11111111-1111-4111-8111-111111111111',
        payload: expect.objectContaining({
          orderId: '11111111-1111-4111-8111-111111111111',
          refundId: 'ref_1',
        }),
      }),
      expect.anything(),
    );
    expect(outbox.enqueue).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'OrderModified' }),
      expect.anything(),
    );
    expect(failures.recordFailure).not.toHaveBeenCalledWith(
      'medusa',
      expect.objectContaining({ reason: COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED }),
      expect.anything(),
    );
  });

  it.each([
    ['ChannelReturnRequested', 'return:ret_1:requested', { returnId: 'ret_1', requestId: 'req_1' }],
    [
      'ChannelReturnCancelled',
      'return:ret_1:cancelled',
      { returnId: 'ret_1', cancelledAt: '2026-05-26T01:10:00.000Z' },
    ],
    ['ChannelReturnPrepaid', 'return:ret_1:prepaid', { returnId: 'ret_1', requestId: 'req_1', amount: 8000 }],
    ['ChannelReturnSettled', 'return:ret_1:settled', { returnId: 'ret_1', requestId: 'req_1', refundAmount: 24000 }],
  ] as const)('%s 관측은 채널 키를 붙여 한 번만 적재한다', async (eventType, eventKey, expected) => {
    const db = makeDb();
    const lifecycleEvents = [makeReturnEvent(eventType, eventKey, '2026-05-26T01:10:00.000Z')];
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] })
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:10:00.000Z')], failures: [], lifecycleEvents })
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:10:00.000Z')], failures: [], lifecycleEvents }),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      makeSyncStatus() as any,
      outbox as any,
      makeHashService() as any,
      makeFailureService() as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();
    await orchestrator.poll();

    const returnCalls = outbox.enqueue.mock.calls.filter(([arg]) => arg.eventType === eventType);
    expect(returnCalls).toHaveLength(1);
    expect(returnCalls[0][0]).toMatchObject({
      aggregateId: '11111111-1111-4111-8111-111111111111',
      payload: {
        orderId: '11111111-1111-4111-8111-111111111111',
        salesChannel: 'medusa',
        externalOrderId: 'medusa_order_1',
        ...expected,
      },
    });
  });

  it('환불 lifecycle 이 함께 와도 내용 변경은 OrderModified 로 간다', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] })
        .mockResolvedValueOnce({
          orders: [
            makeOrder('2026-05-26T01:10:00.000Z', {
              totalAmount: 12000,
              eligibleForOrderCreation: false,
            }),
          ],
          failures: [],
          lifecycleEvents: [makeLifecycleEvent('OrderRefundCreated', 'refund:ref_1', '2026-05-26T01:10:00.000Z')],
        }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();

    expect(outbox.enqueue).toHaveBeenCalledTimes(3);
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'OrderRefundCreated' }),
      expect.anything(),
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'OrderModified' }),
      expect.anything(),
    );
    expect(failures.recordFailure).not.toHaveBeenCalled();
  });

  it('환불 행이 늦어도 내용 변경은 OrderModified 로 간다', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] })
        .mockResolvedValueOnce({
          orders: [
            makeOrder('2026-05-26T01:10:00.000Z', {
              totalAmount: 12000,
              eligibleForOrderCreation: false,
            }),
          ],
          failures: [],
          lifecycleEvents: [],
        }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();

    expect(outbox.enqueue).toHaveBeenCalledTimes(2);
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'OrderModified' }),
      expect.anything(),
    );
    expect(failures.recordFailure).not.toHaveBeenCalled();
  });

  it('does not create a Core order from an uncollected lifecycle-only Medusa snapshot but advances the watermark', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [makeOrder('2026-05-26T01:10:00.000Z', { eligibleForOrderCreation: false })],
        failures: [],
        lifecycleEvents: [makeLifecycleEvent('OrderRefundCreated', 'refund:ref_1', '2026-05-26T01:10:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(db.mappings.size).toBe(0);
    expect(failures.recordFailure).not.toHaveBeenCalled();
    // The snapshot is terminal (never collectable), so the watermark advances past it instead
    // of pinning the poller to this timestamp forever.
    expect(syncStatus.recordSyncComplete).toHaveBeenCalledWith(
      'medusa',
      'orders',
      expect.objectContaining({
        eventCount: 0,
        watermark: new Date('2026-05-26T01:10:00.000Z'),
      }),
    );
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:10:00.000Z'));
  });

  it('does not stall the incremental window on a repeating uncollected lifecycle-only snapshot', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [makeOrder('2026-05-26T01:10:00.000Z', { eligibleForOrderCreation: false })],
        failures: [],
        lifecycleEvents: [makeLifecycleEvent('OrderRefundCreated', 'refund:ref_1', '2026-05-26T01:10:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(provider.fetchOrders).toHaveBeenNthCalledWith(1, null);
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:10:00.000Z'));

    await orchestrator.poll();

    // Second poll fetches from the rewound watermark (01:10 − 2min), not from null: the
    // terminal snapshot did not freeze the watermark and the scan window keeps moving forward.
    expect(provider.fetchOrders).toHaveBeenLastCalledWith(new Date('2026-05-26T01:08:00.000Z'));
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:10:00.000Z'));
  });

  it('processes an order before its own lifecycle events sharing a timestamp, then advances the watermark', async () => {
    const db = makeDb();
    const sourceUpdatedAt = '2026-05-26T01:10:00.000Z';
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [makeOrder(sourceUpdatedAt)],
        failures: [],
        lifecycleEvents: [makeLifecycleEvent('OrderRefundCreated', 'refund:ref_1', sourceUpdatedAt)],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    // The order sorts ahead of its lifecycle event, so its mapping exists by the time the
    // refund is processed: both emit in order and the watermark advances to the shared
    // timestamp. A missing mapping at lifecycle time is therefore terminal UNLESS the order is
    // quarantined (covered by the next test), in which case the watermark is held instead.
    expect(outbox.enqueue.mock.calls.map(([event]) => event.eventType)).toEqual(['OrderCreated', 'OrderRefundCreated']);
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:10:00.000Z'));
  });

  it('holds the watermark on a lifecycle event observed for a still-quarantined order', async () => {
    const db = makeDb();
    const quarantinedFailure: OrderCollectionFailureItem = {
      externalOrderId: 'medusa_order_quarantined',
      sourceUpdatedAt: '2026-05-26T01:00:00.000Z',
      reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
      affectedLineIds: ['item_missing'],
      rawOrder: { id: 'medusa_order_quarantined' },
    };
    const quarantinedRefund: OrderLifecycleEventItem = {
      externalOrderId: 'medusa_order_quarantined',
      sourceUpdatedAt: '2026-05-26T01:00:00.000Z',
      eventType: 'OrderRefundCreated',
      eventKey: 'refund:ref_q',
      payload: {
        refundId: 'ref_q',
        paymentId: 'pay_q',
        amount: 5000,
        currency: 'KRW',
        reason: 'MEDUSA_REFUND',
        createdBy: 'medusa',
        createdAt: '2026-05-26T01:00:00.000Z',
      },
      rawEvent: { externalOrderId: 'medusa_order_quarantined', refundId: 'ref_q' },
    };
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        // A different, collectable order at a LATER timestamp would normally push the watermark
        // forward — the hold must keep it pinned below the unrecorded refund at 01:00.
        orders: [makeOrder('2026-05-26T01:05:00.000Z')],
        failures: [quarantinedFailure],
        lifecycleEvents: [quarantinedRefund],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    // The refund has no Core mapping yet (its order is quarantined), so it is not emitted and the
    // replay path would never reprocess it — the watermark must therefore stay at/below the
    // observation so the next poll re-fetches it once the quarantine is replayed. Critically, the
    // collected 01:05 order does NOT drag the watermark past the unrecorded refund at 01:00.
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'OrderCreated' }),
      expect.anything(),
    );
    expect(outbox.enqueue).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'OrderRefundCreated' }),
      expect.anything(),
    );
    expect(failures.recordFailure).toHaveBeenCalledTimes(1);
    expect(syncStatus.recordSyncComplete).toHaveBeenCalledWith(
      'medusa',
      'orders',
      expect.objectContaining({ watermark: new Date('2026-05-26T01:00:00.000Z') }),
    );
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:00:00.000Z'));
  });

  it('rewinds the existing watermark by two minutes when fetching incremental orders', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [] }),
    };
    const syncStatus = makeSyncStatus(new Date('2026-05-26T01:10:00.000Z'));
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(provider.fetchOrders).toHaveBeenCalledWith(new Date('2026-05-26T01:08:00.000Z'));
  });

  // #599: 이중 크론(또는 5분보다 오래 걸린 폴)이 겹치면 두 폴이 같은 옛 해시를 읽고 **둘 다**
  // 트랜잭션에 진입해 같은 사실을 두 번 발행했다. 두 이벤트는 messageId 가 달라 core 의
  // `checkAndRecordEvent` 멱등 가드가 잡지 못한다. 라이브에서 08-10 이후 8건 실측됐다.
  it('emits a lifecycle event once when two concurrent polls observe the same stale hash', async () => {
    const db = makeDb();
    db.mappings.set('medusa:medusa_order_1', {
      salesChannel: 'medusa',
      channelOrderId: 'medusa_order_1',
      wmsOrderId: '11111111-1111-4111-8111-111111111111',
    });
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [],
        lifecycleEvents: [makeLifecycleEvent('OrderCancelled', 'cancelled', '2026-05-26T01:00:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await Promise.all([orchestrator.poll(), orchestrator.poll()]);

    const cancellations = outbox.enqueue.mock.calls.filter(
      ([event]: [{ eventType: string }, unknown]) => event.eventType === 'OrderCancelled',
    );
    expect(cancellations).toHaveLength(1);
  });

  // #656: `payload.orderId` 는 여기서 만든 id 라 core 의 `sales_orders.id` 가 아니다. core 가 SO 를
  // 찾을 수 있게 `OrderCreated` 와 같은 채널 키를 lifecycle 이벤트에도 실어야 한다.
  it('carries the channel key on lifecycle events so Core can resolve the sales order', async () => {
    const db = makeDb();
    db.mappings.set('medusa:medusa_order_1', {
      salesChannel: 'medusa',
      channelOrderId: 'medusa_order_1',
      wmsOrderId: '11111111-1111-4111-8111-111111111111',
    });
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [],
        lifecycleEvents: [
          makeLifecycleEvent('OrderCancelled', 'cancelled', '2026-05-26T01:00:00.000Z'),
          makeLifecycleEvent('OrderRefundCreated', 'refund:ref_1', '2026-05-26T01:05:00.000Z'),
        ],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    for (const eventType of ['OrderCancelled', 'OrderRefundCreated']) {
      expect(outbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType,
          payload: expect.objectContaining({
            salesChannel: 'medusa',
            externalOrderId: 'medusa_order_1',
          }),
        }),
        expect.anything(),
      );
    }
  });

  // #599: 변경 격리 경로도 해시 확인이 트랜잭션 밖이라 같은 레이스를 갖는다.
  it('두 폴링이 같은 낡은 해시를 봐도 OrderModified 는 한 번', async () => {
    const db = makeDb();
    db.mappings.set('medusa:medusa_order_1', {
      salesChannel: 'medusa',
      channelOrderId: 'medusa_order_1',
      wmsOrderId: '11111111-1111-4111-8111-111111111111',
    });
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [
          makeOrder('2026-05-26T01:10:00.000Z', {
            totalAmount: 12000,
            eligibleForOrderCreation: false,
          }),
        ],
        failures: [],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await Promise.all([orchestrator.poll(), orchestrator.poll()]);

    const modified = outbox.enqueue.mock.calls.filter(([e]) => e.eventType === 'OrderModified');
    expect(modified).toHaveLength(1);
  });

  it('uses the mapping insert as the OrderCreated idempotency gate', async () => {
    const db = makeDb({ conflictOnInsert: true });
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(hashes.upsert).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncComplete).toHaveBeenCalledWith(
      'medusa',
      'orders',
      expect.objectContaining({
        eventCount: 0,
        watermark: new Date('2026-05-26T01:00:00.000Z'),
      }),
    );
  });

  it('retains a mixed valid/invalid Medusa order as a failure without emitting OrderCreated', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [makeFailure('2026-05-26T01:00:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(failures.recordFailure).toHaveBeenCalledWith(
      'medusa',
      expect.objectContaining({
        externalOrderId: 'medusa_order_1',
        reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
        affectedLineIds: ['item_missing'],
      }),
    );
    expect(syncStatus.recordSyncComplete).toHaveBeenCalledWith(
      'medusa',
      'orders',
      expect.objectContaining({
        eventCount: 0,
        watermark: new Date('2026-05-26T01:00:00.000Z'),
      }),
    );
    expect(failures.recordFailure.mock.invocationCallOrder[0]).toBeLessThan(
      syncStatus.recordSyncComplete.mock.invocationCallOrder[0],
    );
  });

  it('does not advance the polling watermark when failure quarantine storage fails', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [makeFailure('2026-05-26T01:00:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();
    failures.recordFailure.mockRejectedValue(new Error('quarantine failed'));

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(syncStatus.recordSyncComplete).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncFailure).toHaveBeenCalledWith('medusa', 'orders', {
      message: 'quarantine failed',
    });
    expect(syncStatus.lastSyncAt()).toBeNull();
  });

  // #647. 이미 Core 로 넘어간 주문이 재폴링에서 식별에 실패하는 일은 흔하다 — Medusa 는 주문
  // 라인에 상품 정보를 비정규화해 두므로, 원본 variant 가 사라지면 평면 필드만 남고 식별자는
  // 증발한다. 그 주문은 만들 것이 없으므로 격리 대상이 아니다. 격리하면 운영 큐가 조치 불가능한
  // 거짓 경보로 찬다 (실측 117건 전부가 이 경우였다).
  it('does not quarantine an identification failure for an order that is already collected', async () => {
    const db = makeDb({ collected: ['medusa_order_1'] });
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [makeFailure('2026-05-26T01:00:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(failures.recordFailure).not.toHaveBeenCalled();
    // 건너뛴 항목도 워터마크는 밀어야 한다. 안 그러면 같은 주문을 영원히 다시 집는다.
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:00:00.000Z'));
  });

  // 옛 코드가 남긴 격리는 코드 수정만으로 사라지지 않는다. 그 주문은 앞으로 계속
  // 건너뛰어지므로, 여기서 닫지 않으면 그 행을 닫아줄 경로가 영영 없다.
  it('closes a stale open quarantine when it skips an already-collected order', async () => {
    const db = makeDb({ collected: ['medusa_order_1'] });
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [makeFailure('2026-05-26T01:00:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();
    failures.findOpenByExternalOrderId.mockResolvedValue({ id: 'stale_failure_1' });

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(failures.findOpenByExternalOrderId).toHaveBeenCalledWith(
      'medusa',
      'medusa_order_1',
      CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
    );
    expect(failures.closeAsAlreadyCollected).toHaveBeenCalledWith(
      'stale_failure_1',
      expect.any(String),
      'wms_medusa_order_1',
    );
  });

  // 배치 조회가 존재하는 이유가 바로 이 경우다 — 한 폴링에 두 종류가 섞여 온다.
  it('separates already-collected failures from genuine ones within a single poll', async () => {
    const db = makeDb({ collected: ['medusa_order_1'] });
    const genuine = { ...makeFailure('2026-05-26T01:00:00.000Z'), externalOrderId: 'medusa_order_2' };
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [makeFailure('2026-05-26T01:00:00.000Z'), genuine],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(failures.recordFailure).toHaveBeenCalledTimes(1);
    expect(failures.recordFailure).toHaveBeenCalledWith(
      'medusa',
      expect.objectContaining({ externalOrderId: 'medusa_order_2' }),
    );
  });

  // 사유를 안 보면 `collected_order_modification_not_accepted` 는 정의상 항상 매핑을 갖고
  // 있으므로 그 격리 레인 전체가 조용히 죽는다.
  it('does not skip a collected-order-modification failure just because a mapping exists', async () => {
    const db = makeDb({ collected: ['medusa_order_1'] });
    const modification = {
      ...makeFailure('2026-05-26T01:00:00.000Z'),
      reason: COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED,
    };
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [modification] }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(failures.recordFailure).toHaveBeenCalledTimes(1);
  });

  // 매핑이 없는 진짜 미수집 주문은 그대로 격리돼야 한다 — 위 수정이 격리 자체를 죽이면 안 된다.
  it('still quarantines an identification failure for an order that was never collected', async () => {
    const db = makeDb();
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [makeFailure('2026-05-26T01:00:00.000Z')],
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(failures.recordFailure).toHaveBeenCalledTimes(1);
  });

  // #647. replay 는 같은 early-return 에 다시 걸려 `still_quarantined` 를 영원히 반환했다.
  // 운영자가 버튼을 눌러도 아무 설명 없이 같은 상태로 돌아온다. 이미 수집된 주문이면 닫아야 한다.
  it('closes the quarantine as already-collected when replaying a failure whose order is already in Core', async () => {
    const db = makeDb({ collected: ['medusa_order_1'] });
    const provider = {
      channel: 'medusa' as const,
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [] }),
      fetchOrder: jest.fn().mockResolvedValue({
        kind: 'failure',
        failure: makeFailure('2026-05-26T01:00:00.000Z'),
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();
    failures.findById.mockResolvedValue({
      id: 'failure_1',
      channel: 'medusa',
      externalOrderId: 'medusa_order_1',
      reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
      status: 'quarantined',
    });

    const orchestrator = new OrderPollerOrchestrator(
      [provider as any],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    const result = await orchestrator.replayFailure('failure_1');

    expect(result?.status).toBe('closed_already_collected');
    // wmsOrderId 를 함께 싣는다 — 닫은 근거다. 없으면 나중에 감사할 때 매핑 조인을 다시 돌려야 한다.
    expect(failures.closeAsAlreadyCollected).toHaveBeenCalledWith(
      'failure_1',
      expect.any(String),
      'wms_medusa_order_1',
    );
    // 다시 격리하면 status 가 quarantined 로 되돌아가 운영자가 같은 자리를 맴돈다.
    expect(failures.recordFailure).not.toHaveBeenCalled();
  });

  it('closes the quarantine as terminal when a replayed snapshot is no longer eligible for collection', async () => {
    const db = makeDb();
    const provider = {
      channel: 'medusa' as const,
      fetchOrders: jest.fn(),
      fetchOrder: jest.fn().mockResolvedValue({
        kind: 'order',
        order: makeOrder('2026-05-26T01:10:00.000Z', { eligibleForOrderCreation: false }),
      }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();
    failures.findById.mockResolvedValue({
      id: 'failure_1',
      channel: 'medusa',
      externalOrderId: 'medusa_order_1',
      reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
      affectedLineIds: ['item_missing'],
      rawOrder: {},
      sourceUpdatedAt: new Date('2026-05-26T01:00:00.000Z'),
      status: 'quarantined',
      replayedAt: null,
      replayedWmsOrderId: null,
      errorMessage: null,
      createdAt: new Date('2026-05-26T01:00:00.000Z'),
      updatedAt: new Date('2026-05-26T01:00:00.000Z'),
    });

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    const result = await orchestrator.replayFailure('failure_1');

    // The order went terminal (canceled/refunded) since it was quarantined, so it can never be
    // collected. Replaying must close the quarantine instead of leaving the operator stuck on a
    // perpetually still_quarantined record.
    expect(result).toMatchObject({
      status: 'closed_terminal',
      failureId: 'failure_1',
      externalOrderId: 'medusa_order_1',
      emitted: 0,
      dedupedUnchanged: 0,
    });
    expect(failures.closeAsTerminalLifecycle).toHaveBeenCalledWith('failure_1', expect.any(String));
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(failures.markReplayed).not.toHaveBeenCalled();
  });

  it('holds the watermark, then closes the orphaned quarantine once it goes terminal across polls', async () => {
    const db = makeDb();
    // Poll 1: still eligible but missing pimVariant → quarantined (failure) + a refund observation.
    // Poll 2: the same order is now canceled → no longer surfaced as a failure, just a terminal
    // OrderCancelled observation. The orphaned quarantine from poll 1 must be closed.
    const quarantinedFailure: OrderCollectionFailureItem = {
      externalOrderId: 'medusa_order_q',
      sourceUpdatedAt: '2026-05-26T01:00:00.000Z',
      reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
      affectedLineIds: ['item_missing'],
      rawOrder: { id: 'medusa_order_q' },
    };
    const refundObservation: OrderLifecycleEventItem = {
      externalOrderId: 'medusa_order_q',
      sourceUpdatedAt: '2026-05-26T01:00:00.000Z',
      eventType: 'OrderRefundCreated',
      eventKey: 'refund:ref_q',
      payload: {
        refundId: 'ref_q',
        paymentId: 'pay_q',
        amount: 5000,
        currency: 'KRW',
        reason: 'MEDUSA_REFUND',
        createdBy: 'medusa',
        createdAt: '2026-05-26T01:00:00.000Z',
      },
      rawEvent: { externalOrderId: 'medusa_order_q', refundId: 'ref_q' },
    };
    const cancelObservation: OrderLifecycleEventItem = {
      externalOrderId: 'medusa_order_q',
      sourceUpdatedAt: '2026-05-26T01:08:00.000Z',
      eventType: 'OrderCancelled',
      eventKey: 'cancelled',
      payload: {
        reason: 'ADMIN_CANCEL',
        reasonDetail: 'Medusa order lifecycle collected',
        cancelledBy: 'medusa',
        cancelledAt: '2026-05-26T01:08:00.000Z',
        refundRequired: false,
      },
      rawEvent: { externalOrderId: 'medusa_order_q', status: 'canceled' },
    };
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest
        .fn()
        // Poll 1: re-quarantined this batch → hold the refund observation.
        .mockResolvedValueOnce({ orders: [], failures: [quarantinedFailure], lifecycleEvents: [refundObservation] })
        // Poll 2: no longer a failure (canceled → ineligible), just a terminal cancel observation.
        .mockResolvedValueOnce({ orders: [], failures: [], lifecycleEvents: [cancelObservation] }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();
    // The durable quarantine from poll 1 is still open when poll 2 observes the cancellation.
    failures.findAllOpenByExternalOrderId.mockResolvedValue([{ id: 'failure_q', externalOrderId: 'medusa_order_q' }]);

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    // Poll 1: refund held (no mapping, still quarantined) → not emitted, quarantine not closed.
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(failures.closeAsTerminalLifecycle).not.toHaveBeenCalled();

    await orchestrator.poll();

    // Poll 2: terminal cancel observation with an orphaned open quarantine → closed, watermark advances.
    expect(failures.closeAsTerminalLifecycle).toHaveBeenCalledWith('failure_q', expect.any(String));
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:08:00.000Z'));
  });
});

describe('OrderPollerOrchestrator — 주문 단위 격리 (#1016 1번 행)', () => {
  const ids = {
    A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    B: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    C: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  } as const;
  const order = (key: keyof typeof ids, minute: string, overrides: { createdAt?: string } = {}) =>
    makeOrder(`2026-10-07T01:${minute}:00.000Z`, { externalOrderId: key, orderId: ids[key], ...overrides });
  const cancel = (key: keyof typeof ids, minute: string) =>
    makeLifecycleEvent('OrderCancelled', 'cancelled', `2026-10-07T01:${minute}:00.000Z`, key);

  /** 주어진 술어에 맞는 적재만 실패시키는 outbox. 성공한 적재는 `enqueued` 에 «주문:이벤트» 로 남는다. */
  function outboxFailingWhen(
    shouldFail: (event: { eventType: string; payload: { externalOrderId?: string } }) => boolean,
  ) {
    const enqueued: string[] = [];
    const enqueue = jest.fn(async (event: { eventType: string; payload: { externalOrderId?: string } }) => {
      if (shouldFail(event)) throw new Error(`contract violation: ${event.payload.externalOrderId}`);
      enqueued.push(`${event.payload.externalOrderId}:${event.eventType}`);
    });
    return { enqueue, enqueued };
  }

  function setup(fetchResult: object, outbox: { enqueue: jest.Mock }) {
    const db = makeDb();
    const provider: ChannelOrderProvider = { channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue(fetchResult) };
    const syncStatus = makeSyncStatus();
    const failures = makeFailureService();
    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      makeHashService() as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa']) as any,
      makeMarketOrderTracker() as any,
    );
    return { orchestrator, syncStatus, failures, db };
  }

  it('독이 든 주문 하나가 있어도 앞뒤 주문을 적재하고 워터마크를 끝까지 민다', async () => {
    const outbox = outboxFailingWhen((event) => event.payload.externalOrderId === 'B');
    const { orchestrator, syncStatus, failures, db } = setup(
      { orders: [order('A', '00'), order('B', '01'), order('C', '02')], failures: [], lifecycleEvents: [] },
      outbox,
    );

    await orchestrator.poll();

    expect(outbox.enqueued).toEqual(['A:OrderCreated', 'C:OrderCreated']);
    expect(failures.recordProcessingFailure).toHaveBeenCalledTimes(1);
    expect(failures.recordProcessingFailure).toHaveBeenCalledWith('medusa', {
      externalOrderId: 'B',
      sourceUpdatedAt: '2026-10-07T01:01:00.000Z',
      stage: 'enqueue_order',
      error: 'contract violation: B',
      input: expect.objectContaining({ createPayload: expect.objectContaining({ externalOrderId: 'B' }) }),
    });
    // B 의 매핑은 적재와 같은 트랜잭션이라 함께 롤백됐다 — 되살릴 때 처음부터 다시 만든다.
    expect([...db.mappings.values()].map((mapping) => mapping.channelOrderId).sort()).toEqual(['A', 'C']);
    expect(syncStatus.recordSyncFailure).not.toHaveBeenCalled();
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-10-07T01:02:00.000Z'));
  });

  it('lifecycle 적재가 실패해도 그 주문만 격리하고 다른 주문은 수집한다', async () => {
    const outbox = outboxFailingWhen((event) => event.eventType === 'OrderCancelled');
    const { orchestrator, syncStatus, failures } = setup(
      { orders: [order('A', '00'), order('B', '02')], failures: [], lifecycleEvents: [cancel('A', '01')] },
      outbox,
    );

    await orchestrator.poll();

    expect(outbox.enqueued).toEqual(['A:OrderCreated', 'B:OrderCreated']);
    expect(failures.recordProcessingFailure).toHaveBeenCalledWith(
      'medusa',
      expect.objectContaining({
        externalOrderId: 'A',
        stage: 'enqueue_lifecycle',
        input: expect.objectContaining({ eventType: 'OrderCancelled', eventKey: 'cancelled' }),
      }),
    );
    expect(syncStatus.recordSyncFailure).not.toHaveBeenCalled();
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-10-07T01:02:00.000Z'));
  });

  it('실패한 주문의 같은 주기 lifecycle 은 건너뛰고, 방금 만든 실패 행을 고아로 닫지 않는다', async () => {
    const outbox = outboxFailingWhen((event) => event.payload.externalOrderId === 'A');
    const { orchestrator, failures, syncStatus } = setup(
      { orders: [order('A', '00')], failures: [], lifecycleEvents: [cancel('A', '00')] },
      outbox,
    );

    await orchestrator.poll();

    expect(outbox.enqueue).toHaveBeenCalledTimes(1); // OrderCreated 시도 1회 — lifecycle 은 시도조차 안 한다
    expect(failures.findAllOpenByExternalOrderId).not.toHaveBeenCalled();
    expect(failures.closeAsTerminalLifecycle).not.toHaveBeenCalled();
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-10-07T01:00:00.000Z'));
  });

  it('실패 주문의 lifecycle 만 건너뛰고 다른 주문의 lifecycle 은 낸다', async () => {
    const outbox = outboxFailingWhen((event) => event.payload.externalOrderId === 'A');
    const { orchestrator } = setup(
      {
        orders: [order('A', '00'), order('B', '00')],
        failures: [],
        lifecycleEvents: [cancel('A', '01'), cancel('B', '01')],
      },
      outbox,
    );

    await orchestrator.poll();

    expect(outbox.enqueued).toEqual(['B:OrderCreated', 'B:OrderCancelled']);
  });

  it('실패를 기록하지 못하면 지금처럼 주기 전체를 실패시키고 워터마크를 멈춘다', async () => {
    const outbox = outboxFailingWhen((event) => event.payload.externalOrderId === 'A');
    const { orchestrator, syncStatus, failures } = setup(
      { orders: [order('A', '00')], failures: [], lifecycleEvents: [] },
      outbox,
    );
    failures.recordProcessingFailure.mockRejectedValue(new Error('db down'));

    await orchestrator.poll();

    expect(syncStatus.recordSyncComplete).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncFailure).toHaveBeenCalledWith('medusa', 'orders', { message: 'db down' });
    expect(syncStatus.lastSyncAt()).toBeNull();
  });

  it('provider 가 올린 조회·번역 실패를 기록하고 워터마크 근거로 쓴다', async () => {
    const fetchFailure: OrderProcessingFailureItem = {
      externalOrderId: 'B',
      sourceUpdatedAt: '2026-10-07T01:05:00.000Z',
      stage: 'fetch',
      error: 'naver 500',
      input: {},
    };
    const outbox = outboxFailingWhen(() => false);
    const { orchestrator, syncStatus, failures } = setup(
      { orders: [order('A', '00')], failures: [], lifecycleEvents: [], processingFailures: [fetchFailure] },
      outbox,
    );

    await orchestrator.poll();

    expect(outbox.enqueued).toEqual(['A:OrderCreated']);
    expect(failures.recordProcessingFailure).toHaveBeenCalledWith('medusa', fetchFailure);
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-10-07T01:05:00.000Z'));
  });

  it('열린 처리 실패 행이 있는 주문이 이번 주기에 성공하면 replayed 로 닫는다', async () => {
    const outbox = outboxFailingWhen(() => false);
    const { orchestrator, failures } = setup({ orders: [order('A', '00')], failures: [], lifecycleEvents: [] }, outbox);
    failures.findOpenProcessingFailures.mockResolvedValue(
      new Map([['A', { id: 'processing_A', externalOrderId: 'A' }]]),
    );

    await orchestrator.poll();

    expect(failures.findOpenProcessingFailures).toHaveBeenCalledWith('medusa', ['A']);
    expect(failures.markReplayed).toHaveBeenCalledWith('processing_A', ids.A);
  });

  it('이번 주기에도 실패하면 열린 행을 닫지 않는다', async () => {
    const outbox = outboxFailingWhen(() => true);
    const { orchestrator, failures } = setup({ orders: [order('A', '00')], failures: [], lifecycleEvents: [] }, outbox);
    failures.findOpenProcessingFailures.mockResolvedValue(
      new Map([['A', { id: 'processing_A', externalOrderId: 'A' }]]),
    );

    await orchestrator.poll();

    expect(failures.markReplayed).not.toHaveBeenCalled();
  });

  it('미수집 주문이 종결돼 수집 대상이 아니면 열린 처리 실패 행을 종결로 닫는다', async () => {
    const outbox = outboxFailingWhen(() => false);
    const terminal = makeOrder('2026-10-07T01:00:00.000Z', {
      externalOrderId: 'A',
      orderId: ids.A,
      eligibleForOrderCreation: false,
    });
    const { orchestrator, failures } = setup({ orders: [terminal], failures: [], lifecycleEvents: [] }, outbox);
    failures.findOpenProcessingFailures.mockResolvedValue(
      new Map([['A', { id: 'processing_A', externalOrderId: 'A' }]]),
    );

    await orchestrator.poll();

    expect(failures.closeAsTerminalLifecycle).toHaveBeenCalledWith('processing_A', expect.any(String));
    expect(failures.markReplayed).not.toHaveBeenCalled();
  });

  it('종결 관측이 고아 격리를 닫을 때 사유가 다른 열린 행까지 전부 닫는다', async () => {
    const outbox = outboxFailingWhen(() => false);
    const { orchestrator, failures } = setup(
      { orders: [], failures: [], lifecycleEvents: [cancel('A', '00')] },
      outbox,
    );
    failures.findAllOpenByExternalOrderId.mockResolvedValue([
      { id: 'identification_A', externalOrderId: 'A' },
      { id: 'processing_A', externalOrderId: 'A' },
    ]);

    await orchestrator.poll();

    expect(failures.closeAsTerminalLifecycle).toHaveBeenCalledWith('identification_A', expect.any(String));
    expect(failures.closeAsTerminalLifecycle).toHaveBeenCalledWith('processing_A', expect.any(String));
  });

  it('소진 순간에만 error 로그를 남긴다', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const outbox = outboxFailingWhen((event) => event.payload.externalOrderId === 'A');
    const { orchestrator, failures } = setup({ orders: [order('A', '00')], failures: [], lifecycleEvents: [] }, outbox);
    failures.recordProcessingFailure.mockResolvedValueOnce({
      record: { id: 'processing_A', externalOrderId: 'A', attemptCount: 4 },
      exhaustedNow: true,
    });

    await orchestrator.poll();

    const exhaustedLogs = errorSpy.mock.calls.filter(([message]) => String(message).includes('소진'));
    expect(exhaustedLogs).toHaveLength(1);
    expect(String(exhaustedLogs[0][0])).toContain('A');
    errorSpy.mockRestore();
  });

  it('주기의 항목이 전부 처리에 실패하면 채널과 건수를 error 로 한 번 남긴다 — 계약 배포 사고가 warn 에 묻히지 않게', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const outbox = outboxFailingWhen(() => true);
    const { orchestrator } = setup(
      { orders: [order('A', '00'), order('B', '01')], failures: [], lifecycleEvents: [] },
      outbox,
    );

    await orchestrator.poll();

    const wholeCycleLogs = errorSpy.mock.calls.filter(([message]) => String(message).includes('전부'));
    expect(wholeCycleLogs).toHaveLength(1);
    expect(String(wholeCycleLogs[0][0])).toContain('[medusa]');
    expect(String(wholeCycleLogs[0][0])).toContain('2건');
    errorSpy.mockRestore();
  });

  it('하나라도 성공한 주기에는 그 error 로그를 남기지 않는다', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const outbox = outboxFailingWhen((event) => event.payload.externalOrderId === 'A');
    const { orchestrator } = setup(
      { orders: [order('A', '00'), order('C', '01')], failures: [], lifecycleEvents: [] },
      outbox,
    );

    await orchestrator.poll();

    expect(outbox.enqueued).toEqual(['C:OrderCreated']);
    expect(errorSpy.mock.calls.filter(([message]) => String(message).includes('전부'))).toHaveLength(0);
    errorSpy.mockRestore();
  });

  it('네이버 +09:00 시각처럼 계약을 못 통과하는 주문만 격리된다 — 실제 OrderCreated 스키마로 (2번 행 재현)', async () => {
    const schema = ORDER_STREAM.events.OrderCreated.schema;
    if (!schema) throw new Error('OrderCreated 계약 스키마가 없다');
    const enqueued: string[] = [];
    const outbox = {
      // 실제 발행기처럼 적재 시점에 계약으로 파싱한다(`StreamPublisher.buildEventEnvelope`).
      enqueue: jest.fn(async (event: { eventType: string; payload: { externalOrderId?: string } }) => {
        if (event.eventType === 'OrderCreated') schema.parse(event.payload);
        enqueued.push(`${event.payload.externalOrderId}:${event.eventType}`);
      }),
    };
    const { orchestrator, failures, syncStatus } = setup(
      {
        orders: [order('A', '00'), order('B', '01', { createdAt: '2026-08-19T00:00:00.000+09:00' }), order('C', '02')],
        failures: [],
        lifecycleEvents: [],
      },
      outbox,
    );

    await orchestrator.poll();

    expect(enqueued).toEqual(['A:OrderCreated', 'C:OrderCreated']);
    expect(failures.recordProcessingFailure).toHaveBeenCalledWith(
      'medusa',
      expect.objectContaining({
        externalOrderId: 'B',
        stage: 'enqueue_order',
        input: expect.objectContaining({
          createPayload: expect.objectContaining({ createdAt: '2026-08-19T00:00:00.000+09:00' }),
        }),
      }),
    );
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-10-07T01:02:00.000Z'));
  });
});

describe('OrderPollerOrchestrator — 처리 실패 되살리기 (#1016 1번 행)', () => {
  const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const retryRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'processing_A',
    channel: 'medusa',
    externalOrderId: 'A',
    reason: ORDER_COLLECTION_PROCESSING_FAILED,
    status: 'quarantined',
    attemptCount: 1,
    sourceUpdatedAt: new Date('2026-10-07T01:00:00.000Z'),
    ...overrides,
  });
  const orderA = () => makeOrder('2026-10-07T01:00:00.000Z', { externalOrderId: 'A', orderId: ORDER_ID });

  function setup(options: { syncable?: boolean; fetchOrders?: jest.Mock; collected?: string[] } = {}) {
    const db = makeDb({ collected: options.collected });
    const provider = {
      channel: 'medusa' as const,
      fetchOrders:
        options.fetchOrders ?? jest.fn().mockResolvedValue({ orders: [], failures: [], lifecycleEvents: [] }),
      ...(options.syncable === false ? {} : { fetchOrderForSync: jest.fn() }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const failures = makeFailureService();
    const orchestrator = new OrderPollerOrchestrator(
      [provider as any],
      syncStatus as any,
      outbox as any,
      makeHashService() as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa']) as any,
      makeMarketOrderTracker() as any,
    );
    const eventTypes = () => outbox.enqueue.mock.calls.map(([event]) => event.eventType);
    return { orchestrator, provider, syncStatus, outbox, failures, eventTypes };
  }

  it('채널 주기 끝에 이번 주기 시작 시각과 상한 20 으로 대상을 고른다', async () => {
    const { orchestrator, failures } = setup();
    const before = Date.now();

    await orchestrator.poll();

    expect(failures.findRetryableProcessingFailures).toHaveBeenCalledWith('medusa', expect.any(Date), 20);
    const [, cycleStartedAt] = failures.findRetryableProcessingFailures.mock.calls[0];
    expect(cycleStartedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(cycleStartedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('성공하면 주문과 lifecycle 을 다시 내고 replayed 로 닫는다 — lifecycle 저장본 없이 스냅샷에서 되살아난다', async () => {
    const { orchestrator, provider, failures, eventTypes } = setup();
    failures.findRetryableProcessingFailures.mockResolvedValue([retryRow()]);
    provider.fetchOrderForSync!.mockResolvedValue({
      outcome: { kind: 'order', order: orderA() },
      lifecycle: [makeLifecycleEvent('OrderCancelled', 'cancelled', '2026-10-07T01:00:00.000Z', 'A')],
    });

    await orchestrator.poll();

    expect(eventTypes()).toEqual(['OrderCreated', 'OrderCancelled']);
    expect(failures.markReplayed).toHaveBeenCalledWith('processing_A', ORDER_ID);
    expect(failures.recordProcessingFailure).not.toHaveBeenCalled();
  });

  it('종결돼 수집 대상이 아니면 closed_lifecycle 로 닫는다', async () => {
    const { orchestrator, provider, failures } = setup();
    failures.findRetryableProcessingFailures.mockResolvedValue([retryRow()]);
    provider.fetchOrderForSync!.mockResolvedValue({
      outcome: {
        kind: 'order',
        order: makeOrder('2026-10-07T01:00:00.000Z', {
          externalOrderId: 'A',
          orderId: ORDER_ID,
          eligibleForOrderCreation: false,
        }),
      },
      lifecycle: [],
    });

    await orchestrator.poll();

    expect(failures.closeAsTerminalLifecycle).toHaveBeenCalledWith('processing_A', expect.any(String));
    expect(failures.markReplayed).not.toHaveBeenCalled();
  });

  it('식별 실패로 바뀌면 식별 격리를 기록하고 이 행은 메모와 함께 replayed 로 닫는다', async () => {
    const { orchestrator, provider, failures } = setup();
    failures.findRetryableProcessingFailures.mockResolvedValue([retryRow()]);
    provider.fetchOrderForSync!.mockResolvedValue({
      outcome: { kind: 'failure', failure: { ...makeFailure('2026-10-07T01:00:00.000Z'), externalOrderId: 'A' } },
      lifecycle: [],
    });

    await orchestrator.poll();

    expect(failures.recordFailure).toHaveBeenCalledWith('medusa', expect.objectContaining({ externalOrderId: 'A' }));
    expect(failures.markReplayed).toHaveBeenCalledWith('processing_A', undefined, expect.stringContaining('식별'));
  });

  it('식별 실패로 바뀌었어도 이미 수집된 주문이면 식별 격리로 넘기지 않고 그 주문으로 닫는다', async () => {
    const { orchestrator, provider, failures } = setup({ collected: ['A'] });
    failures.findById.mockResolvedValue(retryRow());
    provider.fetchOrderForSync!.mockResolvedValue({
      outcome: { kind: 'failure', failure: { ...makeFailure('2026-10-07T01:00:00.000Z'), externalOrderId: 'A' } },
      lifecycle: [],
    });

    const result = await orchestrator.replayFailure('processing_A');

    // 식별 격리 행은 «이미 수집됨»으로 닫혔다 — 이 행에 «식별 실패 격리로 넘어감» 을 적으면 운영자가 없는 행을 찾는다.
    expect(failures.recordFailure).not.toHaveBeenCalled();
    expect(failures.markReplayed).toHaveBeenCalledWith('processing_A', 'wms_A');
    expect(result).toEqual({
      status: 'already_processed',
      failureId: 'processing_A',
      externalOrderId: 'A',
      emitted: 0,
      dedupedUnchanged: 0,
    });
  });

  it('채널에서 못 찾으면 바로 닫지 않고 fetch 실패 1회로 센다', async () => {
    const { orchestrator, provider, failures } = setup();
    failures.findRetryableProcessingFailures.mockResolvedValue([retryRow()]);
    provider.fetchOrderForSync!.mockResolvedValue(null);

    await orchestrator.poll();

    expect(failures.recordProcessingFailure).toHaveBeenCalledWith(
      'medusa',
      expect.objectContaining({ externalOrderId: 'A', stage: 'fetch', sourceUpdatedAt: '2026-10-07T01:00:00.000Z' }),
    );
    expect(failures.markReplayed).not.toHaveBeenCalled();
    expect(failures.closeAsTerminalLifecycle).not.toHaveBeenCalled();
  });

  it('실패 단계를 그대로 기록한다 — 조회 throw 는 fetch, 번역 태그는 translate, 적재는 enqueue_order', async () => {
    const { orchestrator, provider, failures, outbox } = setup();
    failures.findRetryableProcessingFailures.mockResolvedValue([
      retryRow({ id: 'p1', externalOrderId: 'A' }),
      retryRow({ id: 'p2', externalOrderId: 'B' }),
      retryRow({ id: 'p3', externalOrderId: 'C' }),
    ]);
    provider.fetchOrderForSync!.mockImplementation(async (externalOrderId: string) => {
      if (externalOrderId === 'A') throw new Error('naver 500');
      if (externalOrderId === 'B')
        throw new OrderProcessingStageError('translate', new Error('translator broke'), { id: 'B' });
      return {
        outcome: {
          kind: 'order',
          order: makeOrder('2026-10-07T01:00:00.000Z', {
            externalOrderId: 'C',
            orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          }),
        },
        lifecycle: [],
      };
    });
    outbox.enqueue.mockRejectedValue(new Error('contract violation'));

    await orchestrator.poll();

    const stages = failures.recordProcessingFailure.mock.calls.map(
      ([, failure]) => `${failure.externalOrderId}:${failure.stage}`,
    );
    expect(stages).toEqual(['A:fetch', 'B:translate', 'C:enqueue_order']);
  });

  it('syncable 이 아닌 provider 는 재시도를 건너뛴다', async () => {
    const { orchestrator, failures } = setup({ syncable: false });

    await orchestrator.poll();

    expect(failures.findRetryableProcessingFailures).not.toHaveBeenCalled();
  });

  it('본 루프가 실패한 주기에는 재시도하지 않는다', async () => {
    const { orchestrator, failures } = setup({ fetchOrders: jest.fn().mockRejectedValue(new Error('medusa down')) });

    await orchestrator.poll();

    expect(failures.findRetryableProcessingFailures).not.toHaveBeenCalled();
  });

  it('재시도가 터져도 채널 sync 상태를 실패로 바꾸지 않는다', async () => {
    const { orchestrator, failures, syncStatus } = setup();
    failures.findRetryableProcessingFailures.mockRejectedValue(new Error('db blip'));

    await orchestrator.poll();

    expect(syncStatus.recordSyncComplete).toHaveBeenCalledTimes(1);
    expect(syncStatus.recordSyncFailure).not.toHaveBeenCalled();
  });

  it('수동 replay 는 상한을 다 쓴 행도 되살린다', async () => {
    const { orchestrator, provider, failures } = setup();
    failures.findById.mockResolvedValue(retryRow({ attemptCount: 4 }));
    provider.fetchOrderForSync!.mockResolvedValue({ outcome: { kind: 'order', order: orderA() }, lifecycle: [] });

    const result = await orchestrator.replayFailure('processing_A');

    expect(result).toEqual({
      status: 'replayed',
      failureId: 'processing_A',
      externalOrderId: 'A',
      emitted: 1,
      dedupedUnchanged: 0,
    });
    expect(failures.markReplayed).toHaveBeenCalledWith('processing_A', ORDER_ID);
  });

  it('syncOrder 의 호출자는 단계 태그가 아니라 원래 에러를 받는다', async () => {
    const { orchestrator, provider } = setup();
    const original = new Error('translator broke');
    provider.fetchOrderForSync!.mockRejectedValue(new OrderProcessingStageError('translate', original, {}));

    await expect(orchestrator.syncOrder('medusa', 'A')).rejects.toBe(original);
  });
});

/**
 * 식별 실패 replay 도 lifecycle 을 되살린다 (#1016 1번 행, 스펙 D5 «되살리는 길은 하나»).
 *
 * 처리 실패 행을 재시도하다 식별 실패로 넘어간 주문은 폴링 워터마크가 이미 지나갔다. 식별 replay 가 주문만
 * 다시 만들고 lifecycle 을 안 내면, 매핑을 고친 뒤에도 그 주문의 취소·환불이 영영 Core 에 가지 않는다.
 */
describe('OrderPollerOrchestrator — 식별 실패 replay 의 lifecycle (#1016 1번 행)', () => {
  const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const identificationRow = {
    id: 'identification_A',
    channel: 'medusa',
    externalOrderId: 'A',
    reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
    status: 'quarantined',
    sourceUpdatedAt: new Date('2026-10-07T01:00:00.000Z'),
  };

  function setup() {
    const provider = {
      channel: 'medusa' as const,
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [], lifecycleEvents: [] }),
      fetchOrder: jest.fn(),
      fetchOrderForSync: jest.fn(),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const failures = makeFailureService();
    failures.findById.mockResolvedValue(identificationRow);
    const orchestrator = new OrderPollerOrchestrator(
      [provider as any],
      makeSyncStatus() as any,
      outbox as any,
      makeHashService() as any,
      failures as any,
      makeDb() as any,
      makeSalesChannelClient(['medusa']) as any,
      makeMarketOrderTracker() as any,
    );
    const eventTypes = () => outbox.enqueue.mock.calls.map(([event]) => event.eventType);
    return { orchestrator, provider, failures, eventTypes };
  }

  it('식별이 풀린 스냅샷이 취소를 싣고 있으면 OrderCreated 다음 OrderCancelled 를 내고 replayed 로 닫는다', async () => {
    const { orchestrator, provider, failures, eventTypes } = setup();
    provider.fetchOrderForSync.mockResolvedValue({
      outcome: {
        kind: 'order',
        order: makeOrder('2026-10-07T01:00:00.000Z', { externalOrderId: 'A', orderId: ORDER_ID }),
      },
      lifecycle: [makeLifecycleEvent('OrderCancelled', 'cancelled', '2026-10-07T01:00:00.000Z', 'A')],
    });

    const result = await orchestrator.replayFailure('identification_A');

    expect(eventTypes()).toEqual(['OrderCreated', 'OrderCancelled']);
    expect(failures.markReplayed).toHaveBeenCalledWith('identification_A', ORDER_ID);
    expect(result).toEqual({
      status: 'replayed',
      failureId: 'identification_A',
      externalOrderId: 'A',
      emitted: 2,
      dedupedUnchanged: 0,
    });
    expect(provider.fetchOrder).not.toHaveBeenCalled();

    // 다시 replay 해도 같은 관측은 한 번만 나간다 — lifecycle 중복은 claimFirstSeen 이 막는다.
    const again = await orchestrator.replayFailure('identification_A');
    expect(eventTypes()).toEqual(['OrderCreated', 'OrderCancelled']);
    expect(again).toMatchObject({ status: 'already_processed', emitted: 0, dedupedUnchanged: 2 });
  });

  it('호출자는 단계 태그가 아니라 원래 에러를 받는다', async () => {
    const { orchestrator, provider } = setup();
    const original = new Error('translator broke');
    provider.fetchOrderForSync.mockRejectedValue(new OrderProcessingStageError('translate', original, {}));

    await expect(orchestrator.replayFailure('identification_A')).rejects.toBe(original);
  });
});

/**
 * 채널 활성 게이트 (#654).
 *
 * ADR-0031 이 "활성화는 `sales_channels.is_active` 가 갖는다" 고 정했지만 그 자리를 물려받은
 * 코드가 없어, 채널을 비활성화해도 수집이 계속 돌았다. 여기서 막는다.
 *
 * 가장 중요한 불변식은 **건너뛴 채널의 워터마크가 전진하지 않는 것**이다. 전진해버리면 꺼둔
 * 기간의 주문을 영구히 잃는다 — 다시 켰을 때 그 구간을 되짚지 않기 때문이다.
 */
describe('OrderPollerOrchestrator — 채널 활성 게이트 (#654)', () => {
  it('비활성 채널의 주문을 가져오지 않는다', async () => {
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      makeSalesChannelClient([]) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(provider.fetchOrders).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('건너뛴 채널의 워터마크를 전진시키지 않는다 — 꺼둔 기간의 주문을 잃지 않기 위한 핵심 불변식', async () => {
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [] }),
    };
    const before = new Date('2026-05-26T00:00:00.000Z');
    const syncStatus = makeSyncStatus(before);

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      makeSalesChannelClient([]) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(syncStatus.recordSyncStart).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncComplete).not.toHaveBeenCalled();
    expect(syncStatus.lastSyncAt()).toEqual(before);
  });

  it('한 채널이 비활성이어도 활성 채널은 정상 수집한다', async () => {
    const active: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] }),
    };
    const inactive: ChannelOrderProvider = {
      channel: 'naver',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [] }),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };

    const orchestrator = new OrderPollerOrchestrator(
      [active, inactive],
      makeSyncStatus() as any,
      outbox as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      makeSalesChannelClient(['medusa']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(active.fetchOrders).toHaveBeenCalledTimes(1);
    expect(inactive.fetchOrders).not.toHaveBeenCalled();
    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it('활성 목록 조회가 실패하면 어떤 채널도 폴링하지 않는다 (fail-closed)', async () => {
    // 건너뛰기는 무손실이다(워터마크가 안 움직인다). 반대로 열어두면 "끈 채널이 계속 도는"
    // 상태가 되는데, 그게 이 이슈가 없애려는 상태 그 자체다.
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [makeOrder('2026-05-26T01:00:00.000Z')], failures: [] }),
    };
    const before = new Date('2026-05-26T00:00:00.000Z');
    const syncStatus = makeSyncStatus(before);

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      makeSalesChannelClient(new Error('core unreachable')) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(provider.fetchOrders).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncStart).not.toHaveBeenCalled();
    expect(syncStatus.lastSyncAt()).toEqual(before);
  });

  it('활성 목록을 폴링당 한 번만 조회한다', async () => {
    const providers: ChannelOrderProvider[] = [
      { channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [] }) },
      { channel: 'naver', fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [] }) },
    ];
    const client = makeSalesChannelClient(['medusa', 'naver']);

    const orchestrator = new OrderPollerOrchestrator(
      providers,
      makeSyncStatus() as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      client as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(client.getActiveSites).toHaveBeenCalledTimes(1);
  });

  // FIX D: 최초 수집 때 저장하는 해시는 `createPayload` 에서 세 값을 다시 조립해 만들었다.
  // 그것은 "createPayload.items 와 changes.items 가 항상 같다" 는 가정이었고, 취소된 라인이
  // 이미 있는 주문에서 깨진다 — 계약에는 살아있는 라인만, 해시에는 전 라인이 들어가기 때문.
  // 그러면 두 번째 폴링이 구조적으로 다른 입력을 보고 오격리한다.
  it('최초 수집 때 이미 취소된 라인이 있어도 두 번째 폴링이 오격리하지 않는다 (FIX D)', async () => {
    const db = makeDb();
    const order = makeOrderWithCancelledLine('2026-05-26T01:00:00.000Z');
    const provider: ChannelOrderProvider = {
      channel: 'naver',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [order], failures: [] })
        .mockResolvedValueOnce({ orders: [makeOrderWithCancelledLine('2026-05-26T01:10:00.000Z')], failures: [] }),
    };
    const failures = makeFailureService();

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      makeSyncStatus() as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();

    expect(failures.recordFailure).not.toHaveBeenCalled();
  });

  // 같은 FIX D 의 Medusa 쪽 대칭 근거: Medusa 는 취소 라인이 없어 두 입력이 같은 값이므로
  // 저장되는 해시가 바이트 단위로 바뀌지 않는다. 그 사실을 직접 못 박는다.
  it('Medusa 주문에서는 createPayload 유래 해시와 changes 유래 해시가 같은 값이다 (FIX D 무영향 근거)', async () => {
    const db = makeDb();
    const item = makeOrder('2026-05-26T01:00:00.000Z');
    const hashes = makeHashService();

    const orchestrator = new OrderPollerOrchestrator(
      [{ channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue({ orders: [item], failures: [] }) }],
      makeSyncStatus() as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      hashes as any,
      makeFailureService() as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    const legacyInput = {
      items: item.createPayload.items,
      shippingAddress: item.createPayload.shippingAddress,
      totalAmount: item.createPayload.totalAmount,
    };
    expect(hashes.stored('medusa', 'order', 'medusa_order_1')).toBe(hashes.computeHash(legacyInput));
  });

  // FIX E: 관측의 정체성은 payload 가 아니라 `eventKey` 다. 네이버 부분취소는 형제 라인이 바뀔
  // 때마다 `cancelledAt` 이 따라 움직여, payload 해시로 판정하면 같은 취소가 매 주기 재발행되고
  // Core 는 `remaining = 0` 으로 BadRequestException → DLQ 를 만든다.
  it('payload 가 흔들려도 같은 eventKey 의 관측은 한 번만 발행한다 (FIX E)', async () => {
    const db = makeDb();
    db.mappings.set('naver:medusa_order_1', {
      salesChannel: 'naver',
      channelOrderId: 'medusa_order_1',
      wmsOrderId: '11111111-1111-4111-8111-111111111111',
    });
    const first = makeLifecycleEvent('OrderCancelled', 'cancelled:po-1', '2026-05-26T01:00:00.000Z');
    // 형제 라인이 바뀌어 sourceUpdatedAt(=cancelledAt) 만 움직인 같은 취소.
    const second = makeLifecycleEvent('OrderCancelled', 'cancelled:po-1', '2026-05-26T01:05:00.000Z');
    const provider: ChannelOrderProvider = {
      channel: 'naver',
      fetchOrders: jest
        .fn()
        .mockResolvedValueOnce({ orders: [], failures: [], lifecycleEvents: [first] })
        .mockResolvedValueOnce({ orders: [], failures: [], lifecycleEvents: [second] }),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      makeSyncStatus() as any,
      outbox as any,
      makeHashService() as any,
      makeFailureService() as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();

    const cancellations = outbox.enqueue.mock.calls.filter(
      ([event]: [{ eventType: string }, unknown]) => event.eventType === 'OrderCancelled',
    );
    expect(cancellations).toHaveLength(1);
  });

  it('eventKey 가 다르면 별개의 관측으로 각각 발행한다 (FIX E — 라인 단위 취소가 뭉개지지 않는다)', async () => {
    const db = makeDb();
    db.mappings.set('naver:medusa_order_1', {
      salesChannel: 'naver',
      channelOrderId: 'medusa_order_1',
      wmsOrderId: '11111111-1111-4111-8111-111111111111',
    });
    const provider: ChannelOrderProvider = {
      channel: 'naver',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [],
        lifecycleEvents: [
          makeLifecycleEvent('OrderCancelled', 'cancelled:po-1', '2026-05-26T01:00:00.000Z'),
          makeLifecycleEvent('OrderCancelled', 'cancelled:po-2', '2026-05-26T01:00:00.000Z'),
        ],
      }),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      makeSyncStatus() as any,
      outbox as any,
      makeHashService() as any,
      makeFailureService() as any,
      db as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(
      outbox.enqueue.mock.calls.filter(
        ([event]: [{ eventType: string }, unknown]) => event.eventType === 'OrderCancelled',
      ),
    ).toHaveLength(2);
  });

  // FIX F: 닫힌 창(`[since, since+24h]`)에 변경이 하나도 없으면 워터마크가 `null` 로 남고
  // `recordSyncComplete` 가 `lastSyncAt` 을 건드리지 않는다 — 다음 주기가 같은 창을 다시 묻는다.
  // 조용한 24시간 하나가 수집을 영구히 정지시킨다.
  it('변경 0건이어도 완료한 닫힌 창의 끝까지 워터마크를 전진시킨다 (FIX F)', async () => {
    const windowEnd = new Date('2026-05-27T00:00:00.000Z');
    const syncStatus = makeSyncStatus(new Date('2026-05-26T00:00:00.000Z'));
    const provider: ChannelOrderProvider = {
      channel: 'naver',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [],
        failures: [],
        lifecycleEvents: [],
        completedWindowEnd: windowEnd,
      }),
    };

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();
    await orchestrator.poll();

    expect(syncStatus.lastSyncAt()).toEqual(windowEnd);
    // 두 번째 폴은 같은 닫힌 창이 아니라 그 뒤에서 다시 시작해야 한다 (2분 되감기 포함).
    expect(provider.fetchOrders).toHaveBeenLastCalledWith(new Date('2026-05-26T23:58:00.000Z'));
  });

  it('창의 끝을 보고하지 않는 source(Medusa)는 변경 0건에서 워터마크가 그대로다 (FIX F 무영향 근거)', async () => {
    const before = new Date('2026-05-26T00:00:00.000Z');
    const syncStatus = makeSyncStatus(before);
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [] }),
    };

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(syncStatus.lastSyncAt()).toEqual(before);
  });

  it('항목이 있으면 창의 끝이 아니라 항목의 시각이 워터마크다 (FIX F 가 항목 경로를 건드리지 않는다)', async () => {
    const syncStatus = makeSyncStatus(new Date('2026-05-26T00:00:00.000Z'));
    const provider: ChannelOrderProvider = {
      channel: 'naver',
      fetchOrders: jest.fn().mockResolvedValue({
        orders: [makeOrder('2026-05-26T01:00:00.000Z')],
        failures: [],
        completedWindowEnd: new Date('2026-05-27T00:00:00.000Z'),
      }),
    };

    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb() as any,
      makeSalesChannelClient(['medusa', 'naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-05-26T01:00:00.000Z'));
  });
});

describe('OrderPollerOrchestrator.syncOrder — 즉시 끌어오기 (#1016 5번 행, 스펙 §9.1)', () => {
  function setup(options: { activeSites?: string[]; collected?: string[] } = {}) {
    const db = makeDb({ collected: options.collected });
    const provider = {
      channel: 'medusa' as const,
      fetchOrders: jest.fn(),
      fetchOrderForSync: jest.fn(),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const hashes = makeHashService();
    const failures = makeFailureService();
    const salesChannels = makeSalesChannelClient(options.activeSites ?? ['medusa']);
    const orchestrator = new OrderPollerOrchestrator(
      [provider as any],
      syncStatus as any,
      outbox as any,
      hashes as any,
      failures as any,
      db as any,
      salesChannels as any,
      makeMarketOrderTracker() as any,
    );
    const eventTypes = () => outbox.enqueue.mock.calls.map(([event]) => event.eventType);
    return { orchestrator, provider, syncStatus, outbox, hashes, failures, eventTypes };
  }

  function expectWatermarkUntouched(syncStatus: ReturnType<typeof makeSyncStatus>) {
    expect(syncStatus.recordSyncStart).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncComplete).not.toHaveBeenCalled();
  }

  it('처음 보는 주문은 created, 같은 내용은 unchanged, 바뀐 내용은 emitted(OrderModified)', async () => {
    const { orchestrator, provider, syncStatus, eventTypes } = setup();
    provider.fetchOrderForSync
      .mockResolvedValueOnce({
        outcome: { kind: 'order', order: makeOrder('2026-10-05T01:00:00.000Z') },
        lifecycle: [],
      })
      .mockResolvedValueOnce({
        outcome: { kind: 'order', order: makeOrder('2026-10-05T01:00:00.000Z') },
        lifecycle: [],
      })
      .mockResolvedValueOnce({
        outcome: { kind: 'order', order: makeOrder('2026-10-05T01:10:00.000Z', { totalAmount: 12000 }) },
        lifecycle: [],
      });

    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({ outcome: 'created' });
    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({ outcome: 'unchanged' });
    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({ outcome: 'emitted' });

    expect(eventTypes()).toEqual(['OrderCreated', 'OrderModified']);
    expect(provider.fetchOrderForSync).toHaveBeenCalledWith('medusa_order_1');
    expectWatermarkUntouched(syncStatus);
  });

  it('force 는 같은 해시에도 OrderModified 를 낸다(백필 전용)', async () => {
    const { orchestrator, provider, syncStatus, eventTypes } = setup();
    const same = { outcome: { kind: 'order', order: makeOrder('2026-10-05T01:00:00.000Z') }, lifecycle: [] };
    provider.fetchOrderForSync.mockResolvedValue(same);

    await orchestrator.syncOrder('medusa', 'medusa_order_1');
    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1', { force: true })).resolves.toEqual({
      outcome: 'emitted',
    });
    // 폴러가 같은 해시를 이미 선점한 뒤에도 — force 는 선점 결과와 무관하게 발행한다.
    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1', { force: true })).resolves.toEqual({
      outcome: 'emitted',
    });

    expect(eventTypes()).toEqual(['OrderCreated', 'OrderModified', 'OrderModified']);
    expectWatermarkUntouched(syncStatus);
  });

  it('force 는 아직 수집 안 된 주문을 두 번 만들지 않는다 — 생성 경로의 멱등은 매핑이 지킨다', async () => {
    const { orchestrator, provider, eventTypes } = setup();
    provider.fetchOrderForSync.mockResolvedValue({
      outcome: { kind: 'order', order: makeOrder('2026-10-05T01:00:00.000Z') },
      lifecycle: [],
    });

    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1', { force: true })).resolves.toEqual({
      outcome: 'created',
    });
    expect(eventTypes()).toEqual(['OrderCreated']);
  });

  it('주문을 먼저 처리하고 그 주문의 lifecycle 을 이어서 낸다', async () => {
    const { orchestrator, provider, eventTypes } = setup();
    provider.fetchOrderForSync.mockResolvedValue({
      outcome: { kind: 'order', order: makeOrder('2026-10-05T01:00:00.000Z') },
      lifecycle: [makeLifecycleEvent('OrderCancelled', 'cancelled', '2026-10-05T00:59:00.000Z')],
    });

    await orchestrator.syncOrder('medusa', 'medusa_order_1');

    expect(eventTypes()).toEqual(['OrderCreated', 'OrderCancelled']);
  });

  it('채널에 없으면 not_found 이고 아무것도 내지 않는다', async () => {
    const { orchestrator, provider, outbox } = setup();
    provider.fetchOrderForSync.mockResolvedValue(null);

    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({ outcome: 'not_found' });
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('수집 대상이 아닌(결제 미완·종결) 미수집 주문은 not_eligible', async () => {
    const { orchestrator, provider, outbox } = setup();
    provider.fetchOrderForSync.mockResolvedValue({
      outcome: { kind: 'order', order: makeOrder('2026-10-05T01:00:00.000Z', { eligibleForOrderCreation: false }) },
      lifecycle: [],
    });

    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({ outcome: 'not_eligible' });
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('식별 실패 — 미수집 주문이면 폴링처럼 격리한다', async () => {
    const { orchestrator, provider, failures } = setup();
    const failure = makeFailure('2026-10-05T01:00:00.000Z');
    provider.fetchOrderForSync.mockResolvedValue({ outcome: { kind: 'failure', failure }, lifecycle: [] });

    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({
      outcome: 'identification_failed',
    });
    expect(failures.recordFailure).toHaveBeenCalledWith('medusa', failure);
  });

  it('식별 실패 — 이미 수집된 주문이면 격리하지 않고 열린 격리를 닫는다(#647 과 같은 처리)', async () => {
    const { orchestrator, provider, failures } = setup({ collected: ['medusa_order_1'] });
    failures.findOpenByExternalOrderId.mockResolvedValue({ id: 'failure_1' });
    provider.fetchOrderForSync.mockResolvedValue({
      outcome: { kind: 'failure', failure: makeFailure('2026-10-05T01:00:00.000Z') },
      lifecycle: [],
    });

    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({
      outcome: 'identification_failed',
    });
    expect(failures.recordFailure).not.toHaveBeenCalled();
    expect(failures.findOpenByExternalOrderId).toHaveBeenCalledWith(
      'medusa',
      'medusa_order_1',
      CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
    );
    expect(failures.closeAsAlreadyCollected).toHaveBeenCalledWith(
      'failure_1',
      expect.any(String),
      'wms_medusa_order_1',
    );
  });

  it('비활성 채널이면 채널을 부르지 않고 channel_inactive', async () => {
    const { orchestrator, provider, outbox } = setup({ activeSites: ['naver'] });

    await expect(orchestrator.syncOrder('medusa', 'medusa_order_1')).resolves.toEqual({
      outcome: 'channel_inactive',
    });
    expect(provider.fetchOrderForSync).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });
});

describe('OrderPollerOrchestrator — 네이버 취소요청 관측 (마켓 고객 취소요청 승인)', () => {
  const naverDetail = (overrides: Record<string, unknown> = {}) => ({
    // 네이버 결제 시각은 +09:00 이다 — 그대로 실으면 OrderCreated 계약을 못 통과해 네이버 주문이 하나도 안 들어온다.
    order: { orderId: 'ord-1', paymentDate: '2026-08-19T00:00:00.000+09:00', ordererName: '홍길동' },
    productOrder: {
      productOrderId: 'po-1',
      productOrderStatus: 'PAYED',
      productId: 'prd-1',
      itemNo: 'opt-1',
      productName: '세럼',
      quantity: 2,
      unitPrice: 10000,
      totalPaymentAmount: 20000,
      shippingAddress: { name: '홍길동', tel1: '010', zipCode: '06236', baseAddress: '서울', detailedAddress: '1층' },
      ...overrides,
    },
  });

  /** 실제 네이버 source + 번역기 + 오케스트레이터. 줄 식별만 목이다. */
  function setupNaver(details: Array<ReturnType<typeof naverDetail> & { currentClaim?: unknown }>) {
    let current = details[0];
    const client = {
      getLastChangedStatuses: jest.fn().mockImplementation(async () => ({
        data: {
          count: 1,
          lastChangeStatuses: [
            {
              orderId: 'ord-1',
              productOrderId: 'po-1',
              lastChangedType: 'PAYED',
              lastChangedDate: '2026-08-19T01:00:00.000+09:00',
              productOrderStatus: 'PAYED',
            },
          ],
        },
      })),
      getProductOrderIdsByOrderId: jest.fn().mockResolvedValue({ data: ['po-1'] }),
      getOrderDetails: jest.fn().mockImplementation(async () => ({ data: [current] })),
    };
    const resolver = {
      resolve: jest.fn().mockResolvedValue({
        identified: true,
        identity: { variantId: 'var-1', masterId: 'mst-1', versionId: 'ver-1' },
      }),
    };
    const provider = new TranslatingOrderProvider(
      new NaverOrderSource(client as any),
      new ChannelOrderTranslator(resolver as any),
    );
    const enqueued: Array<{ eventType: string; payload: Record<string, unknown> }> = [];
    const outbox = {
      // 실제 발행기처럼 적재 시점에 계약으로 파싱한다 — 네이버 +09:00 시각이 계약을 못 통과하면 여기서 터진다.
      enqueue: jest.fn(
        async (event: { eventType: keyof typeof ORDER_STREAM.events; payload: Record<string, unknown> }) => {
          ORDER_STREAM.events[event.eventType].schema?.parse(event.payload);
          enqueued.push(event);
        },
      ),
    };
    const db = makeDb();
    const failures = makeFailureService();
    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      makeSyncStatus() as any,
      outbox as any,
      makeHashService() as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['naver']) as any,
      makeMarketOrderTracker() as any,
    );
    return {
      orchestrator,
      failures,
      enqueued,
      next: (index: number) => {
        current = details[index];
      },
    };
  }

  it('collected order that gains a cancel claim emits ChannelCancelRequested and is not quarantined', async () => {
    const { orchestrator, failures, enqueued, next } = setupNaver([
      naverDetail(),
      {
        ...naverDetail({ claimStatus: 'CANCEL_REQUEST', claimType: 'CANCEL', claimId: 'cl-1' }),
        currentClaim: { cancel: { requestQuantity: 1 } },
      },
    ]);

    await orchestrator.poll();
    next(1);
    await orchestrator.poll();
    // 같은 요청의 재관측은 다시 내지 않는다(eventKey 선점).
    await orchestrator.poll();

    expect(enqueued.map((event) => event.eventType)).toEqual(['OrderCreated', 'ChannelCancelRequested']);
    const created = enqueued[0].payload;
    expect(created.createdAt).toBe('2026-08-18T15:00:00.000Z');
    expect(enqueued[1].payload).toEqual({
      orderId: created.orderId,
      salesChannel: 'naver',
      externalOrderId: 'ord-1',
      channelRequestRef: 'po-1',
      channelRequestKey: 'po-1:cl-1',
      needsApproval: true,
      requestedAt: '2026-08-18T16:00:00.000Z',
      items: [{ channelOrderItemId: 'po-1', quantity: 1 }],
    });
    // 스냅샷이 `pending` 이 돼도 수집된 주문의 변경 판정·격리로 가지 않는다.
    expect(failures.recordFailure).not.toHaveBeenCalled();
    expect(failures.recordProcessingFailure).not.toHaveBeenCalled();
  });

  it('PAYED + CANCEL_DONE 일부 수량 취소는 수집된 주문에 줄 누적 수량 OrderCancelled 로 나간다', async () => {
    const { orchestrator, failures, enqueued, next } = setupNaver([
      naverDetail(),
      {
        ...naverDetail({ claimStatus: 'CANCEL_DONE', claimId: 'cl-1', initialQuantity: 2, remainQuantity: 1 }),
        currentClaim: { cancel: { requestQuantity: 1 } },
      },
    ]);

    await orchestrator.poll();
    next(1);
    await orchestrator.poll();

    expect(enqueued.map((event) => event.eventType)).toEqual(['OrderCreated', 'OrderCancelled']);
    expect(enqueued[1].payload).toMatchObject({
      salesChannel: 'naver',
      externalOrderId: 'ord-1',
      cancelledLines: [{ channelOrderItemId: 'po-1', quantity: 1 }],
    });
    expect(failures.recordFailure).not.toHaveBeenCalled();
    expect(failures.recordProcessingFailure).not.toHaveBeenCalled();
  });

  // 취소요청은 종결이 아니다 — 고객이 철회하거나 우리가 발송(=거부)하면 주문은 다시 수집 대상이 된다.
  // 미수집 주문의 열린 격리를 «종결 관측»으로 닫으면 그 행이 사라진다.
  it('미수집 주문의 취소요청은 열린 격리를 종결로 닫지 않는다', async () => {
    const db = makeDb();
    const requested: OrderLifecycleEventItem = {
      externalOrderId: 'ord-q',
      sourceUpdatedAt: '2026-08-19T00:00:00.000Z',
      eventType: 'ChannelCancelRequested',
      eventKey: 'cancel-request:po-q:na',
      payload: {
        channelRequestRef: 'po-q',
        channelRequestKey: 'po-q:na',
        needsApproval: true,
        requestedAt: '2026-08-19T00:00:00.000Z',
        items: [{ channelOrderItemId: 'po-q', quantity: 1 }],
      },
      rawEvent: { productOrderId: 'po-q' },
    };
    const provider: ChannelOrderProvider = {
      channel: 'naver',
      fetchOrders: jest.fn().mockResolvedValue({ orders: [], failures: [], lifecycleEvents: [requested] }),
    };
    const syncStatus = makeSyncStatus();
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const failures = makeFailureService();
    failures.findAllOpenByExternalOrderId.mockResolvedValue([{ id: 'failure_q', externalOrderId: 'ord-q' }]);
    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      makeHashService() as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['naver']) as any,
      makeMarketOrderTracker() as any,
    );

    await orchestrator.poll();

    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(failures.closeAsTerminalLifecycle).not.toHaveBeenCalled();
    // 낼 것이 없을 뿐 막힌 것은 아니다 — 워터마크는 지나간다(지금의 pending 스냅샷과 같다).
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-08-19T00:00:00.000Z'));
  });
});

describe('OrderPollerOrchestrator — 수집 커밋 뒤 acknowledgeCollected 훅 (#1245)', () => {
  const ids = {
    A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    B: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    C: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  } as const;
  const order = (key: keyof typeof ids, minute: string, overrides: { eligibleForOrderCreation?: boolean } = {}) =>
    makeOrder(`2026-10-07T01:${minute}:00.000Z`, { externalOrderId: key, orderId: ids[key], ...overrides });

  function fetchOrdersMock(fetchResult: object | object[]): jest.Mock {
    const mock = jest.fn();
    if (Array.isArray(fetchResult)) for (const result of fetchResult) mock.mockResolvedValueOnce(result);
    else mock.mockResolvedValue(fetchResult);
    return mock;
  }

  function setup(
    fetchResult: object | object[],
    options: {
      acknowledge?: jest.Mock | null;
      failOnEnqueueFor?: string;
      unacknowledged?: jest.Mock;
      collected?: string[];
    } = {},
  ) {
    const acknowledge =
      options.acknowledge === undefined ? jest.fn().mockResolvedValue(undefined) : options.acknowledge;
    const provider: ChannelOrderProvider = {
      channel: 'medusa',
      fetchOrders: fetchOrdersMock(fetchResult),
      ...(acknowledge ? { acknowledgeCollected: acknowledge } : {}),
      ...(options.unacknowledged ? { listUnacknowledged: options.unacknowledged } : {}),
    };
    const syncStatus = makeSyncStatus();
    const failures = makeFailureService();
    const outbox = {
      enqueue: jest.fn(async (event: { payload: { externalOrderId?: string } }) => {
        if (event.payload.externalOrderId === options.failOnEnqueueFor) throw new Error('contract violation');
      }),
    };
    const orchestrator = new OrderPollerOrchestrator(
      [provider],
      syncStatus as any,
      outbox as any,
      makeHashService() as any,
      failures as any,
      makeDb({ collected: options.collected }) as any,
      makeSalesChannelClient(['medusa']) as any,
      makeMarketOrderTracker() as any,
    );
    return { orchestrator, syncStatus, acknowledge };
  }

  it('새로 만든 주문과 이미 수집된 accepted 주문을 acknowledgeCollected 로 넘긴다', async () => {
    const { orchestrator, acknowledge } = setup({
      orders: [order('A', '00'), order('B', '01')],
      failures: [],
      lifecycleEvents: [],
    });

    await orchestrator.poll();
    expect(acknowledge).toHaveBeenLastCalledWith(['A', 'B']);

    // 둘째 주기: 이미 수집된 주문(매핑 있음)도 다시 넘긴다 — 첫 시도가 실패했어도 따라잡는다.
    await orchestrator.poll();
    expect(acknowledge).toHaveBeenCalledTimes(2);
    expect(acknowledge).toHaveBeenLastCalledWith(['A', 'B']);
  });

  it('같은 주문이 항목으로 두 번 와도 한 번만 넘긴다', async () => {
    const { orchestrator, acknowledge } = setup({
      orders: [order('A', '00'), order('A', '01')],
      failures: [],
      lifecycleEvents: [],
    });

    await orchestrator.poll();

    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledWith(['A']);
  });

  it('eligibleForOrderCreation=false 주문(셀메이트 몫 포함)은 넘기지 않는다', async () => {
    // B 는 첫 주기에 수집돼 매핑(wmsOrderId)이 있다. 둘째 주기에 셀메이트 몫으로 바뀌어 와도 넘기지 않는다.
    const { orchestrator, acknowledge } = setup([
      { orders: [order('A', '00'), order('B', '01')], failures: [], lifecycleEvents: [] },
      {
        orders: [order('A', '02'), order('B', '03', { eligibleForOrderCreation: false })],
        failures: [],
        lifecycleEvents: [],
      },
    ]);

    await orchestrator.poll();
    await orchestrator.poll();

    expect(acknowledge).toHaveBeenCalledTimes(2);
    expect(acknowledge).toHaveBeenLastCalledWith(['A']);
  });

  it('처리 실패·격리된 주문은 넘기지 않는다', async () => {
    const { orchestrator, acknowledge } = setup(
      {
        orders: [order('A', '00'), order('B', '01')],
        failures: [makeFailure('2026-10-07T01:02:00.000Z')],
        lifecycleEvents: [],
      },
      { failOnEnqueueFor: 'B' },
    );

    await orchestrator.poll();

    expect(acknowledge).toHaveBeenCalledWith(['A']);
  });

  it('넘길 주문이 없으면 부르지 않는다', async () => {
    const { orchestrator, acknowledge } = setup({ orders: [], failures: [], lifecycleEvents: [] });

    await orchestrator.poll();

    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('acknowledgeCollected 가 throw 해도 주기는 성공으로 끝난다', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { orchestrator, syncStatus } = setup(
      { orders: [order('A', '00')], failures: [], lifecycleEvents: [] },
      { acknowledge: jest.fn().mockRejectedValue(new Error('coupang down')) },
    );

    await orchestrator.poll();

    expect(syncStatus.recordSyncFailure).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncComplete).toHaveBeenCalledTimes(1);
    expect(syncStatus.lastSyncAt()).toEqual(new Date('2026-10-07T01:00:00.000Z'));
    jest.restoreAllMocks();
  });

  it('채널에 접수되지 않은 채 남은 주문은 우리가 수집한 것만 다시 넘긴다', async () => {
    const { orchestrator, acknowledge } = setup(
      { orders: [order('A', '00')], failures: [], lifecycleEvents: [] },
      { unacknowledged: jest.fn().mockResolvedValue(['A', 'B', 'not-ours']), collected: ['B', 'C'] },
    );

    await orchestrator.poll();

    expect(acknowledge).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledWith(['A', 'B']);
  });

  it('남은 주문을 못 읽어도 이번 주기에 수집한 주문은 넘긴다', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { orchestrator, syncStatus, acknowledge } = setup(
      { orders: [order('A', '00')], failures: [], lifecycleEvents: [] },
      { unacknowledged: jest.fn().mockRejectedValue(new Error('naver down')) },
    );

    await orchestrator.poll();

    expect(acknowledge).toHaveBeenCalledWith(['A']);
    expect(syncStatus.recordSyncFailure).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('훅이 없는 provider(Medusa)는 전과 같다', async () => {
    const { orchestrator, syncStatus } = setup(
      { orders: [order('A', '00')], failures: [], lifecycleEvents: [] },
      { acknowledge: null },
    );

    await orchestrator.poll();

    expect(syncStatus.recordSyncComplete).toHaveBeenCalledTimes(1);
  });
});

describe('OrderPollerOrchestrator — 마켓이 판 수량 기록 (#1246)', () => {
  const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const collectable = (minute: string) =>
    makeOrder(`2026-12-31T01:${minute}:00.000Z`, { externalOrderId: 'A', orderId: ORDER_ID });
  const marketOrder = (externalOrderId: string, unsettledQuantity: number) => ({
    externalOrderId,
    lines: [{ channelItemId: `item-${externalOrderId}`, unsettledQuantity }],
  });

  afterEach(() => jest.restoreAllMocks());

  function setup(
    fetchOrders: jest.Mock,
    options: {
      channel?: 'naver' | 'medusa' | 'coupang';
      failEnqueue?: boolean;
      acknowledge?: jest.Mock;
      readMarketOrder?: jest.Mock;
    } = {},
  ) {
    for (const level of ['warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    const channel = options.channel ?? 'naver';
    const db = makeDb();
    const syncStatus = makeSyncStatus();
    const store = new InMemoryMarketStock(db.mappings);
    const hashes = makeHashService();
    const tracker = new MarketOrderTracker(store as any, { lookup: jest.fn() } as any, hashes as any);
    const failures = makeFailureService();
    const fetchOrderForSync = jest.fn();
    const observe = jest.spyOn(tracker, 'observe');
    const requestResend = jest.spyOn(tracker, 'requestResend');
    const orchestrator = new OrderPollerOrchestrator(
      [
        {
          channel,
          fetchOrders,
          fetchOrderForSync,
          ...(options.acknowledge ? { acknowledgeCollected: options.acknowledge } : {}),
          ...(options.readMarketOrder ? { readMarketOrder: options.readMarketOrder } : {}),
        } as ChannelOrderProvider,
      ],
      syncStatus as any,
      {
        enqueue: jest.fn(async () => {
          if (options.failEnqueue) throw new Error('contract violation');
        }),
      } as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient([channel]) as any,
      tracker,
    );
    const caughtUp = () => syncStatus.recordSyncComplete.mock.calls.at(-1)?.[2].caughtUp;
    return {
      orchestrator,
      syncStatus,
      db,
      store,
      tracker,
      observe,
      requestResend,
      caughtUp,
      failures,
      fetchOrderForSync,
    };
  }

  it('새 주문을 수집한 주기에 줄이 남고 매핑도 생긴다 — 순서가 바뀌면 «이미 core 에 들어간 주문»으로 보인다', async () => {
    const { orchestrator, db, store, caughtUp } = setup(
      jest.fn().mockResolvedValue({
        orders: [collectable('00')],
        failures: [],
        marketOrders: [marketOrder('A', 2)],
        caughtUp: true,
      }),
    );

    await orchestrator.poll();

    expect(db.mappings.has('naver:A')).toBe(true);
    expect(store.lines.get('A')).toEqual([{ channelItemId: 'item-A', quantity: 2 }]);
    expect(caughtUp()).toBe(true);
  });

  it('격리된 주문의 줄도 남는다', async () => {
    const failure = makeFailure('2026-12-31T01:00:00.000Z');
    const { orchestrator, store } = setup(
      jest.fn().mockResolvedValue({
        orders: [],
        failures: [failure],
        marketOrders: [marketOrder(failure.externalOrderId, 3)],
        caughtUp: true,
      }),
    );

    await orchestrator.poll();

    expect([...store.lines.keys()]).toEqual([failure.externalOrderId]);
  });

  it('이미 수집된 주문에 새 변화가 있으면 그 상품을 다시 보내게 하고, 없으면 하지 않는다', async () => {
    const changed = collectable('01');
    changed.changes = { ...changed.changes, totalAmount: changed.changes.totalAmount + 1 };
    const cycle = (order: OrderFetchItem) => ({
      orders: [order],
      failures: [],
      marketOrders: [marketOrder('A', 2)],
      caughtUp: true,
    });
    const { orchestrator, store } = setup(
      jest
        .fn()
        .mockResolvedValueOnce(cycle(collectable('00')))
        .mockResolvedValueOnce(cycle(collectable('00')))
        .mockResolvedValueOnce(cycle(changed)),
    );

    await orchestrator.poll();
    store.resend.clear();
    await orchestrator.poll();
    expect([...store.resend]).toEqual([]);
    await orchestrator.poll();
    expect([...store.resend]).toEqual(['item-A']);
  });

  it('수집기가 덜 읽었다고 하면 따라잡지 않은 것이다', async () => {
    const { orchestrator, caughtUp } = setup(
      jest.fn().mockResolvedValue({ orders: [], failures: [], marketOrders: [], caughtUp: false }),
    );

    await orchestrator.poll();

    expect(caughtUp()).toBe(false);
  });

  const unread = (externalOrderId: string): OrderProcessingFailureItem => ({
    externalOrderId,
    sourceUpdatedAt: '2026-12-31T01:05:00.000Z',
    stage: 'fetch',
    error: 'naver 500',
    input: {},
  });
  const read = (orders: OrderFetchItem[], processingFailures: OrderProcessingFailureItem[]) =>
    jest.fn().mockResolvedValue({ orders, failures: [], processingFailures, marketOrders: [], caughtUp: true });

  it('못 읽은 주문 하나 때문에 채널 전체의 재고 전송을 멈추지 않는다', async () => {
    const { orchestrator, caughtUp } = setup(read([], [unread('X')]));

    await orchestrator.poll();

    expect(caughtUp()).toBe(true);
  });

  it('여러 주문을 못 읽고 하나도 처리하지 못했으면 따라잡지 않은 것이다', async () => {
    const { orchestrator, caughtUp } = setup(read([], [unread('X'), unread('Y')]));

    await orchestrator.poll();

    expect(caughtUp()).toBe(false);
  });

  it('읽었지만 해석하지 못한 주문은 못 읽은 주문으로 세지 않는다', async () => {
    const untranslated = (id: string): OrderProcessingFailureItem => ({ ...unread(id), stage: 'translate' });
    const { orchestrator, caughtUp } = setup(read([], [untranslated('X'), untranslated('Y')]));

    await orchestrator.poll();

    expect(caughtUp()).toBe(true);
  });

  it('못 읽은 주문이 있어도 처리된 주문이 있으면 따라잡은 것이다', async () => {
    const { orchestrator, caughtUp, db } = setup(read([collectable('00')], [unread('X'), unread('Y')]));

    await orchestrator.poll();

    expect(db.mappings.has('naver:A')).toBe(true);
    expect(caughtUp()).toBe(true);
  });

  it('적재에 실패한 주문은 수량을 남겼으므로 따라잡은 것이다', async () => {
    const second = makeOrder('2026-12-31T01:01:00.000Z', {
      externalOrderId: 'B',
      orderId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });
    const { orchestrator, store, caughtUp, failures } = setup(
      jest.fn().mockResolvedValue({
        orders: [collectable('00'), second],
        failures: [],
        marketOrders: [marketOrder('A', 2), marketOrder('B', 1)],
        caughtUp: true,
      }),
      { failEnqueue: true },
    );

    await orchestrator.poll();

    expect(failures.recordProcessingFailure).toHaveBeenCalledTimes(2);
    expect([...store.lines.keys()]).toEqual(['A', 'B']);
    expect(caughtUp()).toBe(true);
  });

  it('기록에 실패하면 주문을 처리하지 않고 주기를 실패로 끝낸다 — 수집만 앞서가면 팔린 수량을 빼지 못한다', async () => {
    const { orchestrator, syncStatus, db, observe } = setup(
      jest.fn().mockResolvedValue({
        orders: [collectable('00')],
        failures: [],
        marketOrders: [marketOrder('A', 2)],
        caughtUp: true,
      }),
    );
    observe.mockRejectedValue(new Error('db down'));

    await orchestrator.poll();

    expect(db.mappings.size).toBe(0);
    expect(syncStatus.recordSyncComplete).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncFailure).toHaveBeenCalledTimes(1);
  });

  it('다시 보낼 표시를 채널 접수 처리보다 먼저 남긴다 — 접수 중에 내려가면 다음 주기는 바뀐 것이 없다고 본다', async () => {
    const acknowledge = jest.fn().mockResolvedValue(undefined);
    const { orchestrator, requestResend } = setup(
      jest.fn().mockResolvedValue({
        orders: [collectable('00')],
        failures: [],
        marketOrders: [marketOrder('A', 2)],
        caughtUp: true,
      }),
      { acknowledge },
    );

    await orchestrator.poll();

    expect(requestResend.mock.invocationCallOrder[0]).toBeLessThan(acknowledge.mock.invocationCallOrder[0]);
  });

  describe('채널 목록에서 사라진 주문', () => {
    const departed = () =>
      jest.fn(async (externalOrderId: string) => ({
        externalOrderId,
        lines: [{ channelItemId: `item-${externalOrderId}`, unsettledQuantity: 2, onlyIfCollected: true as const }],
      }));
    const held = (externalOrderId: string) => [{ channelItemId: `item-${externalOrderId}`, quantity: 2 }];

    it('하나씩 조회해 줄을 지우고 번호를 남긴다', async () => {
      const readMarketOrder = departed();
      const { orchestrator, store } = setup(read([], []), { channel: 'coupang', readMarketOrder });
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const log = jest.spyOn(Logger.prototype, 'log');
      store.lines.set('Y', held('Y'));

      await orchestrator.poll();

      expect(store.lines.size).toBe(0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('core 재고를 손으로 맞춘다: Y'));
      expect(log).toHaveBeenCalledWith(expect.stringContaining('1건의 줄을 지웠다: Y'));
    });

    it('목록에는 있는데 읽지 못한 주문은 사라진 것이 아니다', async () => {
      const readMarketOrder = departed();
      const { orchestrator, store } = setup(read([], [unread('X')]), { channel: 'coupang', readMarketOrder });
      store.lines.set('X', held('X'));
      store.lines.set('Y', held('Y'));

      await orchestrator.poll();

      expect(readMarketOrder.mock.calls).toEqual([['Y']]);
      expect([...store.lines.keys()]).toEqual(['X']);
    });

    it('정리에 실패해도 주기는 성공이다', async () => {
      const { orchestrator, syncStatus, tracker } = setup(read([], []), {
        channel: 'coupang',
        readMarketOrder: departed(),
      });
      const settle = jest.spyOn(tracker, 'settleVanished').mockRejectedValue(new Error('db down'));

      await orchestrator.poll();

      expect(settle).toHaveBeenCalledTimes(1);
      expect(syncStatus.recordSyncComplete).toHaveBeenCalledTimes(1);
      expect(syncStatus.recordSyncFailure).not.toHaveBeenCalled();
    });
  });

  describe('주기 밖에서 되살린 주문', () => {
    const quiet = () => jest.fn().mockResolvedValue({ orders: [], failures: [], marketOrders: [], caughtUp: true });
    const processingRow = {
      id: 'processing_A',
      channel: 'naver',
      externalOrderId: 'A',
      reason: ORDER_COLLECTION_PROCESSING_FAILED,
      status: 'quarantined',
      attemptCount: 1,
      sourceUpdatedAt: new Date('2026-12-31T01:00:00.000Z'),
    };
    const identificationRow = { ...processingRow, id: 'failure_A', reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED };
    const synced = (unsettledQuantity: number, overrides: { eligibleForOrderCreation?: boolean } = {}) => ({
      outcome: { kind: 'order', order: { ...collectable('00'), ...overrides } },
      lifecycle: [],
      marketOrder: marketOrder('A', unsettledQuantity),
    });

    it('자동 재시도가 수집한 주문의 수량도 남긴다 — 안 남기면 core 가 만들 때까지 아무도 빼지 않는다', async () => {
      const { orchestrator, store, failures, fetchOrderForSync } = setup(quiet());
      failures.findRetryableProcessingFailures.mockResolvedValue([processingRow] as never);
      fetchOrderForSync.mockResolvedValue(synced(2));

      await orchestrator.poll();

      expect(store.lines.get('A')).toEqual([{ channelItemId: 'item-A', quantity: 2 }]);
    });

    it('자동 재시도가 취소로 끝난 것을 보면 남긴 줄을 지운다 — 안 지우면 그 수량이 영영 묶인다', async () => {
      const { orchestrator, store, failures, fetchOrderForSync } = setup(quiet());
      store.lines.set('A', [{ channelItemId: 'item-A', quantity: 2 }]);
      failures.findRetryableProcessingFailures.mockResolvedValue([processingRow] as never);
      fetchOrderForSync.mockResolvedValue(synced(0, { eligibleForOrderCreation: false }));

      await orchestrator.poll();

      expect(store.lines.size).toBe(0);
      expect([...store.resend]).toEqual(['item-A']);
    });

    it('즉시 끌어오기로 새 변화가 나가면 그 상품을 다시 보내게 한다', async () => {
      const { orchestrator, store, fetchOrderForSync } = setup(quiet());
      fetchOrderForSync.mockResolvedValueOnce(synced(2));
      await orchestrator.syncOrder('naver', 'A');
      store.lines.clear(); // core 가 주문을 만들어 정리됐다
      store.resend.clear();
      const changed = synced(2);
      changed.outcome.order.changes = { ...changed.outcome.order.changes, totalAmount: 1 };
      fetchOrderForSync.mockResolvedValueOnce(changed);

      await orchestrator.syncOrder('naver', 'A');

      expect([...store.resend]).toEqual(['item-A']);
    });

    it('식별 실패 격리를 풀 때 취소돼 있으면 남긴 줄을 지운다', async () => {
      const { orchestrator, store, failures, fetchOrderForSync } = setup(quiet());
      store.lines.set('A', [{ channelItemId: 'item-A', quantity: 2 }]);
      failures.findById.mockResolvedValue(identificationRow);
      fetchOrderForSync.mockResolvedValue(synced(0, { eligibleForOrderCreation: false }));

      await orchestrator.replayFailure('failure_A');

      expect(store.lines.size).toBe(0);
    });

    it('식별 실패 격리를 풀어 수집하면 지금 수량을 남기고 다시 보내게 한다', async () => {
      const { orchestrator, store, requestResend, failures, fetchOrderForSync } = setup(quiet());
      failures.findById.mockResolvedValue(identificationRow);
      fetchOrderForSync.mockResolvedValue(synced(1));

      await orchestrator.replayFailure('failure_A');

      expect(store.lines.get('A')).toEqual([{ channelItemId: 'item-A', quantity: 1 }]);
      expect(requestResend).toHaveBeenCalledTimes(1);
    });
  });

  it('마켓 주문을 내지 않는 채널(Medusa)은 기록하지 않는다', async () => {
    const { orchestrator, observe, requestResend, caughtUp } = setup(
      jest.fn().mockResolvedValue({ orders: [collectable('00')], failures: [] }),
      { channel: 'medusa' },
    );

    await orchestrator.poll();

    expect(observe).not.toHaveBeenCalled();
    expect(requestResend).not.toHaveBeenCalled();
    expect(caughtUp()).toBe(false);
  });
});

describe('OrderPollerOrchestrator — 겹친 주기 막기·주기 로그 (#1245)', () => {
  const empty = { orders: [], failures: [] };

  function deferred<T>() {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }

  /** 앞 주기가 fetchOrders 에서 멈출 때까지 이벤트 루프를 돌린다. */
  async function until(condition: () => boolean) {
    for (let i = 0; i < 50 && !condition(); i++) await new Promise((r) => setImmediate(r));
    expect(condition()).toBe(true);
  }

  function build(
    providers: ChannelOrderProvider[],
    syncStatus = makeSyncStatus(),
    lockedElsewhere: () => boolean | Promise<boolean> = () => false,
  ) {
    return new OrderPollerOrchestrator(
      providers,
      syncStatus as any,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as any,
      makeHashService() as any,
      makeFailureService() as any,
      makeDb({ lockedElsewhere }) as any,
      makeSalesChannelClient(['coupang', 'medusa']) as any,
      makeMarketOrderTracker() as any,
    );
  }

  afterEach(() => jest.restoreAllMocks());

  it('잠금을 얻다 실패한 채널이 있어도 나머지 채널은 돈다', async () => {
    const provider = (channel: 'coupang' | 'medusa'): ChannelOrderProvider => ({
      channel,
      fetchOrders: jest.fn().mockResolvedValue(empty),
    });
    const [first, second] = [provider('coupang'), provider('medusa')];
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    let tries = 0;
    const orchestrator = build([first, second], makeSyncStatus(), () => {
      tries += 1;

      if (tries === 1) {
        throw new Error('db down');
      }

      return false;
    });

    await orchestrator.poll();

    expect(first.fetchOrders).not.toHaveBeenCalled();
    expect(second.fetchOrders).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[coupang] 수집 주기를 시작하지 못했다'));
  });

  it('같은 채널의 앞 주기가 아직 돌면 이번 주기는 그 채널을 건너뛰고 warn 한다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const gate = deferred<typeof empty>();
    const slow: ChannelOrderProvider = {
      channel: 'coupang',
      fetchOrders: jest.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(empty),
    };
    const orchestrator = build([slow]);

    const first = orchestrator.poll();
    await until(() => (slow.fetchOrders as jest.Mock).mock.calls.length === 1);
    await orchestrator.poll();

    expect(slow.fetchOrders).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[coupang\] 앞 주기가 아직 돈다 \(\d+ms 째\)/));

    gate.resolve(empty);
    await first;
    await orchestrator.poll();
    expect(slow.fetchOrders).toHaveBeenCalledTimes(2);
  });

  it('다른 채널은 막지 않는다', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const gate = deferred<typeof empty>();
    const slow: ChannelOrderProvider = {
      channel: 'coupang',
      fetchOrders: jest.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(empty),
    };
    const other: ChannelOrderProvider = { channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue(empty) };
    const orchestrator = build([slow, other]);

    const first = orchestrator.poll();
    await until(() => (slow.fetchOrders as jest.Mock).mock.calls.length === 1);
    await orchestrator.poll();

    expect(slow.fetchOrders).toHaveBeenCalledTimes(1);
    expect(other.fetchOrders).toHaveBeenCalledTimes(1);

    gate.resolve(empty);
    await first;
    expect(other.fetchOrders).toHaveBeenCalledTimes(2);
  });

  it('다른 태스크가 같은 채널을 돌리고 있으면 크론은 아무것도 쓰지 않고 건너뛰고, 풀리면 다시 돈다', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    let locked = true;
    const syncStatus = makeSyncStatus();
    const provider: ChannelOrderProvider = { channel: 'coupang', fetchOrders: jest.fn().mockResolvedValue(empty) };
    const orchestrator = build([provider], syncStatus, () => locked);

    await orchestrator.poll();
    expect(provider.fetchOrders).not.toHaveBeenCalled();
    expect(syncStatus.recordSyncStart).not.toHaveBeenCalled();

    locked = false;
    await orchestrator.poll();
    expect(provider.fetchOrders).toHaveBeenCalledTimes(1);
  });

  describe('수동 실행', () => {
    it('그 채널만 돌리고 주기가 끝나기 전에 접수를 돌려준다', async () => {
      const gate = deferred<typeof empty>();
      const target: ChannelOrderProvider = { channel: 'coupang', fetchOrders: jest.fn().mockReturnValue(gate.promise) };
      const other: ChannelOrderProvider = { channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue(empty) };
      const syncStatus = makeSyncStatus();
      const orchestrator = build([target, other], syncStatus);

      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({ result: 'accepted' });
      await until(() => (target.fetchOrders as jest.Mock).mock.calls.length === 1);
      expect(syncStatus.recordSyncComplete).not.toHaveBeenCalled();
      expect(other.fetchOrders).not.toHaveBeenCalled();

      gate.resolve(empty);
      await until(() => syncStatus.recordSyncComplete.mock.calls.length === 1);
    });

    it('이미 도는 주기가 있으면 already_running 이고, 끝나면 다시 받는다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const gate = deferred<typeof empty>();
      const provider: ChannelOrderProvider = {
        channel: 'coupang',
        fetchOrders: jest.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(empty),
      };
      const orchestrator = build([provider]);

      const cron = orchestrator.poll();
      await until(() => (provider.fetchOrders as jest.Mock).mock.calls.length === 1);
      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({
        result: 'already_running',
        running: { runningSince: expect.any(Date), startedBy: { kind: 'cron' } },
      });
      expect(provider.fetchOrders).toHaveBeenCalledTimes(1);

      gate.resolve(empty);
      await cron;
      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({ result: 'accepted' });
    });

    it('다른 태스크가 돌리면 저장 이름을 숨기고 already_running 을 알린다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const provider: ChannelOrderProvider = { channel: 'coupang', fetchOrders: jest.fn().mockResolvedValue(empty) };
      const syncStatus = makeSyncStatus();
      const since = new Date('2026-12-02T05:30:00.000Z');
      syncStatus.getSyncStatus.mockResolvedValueOnce({
        status: 'in_progress',
        runStartedAt: since,
        runStartedByKind: 'user',
        runStartedByName: '김담당',
      });
      const orchestrator = build([provider], syncStatus, () => true);

      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({
        result: 'already_running',
        running: { runningSince: since, startedBy: { kind: 'user' } },
      });
      expect(provider.fetchOrders).not.toHaveBeenCalled();
    });

    it('같은 태스크에서 누가 먼저 눌렀는지 알려 주고, 시작 기록에 사람을 남긴다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const gate = deferred<typeof empty>();
      const provider: ChannelOrderProvider = {
        channel: 'coupang',
        fetchOrders: jest.fn().mockReturnValue(gate.promise),
      };
      const syncStatus = makeSyncStatus();
      const orchestrator = build([provider], syncStatus);

      await orchestrator.startChannelRun('coupang', USER);
      await until(() => (provider.fetchOrders as jest.Mock).mock.calls.length === 1);

      expect(syncStatus.recordSyncStart).toHaveBeenCalledWith('coupang', 'orders', USER);
      await expect(
        orchestrator.startChannelRun('coupang', { kind: 'user', userId: 'u2', name: '박담당' }),
      ).resolves.toEqual({
        result: 'already_running',
        running: { runningSince: expect.any(Date), startedBy: { kind: 'user', name: '이담당' } },
      });

      gate.resolve(empty);
    });

    it('다른 태스크가 잡았는데 시작 기록이 끝난 주기 것이면 누가 돌리는지 비운다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const provider: ChannelOrderProvider = { channel: 'coupang', fetchOrders: jest.fn().mockResolvedValue(empty) };
      const syncStatus = makeSyncStatus();
      syncStatus.getSyncStatus.mockResolvedValueOnce({
        status: 'completed',
        runStartedAt: new Date('2026-12-02T05:00:00.000Z'),
        runStartedByKind: 'user',
        runStartedByName: '김담당',
      });
      const orchestrator = build([provider], syncStatus, () => true);

      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({
        result: 'already_running',
        running: null,
      });
    });

    it('잠금을 기다리는 요청자는 실행자로 알리지 않는다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const lock = deferred<boolean>();
      const provider: ChannelOrderProvider = { channel: 'coupang', fetchOrders: jest.fn().mockResolvedValue(empty) };
      const syncStatus = makeSyncStatus();
      const orchestrator = build([provider], syncStatus, () => lock.promise);

      const first = orchestrator.startChannelRun('coupang', USER);

      await expect(
        orchestrator.startChannelRun('coupang', { kind: 'user', userId: 'u2', name: '박담당' }),
      ).resolves.toEqual({ result: 'already_running', running: null });

      lock.resolve(false);
      await first;
    });

    it('다른 태스크의 시작 기록을 못 읽으면 누가 돌리는지만 비운다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const provider: ChannelOrderProvider = { channel: 'coupang', fetchOrders: jest.fn().mockResolvedValue(empty) };
      const syncStatus = makeSyncStatus();
      syncStatus.getSyncStatus.mockRejectedValueOnce(new Error('db down'));
      const orchestrator = build([provider], syncStatus, () => true);

      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({
        result: 'already_running',
        running: null,
      });
    });

    it('비활성 채널은 ConflictError', async () => {
      const provider: ChannelOrderProvider = { channel: 'naver', fetchOrders: jest.fn().mockResolvedValue(empty) };

      await expect(build([provider]).startChannelRun('naver', USER)).rejects.toBeInstanceOf(ConflictError);
      expect(provider.fetchOrders).not.toHaveBeenCalled();
    });

    it('주기가 throw 해도 처리되지 않은 거절을 남기지 않고 막기를 푼다', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const syncStatus = makeSyncStatus();
      syncStatus.recordSyncFailure.mockRejectedValueOnce(new Error('db down'));
      const provider: ChannelOrderProvider = {
        channel: 'coupang',
        fetchOrders: jest.fn().mockRejectedValueOnce(new Error('쿠팡 500')).mockResolvedValue(empty),
      };
      const orchestrator = build([provider], syncStatus);

      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({ result: 'accepted' });
      await until(() => error.mock.calls.some(([message]) => String(message).includes('수동 수집 주기가 중단됐다')));
      await expect(orchestrator.startChannelRun('coupang', USER)).resolves.toEqual({ result: 'accepted' });
    });
  });

  it('주기가 throw 해도 막기를 푼다', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const syncStatus = makeSyncStatus();
    syncStatus.recordSyncFailure.mockRejectedValueOnce(new Error('db down'));
    const provider: ChannelOrderProvider = {
      channel: 'coupang',
      fetchOrders: jest.fn().mockRejectedValueOnce(new Error('쿠팡 500')).mockResolvedValue(empty),
    };
    const orchestrator = build([provider], syncStatus);

    await expect(orchestrator.poll()).rejects.toThrow('db down');
    await orchestrator.poll();

    expect(provider.fetchOrders).toHaveBeenCalledTimes(2);
  });

  it('주기마다 걸린 시간과 쿠팡 호출 수를 한 줄로 남긴다', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const provider: ChannelOrderProvider = {
      channel: 'coupang',
      fetchOrders: jest.fn().mockImplementation(async () => {
        await coupangRateLimiter.acquire();
        await coupangRateLimiter.acquire();
        return empty;
      }),
    };
    const other: ChannelOrderProvider = { channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue(empty) };

    await build([provider, other]).poll();

    const cycleLines = log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('주기 끝'));
    expect(cycleLines).toEqual([
      expect.stringMatching(/^\[coupang\] 주기 끝 — \d+ms, 쿠팡 호출 2회$/),
      expect.stringMatching(/^\[medusa\] 주기 끝 — \d+ms$/),
    ]);
  });
});

/** 활성 사이트 목록을 주는 Core 클라이언트의 목. Error 를 주면 조회 실패를 흉내낸다. */
function makeSalesChannelClient(sitesOrError: string[] | Error) {
  return {
    getActiveSites: jest.fn().mockImplementation(async () => {
      if (sitesOrError instanceof Error) throw sitesOrError;
      return sitesOrError;
    }),
  };
}

function makeOrder(
  sourceUpdatedAt: string,
  overrides: {
    totalAmount?: number;
    eligibleForOrderCreation?: boolean;
    externalOrderId?: string;
    orderId?: string;
    createdAt?: string;
  } = {},
): OrderFetchItem {
  const totalAmount = overrides.totalAmount ?? 10000;
  const externalOrderId = overrides.externalOrderId ?? 'medusa_order_1';
  const orderId = overrides.orderId ?? '11111111-1111-4111-8111-111111111111';
  const item = {
    orderItemId: 'item_1',
    skuId: 'pim_variant_1',
    masterId: 'master_1',
    versionId: 'version_1',
    variantId: 'pim_variant_1',
    productName: 'Product',
    channelProductId: 'variant_1',
    quantity: 1,
    unitPrice: 10000,
    totalPrice: totalAmount,
  };
  const shippingAddress = {
    recipientName: 'Jane Kim',
    phone: '010-0000-0000',
    postalCode: '12345',
    roadAddress: 'Seoul',
    detailAddress: '101',
  };

  return {
    externalOrderId,
    sourceUpdatedAt,
    eligibleForOrderCreation: overrides.eligibleForOrderCreation,
    createPayload: {
      orderId,
      externalOrderId,
      salesChannel: 'medusa',
      customerId: 'cus_1',
      items: [item],
      totalAmount,
      subtotalAmount: totalAmount,
      shippingAmount: 0,
      discountAmount: 0,
      currency: 'KRW',
      shippingAddress,
      status: 'confirmed',
      createdAt: overrides.createdAt ?? '2026-05-26T00:00:00.000Z',
    },
    changes: {
      items: [item],
      shippingAddress,
      totalAmount,
    },
    modifiedAt: sourceUpdatedAt,
    modification: {
      lines: [
        {
          channelOrderItemId: 'item_1',
          channelProductId: 'variant_1',
          quantity: 1,
          unitPrice: 10000,
          cancelled: false,
        },
      ],
      shippingAddress,
    },
  };
}

/**
 * 최초 수집 시점에 **이미 취소된 라인이 있는** 주문 (네이버 부분취소). 계약(`createPayload.items`)
 * 에는 살아있는 라인만, 해시 입력(`changes.items`)에는 전 라인이 들어간다 — 두 값이 다르다는
 * 것이 요점이고, 그 차이를 무시한 채 `createPayload` 로 최초 해시를 만들면 다음 폴링이
 * 오격리한다. 총액도 마찬가지로 계약은 실판매분, 해시는 전 라인이다.
 */
function makeOrderWithCancelledLine(sourceUpdatedAt: string): OrderFetchItem {
  const shippingAddress = {
    recipientName: 'Jane Kim',
    phone: '010-0000-0000',
    postalCode: '12345',
    roadAddress: 'Seoul',
    detailAddress: '101',
  };
  const live = {
    orderItemId: 'po-1',
    skuId: 'pim_variant_1',
    masterId: 'master_1',
    versionId: 'version_1',
    variantId: 'pim_variant_1',
    productName: 'Product',
    channelProductId: 'naver_product_1',
    quantity: 1,
    unitPrice: 10000,
    totalPrice: 10000,
  };
  const cancelled = { ...live, orderItemId: 'po-2', quantity: 1, unitPrice: 3000, totalPrice: 3000 };

  return {
    externalOrderId: 'medusa_order_1',
    sourceUpdatedAt,
    eligibleForOrderCreation: true,
    createPayload: {
      orderId: '11111111-1111-4111-8111-111111111111',
      externalOrderId: 'medusa_order_1',
      salesChannel: 'naver',
      customerId: null,
      items: [live],
      totalAmount: 10000,
      subtotalAmount: 10000,
      shippingAmount: 0,
      discountAmount: 0,
      currency: 'KRW',
      shippingAddress,
      status: 'confirmed',
      createdAt: '2026-05-26T00:00:00.000Z',
    },
    changes: {
      items: [live, cancelled],
      shippingAddress,
      totalAmount: 13000,
    },
    modifiedAt: sourceUpdatedAt,
    modification: {
      lines: [
        {
          channelOrderItemId: 'po-1',
          channelProductId: 'naver_product_1',
          quantity: 1,
          unitPrice: 10000,
          cancelled: false,
        },
        {
          channelOrderItemId: 'po-2',
          channelProductId: 'naver_product_1',
          quantity: 1,
          unitPrice: 3000,
          cancelled: true,
        },
      ],
      shippingAddress,
    },
  };
}

function makeFailure(sourceUpdatedAt: string): OrderCollectionFailureItem {
  return {
    externalOrderId: 'medusa_order_1',
    sourceUpdatedAt,
    reason: CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
    affectedLineIds: ['item_missing'],
    rawOrder: {
      id: 'medusa_order_1',
      items: [
        {
          id: 'item_valid',
          variant: { metadata: { pimVariantId: 'pim_variant_1' } },
        },
        {
          id: 'item_missing',
          variant: { metadata: {} },
        },
      ],
    },
  };
}

function makeReturnEvent(
  eventType: 'ChannelReturnRequested' | 'ChannelReturnCancelled' | 'ChannelReturnPrepaid' | 'ChannelReturnSettled',
  eventKey: string,
  sourceUpdatedAt: string,
): OrderLifecycleEventItem {
  const base = { externalOrderId: 'medusa_order_1', sourceUpdatedAt, eventKey, rawEvent: { returnId: 'ret_1' } };
  if (eventType === 'ChannelReturnRequested') {
    return {
      ...base,
      eventType,
      payload: {
        returnId: 'ret_1',
        requestId: 'req_1',
        reason: 'change_of_mind',
        feeBearer: 'customer',
        requestedBy: 'customer',
        requestedAt: sourceUpdatedAt,
        items: [{ channelOrderItemId: 'item_1', quantity: 1 }],
      },
    };
  }
  if (eventType === 'ChannelReturnPrepaid') {
    return {
      ...base,
      eventType,
      payload: { returnId: 'ret_1', requestId: 'req_1', amount: 8000, refundMode: 'auto', prepaidAt: sourceUpdatedAt },
    };
  }
  if (eventType === 'ChannelReturnSettled') {
    return {
      ...base,
      eventType,
      payload: {
        returnId: 'ret_1',
        requestId: 'req_1',
        refundAmount: 24000,
        deduction: { returnShipping: 3000, freeShippingBreak: 3000, roundTrip: 0 },
        feeNotAdjusted: false,
        refundMode: 'auto',
        settledAt: sourceUpdatedAt,
        items: [{ channelOrderItemId: 'item_1', received: 1, dismissed: 0 }],
      },
    };
  }
  return { ...base, eventType, payload: { returnId: 'ret_1', cancelledAt: sourceUpdatedAt } };
}

function makeLifecycleEvent(
  eventType: 'OrderCancelled' | 'OrderRefundCreated',
  eventKey: string,
  sourceUpdatedAt: string,
  externalOrderId = 'medusa_order_1',
): OrderLifecycleEventItem {
  if (eventType === 'OrderCancelled') {
    return {
      externalOrderId,
      sourceUpdatedAt,
      eventType,
      eventKey,
      payload: {
        reason: 'ADMIN_CANCEL',
        reasonDetail: 'Medusa order lifecycle collected',
        cancelledBy: 'medusa',
        cancelledAt: sourceUpdatedAt,
        refundRequired: true,
        refundAmount: 10000,
      },
      rawEvent: {
        externalOrderId,
        status: 'canceled',
      },
    };
  }

  return {
    externalOrderId,
    sourceUpdatedAt,
    eventType,
    eventKey,
    payload: {
      refundId: 'ref_1',
      paymentId: 'pay_1',
      amount: 10000,
      currency: 'KRW',
      reason: 'MEDUSA_REFUND',
      createdBy: 'medusa',
      createdAt: sourceUpdatedAt,
    },
    rawEvent: {
      externalOrderId,
      refundId: 'ref_1',
    },
  };
}

const USER = { kind: 'user' as const, userId: 'u1', name: '이담당' };

function makeSyncStatus(initialLastSyncAt: Date | null = null) {
  let lastSyncAt: Date | null = initialLastSyncAt;

  return {
    getSyncStatus: jest.fn().mockImplementation(async () => (lastSyncAt ? { lastSyncAt } : null)),
    recordSyncStart: jest.fn().mockResolvedValue('session-1'),
    recordSyncComplete: jest.fn().mockImplementation(async (_channel, _dataType, result) => {
      if (result.watermark !== null) {
        lastSyncAt = result.watermark ?? new Date();
      }
    }),
    recordSyncFailure: jest.fn().mockResolvedValue(undefined),
    lastSyncAt: () => lastSyncAt,
  };
}

/** 마켓 주문을 내지 않는 provider(Medusa)의 스펙용 — 불리면 `not.toHaveBeenCalled` 가 잡는다. */
function makeMarketOrderTracker() {
  return {
    observe: jest.fn().mockResolvedValue(undefined),
    requestResend: jest.fn().mockResolvedValue(undefined),
  };
}

function makeHashService() {
  const hashes = new Map<string, string>();
  const key = (source: string, resourceType: string, resourceId: string) => `${source}:${resourceType}:${resourceId}`;

  return {
    computeHash: jest.fn((content: unknown) => JSON.stringify(content)),
    getStoredHash: jest.fn(async (source: string, resourceType: string, resourceId: string) => {
      return hashes.get(key(source, resourceType, resourceId)) ?? null;
    }),
    upsert: jest.fn(async (source: string, resourceType: string, resourceId: string, hash: string) => {
      hashes.set(key(source, resourceType, resourceId), hash);
    }),
    // 조건부 갱신(CAS) 의 목. **검사와 기록 사이에 await 가 없다** — 그것이 요점이다.
    // JS 는 단일 스레드라 await 없는 구간은 원자적이고, 이것이 Postgres 의
    // `INSERT … ON CONFLICT DO UPDATE … WHERE hash <> excluded.hash RETURNING` 과 같은 성질이다.
    claimChanged: jest.fn(async (source: string, resourceType: string, resourceId: string, hash: string) => {
      const k = key(source, resourceType, resourceId);
      if (hashes.get(k) === hash) return false;
      hashes.set(k, hash);
      return true;
    }),
    // 처음 본 자원일 때만 선점하는 목 (`INSERT … ON CONFLICT DO NOTHING RETURNING`).
    // 위와 마찬가지로 **검사와 기록 사이에 await 가 없다** — 그것이 원자성의 근거다.
    claimFirstSeen: jest.fn(async (source: string, resourceType: string, resourceId: string, hash: string) => {
      const k = key(source, resourceType, resourceId);
      if (hashes.has(k)) return false;
      hashes.set(k, hash);
      return true;
    }),
    stored: (source: string, resourceType: string, resourceId: string) =>
      hashes.get(key(source, resourceType, resourceId)) ?? null,
  };
}

function makeFailureService() {
  return {
    recordFailure: jest.fn(async (_channel: string, failure: OrderCollectionFailureItem) => ({
      id: 'failure_1',
      channel: 'medusa',
      externalOrderId: failure.externalOrderId,
      reason: failure.reason,
      affectedLineIds: failure.affectedLineIds,
      rawOrder: failure.rawOrder,
      sourceUpdatedAt: new Date(failure.sourceUpdatedAt),
      status: 'quarantined',
      replayedAt: null,
      replayedWmsOrderId: null,
      errorMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    findById: jest.fn(),
    list: jest.fn(),
    markReplayed: jest.fn(),
    findOpenByExternalOrderId: jest.fn().mockResolvedValue(null),
    closeAsTerminalLifecycle: jest.fn().mockResolvedValue(undefined),
    closeAsAlreadyCollected: jest.fn().mockResolvedValue(undefined),
    recordProcessingFailure: jest.fn(async (_channel: string, failure: OrderProcessingFailureItem) => ({
      record: {
        id: `processing_${failure.externalOrderId}`,
        externalOrderId: failure.externalOrderId,
        attemptCount: 1,
      },
      exhaustedNow: false,
    })),
    findOpenProcessingFailures: jest.fn().mockResolvedValue(new Map()),
    findRetryableProcessingFailures: jest.fn().mockResolvedValue([]),
    findAllOpenByExternalOrderId: jest.fn().mockResolvedValue([]),
  };
}

describe('OrderPollerOrchestrator — 쿠팡 즉시취소가 몰린 날 (#2081)', () => {
  const NOW = new Date('2026-11-11T03:00:00.000Z');
  const orderIds = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${prefix}${String(index + 1).padStart(17, '0')}`);
  const COLLECTED = orderIds('2', 20);
  const NEVER_COLLECTED = orderIds('3', 20);
  /** 팔린 수량만 남겨 둔 채 취소 접수 조회 범위를 벗어난 주문 */
  const VANISHED = orderIds('4', 4);

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('여러 주기를 돌려도 쿠팡 호출이 멈추지 않고, 수집한 주문의 취소가 한 번씩 core 로 간다', async () => {
    const limiter = new CoupangRateLimiter({ perSecond: 2 });
    const pauses: string[] = [];
    const lookups: string[] = [];
    const orderClient = {
      getAllOrderSheetsByStatus: async () => [],
      acknowledgeOrdersheets: jest.fn(),
      getSingleOrderSheetByOrderId: async (orderId: string) => {
        await limiter.acquire({ waitWhilePaused: false }).catch((error: unknown) => {
          pauses.push(orderId);
          throw error;
        });
        lookups.push(orderId);
        limiter.recordError();
        throw Object.assign(new Error('쿠팡 400: 해당 주문이 취소 또는 반품 되었습니다.'), { status: 400 });
      },
    };
    const returnClient = {
      getReturnRequests: async ({ cancelType }: { cancelType?: string }) => ({
        data:
          cancelType === 'CANCEL'
            ? [...COLLECTED, ...NEVER_COLLECTED].map((orderId, index) => ({
                receiptId: String(500 + index),
                orderId,
                receiptStatus: 'CANCEL_REQUEST',
                createdAt: '2026-11-11T10:00:00',
                cancelCountSum: 1,
                returnItems: [{ vendorItemId: 300 + index, cancelCount: 1 }],
              }))
            : [],
      }),
    };
    const db = makeDb();
    for (const channelOrderId of COLLECTED) {
      db.mappings.set(`coupang:${channelOrderId}`, {
        salesChannel: 'coupang',
        channelOrderId,
        wmsOrderId: `wms_${channelOrderId}`,
      });
    }
    const store = new InMemoryMarketStock(db.mappings);
    for (const orderId of VANISHED) store.lines.set(orderId, [{ channelItemId: `item-${orderId}`, quantity: 1 }]);
    const hashes = makeHashService();
    const failures = makeFailureService();
    const enqueue = jest
      .fn<Promise<void>, [{ eventType: string; payload: { externalOrderId?: string } }, unknown]>()
      .mockResolvedValue(undefined);
    const source = new CoupangOrderSource(
      orderClient,
      returnClient,
      new CollectedOrderReader(store as any, hashes as any),
    );
    const orchestrator = new OrderPollerOrchestrator(
      [createOrderProvider(source, new ChannelOrderTranslator({ resolve: jest.fn() } as any))],
      makeSyncStatus() as any,
      { enqueue } as any,
      hashes as any,
      failures as any,
      db as any,
      makeSalesChannelClient(['coupang']) as any,
      new MarketOrderTracker(store as any, { lookup: jest.fn() } as any, hashes as any),
    );
    // 같은 시간에 재고 전송도 거절당하고 있다 — 거절 뒤 2초를 쉰다.
    const stockRefusals = setInterval(() => limiter.recordError(), 2_000);

    for (let cycle = 0; cycle < 3; cycle++) {
      let finished = false;
      const poll = orchestrator.poll().then(() => {
        finished = true;
      });
      while (!finished) await jest.advanceTimersByTimeAsync(1_000);
      await poll;
    }
    clearInterval(stockRefusals);

    expect(pauses).toEqual([]);
    expect(failures.recordProcessingFailure).not.toHaveBeenCalled();
    const cancelledOrderIds = enqueue.mock.calls
      .filter(([event]) => event.eventType === 'OrderCancelled')
      .map(([event]) => event.payload.externalOrderId);
    expect(cancelledOrderIds).toEqual(COLLECTED);
    expect([...lookups].sort()).toEqual([...COLLECTED, ...VANISHED]);
    // 취소된 상품의 재고를 다시 보낸다 — 수집했든 아니든.
    expect([...store.resend]).toEqual(
      expect.arrayContaining([...COLLECTED, ...NEVER_COLLECTED].map((_, index) => String(300 + index))),
    );
  });
});

function makeDb(
  options: {
    conflictOnInsert?: boolean;
    collected?: string[];
    lockedElsewhere?: () => boolean | Promise<boolean>;
  } = {},
) {
  const mappings = new Map<string, any>();
  // 이 폴링 이전에 이미 존재하던 매핑. **배치 조회에만** 보인다.
  //
  // 왜 분리하는가: 단건 조회(`.limit(1)`)는 `boundValues` 로 물은 주문 id 를 꺼내 이 폴링의
  // 매핑에서만 찾는다. 시드 행을 같은 통에 넣으면 `collected: ['A']` 를 심은 테스트가 주문 B 를 처리할 때 B 가 A 의 매핑을 얻어, 틀린
  // 동작이 초록으로 통과한다. 배치 조회 결과는 호출부가 id 로 다시 거르므로 안전하다.
  const preexisting = (options.collected ?? []).map((channelOrderId) => ({
    salesChannel: 'medusa',
    channelOrderId,
    wmsOrderId: `wms_${channelOrderId}`,
  }));
  const insert = () => ({
    values: (value: any) => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          if (options.conflictOnInsert) {
            return [];
          }
          mappings.set(`${value.salesChannel}:${value.channelOrderId}`, value);
          return [value];
        },
      }),
    }),
  });

  return {
    mappings,
    db: {
      select: () => ({
        from: () => ({
          // `.limit()` = 단건 매핑 조회(이 폴링에서 만들어진 것 중 물은 주문의 것만),
          // `await where()` = 배치 매핑 조회(시드 포함 — 호출부가 id 로 다시 거른다).
          where: (condition: unknown) =>
            Object.assign(Promise.resolve([...preexisting, ...Array.from(mappings.values())]), {
              limit: async () => {
                const asked = boundValues(condition);
                return Array.from(mappings.values())
                  .filter((mapping) => asked.includes(mapping.channelOrderId))
                  .slice(0, 1);
              },
            }),
        }),
      }),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const before = new Map(mappings);
        try {
          return await fn({
            insert,
            execute: async () => [{ locked: !(await options.lockedElsewhere?.()) }],
          });
        } catch (error) {
          mappings.clear();
          for (const [key, value] of before.entries()) {
            mappings.set(key, value);
          }
          throw error;
        }
      },
    },
  };
}

/**
 * drizzle 조건식에 바인딩된 값들. 목이 «어느 주문을 물었나»를 알아내는 길이다 — `eq`·`and`·`inArray` 가
 * 만든 `SQL` 의 `queryChunks` 를 따라 내려가 `Param` 값을 모은다.
 */
function boundValues(node: unknown): unknown[] {
  if (node instanceof Param) return [node.value];
  if (Array.isArray(node)) return node.flatMap(boundValues);
  if (node instanceof SQL) return node.queryChunks.flatMap(boundValues);
  return [];
}
