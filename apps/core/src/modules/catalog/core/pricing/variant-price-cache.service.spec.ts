import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { PricingCalculatorService } from './pricing-calculator.service';
import { VariantPriceCacheService } from './variant-price-cache.service';
import { productMasterVariants, productMasterVersions, productVariantPriceCache } from '../../schema/catalog.schema';

function makePromiseTerminal<T>(rows: T[]) {
  const promise = Promise.resolve(rows);
  return {
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
    [Symbol.toStringTag]: 'Promise',
  };
}

function makeCacheTx(callbacks: { onConflictDoUpdate: jest.Mock; onConflictDoNothing: jest.Mock }) {
  // 테이블마다 행 모양이 달라 반환이 union 이 된다. 명시하지 않으면
  // makePromiseTerminal<T> 가 첫 멤버로 T 를 고정해 나머지를 거부한다.
  const rowsForTable = (table: unknown): Record<string, unknown>[] => {
    if (table === productMasterVersions) return [{ id: 'version-1' }];
    if (table === productMasterVariants) return [{ variantId: 'variant-1' }];
    return [];
  };

  return {
    select: jest.fn(() => ({
      from: jest.fn((table: unknown) => ({
        where: jest.fn(() => makePromiseTerminal(rowsForTable(table))),
      })),
    })),
    insert: jest.fn((table: unknown) => {
      expect(table).toBe(productVariantPriceCache);
      return {
        values: jest.fn((values: unknown) => {
          expect(values).toEqual([
            expect.objectContaining({
              versionId: 'version-1',
              variantId: 'variant-1',
              basePrice: 12000,
              membershipPrice: 10000,
              tieredPrices: [{ minQuantity: 10, price: 9000 }],
              membershipTieredPrices: [{ minQuantity: 10, price: 8000 }],
            }),
          ]);
          return {
            onConflictDoUpdate: callbacks.onConflictDoUpdate,
            onConflictDoNothing: callbacks.onConflictDoNothing,
          };
        }),
      };
    }),
  };
}

describe('VariantPriceCacheService', () => {
  it('refreshes existing publish-time cache rows instead of ignoring conflicts', async () => {
    const onConflictDoUpdate = jest.fn().mockResolvedValue(undefined);
    const onConflictDoNothing = jest.fn().mockResolvedValue(undefined);
    const tx = makeCacheTx({ onConflictDoUpdate, onConflictDoNothing });
    const calculatorService = {
      calculateVariantPriceSet: jest.fn().mockResolvedValue({
        basePrice: 12000,
        membershipPrice: 10000,
        tieredPrices: [{ minQuantity: 10, price: 9000 }],
        membershipTieredPrices: [{ minQuantity: 10, price: 8000 }],
      }),
    };
    const service = new VariantPriceCacheService(
      { run: (fn: any, t?: any) => (t ? fn(t) : fn(undefined)) } as any,
      calculatorService as any,
    );

    await service.cachePricesForVersion('version-1', tx as any);

    expect(onConflictDoNothing).not.toHaveBeenCalled();
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: [productVariantPriceCache.versionId, productVariantPriceCache.variantId],
        set: expect.objectContaining({
          basePrice: expect.anything(),
          membershipPrice: expect.anything(),
          tieredPrices: expect.anything(),
          membershipTieredPrices: expect.anything(),
          createdAt: expect.anything(),
        }),
      }),
    );
  });

  it('summarizes the prices of options on sale only', async () => {
    const queries: Array<{ text: string; params: unknown[] }> = [];
    const db = drizzle((text, params) => {
      queries.push({ text, params });

      return Promise.resolve({ rows: [['version-1', 1800, 1800, 1700, 1700, 0]] });
    });
    const module = await Test.createTestingModule({
      providers: [
        VariantPriceCacheService,
        { provide: DbService, useValue: { run: (read: (tx: typeof db) => unknown) => read(db) } },
        { provide: PricingCalculatorService, useValue: {} },
      ],
    }).compile();
    const service = module.get(VariantPriceCacheService);

    const summaries = await service.getPriceSummariesByVersionIds(['version-1']);

    expect(queries).toHaveLength(1);
    expect(queries[0].text).toContain('"product_variants"."status" = ');
    expect(queries[0].params).toEqual(['version-1', 'active']);
    expect(summaries.get('version-1')).toMatchObject({ minBasePrice: 1800, maxBasePrice: 1800 });
  });
});
