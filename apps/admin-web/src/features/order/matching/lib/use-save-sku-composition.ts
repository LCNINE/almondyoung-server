import {
  useResolveMatching,
  useUpsertVariantMatching,
} from '@/lib/services/matching';
import type { MatchingLinkInputDto } from '@/lib/types/dto/matching';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import { buildCompositionRequest } from './composition-request';

export const MATCHING_STOCK_POLICY = {
  preStockSellable: true,
  alwaysSellableZeroStock: false,
};

/** 매칭 링크를 저장한다. 상태에 따라 뒷단이 갈리지만 payload 모양은 같다. */
export function useSaveSkuComposition() {
  const resolve = useResolveMatching();
  const upsert = useUpsertVariantMatching();

  const save = async (
    line: Pick<OrderLineDto, 'variantId' | 'matchingStatus' | 'matchingId'>,
    links: MatchingLinkInputDto[]
  ) => {
    const request = buildCompositionRequest(line, links);

    if (request.route === 'upsert') {
      await upsert.mutateAsync({
        variantId: request.variantId,
        data: request.data,
      });

      return;
    }

    await resolve.mutateAsync({ id: request.id, data: request.data });
  };

  return { save, isPending: resolve.isPending || upsert.isPending };
}
