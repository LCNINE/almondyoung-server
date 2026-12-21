import { useQueryClient } from '@tanstack/react-query';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { inventoryQueryKeys } from '@/lib/services/inventory';
import type {
  StockSummaryGroupDto,
  StockSummaryGroupSkuDto,
} from '@/lib/types/dto/inventory';
import { parseServerError } from '@/lib/api/server-error';
import { isGone, koreanMessage } from './delete-reason';
import { StockError } from './stock-write';

export type GroupOptions = {
  group: StockSummaryGroupDto;
  options: Pick<StockSummaryGroupSkuDto, 'skuId' | 'skuName'>[];
};

export class GroupChangedError extends StockError {
  constructor() {
    super('그 사이 상품 구성이 바뀌었어요. 목록을 다시 불러올게요');
  }
}

async function readMembers(groupId: string) {
  try {
    return await skuGroupsClient.getSkuGroupMembers(groupId);
  } catch (err) {
    if (isGone(err)) throw new GroupChangedError();

    throw new StockError(
      koreanMessage(err) ??
        (parseServerError(err).status === 403
          ? '상품의 옵션을 볼 권한이 없어요'
          : '상품의 옵션을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요')
    );
  }
}

export function useLoadGroupOptions() {
  const queryClient = useQueryClient();

  const load = (groups: StockSummaryGroupDto[]): Promise<GroupOptions[]> =>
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

  return async (
    groups: StockSummaryGroupDto[],
    isExpected: (loaded: GroupOptions) => boolean
  ): Promise<GroupOptions[]> => {
    try {
      const loaded = await load(groups);
      const ids = loaded.flatMap(({ options }) =>
        options.map(({ skuId }) => skuId)
      );

      if (new Set(ids).size !== ids.length || !loaded.every(isExpected)) {
        throw new GroupChangedError();
      }

      return loaded;
    } catch (err) {
      if (err instanceof GroupChangedError) {
        void queryClient.invalidateQueries({
          queryKey: inventoryQueryKeys.stocks,
        });
      }

      throw err;
    }
  };
}
