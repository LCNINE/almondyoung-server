import { useQueryClient } from '@tanstack/react-query';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';

export type GroupOptions = {
  group: StockSummaryGroupDto;
  options: Pick<StockSummaryGroupSkuDto, 'skuId' | 'skuName'>[];
};

export function useLoadGroupOptions() {
  const queryClient = useQueryClient();

  return (groups: StockSummaryGroupDto[]): Promise<GroupOptions[]> =>
    Promise.all(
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
          queryFn: () => skuGroupsClient.getSkuGroupMembers(groupId),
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
}
