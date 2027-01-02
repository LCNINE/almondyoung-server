import { MarketStockIssueReader } from './market-stock-issue.reader';

const NOW = new Date('2027-01-01T03:00:00.000Z');

function setup(act: string | undefined, observe?: string) {
  const failures: Record<string, { channelItemId: string; error: string }[]> = {
    naver: [
      { channelItemId: 'n1', error: '이 상품에 없는 옵션입니다' },
      { channelItemId: 'n2', error: '네이버 404' },
    ],
    coupang: [{ channelItemId: 'c1', error: '쿠팡 400' }],
  };
  const stuck: Record<string, { channelItemId: string; externalOrderId: string }[]> = {
    naver: [
      { channelItemId: 'n2', externalOrderId: 'o1' },
      { channelItemId: 'n2', externalOrderId: 'o2' },
      { channelItemId: 'n3', externalOrderId: 'o1' },
    ],
    coupang: [],
  };
  const repository = {
    failures: jest.fn(async (channel: string) => failures[channel]),
    collectedButUnknownLines: jest.fn(async (channel: string, _before: Date) => stuck[channel]),
  };
  const env: Record<string, string | undefined> = {
    MARKET_STOCK_ACT_CHANNELS: act,
    MARKET_STOCK_OBSERVE_CHANNELS: observe,
  };
  const reader = new MarketStockIssueReader(repository as any, { get: (key: string) => env[key] } as any);
  return { reader, repository };
}

describe('MarketStockIssueReader', () => {
  it('상품마다 전송 실패와 core 에 안 들어간 주문을 한 줄로 합친다', async () => {
    const { reader } = setup('naver');

    expect(await reader.list(NOW)).toEqual([
      { channel: 'naver', channelItemId: 'n1', sendError: '이 상품에 없는 옵션입니다', stuckOrderIds: [] },
      { channel: 'naver', channelItemId: 'n2', sendError: '네이버 404', stuckOrderIds: ['o1', 'o2'] },
      { channel: 'naver', channelItemId: 'n3', sendError: null, stuckOrderIds: ['o1'] },
    ]);
  });

  it('보내지 않는 채널의 옛 실패는 보이지 않는다 — 꺼졌거나 관찰만 하면 아무도 다시 보내지 않는다', async () => {
    expect(await setup('').reader.list(NOW)).toEqual([]);
    expect(await setup(undefined, 'naver,coupang').reader.list(NOW)).toEqual([]);
    expect((await setup('coupang', 'naver').reader.list(NOW)).map((issue) => issue.channel)).toEqual(['coupang']);
  });

  it('한 시간을 넘긴 주문만 묻는다', async () => {
    const { reader, repository } = setup('naver');

    await reader.list(NOW);

    expect(repository.collectedButUnknownLines).toHaveBeenCalledWith('naver', new Date('2027-01-01T02:00:00.000Z'));
  });
});
