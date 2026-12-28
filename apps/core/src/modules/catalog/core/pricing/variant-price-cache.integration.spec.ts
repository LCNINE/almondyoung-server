import { randomUUID } from 'crypto';
import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import {
  catalogSchema,
  productMasterVersions,
  productMasters,
  productVariantPriceCache,
  productVariants,
} from '../../schema/catalog.schema';
import { PricingCalculatorService } from './pricing-calculator.service';
import { VariantPriceCacheService } from './variant-price-cache.service';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('가격 요약 (실 Postgres)', () => {
  let sql: postgres.Sql;

  beforeAll(() => {
    sql = postgres(DATABASE_URL ?? '', { max: 1 });
  });

  afterAll(async () => {
    await sql?.end();
  });

  it('판매 안 하는 옵션의 가격은 저장해 두고 요약에는 넣지 않는다', async () => {
    const db = drizzle(sql, { schema: catalogSchema });

    await expect(
      db.transaction(async (tx) => {
        const masterId = randomUUID();
        await tx.insert(productMasters).values({ id: masterId, createdBy: null });
        const [version] = await tx
          .insert(productMasterVersions)
          .values({ masterId, name: '요약', status: 'active' })
          .returning({ id: productMasterVersions.id });
        const [onSale, stopped] = await tx
          .insert(productVariants)
          .values([{ status: 'active' }, { status: 'inactive' }])
          .returning({ id: productVariants.id });
        const cached = { versionId: version.id, tieredPrices: [], membershipTieredPrices: [] };
        await tx.insert(productVariantPriceCache).values([
          { ...cached, variantId: onSale.id, basePrice: 1800, membershipPrice: 1700 },
          { ...cached, variantId: stopped.id, basePrice: 0, membershipPrice: 0 },
        ]);
        const module = await Test.createTestingModule({
          providers: [
            VariantPriceCacheService,
            { provide: DbService, useValue: { run: (read: (trx: typeof tx) => unknown) => read(tx) } },
            { provide: PricingCalculatorService, useValue: {} },
          ],
        }).compile();
        const service = module.get(VariantPriceCacheService);

        const summaries = await service.getPriceSummariesByVersionIds([version.id], tx);
        const stored = await service.getCachedPriceSetsByVersion(version.id, tx);

        expect(summaries.get(version.id)).toEqual({
          minBasePrice: 1800,
          maxBasePrice: 1800,
          minMembershipPrice: 1700,
          maxMembershipPrice: 1700,
          hasTieredPrices: false,
        });
        expect(stored).toHaveLength(2);

        throw new Rollback('rollback');
      }),
    ).rejects.toThrow(Rollback);
  });
});
