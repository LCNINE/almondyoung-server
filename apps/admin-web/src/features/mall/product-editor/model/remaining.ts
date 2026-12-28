import type { LoadedEditor } from '../lib/save-plan';
import { hasTablePrices, withRulePrices } from './editor-diff';
import type { EditorDraft } from './editor-draft';
import { getRequiredGaps } from './editor-row';

export type RemainingKey =
  | 'name'
  | 'category'
  | 'photos'
  | 'price'
  | 'stock'
  | 'description';

export type RemainingItem = {
  key: RemainingKey;
  label: string;
  required: boolean;
  missing: number;
  unknown: boolean;
};

function countMissingPrices(
  draft: EditorDraft,
  { rules }: LoadedEditor
): number {
  if (!rules) {
    return 0;
  }

  const { rows } = hasTablePrices(rules) ? draft : withRulePrices(draft, rules);
  const active = rows.filter((row) => row.active);
  const missing = active.filter((row) => !row.price || row.price <= 0).length;

  return active.length === 0 ? 1 : missing;
}

function countMissingStock(
  { info, rows }: EditorDraft,
  { matchings }: LoadedEditor
): number {
  if (!matchings || info.fulfillmentKind === 'digital') {
    return 0;
  }

  return rows.filter((row) => row.active && !row.sku && !row.bundle).length;
}

export function getRemaining(
  draft: EditorDraft,
  loaded: LoadedEditor
): RemainingItem[] {
  const { info, photos } = draft;
  const gaps = getRequiredGaps({
    name: info.name,
    categoryId: info.primaryCategoryId ?? info.categoryIds[0] ?? null,
    rows: draft.rows,
  });
  const hasDescription = Boolean(
    draft.description?.trim() || draft.descriptionHtml
  );

  const items: Omit<RemainingItem, 'unknown'>[] = [
    {
      key: 'name',
      label: '상품명',
      required: true,
      missing: Number(gaps.includes('name')),
    },
    {
      key: 'category',
      label: '카테고리',
      required: true,
      missing: Number(gaps.includes('category')),
    },
    {
      key: 'photos',
      label: '사진',
      required: false,
      missing: Number(photos.length === 0),
    },
    {
      key: 'price',
      label: '판매가',
      required: true,
      missing: countMissingPrices(draft, loaded),
    },
    {
      key: 'stock',
      label: '재고 연결',
      required: false,
      missing: countMissingStock(draft, loaded),
    },
    {
      key: 'description',
      label: '상세설명',
      required: false,
      missing: Number(!hasDescription),
    },
  ];
  const unknown: Partial<Record<RemainingKey, boolean>> = {
    price: loaded.rules === null,
    stock: loaded.matchings === null && info.fulfillmentKind !== 'digital',
  };

  return items.map((item) => ({
    ...item,
    unknown: unknown[item.key] ?? false,
  }));
}
