'use client';

// src/lib/api/domains/channel/market-stock-issues.client.ts

import { CHANNEL_ADAPTER_SERVICE_BASE_URL } from '@/const';
import { client } from '../../client';
import {
  toMarketStockIssues,
  type MarketStockIssue,
} from './market-stock-issues.shape';

export const marketStockIssuesClient = {
  /** 마켓에 재고를 보내는 채널 전부의 문제. 모양이 다르면 던진다. */
  list: async (): Promise<MarketStockIssue[]> => {
    const response = await client.get(
      `${CHANNEL_ADAPTER_SERVICE_BASE_URL}/adapter/market-stock-issues`
    );
    const issues = toMarketStockIssues(response.data);
    if (issues === null)
      throw new Error('재고 전송 문제 응답 모양이 예상과 다릅니다');

    return issues;
  },
};
