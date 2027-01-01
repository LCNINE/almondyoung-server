import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import type { Context } from '@medusajs/framework/types';

export type SubjectKey = { cartId: string } | { orderId: string };
type CustomerMaster = { almondUserId: string; masterId: string };
type LockDomain = 'subject' | 'pair';
type RetryableSqlState = '55P03' | '40P01' | '40001';

// 잠금 대기 만료, 교착, 직렬화 실패는 트랜잭션을 전부 롤백한 뒤에만 재시도한다.
export function isRetryableLedgerError(error: unknown): error is { code: RetryableSqlState } {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;

  return error.code === '55P03' || error.code === '40P01' || error.code === '40001';
}

export function requireTxEm(context?: Context<EntityManager>): EntityManager {
  const em = context?.transactionManager;

  if (!em?.isInTransaction()) throw new Error('Purchase limit requires an active transaction');

  return em;
}

// 부호 비트를 바꾼 뒤에만 충돌 제거와 정렬을 해야 모든 경로의 실제 잠금 순서가 같다.
export function orderedLockIds(domain: LockDomain, hashes: readonly string[]): bigint[] {
  const offset = domain === 'pair' ? 1n << 63n : 0n;
  const ids = hashes.map((hash) => BigInt.asUintN(63, BigInt(hash)) - offset);

  return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function acquireLocks(em: EntityManager, domain: LockDomain, keys: string[][]): Promise<void> {
  requireTxEm({ transactionManager: em });

  if (!keys.length) return;

  // 임시 대기 상한. 운영값은 체크아웃 deadline과 T12 계측으로 확정한다.
  await em.execute("SET LOCAL lock_timeout = '2s'");

  const rows = await em.execute<{ hash: string }[]>(
    'SELECT hashtextextended(value, 0)::text AS hash FROM jsonb_array_elements_text(?::jsonb)',
    [JSON.stringify(keys.map((key) => JSON.stringify(key)))],
  );
  const ids = orderedLockIds(
    domain,
    rows.map((row) => row.hash),
  );

  for (const id of ids) {
    await em.execute('SELECT pg_advisory_xact_lock(?::bigint)', [id.toString()]);
  }
}

export async function acquireSubjectLock(em: EntityManager, subject: SubjectKey): Promise<void> {
  const key = 'cartId' in subject ? ['cart', subject.cartId] : ['order', subject.orderId];

  await acquireLocks(em, 'subject', [key]);
}

export async function acquireCustomerMasterLocks(em: EntityManager, pairs: readonly CustomerMaster[]): Promise<void> {
  const keys = pairs.map(({ almondUserId, masterId }) => ['pair', almondUserId, masterId]);

  await acquireLocks(em, 'pair', keys);
}
