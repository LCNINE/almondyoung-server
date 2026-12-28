import type {
  SkuMappingDto,
  VariantMatchingBatchItemDto,
} from '@/lib/types/dto/matching';
import type { EditorRow } from './editor-row';

export type StockLinks = Pick<EditorRow, 'sku' | 'bundle' | 'quantityPerSale'>;

export const NO_LINKS: StockLinks = {
  sku: null,
  bundle: null,
  quantityPerSale: 1,
};

export function isUnlinked(row: Pick<EditorRow, 'sku' | 'bundle'>): boolean {
  return !row.sku && !row.bundle;
}

export function listLinks({
  matching,
}: VariantMatchingBatchItemDto): SkuMappingDto[] {
  return matching?.status === 'ignored' ? [] : (matching?.links ?? []);
}

export function readLinks(
  item: VariantMatchingBatchItemDto
): StockLinks | null {
  const links = listLinks(item);

  return links.length > 0 ? toStockLinks(links) : null;
}

export function toStockLinks(links: SkuMappingDto[]): StockLinks {
  const [first] = links;

  if (!first) {
    return NO_LINKS;
  }

  if (links.length > 1) {
    return {
      sku: null,
      bundle: links.map((link) => ({
        skuId: link.skuId,
        name: link.skuName ?? '',
        ...(link.skuCode && { code: link.skuCode }),
        quantity: link.quantity,
      })),
      quantityPerSale: 1,
    };
  }

  return {
    sku: {
      id: first.skuId,
      name: first.skuName ?? '',
      ...(first.skuCode && { code: first.skuCode }),
    },
    bundle: null,
    quantityPerSale: first.quantity,
  };
}

export function withSku(row: EditorRow, sku: EditorRow['sku']): EditorRow {
  return {
    ...row,
    sku,
    bundle: null,
    quantityPerSale: sku && row.sku ? row.quantityPerSale : 1,
  };
}
