import type { StockPolicyDto } from '@/lib/types/dto/matching';

export type SaleMode = 'stock' | 'backorder' | 'comingSoon' | 'soldOut';

export type EditorRow = {
  key: string;
  variantId: string | null;
  label: string;
  price: number | null;
  membershipPrice: number | null;
  sku: { id: string; name: string; code?: string } | null;
  bundle:
    | { skuId: string; name: string; code?: string; quantity: number }[]
    | null;
  quantityPerSale: number;
  saleMode: SaleMode;
  date: string | null;
  discontinuing: boolean;
  policy?: StockPolicyDto;
  active: boolean;
};

const DEFAULT_NAME = '새 상품';

export function isUnnamed(name: string): boolean {
  return ['', DEFAULT_NAME].includes(name.trim());
}

export type RequiredGap = 'name' | 'category' | 'price';

export function getRequiredGaps(input: {
  name: string;
  categoryId: string | null;
  rows: EditorRow[];
}): RequiredGap[] {
  const gaps: RequiredGap[] = [];
  const activeRows = input.rows.filter((row) => row.active);

  if (isUnnamed(input.name)) {
    gaps.push('name');
  }

  if (!input.categoryId) {
    gaps.push('category');
  }

  if (
    activeRows.length === 0 ||
    activeRows.some((row) => row.price === null || row.price <= 0)
  ) {
    gaps.push('price');
  }

  return gaps;
}
