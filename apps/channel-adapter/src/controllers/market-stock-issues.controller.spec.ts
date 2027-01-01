import { Test } from '@nestjs/testing';
import { MarketStockIssueReader } from '../services/market-stock/market-stock-issue.reader';
import { MarketStockIssuesController } from './market-stock-issues.controller';

describe('MarketStockIssuesController', () => {
  it('문제 목록을 data 로 싸서 돌려준다', async () => {
    const issues = [{ channel: 'naver', channelItemId: 'n1', sendError: '네이버 404', stuckOrderIds: [] }];
    const module = await Test.createTestingModule({
      controllers: [MarketStockIssuesController],
      providers: [{ provide: MarketStockIssueReader, useValue: { list: async () => issues } }],
    }).compile();

    expect(await module.get(MarketStockIssuesController).list()).toEqual({ data: issues });
  });
});
