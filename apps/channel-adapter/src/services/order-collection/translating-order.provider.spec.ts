import { MarketOrderTracker } from '../market-stock/market-order-tracker';
import { InMemoryMarketStock } from '../market-stock/testing/in-memory-market-stock';
import { CoupangOrderSource } from './coupang-order.source';
import { MedusaOrderSource } from './medusa-order.source';
import { NaverOrderSource } from './naver-order.source';
import { createOrderProvider } from './translating-order.provider';
import { OrderProcessingStageError } from './order-processing-stage.error';
import { isAcknowledgingProvider, type SyncableChannelOrderProvider } from './channel-order-provider.interface';

describe('ReplayableTranslatingOrderProvider.fetchOrderForSync', () => {
  const snapshot = { externalOrderId: 'order_1' };
  const translated = {
    outcome: { kind: 'order', order: { externalOrderId: 'order_1' } },
    lifecycle: [{ eventType: 'OrderCancelled', externalOrderId: 'order_1' }],
  };

  function make(fetched: unknown) {
    const source = { channel: 'medusa', fetchOrders: jest.fn(), fetchOrder: jest.fn().mockResolvedValue(fetched) };
    const translator = { translate: jest.fn().mockResolvedValue(translated) };
    // 테스트 목 — 번역기·source 의 나머지 표면은 이 경로가 쓰지 않는다.
    const provider = createOrderProvider(source as any, translator as any) as SyncableChannelOrderProvider;
    return { provider, source, translator };
  }

  it('번역 결과와 lifecycle 을 함께 돌려준다 — 폴링과 같은 처리를 태우려면 둘 다 필요하다', async () => {
    const { provider, translator } = make(snapshot);
    await expect(provider.fetchOrderForSync('order_1')).resolves.toEqual(translated);
    expect(translator.translate).toHaveBeenCalledWith('medusa', snapshot);
  });

  it('마켓 주문이면 판 수량도 함께 돌려준다 — 되살릴 때도 폴링처럼 기록해야 한다 (#1246)', async () => {
    const lines = [{ channelItemId: 'a', unsettledQuantity: 1 }];
    const { provider } = make({ ...snapshot, marketStock: lines });

    await expect(provider.fetchOrderForSync('order_1')).resolves.toEqual({
      ...translated,
      marketOrder: { externalOrderId: 'order_1', lines },
    });
  });

  it('채널에 없으면 null', async () => {
    const { provider, translator } = make(null);
    await expect(provider.fetchOrderForSync('order_1')).resolves.toBeNull();
    expect(translator.translate).not.toHaveBeenCalled();
  });
});

describe('TranslatingOrderProvider.fetchOrders — 주문 단위 실패 (#1016 1번 행)', () => {
  const snapshotA = { externalOrderId: 'A', sourceUpdatedAt: '2026-10-07T01:00:00.000Z', raw: { id: 'A' } };
  const snapshotB = { externalOrderId: 'B', sourceUpdatedAt: '2026-10-07T01:01:00.000Z', raw: { id: 'B' } };
  const orderOf = (externalOrderId: string) => ({
    outcome: { kind: 'order', order: { externalOrderId } },
    lifecycle: [],
  });

  it('스냅샷 하나의 번역이 throw 해도 나머지를 번역하고 그 주문을 translate 실패로 올린다', async () => {
    const source = { channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue([snapshotA, snapshotB]) };
    const translator = {
      translate: jest.fn(async (_channel: string, snapshot: { externalOrderId: string }) => {
        if (snapshot.externalOrderId === 'A') throw new Error('translator broke');
        return orderOf(snapshot.externalOrderId);
      }),
    };
    // 테스트 목 — 번역기·source 의 나머지 표면은 이 경로가 쓰지 않는다.
    const provider = createOrderProvider(source as any, translator as any);

    const result = await provider.fetchOrders(null);

    expect(result.orders.map((order) => order.externalOrderId)).toEqual(['B']);
    expect(result.processingFailures).toEqual([
      {
        externalOrderId: 'A',
        sourceUpdatedAt: '2026-10-07T01:00:00.000Z',
        stage: 'translate',
        error: 'translator broke',
        input: { id: 'A' },
      },
    ]);
  });

  it('창을 쓰는 source 의 조회 실패를 fetch 실패로 옮긴다 — 시각은 채널이 알려 준 변경 시각', async () => {
    const source = {
      channel: 'naver',
      fetchOrders: jest.fn(),
      fetchOrdersInWindow: jest.fn().mockResolvedValue({
        snapshots: [],
        completedWindowEnd: null,
        fetchFailures: [{ externalOrderId: 'ord-2', changedAt: '2026-08-19T01:00:00.000+09:00', error: 'naver 500' }],
      }),
    };
    const provider = createOrderProvider(source as any, { translate: jest.fn() } as any);

    const result = await provider.fetchOrders(new Date('2026-08-19T00:00:00.000Z'));

    expect(result.processingFailures).toEqual([
      {
        externalOrderId: 'ord-2',
        sourceUpdatedAt: '2026-08-19T01:00:00.000+09:00',
        stage: 'fetch',
        error: 'naver 500',
        input: {},
      },
    ]);
  });
});

describe('TranslatingOrderProvider.fetchOrders — 마켓 재고 신호 (#1246)', () => {
  const lines = (channelItemId: string) => [{ channelItemId, unsettledQuantity: 1 }];

  it('격리되거나 번역에 실패한 주문의 수량도 올린다 — 마켓은 이미 팔았다', async () => {
    const snapshots = ['collected', 'quarantined', 'broken'].map((externalOrderId) => ({
      externalOrderId,
      sourceUpdatedAt: '2026-12-31T01:00:00.000Z',
      raw: {},
      marketStock: lines(externalOrderId),
    }));
    const source = {
      channel: 'coupang',
      fetchOrders: jest.fn(),
      fetchOrdersInWindow: jest.fn().mockResolvedValue({
        snapshots,
        fetchFailures: [],
        completedWindowEnd: null,
        caughtUp: true,
        cancelledOrders: [
          {
            externalOrderId: 'gone',
            sourceUpdatedAt: '2026-12-31T01:00:00.000Z',
            lines: [{ channelItemId: 'gone', unsettledQuantity: 0 }],
            lifecycle: [],
          },
        ],
      }),
    };
    const translator = {
      translate: jest.fn(async (_channel: string, { externalOrderId }: { externalOrderId: string }) => {
        if (externalOrderId === 'broken') throw new Error('translator broke');
        return externalOrderId === 'quarantined'
          ? { outcome: { kind: 'failure', failure: { externalOrderId } }, lifecycle: [] }
          : { outcome: { kind: 'order', order: { externalOrderId } }, lifecycle: [] };
      }),
    };

    const result = await createOrderProvider(source as any, translator as any).fetchOrders(null);

    expect(result.marketOrders).toEqual([
      { externalOrderId: 'collected', lines: lines('collected') },
      { externalOrderId: 'quarantined', lines: lines('quarantined') },
      { externalOrderId: 'broken', lines: lines('broken') },
      { externalOrderId: 'gone', lines: [{ channelItemId: 'gone', unsettledQuantity: 0 }] },
    ]);
    expect(result.caughtUp).toBe(true);
  });

  it('열린 질의를 쓰는 source(Medusa)는 이 칸들을 내지 않는다', async () => {
    const source = { channel: 'medusa', fetchOrders: jest.fn().mockResolvedValue([]) };

    const result = await createOrderProvider(source as any, { translate: jest.fn() } as any).fetchOrders(null);

    expect(result).not.toHaveProperty('marketOrders');
    expect(result).not.toHaveProperty('caughtUp');
  });
});

describe('ReplayableTranslatingOrderProvider.fetchOrderForSync — 번역 실패 단계 (#1016 1번 행)', () => {
  it('번역 throw 는 translate 단계를 실은 OrderProcessingStageError 로 던진다', async () => {
    const original = new Error('translator broke');
    const source = {
      channel: 'medusa',
      fetchOrders: jest.fn(),
      fetchOrder: jest.fn().mockResolvedValue({ externalOrderId: 'A', raw: { id: 'A' } }),
    };
    const translator = { translate: jest.fn().mockRejectedValue(original) };
    const provider = createOrderProvider(source as any, translator as any) as SyncableChannelOrderProvider;

    const error = await provider.fetchOrderForSync('A').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(OrderProcessingStageError);
    expect(error).toMatchObject({ stage: 'translate', original, input: { id: 'A' }, message: 'translator broke' });
  });
});

describe('acknowledgeCollected 위임 (#1245)', () => {
  const translator = { translate: jest.fn() };

  it('source 가 구현하면 provider 가 그대로 위임한다', async () => {
    const acknowledgeCollected = jest.fn().mockResolvedValue(undefined);
    const source = { channel: 'coupang', fetchOrders: jest.fn(), acknowledgeCollected };
    const provider = createOrderProvider(source as any, translator as any);

    expect(isAcknowledgingProvider(provider)).toBe(true);
    await provider.acknowledgeCollected?.(['1', '2']);

    expect(acknowledgeCollected).toHaveBeenCalledWith(['1', '2']);
  });

  it('replay 가능한 source 에서도 위임한다', async () => {
    const acknowledgeCollected = jest.fn().mockResolvedValue(undefined);
    const source = { channel: 'coupang', fetchOrders: jest.fn(), fetchOrder: jest.fn(), acknowledgeCollected };
    const provider = createOrderProvider(source as any, translator as any);

    await provider.acknowledgeCollected?.(['1']);

    expect(acknowledgeCollected).toHaveBeenCalledWith(['1']);
  });

  it('source 가 구현하지 않으면 provider 에도 메서드가 없다', () => {
    const plain = createOrderProvider({ channel: 'medusa', fetchOrders: jest.fn() } as any, translator as any);
    const replayable = createOrderProvider(
      { channel: 'naver', fetchOrders: jest.fn(), fetchOrder: jest.fn() } as any,
      translator as any,
    );

    expect(plain.acknowledgeCollected).toBeUndefined();
    expect(replayable.acknowledgeCollected).toBeUndefined();
  });
});

describe('내용을 받지 못한 취소 주문 (#2081)', () => {
  it('번역할 스냅샷이 없어도 취소 관측은 나간다', async () => {
    const source = {
      channel: 'coupang',
      fetchOrders: jest.fn(),
      fetchOrdersInWindow: jest.fn().mockResolvedValue({
        snapshots: [],
        fetchFailures: [],
        completedWindowEnd: null,
        caughtUp: true,
        cancelledOrders: [
          {
            externalOrderId: 'gone',
            sourceUpdatedAt: '2026-12-31T01:00:00.000Z',
            lines: [],
            lifecycle: [
              {
                eventType: 'OrderCancelled',
                eventKey: 'cancelled',
                payload: { reason: 'CUSTOMER_REQUEST' },
                rawEvent: {},
              },
            ],
          },
        ],
      }),
    };
    const translator = { translate: jest.fn() };

    const { orders, lifecycleEvents } = await createOrderProvider(source as any, translator as any).fetchOrders(null);

    expect(orders).toEqual([]);
    expect(lifecycleEvents).toEqual([
      {
        externalOrderId: 'gone',
        sourceUpdatedAt: '2026-12-31T01:00:00.000Z',
        eventType: 'OrderCancelled',
        eventKey: 'cancelled',
        payload: { reason: 'CUSTOMER_REQUEST' },
        rawEvent: {},
      },
    ]);
  });
});

describe('readMarketOrder (#1246)', () => {
  const translator = { translate: jest.fn() };

  it('쿠팡 source 만 `readMarketOrder` 가 있다', () => {
    // 선언만 본다 — source 의 클라이언트는 부르지 않는다.
    const providerOf = (source: unknown) => createOrderProvider(source as any, translator as any);
    const none = {} as any;

    expect(providerOf(new CoupangOrderSource(none, none, none)).readMarketOrder).toBeDefined();
    expect(providerOf(new MedusaOrderSource(none)).readMarketOrder).toBeUndefined();
    expect(providerOf(new NaverOrderSource(none)).readMarketOrder).toBeUndefined();
  });

  it('번역하지 않고 스냅샷의 마켓 줄을 돌려주고, 채널이 빈 응답을 주면 줄이 없다', async () => {
    const lines = [{ channelItemId: 'a', unsettledQuantity: 1 }];
    const source = {
      channel: 'coupang',
      rescansOpenOrders: true,
      fetchOrders: jest.fn(),
      fetchOrder: jest.fn().mockResolvedValueOnce({ externalOrderId: 'A', marketStock: lines }).mockResolvedValue(null),
    };
    const provider = createOrderProvider(source as any, translator as any);

    await expect(provider.readMarketOrder?.('A')).resolves.toEqual({ externalOrderId: 'A', lines });
    await expect(provider.readMarketOrder?.('B')).resolves.toEqual({ externalOrderId: 'B', lines: [] });
    expect(translator.translate).not.toHaveBeenCalled();
  });
});

describe('readMarketOrder — 줄을 지우는 근거 (#1246)', () => {
  it('취소된 쿠팡 주문의 줄은 `settleVanished` 로 지워진다', async () => {
    const cancelled = Object.assign(new Error('쿠팡 400: 해당 주문이 취소 또는 반품 되었습니다.'), { status: 400 });
    const source = new CoupangOrderSource(
      { getSingleOrderSheetByOrderId: jest.fn().mockRejectedValue(cancelled) } as any,
      {} as any,
      {} as any,
    );
    const provider = createOrderProvider(source, { translate: jest.fn() } as any);
    const store = new InMemoryMarketStock();
    store.lines.set('o1', [{ channelItemId: 'a', quantity: 2 }]);
    const tracker = new MarketOrderTracker(
      store as any,
      {} as any,
      {
        computeHash: () => 'h',
        getStoredHash: async () => null,
        upsert: async () => undefined,
      } as any,
    );

    const result = await tracker.settleVanished('coupang', new Set(), provider.readMarketOrder!);

    expect(result).toEqual({ released: ['o1'], failed: [] });
    expect(store.lines.size).toBe(0);
  });

  it('스냅샷은 있는데 마켓 줄이 없으면 던진다 — 팔리는 주문의 줄을 조용히 지우지 않는다', async () => {
    const source = {
      channel: 'coupang',
      rescansOpenOrders: true,
      fetchOrders: jest.fn(),
      fetchOrder: jest.fn().mockResolvedValue({ externalOrderId: 'A' }),
    };
    const provider = createOrderProvider(source as any, { translate: jest.fn() } as any);

    await expect(provider.readMarketOrder?.('A')).rejects.toThrow('마켓 줄이 없다');
  });
});
