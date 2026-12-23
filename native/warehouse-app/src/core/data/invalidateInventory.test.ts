import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { invalidateInventory } from './invalidateInventory';

describe('invalidateInventory', () => {
  it('재고 화면의 입출고 목록 캐시도 비운다', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    invalidateInventory(client);

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);

    expect(keys).toContainEqual(['stock-events']);
  });

  it('재고 현황 목록과 상품 상세도 비운다', () => {
    const client = new QueryClient();
    client.setQueryData(['stock-groups', 'w-1'], {});
    client.setQueryData(['sku-detail', 'sku-1'], {});

    invalidateInventory(client);

    for (const key of [
      ['stock-groups', 'w-1'],
      ['sku-detail', 'sku-1'],
    ])
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
