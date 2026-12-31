import { Logger } from '@nestjs/common';
import { DbService } from '@app/db';
import { sql } from 'drizzle-orm';
import { channelAdapterSchema } from '../schema';

const logger = new Logger('CycleLock');

export const MARKET_STOCK_LOCK = { namespace: 716_002, key: 'market-stock' };

/** 잠금을 얻어 시작한 주기. `finished` 는 주기가 끝나면 풀리고, 주기 본문이 던진 에러로 거절된다. */
export interface StartedChannelCycle {
  finished: Promise<void>;
}

/**
 * 같은 잠금의 주기를 태스크 사이에서도 하나만 돌린다. 다른 곳이 이미 돌고 있으면 기다리지 않고 null.
 *
 * 세션 잠금이 아니라 트랜잭션 잠금이다. 트랜잭션이 커넥션 하나를 붙들고 있어 풀에서 다른 커넥션으로 풀리는 일이 없고,
 * 태스크가 죽으면 커넥션이 끊기며 저절로 풀린다. 주기 본문은 이 트랜잭션 밖(풀의 다른 커넥션)에서 커밋한다.
 */
export async function startWithCycleLock(
  dbService: DbService<typeof channelAdapterSchema>,
  lock: { namespace: number; key: string },
  work: () => Promise<void>,
): Promise<StartedChannelCycle | null> {
  return new Promise((resolve, reject) => {
    let connectionLost = false;
    const held: Promise<void> = dbService.db.transaction(async (tx) => {
      const rows = await tx.execute<{ locked: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(${lock.namespace}::int, hashtext(${lock.key})) AS locked`,
      );

      if (!rows[0]?.locked) {
        resolve(null);
        return;
      }

      const running = work();
      resolve({ finished: settle(lock.key, held, running) });

      try {
        await running;
      } finally {
        // 끊긴 커넥션에 COMMIT·ROLLBACK 을 쓰면 postgres.js 가 프로세스를 죽이거나 재접속한 남의 트랜잭션에 섞는다.
        // 트랜잭션은 이미 거절됐으므로 콜백을 돌려주지 않고 버린다.
        if (connectionLost) {
          await new Promise<never>(() => undefined);
        }
      }
    });

    held.catch((error: unknown) => {
      connectionLost = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

/** 잠금 커넥션이 먼저 끊겨도 본문이 끝날 때까지 기다리고, 본문의 결과를 바꾸지 않는다. */
async function settle(key: string, held: Promise<void>, running: Promise<void>): Promise<void> {
  await running;

  try {
    await held;
  } catch (error) {
    logger.warn(
      `[${key}] 주기는 끝났지만 잠금 커넥션이 먼저 끊겼다: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
