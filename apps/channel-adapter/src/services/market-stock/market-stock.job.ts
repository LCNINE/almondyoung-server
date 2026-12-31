import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CronOnce } from '@app/cron-once';
import { DbService } from '@app/db';
import { channelAdapterSchema } from '../../schema';
import { SalesChannelClient } from '../clients/sales-channel.client';
import { MARKET_STOCK_LOCK, startWithCycleLock } from '../cycle-lock';
import { errorMessage } from '../order-collection/order-processing-stage.error';
import { type MarketChannel, type MarketStockMode, marketStockModes } from './market-channels';
import { MarketStockManager } from './market-stock.manager';

/**
 * 마켓에 보낼 재고를 매분 정하고, `MARKET_STOCK_ACT_CHANNELS` 의 채널에는 보낸다 (#1246).
 * `MARKET_STOCK_OBSERVE_CHANNELS` 의 채널은 정해서 남기기만 한다. 둘 다 비면 아무 일도 하지 않는다.
 */
@Injectable()
export class MarketStockJob {
  private readonly logger = new Logger(MarketStockJob.name);
  private readonly channels: { channel: MarketChannel; mode: MarketStockMode }[];

  constructor(
    private readonly manager: MarketStockManager,
    private readonly salesChannels: SalesChannelClient,
    private readonly dbService: DbService<typeof channelAdapterSchema>,
    configService: ConfigService,
  ) {
    const modes = marketStockModes(
      configService.get<string>('MARKET_STOCK_OBSERVE_CHANNELS'),
      configService.get<string>('MARKET_STOCK_ACT_CHANNELS'),
    );
    this.channels = [...modes].map(([channel, mode]) => ({ channel, mode }));
  }

  @CronOnce('* * * * *', { name: 'market-stock' })
  async run(): Promise<void> {
    if (this.channels.length === 0) return;
    try {
      const cycle = await startWithCycleLock(this.dbService, MARKET_STOCK_LOCK, () => this.runActive());
      if (!cycle) {
        this.logger.warn('앞 회차가 아직 돈다 — 이번 회차를 건너뛴다.');
        return;
      }
      await cycle.finished;
    } catch (error) {
      this.logger.error(`마켓 재고 회차 실패 — 다음 회차가 다시 한다: ${errorMessage(error)}`);
    }
  }

  private async runActive(): Promise<void> {
    const activeSites = await this.salesChannels.getActiveSites();
    const channels = this.channels.filter(({ channel }) => activeSites.includes(channel));
    if (channels.length > 0) await this.manager.run(channels);
  }
}
