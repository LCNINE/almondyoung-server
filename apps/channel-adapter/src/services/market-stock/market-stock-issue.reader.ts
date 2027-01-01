import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type MarketChannel, marketStockModes } from './market-channels';
import { MarketStockRepository } from './market-stock.repository';

/** 수집한 주문이 core 에 닿는 데 이보다 오래 걸리면 막힌 것이다. 그동안 그 수량만큼 마켓 재고가 적게 나간다. */
const STUCK_ORDER_MS = 60 * 60 * 1000;

export type MarketStockIssue = {
  channel: MarketChannel;
  channelItemId: string;
  sendError: string | null;
  stuckOrderIds: string[];
};

/** 마켓 재고가 어긋나 있을 수 있는 상품과 이유 (#1246, 설계 §5.5). 마켓에 보내는(`act`) 채널만 본다. */
@Injectable()
export class MarketStockIssueReader {
  private readonly channels: MarketChannel[];

  constructor(
    private readonly repository: MarketStockRepository,
    configService: ConfigService,
  ) {
    const modes = marketStockModes(undefined, configService.get<string>('MARKET_STOCK_ACT_CHANNELS'));
    this.channels = [...modes.keys()];
  }

  async list(now = new Date()): Promise<MarketStockIssue[]> {
    const perChannel = await Promise.all(this.channels.map((channel) => this.issuesOf(channel, now)));
    return perChannel.flat();
  }

  private async issuesOf(channel: MarketChannel, now: Date): Promise<MarketStockIssue[]> {
    const [failures, stuckLines] = await Promise.all([
      this.repository.failures(channel),
      this.repository.collectedButUnknownLines(channel, new Date(now.getTime() - STUCK_ORDER_MS)),
    ]);
    const issues = new Map<string, MarketStockIssue>(
      failures.map(({ channelItemId, error }) => [
        channelItemId,
        { channel, channelItemId, sendError: error, stuckOrderIds: [] },
      ]),
    );
    for (const { channelItemId, externalOrderId } of stuckLines) {
      const issue = issues.get(channelItemId) ?? { channel, channelItemId, sendError: null, stuckOrderIds: [] };
      issue.stuckOrderIds.push(externalOrderId);
      issues.set(channelItemId, issue);
    }
    return [...issues.values()];
  }
}
