export type SaleMode = 'stock' | 'backorder' | 'comingSoon' | 'soldOut';

export type EditorRow = {
  key: string;
  variantId: string | null;
  label: string;
  price: number | null;
  membershipPrice: number | null;
  sku: { id: string; name: string } | null;
  bundle: { skuId: string; name: string; quantity: number }[] | null;
  quantityPerSale: number;
  saleMode: SaleMode;
  date: string | null;
  restockDate?: string | null;
  discontinuing: boolean;
  active: boolean;
};

export type RequiredGap = 'name' | 'category' | 'price';

export function getRequiredGaps(input: {
  name: string;
  categoryId: string | null;
  rows: EditorRow[];
}): RequiredGap[] {
  const gaps: RequiredGap[] = [];
  const activeRows = input.rows.filter((row) => row.active);

  if (!input.name.trim()) {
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
