import type { VariantMatchingBatchItemDto } from '@/lib/types/dto/matching';
import type { EditorRow } from './editor-row';

export type StockLinks = Pick<EditorRow, 'sku' | 'bundle' | 'quantityPerSale'>;

export function isUnlinked(row: Pick<EditorRow, 'sku' | 'bundle'>): boolean {
  return !row.sku && !row.bundle;
}

export function readLinks({
  matching,
}: VariantMatchingBatchItemDto): StockLinks | null {
  const links = matching?.links ?? [];
  const [first] = links;

  if (!first) {
    return null;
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
