import type {
  MatchingLinkInputDto,
  ResolveMatchingDto,
  UpsertMatchingDto,
} from '@/lib/types/dto/matching';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import { buildLegacySkuMappings } from './build-legacy-sku-mappings';
import { pickCompositionRoute } from './matching-save-route';

export type CompositionRequest =
  | { route: 'upsert'; variantId: string; data: UpsertMatchingDto }
  | { route: 'resolve'; id: string; data: ResolveMatchingDto };

export function buildCompositionRequest(
  line: Pick<OrderLineDto, 'variantId' | 'matchingStatus' | 'matchingId'>,
  links: MatchingLinkInputDto[]
): CompositionRequest {
  const matchingId = line.matchingId;

  if (
    !matchingId ||
    pickCompositionRoute(line.matchingStatus, matchingId) === 'upsert'
  ) {
    return {
      route: 'upsert',
      variantId: line.variantId,
      data: { links, policy: {} },
    };
  }

  return {
    route: 'resolve',
    id: matchingId,
    data: {
      ignore: false,
      strategy: 'variant',
      links,
      skuMappings: buildLegacySkuMappings(links),
      isGift: false,
    },
  };
}
