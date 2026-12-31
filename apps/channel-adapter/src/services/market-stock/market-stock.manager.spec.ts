import { Logger } from '@nestjs/common';
import { MarketStockManager } from './market-stock.manager';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000);

/** `caughtUpAt` 은 조회할 때마다 차례로 돌려준다 — 마지막 값은 계속 쓴다. */
function setup(options: { caughtUpAt?: (Date | null)[]; quantities?: jest.Mock; settleKnown?: jest.Mock } = {}) {
  const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  const calls: string[] = [];
  const unsettled = [
    { channelCode: 'coupang', channelItemId: 'c1', quantity: 2 },
    { channelCode: 'naver', channelItemId: 'n1', quantity: 1 },
  ];
  const repository = {
    allUnsettled: jest.fn(async () => {
      calls.push('allUnsettled');
      return unsettled;
    }),
    items: jest.fn().mockResolvedValue(new Map()),
    savePlan: jest.fn().mockResolvedValue(undefined),
    unsettledOrderIdsSeenBefore: jest.fn().mockResolvedValue([]),
  };
  const settleKnown =
    options.settleKnown ??
    jest.fn(async (channel: string) => {
      calls.push(`settle:${channel}`);
    });
  const fetch =
    options.quantities ??
    jest.fn().mockResolvedValue([
      { channelItemId: 'n1', variantId: 'v1', quantity: 5, reason: 'SELLABLE' },
      { channelItemId: 'n2', variantId: 'v2', quantity: 0, reason: 'INSUFFICIENT_COMPONENT_STOCK' },
    ]);
  const answers = [...(options.caughtUpAt ?? [minutesAgo(1)])];
  const syncStatus = {
    getSyncStatus: jest.fn(async () => ({ caughtUpAt: answers.length > 1 ? answers.shift() : answers[0] })),
  };
  const manager = new MarketStockManager(
    repository as any,
    { settleKnown } as any,
    { fetch } as any,
    syncStatus as any,
  );
  const saved = () => repository.savePlan.mock.calls.map(([channel, plan]) => [channel, plan]);
  return { manager, repository, fetch, settleKnown, saved, calls, unsettled, error, log };
}

const ZERO = { channelItemId: 'n2', quantity: 0, cause: 'zero' };
const CHANGED = { channelItemId: 'n1', quantity: 5, cause: 'changed' };

describe('MarketStockManager', () => {
  afterEach(() => jest.restoreAllMocks());

  it('꺼 둔 마켓이 판 수량도 실어 core 에 묻고 보낼 것을 남긴다', async () => {
    const { manager, fetch, saved, calls, unsettled } = setup();

    await manager.run(['naver']);

    expect(calls).toEqual(['settle:naver', 'settle:coupang', 'allUnsettled']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('naver', unsettled);
    expect(saved()).toEqual([['naver', [ZERO, CHANGED]]]);
  });

  it('수집이 도는 중이거나 덜 읽었으면 0 만 남긴다', async () => {
    const { manager, saved } = setup({ caughtUpAt: [null] });

    await manager.run(['naver']);

    expect(saved()).toEqual([['naver', [ZERO]]]);
  });

  it('회차 도중에 수집이 돌았으면 0 만 남긴다 — 새 주문을 빼지 않은 수량이다', async () => {
    const { manager, saved } = setup({ caughtUpAt: [minutesAgo(5), minutesAgo(0)] });

    await manager.run(['naver']);

    expect(saved()).toEqual([['naver', [ZERO]]]);
  });

  it('따라잡은 지 오래됐으면 0 만 남긴다 — 채널을 껐다 켜면 그사이 주문을 아직 안 읽었다', async () => {
    const { manager, saved } = setup({ caughtUpAt: [minutesAgo(60)] });

    await manager.run(['naver']);

    expect(saved()).toEqual([['naver', [ZERO]]]);
  });

  it('수량을 못 읽은 채널은 아무것도 남기지 않고, 다른 채널은 계속한다', async () => {
    const quantities = jest.fn(async (channel: string) => {
      if (channel === 'naver') throw new Error('core 502');
      return [{ channelItemId: 'c1', variantId: 'v1', quantity: 0, reason: 'MANUAL_OUT_OF_STOCK' }];
    });
    const { manager, saved, error } = setup({ quantities });

    await manager.run(['naver', 'coupang']);

    expect(saved()).toEqual([['coupang', [{ channelItemId: 'c1', quantity: 0, cause: 'zero' }]]]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('core 502'));
  });

  it('오래 core 에 없는 주문은 번호까지 남긴다 — 저절로 풀리지 않는 주문을 사람이 찾아야 한다', async () => {
    const { manager, repository, log } = setup();
    repository.unsettledOrderIdsSeenBefore.mockResolvedValue(['o-77', 'o-78']);

    await manager.run(['naver']);

    expect(log).toHaveBeenCalledWith(expect.stringContaining('core 에 없는 주문 2 (o-77, o-78)'));
  });

  it('core 가 아는 주문을 확인하지 못하면 회차를 건너뛴다', async () => {
    const { manager, fetch, saved } = setup({ settleKnown: jest.fn().mockRejectedValue(new Error('core down')) });

    await expect(manager.run(['naver'])).rejects.toThrow('core down');

    expect(fetch).not.toHaveBeenCalled();
    expect(saved()).toEqual([]);
  });
});
