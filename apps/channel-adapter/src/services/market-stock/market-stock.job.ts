import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CronOnce } from '@app/cron-once';
import { SalesChannelClient } from '../clients/sales-channel.client';
import { errorMessage } from '../order-collection/order-processing-stage.error';
import { type MarketChannel, parseMarketChannels } from './market-channels';
import { MarketStockManager } from './market-stock.manager';

/** 마켓에 보낼 재고를 매분 정한다 (#1246). `MARKET_STOCK_OBSERVE_CHANNELS` 가 비면 아무 일도 하지 않는다. */
@Injectable()
export class MarketStockJob {
  private readonly logger = new Logger(MarketStockJob.name);
  private readonly channels: MarketChannel[];
  private running = false;

  constructor(
    private readonly manager: MarketStockManager,
    private readonly salesChannels: SalesChannelClient,
    configService: ConfigService,
  ) {
    this.channels = parseMarketChannels(configService.get<string>('MARKET_STOCK_OBSERVE_CHANNELS'));
  }

  @CronOnce('* * * * *', { name: 'market-stock' })
  async run(): Promise<void> {
    if (this.channels.length === 0) return;
    if (this.running) {
      this.logger.warn('앞 회차가 아직 돈다 — 이번 회차를 건너뛴다.');
      return;
    }
    this.running = true;
    try {
      const activeSites = await this.salesChannels.getActiveSites();
      const channels = this.channels.filter((channel) => activeSites.includes(channel));
      if (channels.length > 0) await this.manager.run(channels);
    } catch (error) {
      this.logger.error(`마켓 재고 회차 실패 — 다음 회차가 다시 한다: ${errorMessage(error)}`);
    } finally {
      this.running = false;
    }
  }
}
