import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import type { EditorRow } from './editor-row';

export type RowFilter = 'all' | 'price' | 'stock' | 'photo';

export type PhotoIds = ReadonlyMap<string, string>;

export function isPriceEmpty(row: EditorRow): boolean {
  return row.active && (row.price === null || row.price <= 0);
}

export function isStockEmpty(row: EditorRow): boolean {
  return row.active && !row.sku && !row.bundle;
}

export function readPhotoIds(
  rows: EditorRow[],
  groups: ProductOptionGroupFormRow[]
): PhotoIds {
  const photoByValue = new Map(
    groups.flatMap((group) =>
      group.values.flatMap((value): [string, string][] =>
        value.imageFileId ? [[value.clientId, value.imageFileId]] : []
      )
    )
  );

  return new Map(
    rows.flatMap((row): [string, string][] => {
      const photoId = row.key
        .split('.')
        .map((valueId) => photoByValue.get(valueId))
        .find(Boolean);

      return photoId ? [[row.key, photoId]] : [];
    })
  );
}

function matchesFilter(
  row: EditorRow,
  photoIds: PhotoIds,
  filter: RowFilter
): boolean {
  switch (filter) {
    case 'price':
      return isPriceEmpty(row);
    case 'stock':
      return isStockEmpty(row);
    case 'photo':
      return !photoIds.has(row.key);
    default:
      return true;
  }
}

function toSearchText(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s[\]()/·]/g, '');
}

export function findHiddenKeys(
  rows: EditorRow[],
  photoIds: PhotoIds,
  query: string,
  filter: RowFilter
): ReadonlySet<string> {
  const text = toSearchText(query);

  return new Set(
    rows
      .filter(
        (row) =>
          !toSearchText(row.label).includes(text) ||
          !matchesFilter(row, photoIds, filter)
      )
      .map((row) => row.key)
  );
}

export function countFilters(
  rows: EditorRow[],
  photoIds: PhotoIds
): Record<RowFilter, number> {
  const count = (filter: RowFilter) =>
    rows.filter((row) => matchesFilter(row, photoIds, filter)).length;

  return {
    all: rows.length,
    price: count('price'),
    stock: count('stock'),
    photo: count('photo'),
  };
}
