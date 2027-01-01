import { Logger } from '@nestjs/common';
import { MarketStockManager } from './market-stock.manager';
import type { PlannedSend } from './market-stock.plan';
import type { CoupangStockWriter } from './coupang-stock.writer';
import type { MarketStockSender, SendResult } from './market-stock.sender';
import type { NaverStockWriter } from './naver-stock.writer';

type SendInput = Parameters<MarketStockSender['send']>[0];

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
    savePlan: jest.fn<Promise<void>, [string, PlannedSend[]]>(async () => {
      calls.push('savePlan');
    }),
    clearFailures: jest.fn().mockResolvedValue(undefined),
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
  const sender = {
    send: jest.fn<Promise<SendResult>, [SendInput]>(async () => {
      calls.push('send');
      return { sent: 0, failed: 0, deferred: 0 };
    }),
  };
  const naverWriter = { channel: 'naver' } as unknown as NaverStockWriter;
  const coupangWriter = { channel: 'coupang' } as unknown as CoupangStockWriter;
  const manager = new MarketStockManager(
    repository as any,
    { settleKnown } as any,
    { fetch } as any,
    syncStatus as any,
    sender as any,
    naverWriter,
    coupangWriter,
  );
  const saved = () => repository.savePlan.mock.calls.map(([channel, plan]) => [channel, plan]);
  return {
    manager,
    repository,
    sender,
    naverWriter,
    coupangWriter,
    syncStatus,
    fetch,
    settleKnown,
    saved,
    calls,
    unsettled,
    error,
    log,
  };
}

const NAVER = { channel: 'naver', mode: 'observe' } as const;
const NAVER_ACT = { channel: 'naver', mode: 'act' } as const;
const COUPANG = { channel: 'coupang', mode: 'observe' } as const;
const COUPANG_ACT = { channel: 'coupang', mode: 'act' } as const;

const ZERO = { channelItemId: 'n2', quantity: 0, cause: 'zero' };
const CHANGED = { channelItemId: 'n1', quantity: 5, cause: 'changed' };

describe('MarketStockManager', () => {
  afterEach(() => jest.restoreAllMocks());

  it('꺼 둔 마켓이 판 수량도 실어 core 에 묻고 보낼 것을 남긴다', async () => {
    const { manager, fetch, saved, calls, unsettled } = setup();

    await manager.run([NAVER]);

    expect(calls).toEqual(['settle:naver', 'settle:coupang', 'allUnsettled', 'savePlan']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('naver', unsettled);
    expect(saved()).toEqual([['naver', [ZERO, CHANGED]]]);
  });

  it('수집이 도는 중이거나 덜 읽었으면 0 만 남긴다', async () => {
    const { manager, saved } = setup({ caughtUpAt: [null] });

    await manager.run([NAVER]);

    expect(saved()).toEqual([['naver', [ZERO]]]);
  });

  it('회차 도중에 수집이 돌았으면 0 만 남긴다 — 새 주문을 빼지 않은 수량이다', async () => {
    const { manager, saved } = setup({ caughtUpAt: [minutesAgo(5), minutesAgo(0)] });

    await manager.run([NAVER]);

    expect(saved()).toEqual([['naver', [ZERO]]]);
  });

  it('따라잡은 지 오래됐으면 0 만 남긴다 — 채널을 껐다 켜면 그사이 주문을 아직 안 읽었다', async () => {
    const { manager, saved } = setup({ caughtUpAt: [minutesAgo(60)] });

    await manager.run([NAVER]);

    expect(saved()).toEqual([['naver', [ZERO]]]);
  });

  it('수량을 못 읽은 채널은 아무것도 남기지 않고, 다른 채널은 계속한다', async () => {
    const quantities = jest.fn(async (channel: string) => {
      if (channel === 'naver') throw new Error('core 502');
      return [{ channelItemId: 'c1', variantId: 'v1', quantity: 0, reason: 'MANUAL_OUT_OF_STOCK' }];
    });
    const { manager, saved, error } = setup({ quantities });

    await manager.run([NAVER, COUPANG]);

    expect(saved()).toEqual([['coupang', [{ channelItemId: 'c1', quantity: 0, cause: 'zero' }]]]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('core 502'));
  });

  it('오래 core 에 없는 주문은 번호까지 남긴다 — 저절로 풀리지 않는 주문을 사람이 찾아야 한다', async () => {
    const { manager, repository, log } = setup();
    repository.unsettledOrderIdsSeenBefore.mockResolvedValue(['o-77', 'o-78']);

    await manager.run([NAVER]);

    expect(log).toHaveBeenCalledWith(expect.stringContaining('core 에 없는 주문 2 (o-77, o-78)'));
  });

  it('더 보낼 필요가 없어진 상품의 실패 기록을 지운다 — 그대로 두면 화면에 계속 남는다', async () => {
    const quantities = jest
      .fn()
      .mockResolvedValue([{ channelItemId: 'n1', variantId: 'v1', quantity: null, reason: 'MATCHING_MISSING' }]);
    const { manager, repository } = setup({ quantities });
    repository.items.mockResolvedValue(new Map([['n1', { channelItemId: 'n1', lastError: '네이버 404' }]]));

    await manager.run([NAVER]);

    expect(repository.clearFailures).toHaveBeenCalledWith('naver', ['n1']);
  });

  it('core 가 아는 주문을 확인하지 못하면 회차를 건너뛴다', async () => {
    const { manager, fetch, saved } = setup({ settleKnown: jest.fn().mockRejectedValue(new Error('core down')) });

    await expect(manager.run([NAVER])).rejects.toThrow('core down');

    expect(fetch).not.toHaveBeenCalled();
    expect(saved()).toEqual([]);
  });

  describe('전송', () => {
    it('observe 는 정하기만 하고 보내지 않는다', async () => {
      const { manager, sender, log } = setup();

      await manager.run([NAVER]);

      expect(sender.send).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('관찰'));
    });

    it('act 는 정한 것을 남긴 뒤 그대로 보낸다', async () => {
      const { manager, repository, sender, naverWriter, calls, log } = setup();
      const items = new Map([['n1', { channelItemId: 'n1', parentProductId: 'P' }]]);
      repository.items.mockResolvedValue(items);
      sender.send.mockImplementationOnce(async () => {
        calls.push('send');
        return { sent: 7, failed: 8, deferred: 9 };
      });

      await manager.run([NAVER_ACT]);

      expect(calls.slice(-2)).toEqual(['savePlan', 'send']);
      expect(sender.send).toHaveBeenCalledTimes(1);
      expect(sender.send.mock.calls[0][0]).toMatchObject({ plan: [ZERO, CHANGED], items });
      expect(sender.send.mock.calls[0][0].writer).toBe(naverWriter);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/전송.*보냄 7, 실패 8, 미룸 9/));
    });

    it('보낼 값을 남긴 뒤 다시 읽은 기록을 넘긴다 — 값이 바뀐 상품은 앞선 실패 횟수가 비어 있다', async () => {
      const { manager, repository, sender } = setup();
      let failureCount = 6;
      repository.items.mockImplementation(async () => new Map([['n1', { channelItemId: 'n1', failureCount }]]));
      repository.savePlan.mockImplementation(async () => {
        failureCount = 0;
      });

      await manager.run([NAVER_ACT]);

      expect(sender.send.mock.calls[0][0].items.get('n1')).toMatchObject({ failureCount: 0 });
    });

    it('observe 인 채널은 다른 채널이 act 여도 보내지 않는다', async () => {
      const { manager, sender, saved } = setup();

      await manager.run([NAVER_ACT, COUPANG]);

      expect(saved().map(([channel]) => channel)).toEqual(['naver', 'coupang']);
      expect(sender.send).toHaveBeenCalledTimes(1);
    });

    it('네이버가 이미 판 것을 수집하기 전에는 «4» 를 보내지 않고, 수집한 뒤 새 값을 보낸다', async () => {
      // 재고 5 → 네이버에서 5개 팔림(아직 모름) → 자사몰에서 1개 팔림. core 는 남은 4 에서 실어 보낸 수량을 뺀다.
      const quantities = jest.fn(async (_channel: string, pending: { quantity: number }[]) => [
        {
          channelItemId: 'n1',
          variantId: 'v1',
          quantity: Math.max(0, 4 - pending.reduce((sum, line) => sum + line.quantity, 0)),
          reason: 'SELLABLE',
        },
      ]);
      const { manager, repository, sender, syncStatus } = setup({ quantities });
      const sentPlan = () => sender.send.mock.calls.at(-1)?.[0].plan;

      repository.allUnsettled.mockResolvedValue([]);
      syncStatus.getSyncStatus.mockResolvedValue({ caughtUpAt: null });
      await manager.run([NAVER_ACT]);
      expect(sentPlan()).toEqual([]);

      repository.allUnsettled.mockResolvedValue([{ channelCode: 'naver', channelItemId: 'n1', quantity: 5 }]);
      syncStatus.getSyncStatus.mockResolvedValue({ caughtUpAt: minutesAgo(0) });
      await manager.run([NAVER_ACT]);
      expect(sentPlan()).toEqual([{ channelItemId: 'n1', quantity: 0, cause: 'zero' }]);
    });

    it('보내는 도중에 수집이 시작되거나 새로 끝나면 0 이 아닌 값을 더 보내지 못한다', async () => {
      const { manager, sender, syncStatus } = setup();
      const caughtUpAt = minutesAgo(1);
      syncStatus.getSyncStatus.mockResolvedValue({ caughtUpAt });
      const answers: boolean[] = [];
      sender.send.mockImplementationOnce(async ({ canRaise }) => {
        for (const now of [caughtUpAt, null, minutesAgo(0)]) {
          syncStatus.getSyncStatus.mockResolvedValue({ caughtUpAt: now });
          answers.push(await canRaise());
        }
        return { sent: 0, failed: 0, deferred: 0 };
      });

      await manager.run([NAVER_ACT]);

      expect(answers).toEqual([true, false, false]);
    });

    it('수량을 읽기 시작한 때를 넘긴다 — 그 뒤에 선 «다시 보낼 표시»를 지우지 않는다', async () => {
      jest.useFakeTimers({ now: new Date('2027-01-01T03:00:00Z') });
      try {
        const { manager, repository, sender } = setup();
        repository.allUnsettled.mockImplementation(async () => {
          jest.setSystemTime(new Date('2027-01-01T03:00:10Z'));
          return [];
        });

        await manager.run([NAVER_ACT]);

        const { readAt, deadline } = sender.send.mock.calls[0][0];
        expect(readAt).toEqual(new Date('2027-01-01T03:00:00Z'));
        expect(deadline).toEqual(new Date('2027-01-01T03:00:45Z'));
      } finally {
        jest.useRealTimers();
      }
    });

    it('보내다 실패한 채널은 다른 채널을 막지 않는다', async () => {
      const { manager, sender, saved, error } = setup();
      sender.send.mockRejectedValueOnce(new Error('db down'));

      await manager.run([NAVER_ACT, COUPANG]);

      expect(saved().map(([channel]) => channel)).toEqual(['naver', 'coupang']);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('db down'));
    });

    it('쿠팡 act 는 쿠팡 writer 로 보낸다', async () => {
      const { manager, sender, coupangWriter } = setup();

      await manager.run([COUPANG_ACT]);

      expect(sender.send).toHaveBeenCalledTimes(1);
      expect(sender.send.mock.calls[0][0].writer).toBe(coupangWriter);
      expect(sender.send.mock.calls[0][0].writer.channel).toBe('coupang');
    });

    it('네이버가 아직 보내는 중이어도 쿠팡을 보낸다', async () => {
      const { manager, sender } = setup();
      let finishNaver = () => {};
      const naverSending = new Promise<void>((resolve) => (finishNaver = resolve));
      let coupangCalled = () => {};
      const coupangSending = new Promise<void>((resolve) => (coupangCalled = resolve));
      sender.send.mockImplementation(async ({ writer }) => {
        if (writer.channel === 'naver') await naverSending;
        else coupangCalled();
        return { sent: 0, failed: 0, deferred: 0 };
      });

      const running = manager.run([NAVER_ACT, COUPANG_ACT]);
      await coupangSending;
      finishNaver();
      await running;

      expect(sender.send).toHaveBeenCalledTimes(2);
    });

    it('한 채널의 실패가 다른 채널을 막지 않는다', async () => {
      const { manager, sender, error } = setup();
      sender.send.mockImplementation(async ({ writer }) => {
        if (writer.channel === 'naver') throw new Error('db down');
        return { sent: 0, failed: 0, deferred: 0 };
      });

      await manager.run([NAVER_ACT, COUPANG_ACT]);

      expect(sender.send.mock.calls.filter(([input]) => input.writer.channel === 'coupang')).toHaveLength(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('[naver]'));
    });

    it('수집 전에는 쿠팡에도 0 이 아닌 값을 보내지 않는다', async () => {
      const { manager, sender } = setup({ caughtUpAt: [null] });

      await manager.run([COUPANG_ACT]);

      expect(sender.send.mock.calls[0][0].plan).toEqual([ZERO]);
    });
  });
});
