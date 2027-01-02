import { QueryClient, QueryObserver } from '@tanstack/react-query';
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

  const LIST = ['stock-groups', { warehouseId: 'w-1' }];
  const settle = () => new Promise<void>((done) => setTimeout(done, 0));

  /** 읽을 때마다 응답을 손으로 보내는 화면 */
  const watch = (queryKey: unknown[]) => {
    const client = new QueryClient();
    const replies: Array<(value: string) => void> = [];
    const observer = new QueryObserver<string>(client, {
      queryKey,
      staleTime: 10_000,
      queryFn: () => new Promise<string>((done) => replies.push(done)),
    });
    const leave = observer.subscribe(() => {});

    return { client, observer, replies, leave };
  };

  it.each([
    ['처음 읽던', false],
    ['다시 읽던', true],
  ])(
    '재고 목록을 %s 중에 화면을 떠나면 늦게 온 옛 응답을 새 값으로 두지 않는다',
    async (_, hasData) => {
      const { client, observer, replies, leave } = watch(LIST);

      if (hasData) {
        replies[0]('처음');
        await settle();
        void observer.refetch();
      }

      leave();
      invalidateInventory(client);
      replies.at(-1)?.('옛 재고');
      await settle();

      const state = client.getQueryState(LIST);
      expect(state?.data).toBe(hasData ? '처음' : undefined);
      expect(state?.fetchStatus).toBe('idle');
      expect(state?.isInvalidated).toBe(true);

      const reads = replies.length;
      observer.subscribe(() => {});
      expect(replies).toHaveLength(reads + 1);
      replies.at(-1)?.('새 재고');
      await settle();
      expect(client.getQueryData(LIST)).toBe('새 재고');
    }
  );

  it.each([
    ['처음 읽는', false],
    ['다시 읽는', true],
  ])(
    '재고 목록을 %s 화면을 보고 있으면 한 번만 다시 읽어 새 값을 보인다',
    async (_, hasData) => {
      const { client, observer, replies } = watch(LIST);

      if (hasData) {
        replies[0]('처음');
        await settle();
        void observer.refetch();
      }

      const reads = replies.length;
      invalidateInventory(client);
      await settle();
      expect(replies).toHaveLength(reads + 1);
      expect(observer.getCurrentResult()).toMatchObject({
        data: hasData ? '처음' : undefined,
        isError: false,
        isFetching: true,
      });

      replies[reads - 1]('옛 재고');
      await settle();
      expect(observer.getCurrentResult().data).not.toBe('옛 재고');
      replies[reads]('새 재고');
      await settle();

      expect(observer.getCurrentResult()).toMatchObject({
        data: '새 재고',
        status: 'success',
        isFetching: false,
      });
      expect(replies).toHaveLength(reads + 1);
    }
  );

  it('재고 목록이 아닌 화면의 첫 읽기는 끊지 않는다', async () => {
    const { client, observer, replies } = watch(['outbound-batches']);

    invalidateInventory(client);
    invalidateInventory(client);
    replies[0]('묶음');
    await settle();

    expect(replies).toHaveLength(1);
    expect(observer.getCurrentResult().data).toBe('묶음');
  });
});
