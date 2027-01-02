import { sql } from 'drizzle-orm';
import type { TxFor } from '@app/db';
import type { ChannelAdapterSchema } from '../../types';

export async function tryProductLifecycleLock(tx: TxFor<ChannelAdapterSchema>, masterId: string): Promise<boolean> {
  const [row] = await tx.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`product-lifecycle:${masterId}`}, 0)) as locked`,
  );

  return row.locked;
}
