import { Logger } from '@nestjs/common';
import { MarketStockJob } from './market-stock.job';

/** 잠금을 하나만 내주는 가짜 DB */
function fakeLockDb() {
  const lock = { held: false };
  const transaction = async (work: (tx: unknown) => Promise<unknown>) => {
    const locked = !lock.held;
    lock.held = true;
    try {
      return await work({ execute: async () => [{ locked }] });
    } finally {
      if (locked) lock.held = false;
    }
  };
  return { lock, db: { transaction } };
}

function setup(switches: { observe?: string; act?: string }, sites: string[] | Error = ['naver', 'coupang', 'medusa']) {
  for (const level of ['log', 'error'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const manager = { run: jest.fn().mockResolvedValue(undefined) };
  const getActiveSites = jest.fn(async () => {
    if (sites instanceof Error) throw sites;
    return sites;
  });
  const env: Record<string, string | undefined> = {
    MARKET_STOCK_OBSERVE_CHANNELS: switches.observe,
    MARKET_STOCK_ACT_CHANNELS: switches.act,
  };
  const { lock, db } = fakeLockDb();
  const job = new MarketStockJob(
    manager as any,
    { getActiveSites } as any,
    { db } as any,
    { get: (key: string) => env[key] } as any,
  );
  return { job, manager, getActiveSites, lock, warn };
}

describe('MarketStockJob', () => {
  afterEach(() => jest.restoreAllMocks());

  it('스위치가 비면 core 를 부르지 않는다', async () => {
    for (const value of [undefined, '']) {
      const { job, manager, getActiveSites } = setup({ observe: value, act: value });

      await job.run();

      expect(getActiveSites).not.toHaveBeenCalled();
      expect(manager.run).not.toHaveBeenCalled();
    }
  });

  it('스위치를 켰어도 꺼진 판매채널은 건너뛴다', async () => {
    const { job, manager } = setup({ observe: 'naver,coupang' }, ['coupang', 'medusa']);

    await job.run();

    expect(manager.run).toHaveBeenCalledWith([{ channel: 'coupang', mode: 'observe' }]);
  });

  it('채널마다 제 모드로 돈다', async () => {
    const { job, manager } = setup({ observe: 'naver,coupang', act: 'naver' });

    await job.run();

    expect(manager.run).toHaveBeenCalledWith([
      { channel: 'naver', mode: 'act' },
      { channel: 'coupang', mode: 'observe' },
    ]);
  });

  it('판매채널이 꺼져 있으면 act 여도 아무 일도 하지 않는다', async () => {
    const { job, manager } = setup({ act: 'naver' }, ['medusa']);

    await job.run();

    expect(manager.run).not.toHaveBeenCalled();
  });

  it('판매채널이 켜졌는지 모르거나 회차가 실패해도 던지지 않고 다음 회차가 돈다', async () => {
    const unknown = setup({ observe: 'naver' }, new Error('core down'));
    await unknown.job.run();
    expect(unknown.manager.run).not.toHaveBeenCalled();

    const failing = setup({ observe: 'naver' });
    failing.manager.run.mockRejectedValueOnce(new Error('db down'));
    await failing.job.run();
    await failing.job.run();
    expect(failing.manager.run).toHaveBeenCalledTimes(2);
  });

  it('다른 태스크가 잠금을 쥐고 있으면 알리고 건너뛴다', async () => {
    const { job, manager, getActiveSites, lock, warn } = setup({ act: 'naver' });
    lock.held = true;

    await job.run();

    expect(getActiveSites).not.toHaveBeenCalled();
    expect(manager.run).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('앞 회차가 돌고 있으면 건너뛴다', async () => {
    const { job, manager } = setup({ observe: 'naver' });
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
