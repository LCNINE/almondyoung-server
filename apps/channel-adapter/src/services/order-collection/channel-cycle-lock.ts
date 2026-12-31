import { DbService } from '@app/db';
import { sql } from 'drizzle-orm';
import { channelAdapterSchema } from '../../schema';
import { StartedChannelCycle, startWithCycleLock } from '../cycle-lock';

export type { StartedChannelCycle };

const CHANNEL_CYCLE_LOCK_NAMESPACE = 716_001;

/** 채널 하나의 수집 주기를 태스크 사이에서도 하나만 돌린다. 다른 곳이 이미 돌고 있으면 null. */
export function startWithChannelCycleLock(
  dbService: DbService<typeof channelAdapterSchema>,
  channel: string,
  work: () => Promise<void>,
): Promise<StartedChannelCycle | null> {
  return startWithCycleLock(dbService, { namespace: CHANNEL_CYCLE_LOCK_NAMESPACE, key: channel }, work);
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
