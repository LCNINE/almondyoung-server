import { Logger } from '@nestjs/common';
import { DbService } from '@app/db';
import { sql } from 'drizzle-orm';
import { channelAdapterSchema } from '../../schema';

const CHANNEL_CYCLE_LOCK_NAMESPACE = 716_001;
const logger = new Logger('ChannelCycleLock');

/** 잠금을 얻어 시작한 주기. `finished` 는 주기가 끝나면 풀리고, 주기 본문이 던진 에러로 거절된다. */
export interface StartedChannelCycle {
  finished: Promise<void>;
}

/**
 * 채널 하나의 수집 주기를 태스크 사이에서도 하나만 돌린다. 다른 곳이 이미 돌고 있으면 기다리지 않고 null.
 *
 * 세션 잠금이 아니라 트랜잭션 잠금이다. 트랜잭션이 커넥션 하나를 붙들고 있어 풀에서 다른 커넥션으로 풀리는 일이 없고,
 * 태스크가 죽으면 커넥션이 끊기며 저절로 풀린다. 주기 본문은 이 트랜잭션 밖(풀의 다른 커넥션)에서 커밋한다.
 */
export async function startWithChannelCycleLock(
  dbService: DbService<typeof channelAdapterSchema>,
  channel: string,
  work: () => Promise<void>,
): Promise<StartedChannelCycle | null> {
  return new Promise((resolve, reject) => {
    let connectionLost = false;
    const held: Promise<void> = dbService.db.transaction(async (tx) => {
      const rows = await tx.execute<{ locked: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(${CHANNEL_CYCLE_LOCK_NAMESPACE}::int, hashtext(${channel})) AS locked`,
      );

      if (!rows[0]?.locked) {
        resolve(null);
        return;
      }

      const running = work();
      resolve({ finished: settle(channel, held, running) });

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
async function settle(channel: string, held: Promise<void>, running: Promise<void>): Promise<void> {
  await running;

  try {
    await held;
  } catch (error) {
    logger.warn(
      `[${channel}] 수집 주기는 끝났지만 잠금 커넥션이 먼저 끊겼다: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 지금 어느 태스크에서든 주기가 도는 채널. 잠금을 건드리지 않고 조회만 한다. */
export async function findRunningChannelCycles(
  dbService: DbService<typeof channelAdapterSchema>,
  channels: readonly string[],
): Promise<Set<string>> {
  const names = sql.join(
    channels.map((channel) => sql`(${channel}::text)`),
    sql`, `,
  );
  const rows = await dbService.db.execute<{ channel: string }>(sql`
    SELECT c.channel
      FROM (VALUES ${names}) AS c(channel)
      JOIN pg_locks l
        ON l.locktype = 'advisory'
       AND l.granted
       AND l.objsubid = 2
       AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND l.classid = ${CHANNEL_CYCLE_LOCK_NAMESPACE}::int::oid
       AND l.objid = hashtext(c.channel)::oid
  `);

  return new Set(rows.map((row) => row.channel));
}
