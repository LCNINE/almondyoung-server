import { sql } from 'drizzle-orm';
import { DbTx } from '../../schema/inventory.schema';

export interface StockPair {
  skuId: string;
  warehouseId: string;
}

/**
 * (sku, warehouse) advisory 락 후보를 결정적 순서로 정렬 + 중복 제거.
 * 멀티키 트랜잭션이 항상 같은 순서로 락을 획득하게 해 교차 데드락을 막는다.
 */
export function sortAndDedupeStockPairs(pairs: StockPair[]): StockPair[] {
  const seen = new Set<string>();
  const unique: StockPair[] = [];
  for (const p of pairs) {
    const key = lockKeyOf(p.skuId, p.warehouseId);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(p);
    }
  }
  return unique.sort((a, b) =>
    a.skuId === b.skuId
      ? a.warehouseId < b.warehouseId
        ? -1
        : a.warehouseId > b.warehouseId
          ? 1
          : 0
      : a.skuId < b.skuId
        ? -1
        : 1,
  );
}

/** advisory 락 키 문자열 — 잡는 쪽과 쥐었는지 보는 쪽이 같은 식을 쓴다. */
function lockKeyOf(skuId: string, warehouseId: string): string {
  return `${skuId}:${warehouseId}`;
}

/**
 * 단일 (sku, warehouse) advisory xact 락. 트랜잭션 종료 시 자동 해제.
 * 선례: product-sellable-quantity.service.ts 의 hashtext 기반 락.
 */
export async function acquireStockAvailabilityLock(trx: DbTx, skuId: string, warehouseId: string): Promise<void> {
  await trx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKeyOf(skuId, warehouseId)}))`);
}

/** 멀티키: 정렬/dedup 후 순차 획득 (교차 데드락 방지). */
export async function acquireStockAvailabilityLocks(trx: DbTx, pairs: StockPair[]): Promise<void> {
  for (const p of sortAndDedupeStockPairs(pairs)) {
    await acquireStockAvailabilityLock(trx, p.skuId, p.warehouseId);
  }
}

/**
 * 이 트랜잭션이 각 키의 advisory 락을 쥐고 있는지 확인한다 — 아니면 `Error`(500, 코드가 약속을 어긴 것).
 * `pg_advisory_xact_lock(bigint)` 는 64비트 키를 `classid`(위 32비트)·`objid`(아래 32비트)·`objsubid = 1` 로 `pg_locks` 에 남긴다.
 * `hashtext` 는 int4 라 음수면 부호 확장돼 위 32비트가 0xffffffff 다. 읽기 한 문장이라 잠그지 않는다.
 */
export async function assertStockAvailabilityLocksHeld(trx: DbTx, pairs: StockPair[]): Promise<void> {
  const keys = sortAndDedupeStockPairs(pairs).map((p) => lockKeyOf(p.skuId, p.warehouseId));
  if (keys.length === 0) return;
  const missing = (await trx.execute(sql`
    SELECT k.key AS key
      FROM (VALUES ${sql.join(
        keys.map((key) => sql`(${key}::text)`),
        sql`, `,
      )}) AS k(key)
     WHERE NOT EXISTS (
       SELECT 1 FROM pg_locks l
        WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted AND l.objsubid = 1
          AND l.classid::bigint = ((hashtext(k.key)::bigint >> 32) & 4294967295)
          AND l.objid::bigint = (hashtext(k.key)::bigint & 4294967295)
     )
     ORDER BY k.key
  `)) as unknown as Array<{ key: string }>;
  if (missing.length > 0) {
    throw new Error(`stock availability lock not held: ${missing.map((row) => row.key).join(', ')}`);
  }
}
