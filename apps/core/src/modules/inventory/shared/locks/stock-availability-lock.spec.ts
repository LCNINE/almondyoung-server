import { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  acquireStockAvailabilityLock,
  acquireStockAvailabilityLocks,
  sortAndDedupeStockPairs,
  StockPair,
} from './stock-availability-lock';

describe('sortAndDedupeStockPairs', () => {
  it('(skuId, warehouseId) 오름차순 정렬', () => {
    const out = sortAndDedupeStockPairs([
      { skuId: 'b', warehouseId: 'w1' },
      { skuId: 'a', warehouseId: 'w2' },
      { skuId: 'a', warehouseId: 'w1' },
    ]);
    expect(out).toEqual([
      { skuId: 'a', warehouseId: 'w1' },
      { skuId: 'a', warehouseId: 'w2' },
      { skuId: 'b', warehouseId: 'w1' },
    ]);
  });

  it('동일 (sku, warehouse) 중복 제거', () => {
    const out = sortAndDedupeStockPairs([
      { skuId: 'a', warehouseId: 'w1' },
      { skuId: 'a', warehouseId: 'w1' },
    ]);
    expect(out).toEqual([{ skuId: 'a', warehouseId: 'w1' }]);
  });

  it('빈 배열은 빈 배열', () => {
    expect(sortAndDedupeStockPairs([])).toEqual([]);
  });

  it('대소문자만 다른 id 는 하나로 보고 소문자로 줄 세운다', () => {
    expect(
      sortAndDedupeStockPairs([
        { skuId: 'b', warehouseId: 'w1' },
        { skuId: 'B', warehouseId: 'W1' },
        { skuId: 'a', warehouseId: 'W1' },
      ]),
    ).toEqual([
      { skuId: 'a', warehouseId: 'w1' },
      { skuId: 'b', warehouseId: 'w1' },
    ]);
  });
});

describe('재고 잠금 키', () => {
  const keysOf = async (lock: (trx: never) => Promise<void>) => {
    const keys: unknown[] = [];
    const trx = {
      execute: (query: SQL) => {
        keys.push(...new PgDialect().sqlToQuery(query).params);

        return Promise.resolve([]);
      },
    };

    await lock(trx as never);

    return keys;
  };
  const lower: StockPair = {
    skuId: 'aaaaaaaa-0000-4000-8000-00000000000b',
    warehouseId: 'cccccccc-0000-4000-8000-00000000000d',
  };
  const upper: StockPair = { skuId: lower.skuId.toUpperCase(), warehouseId: lower.warehouseId.toUpperCase() };

  it.each([lower, upper])('대문자로 와도 소문자와 같은 키를 쓴다', async ({ skuId, warehouseId }) => {
    expect(await keysOf((trx) => acquireStockAvailabilityLock(trx, skuId, warehouseId))).toEqual([
      `${lower.skuId}:${lower.warehouseId}`,
    ]);
  });

  it('대소문자가 섞여 와도 한 번만 잠근다', async () => {
    expect(await keysOf((trx) => acquireStockAvailabilityLocks(trx, [upper, lower]))).toEqual([
      `${lower.skuId}:${lower.warehouseId}`,
    ]);
  });
});
