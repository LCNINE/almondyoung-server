import { Injectable, Logger } from '@nestjs/common';
import { MarketQuantityClient, type PendingMarketItem } from '../clients/market-quantity.client';
import { errorMessage } from '../order-collection/order-processing-stage.error';
import { SyncStatusService } from '../sync-status.service';
import { CoupangStockWriter } from './coupang-stock.writer';
import { sampleOf } from './log-sample';
import { MARKET_CHANNELS, type MarketChannel, type MarketStockMode } from './market-channels';
import { MarketOrderTracker } from './market-order-tracker';
import { planMarketStock, settledFailures, type PlannedSend, type SendCause } from './market-stock.plan';
import { MarketStockRepository } from './market-stock.repository';
import { MarketStockSender } from './market-stock.sender';
import type { MarketStockWriter } from './market-stock.writer';
import { NaverStockWriter } from './naver-stock.writer';

/**
 * 따라잡은 시각이 이보다 오래되면 믿지 않는다. 그 시각은 다음 수집이 «시작할 때» 비므로, 채널을 껐다 켜거나 수집이
 * 시작되지 못하면 옛 값이 그대로 남는다. 수집은 5분마다 돈다 — 두 주기까지는 봐준다.
 */
const CAUGHT_UP_VALID_MS = 10 * 60 * 1000;
/** `OrderCreated` 가 core 에 닿는 데 이보다 오래 걸리면 막힌 것이다. */
const UNSETTLED_TOO_LONG_MS = 60 * 60 * 1000;
/** 회차가 이만큼 지나면 새 상품을 보내기 시작하지 않는다. 다음 회차가 1분 뒤에 이어서 보낸다. */
const SEND_WINDOW_MS = 45 * 1000;

/** 어느 상품에 몇 개를 보낼지 정해 남기고 (#1246, 설계 §5), `act` 인 채널에만 보낸다. `observe` 는 마켓을 부르지 않는다. */
@Injectable()
export class MarketStockManager {
  private readonly logger = new Logger(MarketStockManager.name);

  private readonly writers: Record<MarketChannel, MarketStockWriter>;

  constructor(
    private readonly repository: MarketStockRepository,
    private readonly tracker: MarketOrderTracker,
    private readonly quantities: MarketQuantityClient,
    private readonly syncStatus: SyncStatusService,
    private readonly sender: MarketStockSender,
    naverWriter: NaverStockWriter,
    coupangWriter: CoupangStockWriter,
  ) {
    this.writers = { naver: naverWriter, coupang: coupangWriter };
  }

  /**
   * `channels` 만 정하지만, 뺄 수량은 모든 마켓의 것을 모은다 — 꺼 둔 마켓에서 팔린 것도 같은 창고 재고다.
   * 한 채널의 실패는 다른 채널을 막지 않는다. 뺄 수량을 모으지 못하면 회차 전체가 실패한다.
   */
  async run(channels: readonly { channel: MarketChannel; mode: MarketStockMode }[]): Promise<void> {
    const startedAt = new Date();
    // 뺄 수량을 읽기 **전의** 값. 읽은 뒤에 수집이 돌면 새 주문이 빠진 수량이 된다.
    const caughtUpBefore = new Map<MarketChannel, Date | null>();
    for (const { channel } of channels) caughtUpBefore.set(channel, await this.caughtUpAt(channel));

    for (const channel of MARKET_CHANNELS) await this.tracker.settleKnown(channel);
    const pendingItems = await this.repository.allUnsettled();

    // 나란히 돈다 — 한 채널이 느리거나 거절 뒤 쉬는 동안 다른 채널의 보낼 시간이 줄지 않는다.
    await Promise.all(
      channels.map(async ({ channel, mode }) => {
        try {
          await this.runChannel(channel, mode, {
            startedAt,
            pendingItems,
            caughtUpBefore: caughtUpBefore.get(channel) ?? null,
          });
        } catch (error) {
          this.logger.error(
            `[${channel}] 마켓 재고를 정하거나 보내다 실패했다 — 다음 회차가 다시 한다: ${errorMessage(error)}`,
          );
        }
      }),
    );
  }

  private async runChannel(
    channel: MarketChannel,
    mode: MarketStockMode,
    round: { startedAt: Date; pendingItems: readonly PendingMarketItem[]; caughtUpBefore: Date | null },
  ): Promise<void> {
    const { startedAt, pendingItems, caughtUpBefore } = round;
    const targets = await this.quantities.fetch(channel, pendingItems);
    const items = await this.repository.items(channel);
    const now = new Date();
    const caughtUp = isCaughtUp(caughtUpBefore, await this.caughtUpAt(channel), now);

    const plan = planMarketStock({ targets, items, caughtUp, now });
    await this.repository.savePlan(channel, plan, now);
    await this.repository.clearFailures(channel, settledFailures({ targets, items, now }));

    const result =
      mode === 'act'
        ? await this.sender.send({
            writer: this.writers[channel],
            plan,
            // `savePlan` 이 값이 바뀐 상품의 실패 횟수를 비웠다 — 옛 횟수로 다음 시도를 늦추지 않게 다시 읽는다.
            items: await this.repository.items(channel),
            readAt: startedAt,
            deadline: new Date(startedAt.getTime() + SEND_WINDOW_MS),
            canRaise: async () => isCaughtUp(caughtUpBefore, await this.caughtUpAt(channel), new Date()),
          })
        : null;

    const waiting = caughtUp ? 0 : planMarketStock({ targets, items, caughtUp: true, now }).length - plan.length;
    const unsettledTooLong = await this.repository.unsettledOrderIdsSeenBefore(
      channel,
      new Date(now.getTime() - UNSETTLED_TOO_LONG_MS),
    );
    this.logger.log(
      `[${channel}] 마켓 재고(${result ? '전송' : '관찰'}) — 대상 ${targets.length}, 품절 ${countOf(plan, 'zero')}, 변경 ${countOf(plan, 'changed')}, 다시 ${countOf(plan, 'resend')}, 수집 대기 ${waiting}, 1시간 넘게 core 에 없는 주문 ${sampleOf(unsettledTooLong)}${result ? `, 보냄 ${result.sent}, 실패 ${result.failed}, 미룸 ${result.deferred}` : ''}`,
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
