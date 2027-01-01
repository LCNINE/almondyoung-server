import { InMemoryMarketStock } from '../market-stock/testing/in-memory-market-stock';
import { CollectedOrderReader } from './collected-order.reader';

describe('CollectedOrderReader', () => {
  const reader = (recorded: Record<string, string>) =>
    new CollectedOrderReader(
      new InMemoryMarketStock(new Map([['coupang:A', {}]])) as any,
      {
        getStoredHash: async (source: string, resourceType: string, resourceId: string) =>
          recorded[`${source}|${resourceType}|${resourceId}`] ?? null,
      } as any,
    );

  it('우리가 수집한 주문만 고른다', async () => {
    await expect(reader({}).collectedOrderIds('coupang', ['A', 'B'])).resolves.toEqual(new Set(['A']));
  });

  it('주문 전체 취소를 낸 주문만 고른다 — 일부 취소는 아니다', async () => {
    const recorded = {
      'coupang|order_lifecycle|A:cancelled': 'h',
      'coupang|order_lifecycle|B:cancelled:B:300:1': 'h',
    };

    await expect(reader(recorded).cancelledOrderIds('coupang', ['A', 'B'])).resolves.toEqual(new Set(['A']));
  });
});
