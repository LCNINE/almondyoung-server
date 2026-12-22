import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { PricingService } from './pricing.service';
import { PricingValidatorService } from './pricing-validator.service';
import { PricingCalculatorService } from './pricing-calculator.service';
import { QuantityDiscountManager } from './quantity-discount.manager';
import { lockProductMasters } from '../products/services/product-master-lock';

jest.mock('../products/services/product-master-lock', () => ({ lockProductMasters: jest.fn() }));

async function makeService(statusAfterLock: 'draft' | 'active') {
  const calls: string[] = [];
  jest.mocked(lockProductMasters).mockImplementation(async (_tx, masterIds) => {
    calls.push(`lock ${masterIds.join()}`);
  });
  const tx = {
    select: (columns: object) => ({
      from: () => ({
        where: () => {
          const rows = async () => {
            if ('status' in columns) {
              calls.push('readStatus');

              return [{ status: statusAfterLock }];
            }

            return 'masterId' in columns ? [{ masterId: 'master-1' }] : [];
          };

          return Object.assign(Promise.resolve([]), { limit: rows });
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        calls.push('delete');
      },
    }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      PricingService,
      { provide: DbService, useValue: { run: (fn: (trx: unknown) => unknown) => fn(tx) } },
      { provide: PricingValidatorService, useValue: {} },
      { provide: PricingCalculatorService, useValue: {} },
      { provide: QuantityDiscountManager, useValue: {} },
    ],
  }).compile();

  return { service: moduleRef.get(PricingService), calls };
}

describe('PricingService.replaceVersionRules', () => {
  it('lets a draft keep options without a price when it rechecks the discount table', async () => {
    const tx = {
      select: () => ({
        from: () => ({
          where: () => Object.assign(Promise.resolve([]), { limit: async () => [{ status: 'draft', masterId: 'm' }] }),
        }),
      }),
      delete: () => ({ where: async () => undefined }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    };
    const assertCompatibleWithPrices = jest.fn();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PricingService,
        { provide: DbService, useValue: { run: (fn: (trx: unknown) => unknown) => fn(tx) } },
        {
          provide: PricingValidatorService,
          useValue: { validateRuleSet: async () => ({ basePriceRules: [], membershipPriceRules: [] }) },
        },
        { provide: PricingCalculatorService, useValue: {} },
        { provide: QuantityDiscountManager, useValue: { assertCompatibleWithPrices } },
      ],
    }).compile();
    const service = moduleRef.get(PricingService);
    jest.spyOn(service, 'getVersionRules').mockResolvedValue({ basePriceRules: [], membershipPriceRules: [] });

    await service.replaceVersionRules('version-1', { basePriceRules: [], membershipPriceRules: [] });

    expect(assertCompatibleWithPrices).toHaveBeenCalledWith('m', 'version-1', expect.anything(), {
      allowUnpriced: true,
    });
  });
});

describe('PricingService.deleteVersionRules', () => {
  it('locks the product before reading the draft status and deleting', async () => {
    const { service, calls } = await makeService('draft');

    await service.deleteVersionRules('version-1');

    expect(calls).toEqual(['lock master-1', 'readStatus', 'delete']);
  });

  it('does not delete when the version was published while waiting for the lock', async () => {
    const { service, calls } = await makeService('active');

    await expect(service.deleteVersionRules('version-1')).rejects.toThrow('Only draft versions can be modified');

    expect(calls).not.toContain('delete');
  });
});
