import { Injectable } from '@nestjs/common';
import { MarketQuantityReader, type MarketQuantityRow, type PendingMarketItem } from './market-quantity.reader';

@Injectable()
export class MarketQuantityService {
  constructor(private readonly reader: MarketQuantityReader) {}

  read(channelCode: string, pendingItems: readonly PendingMarketItem[]): Promise<MarketQuantityRow[]> {
    return this.reader.read(channelCode, pendingItems);
  }
}
