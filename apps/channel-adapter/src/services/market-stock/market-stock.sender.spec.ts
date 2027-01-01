import { Logger } from '@nestjs/common';
import { isNaverUnavailable } from '../../adapters/naver/clients/naver-base.client';
import type { MarketStockItem } from '../../types';
import type { PlannedSend } from './market-stock.plan';
import { MarketStockSender, retryDelayMs } from './market-stock.sender';
import type { StockFailureKind } from './market-stock.writer';

const NOW = new Date('2027-01-01T03:00:00Z');
const READ_AT = new Date('2027-01-01T02:59:50Z');
const DEADLINE = new Date('2027-01-01T03:00:35Z');
const MINUTE = 60_000;
/** 크론 틱을 놓치지 않게 10초 이르다 */
const retryIn = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE - 10_000);

const send = (channelItemId: string, quantity: number): PlannedSend => ({
  channelItemId,
  quantity,
  cause: quantity === 0 ? 'zero' : 'changed',
});

const item = (channelItemId: string, parentProductId: string | null, failureCount = 0): MarketStockItem => ({
  channel: 'naver',
  channelItemId,
  parentProductId,
  lastSentQuantity: null,
  lastSentAt: null,
  resendRequestedAt: null,
  plannedQuantity: null,
  plannedCause: null,
  plannedAt: null,
  failureCount,
  lastError: null,
  nextAttemptAt: null,
  updatedAt: NOW,
});

/** 네이버 클라이언트가 던지는 모양 (`isNaverUnavailable`) */
const httpError = (status: number) => Object.assign(new Error(`네이버 ${status}`), { status });
const channelPaused = () => Object.assign(new Error('채널이 멈췄다'), { paused: true });
const noResponse = () => Object.assign(new Error('네이버 네트워크: timeout'), { naverUnavailable: true });

type Send = { channelItemId: string; quantity: number };
type Failure = { channelItemId: string; error: string; failureCount: number; nextAttemptAt: Date };

/** 가짜 writer 는 원상품으로 묶고, 오류는 네이버처럼 가른다. `items` 는 [상품, 원상품, 앞선 실패 수]. 상품 이름이 `x` 로 시작하면 지원하지 않는 옵션이다. */
function setup(items: [string, string | null, number?][]) {
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const calls: string[] = [];
  /** 네이버가 받아들인 수량 */
  const market = new Map<string, number>();
  const sent = new Map<string, number>();
  const failures = new Map<string, Failure>();

  const writer = {
    channel: 'naver' as const,
    restAfterRejectionMs: 0 as number,
    batches: (plan: readonly PlannedSend[], known: ReadonlyMap<string, MarketStockItem>) => {
      const groups = new Map<string, Send[]>();
      const unsendable: { channelItemId: string; reason: string }[] = [];
      for (const { channelItemId, quantity } of plan) {
        const key = known.get(channelItemId)?.parentProductId;
        if (!key) unsendable.push({ channelItemId, reason: '원상품번호를 모릅니다. 첫 주문이 오면 저절로 보냅니다' });
        else groups.set(key, [...(groups.get(key) ?? []), { channelItemId, quantity }]);
      }
      return { batches: [...groups].map(([key, sends]) => ({ key, sends })), unsendable };
    },
    failureKind: (error: unknown): StockFailureKind => {
      if ((error as { paused?: boolean }).paused) return 'paused';
      return isNaverUnavailable(error) ? 'unavailable' : 'rejected';
    },
    prepare: jest.fn(async (originProductNo: string, sends: Send[]) => {
      calls.push(`prepare:${originProductNo}`);
      return {
        write: {
          originProductNo,
          wasOutOfStock: false,
          sends: sends.filter((s) => !s.channelItemId.startsWith('x')),
        },
        unsupported: sends
          .filter((s) => s.channelItemId.startsWith('x'))
          .map(({ channelItemId }) => ({ channelItemId, reason: '이 상품에 없는 옵션입니다' })),
      };
    }),
    write: jest.fn(async ({ originProductNo, sends }: { originProductNo: string; sends: Send[] }) => {
      calls.push(`write:${originProductNo}`);
      for (const { channelItemId, quantity } of sends) market.set(channelItemId, quantity);
    }),
  };
  const repository = {
    requestResend: jest.fn(async (_channel: string, ids: string[], at: Date) => {
      calls.push(`requestResend:${ids.join(',')}@${at.toISOString()}`);
    }),
    markSent: jest.fn(async (_channel: string, sends: Send[], times: { readAt: Date; sentAt: Date }) => {
      calls.push(`markSent@${times.readAt.toISOString()}`);
      for (const { channelItemId, quantity } of sends) sent.set(channelItemId, quantity);
    }),
    markFailed: jest.fn(async (_channel: string, rows: Failure[]) => {
      for (const row of rows) failures.set(row.channelItemId, row);
    }),
  };
  const sender = new MarketStockSender(repository as any);
  const run = (plan: PlannedSend[], canRaise: () => Promise<boolean> = async () => true, deadline = DEADLINE) =>
    sender.send({
      writer,
      plan,
      items: new Map(items.map(([id, parent, failed]) => [id, item(id, parent, failed)])),
      readAt: READ_AT,
      deadline,
      canRaise,
    });
  return { run, writer, repository, calls, market, sent, failures, warn };
}

describe('MarketStockSender', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('같은 원상품의 옵션 셋은 한 번에 쓴다', async () => {
    const { run, writer, sent } = setup([
      ['a', 'P'],
      ['b', 'P'],
      ['c', 'P'],
    ]);

    const result = await run([send('a', 0), send('b', 2), send('c', 3)]);

    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(sent)).toEqual({ a: 0, b: 2, c: 3 });
    expect(result).toEqual({ sent: 3, failed: 0, deferred: 0 });
  });

  it('한 상품이 실패해도 다음 상품을 보낸다', async () => {
    const { run, writer, market, sent, failures, warn } = setup([
      ['a', 'P'],
      ['b', 'Q'],
    ]);
    writer.write.mockRejectedValueOnce(new Error('네이버 400'));

    const result = await run([send('a', 1), send('b', 2)]);

    expect(result).toEqual({ sent: 1, failed: 1, deferred: 0 });
    expect([...failures.keys()]).toEqual(['a']);
    expect(Object.fromEntries(sent)).toEqual({ b: 2 });
    expect(market.get('b')).toBe(2);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/P.*네이버 400/));
  });

  it.each(['prepare', 'write'] as const)('%s 가 거절되면 그 묶음 전부가 실패로 남는다', async (step) => {
    const { run, writer, sent, failures } = setup([
      ['a', 'P'],
      ['b', 'P', 2],
    ]);
    writer[step].mockRejectedValueOnce(new Error('네이버 400'));

    await run([send('a', 1), send('b', 2)]);

    expect(sent.size).toBe(0);
    expect([...failures.values()]).toEqual([
      { channelItemId: 'a', error: '네이버 400', failureCount: 1, nextAttemptAt: retryIn(1) },
      { channelItemId: 'b', error: '네이버 400', failureCount: 3, nextAttemptAt: retryIn(4) },
    ]);
  });

  it('7번째 실패부터는 1시간 뒤에 다시 한다', async () => {
    const { run, writer, failures } = setup([['a', 'P', 6]]);
    writer.write.mockRejectedValueOnce(new Error('네이버 400'));

    await run([send('a', 1)]);

    expect(failures.get('a')).toMatchObject({ failureCount: 7, nextAttemptAt: retryIn(60) });
  });

  it.each(['prepare', 'write'] as const)('네이버 장애로 %s 가 실패하면 늦어도 5분 뒤에 다시 한다', async (step) => {
    const { run, writer, failures } = setup([['a', 'P', 6]]);
    writer[step].mockRejectedValueOnce(httpError(503));

    await run([send('a', 1)]);

    expect(failures.get('a')).toMatchObject({ failureCount: 7, nextAttemptAt: retryIn(5) });
  });

  it('쓰기보다 먼저 다시 보낼 표시를 단다 — 응답을 못 받아도 다음 회차가 다시 보낸다', async () => {
    const ok = setup([['a', 'P']]);
    await ok.run([send('a', 1)]);
    const flagged = `requestResend:a@${READ_AT.toISOString()}`;
    expect(ok.calls).toEqual(['prepare:P', flagged, 'write:P', `markSent@${READ_AT.toISOString()}`]);

    const lost = setup([['a', 'P']]);
    lost.writer.write.mockRejectedValueOnce(new Error('timeout'));
    await lost.run([send('a', 1)]);
    expect(lost.calls).toEqual(['prepare:P', flagged]);
  });

  it('도중에 수집이 시작되면 0 만 보낸다', async () => {
    const { run, market, sent, failures, calls } = setup([
      ['a', 'P'],
      ['b', 'P'],
      ['c', 'Q'],
    ]);

    const result = await run([send('a', 0), send('b', 5), send('c', 4)], async () => false);

    expect(Object.fromEntries(market)).toEqual({ a: 0 });
    expect(Object.fromEntries(sent)).toEqual({ a: 0 });
    expect(calls.filter((call) => call.startsWith('requestResend'))).toEqual([
      `requestResend:a@${READ_AT.toISOString()}`,
    ]);
    expect(failures.size).toBe(0);
    expect(result).toEqual({ sent: 1, failed: 0, deferred: 2 });
  });

  it('묶음마다, 조회가 끝난 뒤에 수집 상태를 다시 본다', async () => {
    const { run, writer, market } = setup([
      ['a', 'P'],
      ['b', 'Q'],
    ]);
    let collecting = false;
    writer.prepare.mockImplementation(async (originProductNo: string, sends: Send[]) => {
      if (originProductNo === 'Q') collecting = true;
      return { write: { originProductNo, wasOutOfStock: false, sends }, unsupported: [] };
    });

    await run([send('a', 1), send('b', 2)], async () => !collecting);

    expect(Object.fromEntries(market)).toEqual({ a: 1 });
  });

  it('수집 상태를 못 읽으면 보내지 않고 던진다', async () => {
    const { run, market } = setup([['a', 'P']]);

    await expect(run([send('a', 1)], () => Promise.reject(new Error('db down')))).rejects.toThrow('db down');

    expect(market.size).toBe(0);
  });

  // 쓰기만 실패할 때도 멈춘다 — 앞선 조회의 성공은 장애가 풀린 증거가 아니다.
  it.each(['prepare', 'write'] as const)(
    '네이버 장애로 %s 가 연달아 3번 실패하면 남은 상품은 기록 없이 다음 회차로 미룬다',
    async (step) => {
      const { run, writer, failures } = setup(['a', 'b', 'c', 'd', 'e'].map((id) => [id, `P-${id}`]));
      writer[step]
        .mockRejectedValueOnce(noResponse())
        .mockRejectedValueOnce(httpError(503))
        .mockRejectedValueOnce(httpError(500));

      const result = await run(['a', 'b', 'c', 'd', 'e'].map((id) => send(id, 1)));

      expect([...failures.keys()]).toEqual(['a', 'b', 'c']);
      expect(result).toEqual({ sent: 0, failed: 3, deferred: 2 });
    },
  );

  it('그 상품만의 실패가 앞에 몰려 있어도 뒤의 상품을 보낸다', async () => {
    const { run, writer, sent, failures } = setup(['a', 'b', 'c', 'd'].map((id) => [id, `P-${id}`]));
    writer.prepare
      .mockRejectedValueOnce(httpError(404))
      .mockRejectedValueOnce(httpError(400))
      .mockRejectedValueOnce(httpError(403));

    const result = await run(['a', 'b', 'c', 'd'].map((id) => send(id, 0)));

    expect([...failures.keys()]).toEqual(['a', 'b', 'c']);
    expect([...sent.keys()]).toEqual(['d']);
    expect(result).toEqual({ sent: 1, failed: 3, deferred: 0 });
  });

  it.each([
    ['성공이', undefined],
    ['그 상품만의 실패가', httpError(404)],
  ])('장애 사이에 %s 있으면 연달아 실패한 것이 아니다', async (_name, answer) => {
    const { run, writer, sent } = setup(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, id]));
    writer.write.mockImplementation(async ({ originProductNo }) => {
      if (originProductNo === 'c') {
        if (answer) throw answer;
      } else if (originProductNo !== 'f') throw httpError(500);
    });

    const result = await run(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => send(id, 1)));

    expect(result.deferred).toBe(0);
    expect(sent.has('f')).toBe(true);
  });

  it('지원하지 않는 옵션 셋이 앞에 있어도 네 번째 상품을 보낸다', async () => {
    const { run, sent, failures } = setup([
      ['x1', 'P1'],
      ['x2', 'P2'],
      ['x3', 'P3'],
      ['a', 'P4'],
    ]);

    const result = await run([send('x1', 1), send('x2', 1), send('x3', 1), send('a', 1)]);

    expect(Object.fromEntries(sent)).toEqual({ a: 1 });
    expect(failures.get('x1')).toMatchObject({
      error: '이 상품에 없는 옵션입니다',
      failureCount: 1,
      nextAttemptAt: retryIn(1),
    });
    expect(result).toEqual({ sent: 1, failed: 3, deferred: 0 });
  });

  it('지원하지 않는 옵션은 같은 묶음의 다른 옵션을 막지 않는다', async () => {
    const { run, sent, failures } = setup([
      ['x1', 'P'],
      ['a', 'P'],
    ]);

    await run([send('x1', 1), send('a', 1)]);

    expect([...sent.keys()]).toEqual(['a']);
    expect([...failures.keys()]).toEqual(['x1']);
  });

  it('시간이 다 되면 남은 묶음은 기록 없이 미룬다', async () => {
    const { run, writer, sent, failures } = setup([
      ['a', 'P'],
      ['b', 'Q'],
    ]);
    writer.write.mockImplementationOnce(async () => jest.setSystemTime(DEADLINE));

    const result = await run([send('a', 1), send('b', 0)]);

    expect([...sent.keys()]).toEqual(['a']);
    expect(failures.size).toBe(0);
    expect(result).toEqual({ sent: 1, failed: 0, deferred: 1 });
  });

  it.each(['prepare', 'write'] as const)(
    '채널이 멈춰 있으면 남은 상품을 실패로 남기지 않고 미룬다 (%s)',
    async (step) => {
      const { run, writer, repository, calls } = setup(['a', 'b', 'c'].map((id) => [id, id]));
      const real = writer[step].getMockImplementation() as (...args: unknown[]) => Promise<any>;
      writer[step].mockImplementationOnce(real as any).mockRejectedValueOnce(channelPaused());

      const result = await run(['a', 'b', 'c'].map((id) => send(id, 1)));

      expect(result).toEqual({ sent: 1, failed: 0, deferred: 2 });
      expect(repository.markFailed).not.toHaveBeenCalled();
      expect(calls).not.toContain('prepare:c');
    },
  );

  describe('거절 뒤에 쉬는 채널', () => {
    const ids = (count: number, prefix = 'r') => Array.from({ length: count }, (_, index) => `${prefix}${index}`);

    /** `r` 로 시작하는 상품의 쓰기는 거절된다. `at` 은 쓴 시각(회차 시작부터 ms). */
    const resting = (names: string[], restMs = 2000) => {
      const context = setup(names.map((id) => [id, id]));
      context.writer.restAfterRejectionMs = restMs;
      const at: number[] = [];
      context.writer.write.mockImplementation(async ({ originProductNo }) => {
        at.push(Date.now() - NOW.getTime());
        if (originProductNo.startsWith('r')) throw httpError(400);
      });
      return { ...context, at };
    };

    const elapse = async <T>(running: Promise<T>) => {
      await jest.advanceTimersByTimeAsync(2 * MINUTE);
      return running;
    };

    it('거절이 이어져도 5초에 3건을 넘기지 않는다', async () => {
      const { run, at } = resting(ids(10));

      await elapse(run(ids(10).map((id) => send(id, 1))));

      expect(at).toHaveLength(10);
      const crowded = at.map((start) => at.filter((time) => time >= start && time <= start + 5000).length);
      expect(Math.max(...crowded)).toBeLessThanOrEqual(3);
    });

    it('거절된 상품이 앞에 있어도 뒤의 품절이 나간다', async () => {
      const names = [...ids(5), 'a'];
      const { run, sent } = resting(names);

      const result = await elapse(run(names.map((id) => send(id, id === 'a' ? 0 : 1))));

      expect(Object.fromEntries(sent)).toEqual({ a: 0 });
      expect(result).toEqual({ sent: 1, failed: 5, deferred: 0 });
    });

    it('쉬는 시간도 45초에 든다', async () => {
      const { run, failures } = resting(ids(40));

      const result = await elapse(
        run(
          ids(40).map((id) => send(id, 1)),
          async () => true,
          new Date(NOW.getTime() + 45_000),
        ),
      );

      expect(result).toEqual({ sent: 0, failed: 23, deferred: 17 });
      expect(failures.size).toBe(23);
    });

    it('마켓 장애나 지원하지 않는 옵션 뒤에는 쉬지 않는다', async () => {
      const names = ['u0', 'x0', 'a'];
      const { run, writer, at } = resting(names);
      writer.write.mockImplementation(async ({ originProductNo }) => {
        at.push(Date.now() - NOW.getTime());
        if (originProductNo === 'u0') throw httpError(503);
      });

      const result = await elapse(run(names.map((id) => send(id, 1))));

      expect(at).toEqual([0, 0]);
      expect(result).toEqual({ sent: 1, failed: 2, deferred: 0 });
    });

    it('쉬는 시간이 0 이면 쉬지 않는다', async () => {
      const { run, at } = resting(ids(10), 0);

      // 타이머를 하나라도 걸면 가짜 시계를 움직이지 않으므로 끝나지 않는다.
      const result = await run(ids(10).map((id) => send(id, 1)));

      expect(result).toEqual({ sent: 0, failed: 10, deferred: 0 });
      expect(at).toEqual(ids(10).map(() => 0));
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('묶지 못한 상품은 마켓을 부르지 않고 이유를 남긴다', async () => {
    const { run, writer, failures } = setup([['a', null, 1]]);

    const result = await run([send('a', 1), send('처음 보는 상품', 0)]);

    expect(writer.prepare).not.toHaveBeenCalled();
    expect([...failures.values()]).toEqual([
      {
        channelItemId: 'a',
        error: '원상품번호를 모릅니다. 첫 주문이 오면 저절로 보냅니다',
        failureCount: 2,
        nextAttemptAt: retryIn(2),
      },
      {
        channelItemId: '처음 보는 상품',
        error: '원상품번호를 모릅니다. 첫 주문이 오면 저절로 보냅니다',
        failureCount: 1,
        nextAttemptAt: retryIn(1),
      },
    ]);
    expect(result).toEqual({ sent: 0, failed: 2, deferred: 0 });
  });

  it('못 보내는 상품은 회차에 한 줄로, 이유와 함께 10개까지 로그에 남긴다', async () => {
    const orphans = Array.from({ length: 10 }, (_, index) => `o${index}`);
    const { run, warn } = setup([...orphans.map((id): [string, null] => [id, null]), ['x1', 'P'], ['x2', 'Q']]);

    await run([...orphans, 'x1', 'x2'].map((id) => send(id, 1)));

    expect(warn).toHaveBeenCalledTimes(1);
    const [line] = warn.mock.calls[0];
    expect(line).toContain('12 (o0(원상품번호를 모릅니다');
    expect(line).toContain('o9(');
    expect(line).not.toContain('x1');

    warn.mockClear();
    await run([send('x1', 1)]);
    expect(warn.mock.calls).toEqual([[expect.stringContaining('1 (x1(이 상품에 없는 옵션입니다))')]]);
  });

  it('못 보내는 상품이 없으면 로그도 없다', async () => {
    const { run, warn } = setup([['a', 'P']]);

    await run([send('a', 1)]);

    expect(warn).not.toHaveBeenCalled();
  });

  it('보낸 기록을 못 남기면 던진다 — 표시가 남아 다음 회차가 다시 보낸다', async () => {
    const { run, repository, failures } = setup([['a', 'P']]);
    repository.markSent.mockRejectedValueOnce(new Error('db down'));

    await expect(run([send('a', 1)])).rejects.toThrow('db down');

    expect(failures.size).toBe(0);
  });
});

describe('retryDelayMs', () => {
  const seconds = (unavailable: boolean, counts: number[]) =>
    counts.map((count) => retryDelayMs(count, unavailable) / 1000);

  it('그 상품만의 실패는 1분에서 두 배씩, 최대 1시간 — 모두 10초 이르다', () => {
    expect(seconds(false, [0, 1, 5, 6, 5_000])).toEqual([50, 110, 1910, 3590, 3590]);
  });

  it('네이버 장애는 최대 5분 — 풀린 뒤 품절이 오래 밀리지 않는다', () => {
    expect(seconds(true, [0, 1, 2, 3, 5_000])).toEqual([50, 110, 230, 290, 290]);
  });
});
