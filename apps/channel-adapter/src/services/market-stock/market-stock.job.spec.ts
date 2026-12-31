import { Logger } from '@nestjs/common';
import { MarketStockJob } from './market-stock.job';

function setup(channels: string | undefined, sites: string[] | Error = ['naver', 'coupang', 'medusa']) {
  for (const level of ['log', 'warn', 'error'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
  const manager = { run: jest.fn().mockResolvedValue(undefined) };
  const getActiveSites = jest.fn(async () => {
    if (sites instanceof Error) throw sites;
    return sites;
  });
  const job = new MarketStockJob(manager as any, { getActiveSites } as any, { get: () => channels } as any);
  return { job, manager, getActiveSites };
}

describe('MarketStockJob', () => {
  afterEach(() => jest.restoreAllMocks());

  it('스위치가 비면 core 를 부르지 않는다', async () => {
    for (const channels of [undefined, '']) {
      const { job, manager, getActiveSites } = setup(channels);

      await job.run();

      expect(getActiveSites).not.toHaveBeenCalled();
      expect(manager.run).not.toHaveBeenCalled();
    }
  });

  it('스위치를 켰어도 꺼진 판매채널은 건너뛴다', async () => {
    const { job, manager } = setup('naver,coupang', ['coupang', 'medusa']);

    await job.run();

    expect(manager.run).toHaveBeenCalledWith(['coupang']);
  });

  it('켜진 판매채널이 없으면 아무 일도 하지 않는다', async () => {
    const { job, manager } = setup('naver', ['medusa']);

    await job.run();

    expect(manager.run).not.toHaveBeenCalled();
  });

  it('판매채널이 켜졌는지 모르거나 회차가 실패해도 던지지 않고 다음 회차가 돈다', async () => {
    const unknown = setup('naver', new Error('core down'));
    await unknown.job.run();
    expect(unknown.manager.run).not.toHaveBeenCalled();

    const failing = setup('naver');
    failing.manager.run.mockRejectedValueOnce(new Error('db down'));
    await failing.job.run();
    await failing.job.run();
    expect(failing.manager.run).toHaveBeenCalledTimes(2);
  });

  it('앞 회차가 돌고 있으면 건너뛴다', async () => {
    const { job, manager } = setup('naver');
    let finish: () => void = () => undefined;
    const started = new Promise<void>((resolveStarted) => {
      manager.run.mockImplementationOnce(() => {
        resolveStarted();
        return new Promise<void>((resolve) => (finish = resolve));
      });
    });

    const first = job.run();
    await started;
    await job.run();
    expect(manager.run).toHaveBeenCalledTimes(1);

    finish();
    await first;
    await job.run();
    expect(manager.run).toHaveBeenCalledTimes(2);
  });
});
