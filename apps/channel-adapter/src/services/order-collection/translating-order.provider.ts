import type { SalesChannel } from '@packages/event-contracts/streams';
import { ChannelOrderTranslator, lifecycleItemsOf } from './channel-order.translator';
import {
  ChannelOrderFetchFailure,
  ChannelOrderSource,
  ChannelOrderSnapshot,
  MarketOrder,
  ReplayableChannelOrderSource,
  WindowedFetchResult,
  isAcknowledgingSource,
  isReplayableSource,
  isRescanningSource,
  isWindowedSource,
} from './channel-order-source.interface';
import {
  ChannelOrderProvider,
  FetchOrdersResult,
  OrderCollectionFailureItem,
  OrderFetchItem,
  OrderFetchOutcome,
  OrderLifecycleEventItem,
  OrderProcessingFailureItem,
  OrderSyncFetch,
  ReplayableChannelOrderProvider,
  SyncableChannelOrderProvider,
} from './channel-order-provider.interface';
import { OrderProcessingStageError, errorMessage } from './order-processing-stage.error';

/**
 * source(채널 원어) + translator(Core 계약)를 한 채널분으로 묶는다.
 *
 * `ChannelOrderProvider` 는 이제 **구현이 하나뿐인** 계약이다 — orchestrator 가 보는 표면을
 * 그대로 두어, 워터마크·격리·멱등·outbox 를 검증하는 기존 스펙이 이 리팩터를 통과해 살아남는다.
 * 채널별로 달라지는 것은 source 뿐이다.
 */
export class TranslatingOrderProvider implements ChannelOrderProvider {
  readonly channel: SalesChannel;
  /** source 가 구현할 때만 생긴다 — 없는 채널(Medusa)에서는 `undefined` 라 오케스트레이터가 부르지 않는다. */
  readonly acknowledgeCollected?: (externalOrderIds: string[]) => Promise<void>;
  readonly listUnacknowledged?: () => Promise<string[]>;
  readonly readMarketOrder?: (externalOrderId: string) => Promise<MarketOrder>;

  constructor(
    protected readonly source: ChannelOrderSource,
    protected readonly translator: ChannelOrderTranslator,
  ) {
    this.channel = source.channel;
    if (isAcknowledgingSource(source)) {
      this.acknowledgeCollected = (externalOrderIds) => source.acknowledgeCollected(externalOrderIds);
      this.listUnacknowledged = source.listUnacknowledged?.bind(source);
    }
    if (isRescanningSource(source)) {
      this.readMarketOrder = async (externalOrderId) => {
        const snapshot = await source.fetchOrder(externalOrderId);
        if (!snapshot) return { externalOrderId, lines: [] };
        const order = marketOrderOf(snapshot);
        // 빈 줄로 읽으면 팔리는 주문의 수량이 조용히 지워진다.
        if (!order) throw new Error(`스냅샷에 마켓 줄이 없다: ${externalOrderId}`);
        return order;
      };
    }
  }

  async fetchOrders(since: Date | null): Promise<FetchOrdersResult> {
    // 닫힌 창을 쓰는 source 만 창의 끝을 보고한다. 열린 질의(Medusa)는 이 갈래를 타지 않으므로
    // `completedWindowEnd` 가 `undefined` 로 남고, 오케스트레이터의 워터마크 계산이 전과 같다.
    // 열린 질의 갈래의 빈 배열에 타입을 준다 — 맨 `[]` 이면 삼항의 결과가 `never[]` 와 합쳐져
    // 아래 `map` 콜백 인자가 암묵적 `any` 가 된다.
    const noFetchFailures: ChannelOrderFetchFailure[] = [];
    const windowed = isWindowedSource(this.source) ? await this.source.fetchOrdersInWindow(since) : undefined;
    const { snapshots, completedWindowEnd, fetchFailures } = windowed ?? {
      snapshots: await this.source.fetchOrders(since),
      completedWindowEnd: undefined,
      fetchFailures: noFetchFailures,
    };

    const orders: OrderFetchItem[] = [];
    const failures: OrderCollectionFailureItem[] = [];
    const lifecycleEvents: OrderLifecycleEventItem[] = [];
    const processingFailures: OrderProcessingFailureItem[] = fetchFailures.map(
      (failure): OrderProcessingFailureItem => ({
        externalOrderId: failure.externalOrderId,
        sourceUpdatedAt: failure.changedAt,
        stage: 'fetch',
        error: failure.error,
        input: {},
      }),
    );

    for (const snapshot of snapshots) {
      let translated: Awaited<ReturnType<ChannelOrderTranslator['translate']>>;
      try {
        translated = await this.translator.translate(this.channel, snapshot);
      } catch (error) {
        // 스냅샷 하나의 번역이 `fetchOrders` 전체를 죽이면 그 채널 수집이 멈춘다 (#1016 1번 행).
        processingFailures.push({
          externalOrderId: snapshot.externalOrderId,
          sourceUpdatedAt: snapshot.sourceUpdatedAt,
          stage: 'translate',
          error: errorMessage(error),
          input: snapshot.raw,
        });
        continue;
      }
      const { outcome, lifecycle } = translated;
      lifecycleEvents.push(...lifecycle);
      if (outcome.kind === 'failure') {
        failures.push(outcome.failure);
      } else {
        orders.push(outcome.order);
      }
    }

    lifecycleEvents.push(...(windowed?.cancelledOrders ?? []).flatMap(lifecycleItemsOf));

    return {
      orders,
      failures,
      lifecycleEvents,
      processingFailures,
      ...(completedWindowEnd !== undefined ? { completedWindowEnd } : {}),
      ...(windowed ? { marketOrders: marketOrdersOf(windowed), caughtUp: windowed.caughtUp } : {}),
    };
  }

  protected async translateOne(snapshot: ChannelOrderSnapshot): Promise<OrderFetchOutcome> {
    const { outcome } = await this.translator.translate(this.channel, snapshot);
    return outcome;
  }
}

function marketOrderOf({ externalOrderId, marketStock }: ChannelOrderSnapshot): MarketOrder | undefined {
  return marketStock && { externalOrderId, lines: marketStock };
}

/** 번역 결과와 상관없이 본 주문 전부. */
function marketOrdersOf({ snapshots, cancelledOrders = [] }: WindowedFetchResult): MarketOrder[] {
  return [
    ...snapshots.flatMap((snapshot) => marketOrderOf(snapshot) ?? []),
    ...cancelledOrders.map(({ externalOrderId, lines }) => ({ externalOrderId, lines })),
  ];
}

/** 격리 재처리를 지원하는 source 를 감싼 판본. */
export class ReplayableTranslatingOrderProvider
  extends TranslatingOrderProvider
  implements ReplayableChannelOrderProvider, SyncableChannelOrderProvider
{
  constructor(
    private readonly replayableSource: ReplayableChannelOrderSource,
    translator: ChannelOrderTranslator,
  ) {
    super(replayableSource, translator);
  }

  async fetchOrder(externalOrderId: string): Promise<OrderFetchOutcome | null> {
    const snapshot = await this.replayableSource.fetchOrder(externalOrderId);
    if (!snapshot) {
      return null;
    }
    return this.translateOne(snapshot);
  }

  async fetchOrderForSync(externalOrderId: string): Promise<OrderSyncFetch | null> {
    const snapshot = await this.replayableSource.fetchOrder(externalOrderId);
    if (!snapshot) {
      return null;
    }
    try {
      const translated = await this.translator.translate(this.channel, snapshot);
      const marketOrder = marketOrderOf(snapshot);
      return marketOrder ? { ...translated, marketOrder } : translated;
    } catch (error) {
      // 재시도가 실패 단계를 «조회»와 «번역»으로 가르려면 여기서 태그해야 한다 (스펙 §6.3).
      throw new OrderProcessingStageError('translate', error, snapshot.raw);
    }
  }
}

export function createOrderProvider(
  source: ChannelOrderSource,
  translator: ChannelOrderTranslator,
): ChannelOrderProvider {
  return isReplayableSource(source)
    ? new ReplayableTranslatingOrderProvider(source, translator)
    : new TranslatingOrderProvider(source, translator);
}
