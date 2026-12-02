import {
  useResolveMatching,
  useUpsertVariantMatching,
} from '@/lib/services/matching';
import type { MatchingLinkInputDto } from '@/lib/types/dto/matching';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import { buildLegacySkuMappings } from './build-legacy-sku-mappings';
import { pickCompositionRoute } from './matching-save-route';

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
    const matchingId = line.matchingId;

    const route = pickCompositionRoute(line.matchingStatus, matchingId);

    if (!matchingId || route === 'upsert') {
      await upsert.mutateAsync({
        variantId: line.variantId,
        data: { links, policy: MATCHING_STOCK_POLICY },
      });

      return;
    }

    await resolve.mutateAsync({
      id: matchingId,
      data: {
        ignore: false,
        strategy: 'variant',
        stockPolicy: MATCHING_STOCK_POLICY,
        links,
        // 배포 순서 안전장치: 옛 core 는 links 를 모르고 whitelist 로 조용히 지운다.
        // 기존 SKU 참조만 추려 skuMappings 로도 실어 보내면, 새 core 는 links 를
        // 우선하고(그 우선순위를 지키는 테스트가 있다) 옛 core 는 skuMappings 를 쓴다.
        // newSku 만 있는 auto 탭은 어차피 옛 core 에서 불가능하므로 빈 배열이 된다.
        skuMappings: buildLegacySkuMappings(links),
        isGift: false,
      },
    });
  };

  return { save, isPending: resolve.isPending || upsert.isPending };
}
