import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { lockProductVariants } from '../../modules/inventory/product-sellable-quantity/services/product-variant-lock';
import { LockWait } from './lock-wait';

const dialect = new PgDialect();

class Busy extends Error {}

function setup(waits: number[] = [], timesOutAt: number | null = null) {
  let clock = 1_000;
  let locks = 0;
  const statements: Array<{ text: string; params: unknown[] }> = [];
  const tx = {
    execute: async (statement: SQL) => {
      const { sql: text, params } = dialect.sqlToQuery(statement);

      statements.push({ text, params });

      if (text.includes('current_setting')) {
        return [{ value: '30s' }];
      }

      if (text.includes('pg_advisory_xact_lock')) {
        const index = locks;

        locks += 1;
        clock += waits[index] ?? 0;

        if (index === timesOutAt) {
          throw new Error('Failed query', { cause: { code: '55P03' } });
        }
      }

      return [];
    },
  };
  const wait = new LockWait(
    tx,
    5_000,
    () => new Busy(),
    () => clock,
  );
  const timeouts = () => statements.filter(({ text }) => text.includes('set_config')).map(({ params }) => params[0]);

  return { tx, wait, statements, timeouts };
}

const IDS = ['c', 'a', 'b'];

describe('잠금 기다림 제한', () => {
  it('처음 잠글 때 한 번만 제한을 걸고, 빨리 잡히면 다시 걸지 않는다', async () => {
    const { tx, wait, statements, timeouts } = setup();

    await lockProductVariants(tx, IDS, wait);

    expect(statements.map(({ text }) => text)).toEqual([
      "SELECT current_setting('lock_timeout') AS value",
      "SELECT set_config('lock_timeout', $1, true)",
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      'SELECT pg_advisory_xact_lock(hashtext($1))',
    ]);
    expect(timeouts()).toEqual(['5000']);
    expect(statements.slice(2).map(({ params }) => params[0])).toEqual(['a', 'b', 'c']);
  });

  it('기다린 만큼 남은 시간으로 다시 걸어서, 여러 잠금을 기다려도 모두 합쳐 제한 안이다', async () => {
    const { tx, wait, timeouts } = setup([2_000, 2_500]);

    await lockProductVariants(tx, IDS, wait);

    expect(timeouts()).toEqual(['5000', '3000', '500']);
  });

  it('남은 시간이 없으면 잠그기 전에 거절한다', async () => {
    const { tx, wait, statements } = setup([5_000]);

    await expect(lockProductVariants(tx, IDS, wait)).rejects.toBeInstanceOf(Busy);
    expect(statements.filter(({ text }) => text.includes('pg_advisory_xact_lock'))).toHaveLength(1);
  });

  it('기다리다 시간이 다 되면 정해 둔 거절로 바꾼다', async () => {
    const { tx, wait } = setup([], 1);

    await expect(lockProductVariants(tx, IDS, wait)).rejects.toBeInstanceOf(Busy);
  });

  it('다른 오류는 그대로 올린다', async () => {
    const { wait } = setup();

    await expect(wait.take(() => Promise.reject(new Error('connection lost')))).rejects.toThrow('connection lost');
  });

  it('풀면 원래 값으로 돌리고, 다음에 잠글 때는 남은 시간으로 다시 건다', async () => {
    const { tx, wait, timeouts } = setup([1_000]);

    await lockProductVariants(tx, ['a'], wait);
    await wait.release();
    await wait.release();
    await lockProductVariants(tx, ['b'], wait);

    expect(timeouts()).toEqual(['5000', '30s', '4000']);
  });

  it('제한 없이 부르면 지금처럼 기다린다', async () => {
    const { tx, statements } = setup();

    await lockProductVariants(tx, ['a']);

    expect(statements.map(({ text }) => text)).toEqual(['SELECT pg_advisory_xact_lock(hashtext($1))']);
  });
});
