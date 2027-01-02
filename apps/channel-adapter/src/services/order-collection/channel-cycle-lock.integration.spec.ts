// eslint-disable-next-line @typescript-eslint/no-require-imports -- postgres publishes `export =`; Jest compiles CJS.
import postgres = require('postgres');
import { drizzle } from 'drizzle-orm/postgres-js';
import { MARKET_STOCK_LOCK, startWithCycleLock } from '../cycle-lock';
import { findRunningChannelCycles, startWithChannelCycleLock } from './channel-cycle-lock';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('채널 수집 주기 잠금 (PostgreSQL integration)', () => {
  const channelA = `cycle-a-${process.pid}`;
  const channelB = `cycle-b-${process.pid}`;
  const clientA = postgres(DATABASE_URL ?? '', { max: 2, prepare: false });
  const clientB = postgres(DATABASE_URL ?? '', { max: 2, prepare: false });
  const taskA = { db: drizzle(clientA) } as never;
  const taskB = { db: drizzle(clientB) } as never;

  afterAll(() => Promise.all([clientA.end({ timeout: 5 }), clientB.end({ timeout: 5 })]));

  function gate() {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });

    return { opened, open };
  }

  it('같은 채널은 한 곳에서만 돌고, 다른 채널은 막지 않으며, 끝나면 풀린다', async () => {
    const { opened, open } = gate();
    const first = await startWithChannelCycleLock(taskA, channelA, () => opened);
    const blocked = jest.fn(() => Promise.resolve());

    await expect(startWithChannelCycleLock(taskB, channelA, blocked)).resolves.toBeNull();
    expect(blocked).not.toHaveBeenCalled();
    await expect(findRunningChannelCycles(taskB, [channelA, channelB])).resolves.toEqual(new Set([channelA]));

    const other = await startWithChannelCycleLock(taskB, channelB, () => Promise.resolve());
    await other?.finished;

    open();
    await first?.finished;
    await expect(findRunningChannelCycles(taskB, [channelA, channelB])).resolves.toEqual(new Set());
    const again = await startWithChannelCycleLock(taskB, channelA, blocked);
    await again?.finished;
    expect(blocked).toHaveBeenCalledTimes(1);
  });

  it('마켓 재고 잠금은 한 곳에서만 잡히고, 같은 이름의 채널 잠금과는 겹치지 않는다', async () => {
    const { opened, open } = gate();
    const first = await startWithCycleLock(taskA, MARKET_STOCK_LOCK, () => opened);

    await expect(startWithCycleLock(taskB, MARKET_STOCK_LOCK, () => Promise.resolve())).resolves.toBeNull();
    const sameName = await startWithChannelCycleLock(taskB, MARKET_STOCK_LOCK.key, () => Promise.resolve());
    expect(sameName).not.toBeNull();
    await sameName?.finished;

    open();
    await first?.finished;
  });

  it('본문이 던지면 그 에러를 주고 잠금을 푼다', async () => {
    const started = await startWithChannelCycleLock(taskA, channelA, () => Promise.reject(new Error('boom')));

    await expect(started?.finished).rejects.toThrow('boom');
    await expect(findRunningChannelCycles(taskB, [channelA])).resolves.toEqual(new Set());
  });

  it('잠금 커넥션이 끊기면 잠금은 풀리고, 이미 도는 본문은 끝까지 기다린다', async () => {
    const { opened, open } = gate();
    const started = await startWithChannelCycleLock(taskA, channelA, () => opened);
    await clientB`
      SELECT pg_terminate_backend(pid) FROM pg_locks
       WHERE locktype = 'advisory' AND objsubid = 2 AND objid = hashtext(${channelA})::oid
         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
    `;

    let finished = false;
    const done = started?.finished.then(() => {
      finished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(finished).toBe(false);
    await expect(findRunningChannelCycles(taskB, [channelA])).resolves.toEqual(new Set());

    open();
    await done;
    expect(finished).toBe(true);
  });
});
