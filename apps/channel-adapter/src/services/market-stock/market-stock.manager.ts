import { Injectable, Logger } from '@nestjs/common';
import { MarketQuantityClient, type PendingMarketItem } from '../clients/market-quantity.client';
import { errorMessage } from '../order-collection/order-processing-stage.error';
import { SyncStatusService } from '../sync-status.service';
import { MARKET_CHANNELS, type MarketChannel } from './market-channels';
import { MarketOrderTracker } from './market-order-tracker';
import { planMarketStock, type PlannedSend, type SendCause } from './market-stock.plan';
import { MarketStockRepository } from './market-stock.repository';

/**
 * 따라잡은 시각이 이보다 오래되면 믿지 않는다. 그 시각은 다음 수집이 «시작할 때» 비므로, 채널을 껐다 켜거나 수집이
 * 시작되지 못하면 옛 값이 그대로 남는다. 수집은 5분마다 돈다 — 두 주기까지는 봐준다.
 */
const CAUGHT_UP_VALID_MS = 10 * 60 * 1000;
/** `OrderCreated` 가 core 에 닿는 데 이보다 오래 걸리면 막힌 것이다. */
const UNSETTLED_TOO_LONG_MS = 60 * 60 * 1000;
/** 로그 한 줄에 싣는 주문번호 수. */
const LOGGED_ORDER_IDS = 10;

/**
 * 어느 상품에 몇 개를 보낼지 정해 남긴다 (#1246, 설계 §5). **마켓에는 아무것도 보내지 않는다** — 관찰 전용이다.
 */
@Injectable()
export class MarketStockManager {
  private readonly logger = new Logger(MarketStockManager.name);

  constructor(
    private readonly repository: MarketStockRepository,
    private readonly tracker: MarketOrderTracker,
    private readonly quantities: MarketQuantityClient,
    private readonly syncStatus: SyncStatusService,
  ) {}

  /**
   * `channels` 만 정하지만, 뺄 수량은 모든 마켓의 것을 모은다 — 꺼 둔 마켓에서 팔린 것도 같은 창고 재고다.
   * 한 채널의 실패는 다른 채널을 막지 않는다. 뺄 수량을 모으지 못하면 회차 전체가 실패한다.
   */
  async run(channels: readonly MarketChannel[]): Promise<void> {
    // 뺄 수량을 읽기 **전의** 값. 읽은 뒤에 수집이 돌면 새 주문이 빠진 수량이 된다.
    const caughtUpBefore = new Map<MarketChannel, Date | null>();
    for (const channel of channels) caughtUpBefore.set(channel, await this.caughtUpAt(channel));

    for (const channel of MARKET_CHANNELS) await this.tracker.settleKnown(channel);
    const pendingItems = await this.repository.allUnsettled();

    for (const channel of channels) {
      try {
        await this.planChannel(channel, pendingItems, caughtUpBefore.get(channel) ?? null);
      } catch (error) {
        this.logger.error(
          `[${channel}] 마켓에 보낼 재고를 정하지 못했다 — 다음 회차가 다시 한다: ${errorMessage(error)}`,
        );
      }
    }
  }

  private async planChannel(
    channel: MarketChannel,
    pendingItems: readonly PendingMarketItem[],
    caughtUpBefore: Date | null,
  ): Promise<void> {
    const targets = await this.quantities.fetch(channel, pendingItems);
    const items = await this.repository.items(channel);
    const now = new Date();
    const caughtUp = isCaughtUp(caughtUpBefore, await this.caughtUpAt(channel), now);

    const plan = planMarketStock({ targets, items, caughtUp, now });
    await this.repository.savePlan(channel, plan, now);

    const waiting = caughtUp ? 0 : planMarketStock({ targets, items, caughtUp: true, now }).length - plan.length;
    const unsettledTooLong = await this.repository.unsettledOrderIdsSeenBefore(
      channel,
      new Date(now.getTime() - UNSETTLED_TOO_LONG_MS),
    );
    this.logger.log(
      `[${channel}] 마켓 재고(관찰) — 대상 ${targets.length}, 품절 ${countOf(plan, 'zero')}, 변경 ${countOf(plan, 'changed')}, 다시 ${countOf(plan, 'resend')}, 수집 대기 ${waiting}, 1시간 넘게 core 에 없는 주문 ${sampleOf(unsettledTooLong)}`,
    );
  }

  private async caughtUpAt(channel: MarketChannel): Promise<Date | null> {
    return (await this.syncStatus.getSyncStatus(channel, 'orders'))?.caughtUpAt ?? null;
  }
}

function isCaughtUp(before: Date | null, after: Date | null, now: Date): boolean {
  if (!before || !after || before.getTime() !== after.getTime()) return false;
  return now.getTime() - after.getTime() <= CAUGHT_UP_VALID_MS;
}

function countOf(plan: readonly PlannedSend[], cause: SendCause): number {
  return plan.filter((send) => send.cause === cause).length;
}

function sampleOf(orderIds: readonly string[]): string {
  if (orderIds.length === 0) return '0';
  const rest = orderIds.length > LOGGED_ORDER_IDS ? ', …' : '';
  return `${orderIds.length} (${orderIds.slice(0, LOGGED_ORDER_IDS).join(', ')}${rest})`;
}
