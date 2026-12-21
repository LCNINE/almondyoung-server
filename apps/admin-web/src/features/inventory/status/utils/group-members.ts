import { useQueryClient } from '@tanstack/react-query';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';
import { isGone } from './delete-reason';
import { StockError } from './stock-write';

export type GroupOptions = {
  group: StockSummaryGroupDto;
  options: Pick<StockSummaryGroupSkuDto, 'skuId' | 'skuName'>[];
};

async function readMembers(groupId: string) {
  try {
    return await skuGroupsClient.getSkuGroupMembers(groupId);
  } catch (err) {
    if (isGone(err)) {
      throw new StockError('지워진 상품이에요. 목록을 새로 불러와 주세요');
    }

    throw err;
  }
}

export function useLoadGroupOptions() {
  const queryClient = useQueryClient();

  return async (groups: StockSummaryGroupDto[]): Promise<GroupOptions[]> => {
    const loaded = await Promise.all(
      groups.map(async (group) => {
        const { groupId, skus } = group;

        if (!groupId) {
          return {
            group,
            options: skus.map(({ skuId, skuName }) => ({ skuId, skuName })),
          };
        }

        const { members } = await queryClient.fetchQuery({
          queryKey: inventoryQueryKeys.skuGroupMembers(groupId),
          queryFn: () => readMembers(groupId),
          staleTime: 0,
          retry: false,
          networkMode: 'always',
        });

        return {
          group,
          options: members.map(({ id, name }) => ({
            skuId: id,
            skuName: name,
          })),
        };
      })
    );
    const ids = loaded.flatMap(({ options }) =>
      options.map(({ skuId }) => skuId)
    );

    if (new Set(ids).size !== ids.length) {
      void queryClient.invalidateQueries({
        queryKey: inventoryQueryKeys.stocks,
      });

      throw new StockError(
        '그 사이 상품 구성이 바뀌었어요. 목록을 다시 불러올게요'
      );
    }

    return loaded;
  };
}
