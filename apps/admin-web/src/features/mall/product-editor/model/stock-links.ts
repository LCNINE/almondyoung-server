import type {
  StockPolicyDto,
  VariantMatchingBatchItemDto,
} from '@/lib/types/dto/matching';
import type { EditorRow } from './editor-row';
import { mergePolicy } from './sale-mode';

export type StockLinks = Pick<EditorRow, 'sku' | 'bundle' | 'quantityPerSale'>;

export type Recovery = {
  links: StockLinks | null;
  before: StockPolicyDto;
  policy: StockPolicyDto;
};

export type Recoveries = ReadonlyMap<string, Recovery>;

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

export function recoverRow(row: EditorRow, found: Recovery): EditorRow {
  return {
    ...row,
    ...mergePolicy(row, found.before, found.policy),
    ...(isUnlinked(row) && found.links),
  };
}

export function recoverRows(
  rows: EditorRow[],
  recoveries: Recoveries
): EditorRow[] {
  return rows.map((row) => {
    const found = row.variantId ? recoveries.get(row.variantId) : undefined;

    return found ? recoverRow(row, found) : row;
  });
}

export function withSku(row: EditorRow, sku: EditorRow['sku']): EditorRow {
  return {
    ...row,
    sku,
    bundle: null,
    quantityPerSale: sku && row.sku ? row.quantityPerSale : 1,
  };
}
