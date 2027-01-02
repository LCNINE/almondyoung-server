const recalculate = jest.fn();

jest.mock('postgres', () => ({ __esModule: true, default: jest.fn(() => ({ end: jest.fn() })) }));
jest.mock('drizzle-orm/postgres-js', () => ({
  drizzle: () => ({ execute: async () => [{ variant_id: 'variant-1' }] }),
}));
jest.mock('../../apps/core/src/modules/fulfillment/outbox/__support__/outbox-publisher.factory', () => ({
  outboxPublisherFor: jest.fn(),
}));
jest.mock('../../apps/core/src/platform/database/merged-schema', () => ({ mergedSchema: {} }));
jest.mock(
  '../../apps/core/src/modules/inventory/product-sellable-quantity/services/product-sellable-quantity.service',
  () => ({
    ProductSellableQuantityService: class {
      recalculateAndPublishForVariants = recalculate;
    },
  }),
);

import { DbService } from '@app/db';
import { recalcSellableForSkus } from './recalc-sellable';

describe('recalcSellableForSkus', () => {
  beforeEach(() => {
    recalculate.mockReset().mockResolvedValue([]);
    jest.spyOn(DbService.prototype, 'onApplicationShutdown').mockResolvedValue(undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('들어온 수량을 넘기지 않으면 들어온 재고가 없는 재계산으로 부른다', async () => {
    await recalcSellableForSkus('postgres://unused', ['sku-1'], false);

    expect(recalculate).toHaveBeenCalledWith(['variant-1'], undefined, { onHandChanges: [] });
  });

  it('넘긴 수량은 그대로 전한다', async () => {
    const added = [{ skuId: 'sku-1', warehouseId: 'warehouse-1', delta: 3 }];

    await recalcSellableForSkus('postgres://unused', ['sku-1'], false, added);

    expect(recalculate).toHaveBeenCalledWith(['variant-1'], undefined, { onHandChanges: added });
  });
});
